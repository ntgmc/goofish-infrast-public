import { sklandAttendanceChannelFeature, WORKSPACE_ASSISTANT_FEATURES, type SiteFeatures, type SiteFeatureKey } from '../shared/site-features'
import type { PersonalDataExportV4 } from '../src/lib/types'
import type { OptimizationFeature } from '../src/lib/optimization-contracts'
import { projectFeatureWorkspace } from '../src/lib/feature-data-projection'

export function optimizationFeature(job: { source?: string; payload_json?: unknown }): OptimizationFeature {
  const payload = job.payload_json as { kind?: string; request?: { manual_schedule?: unknown; manual_schedule_purpose?: string } } | null
  if (job.source === 'scenario_comparison' || payload?.kind === 'scenario_comparison') return 'scenario_comparison'
  if (payload?.request?.manual_schedule) return payload.request.manual_schedule_purpose === 'comparison' ? 'schedule_comparison' : 'manual_schedule'
  return 'schedule_generation'
}

const exportFeatures: Partial<Record<keyof PersonalDataExportV4, SiteFeatureKey>> = {
  profiles: 'profiles', profile_entitlements: 'profiles', entitlement_ledger: 'profiles',
  skland_snapshots: 'skland', skland_attendance: 'skland_attendance', workspaces: 'profiles',
  optimization_results: 'schedule_generation', legacy_workspace: 'schedule_generation',
  optimize_jobs: 'schedule_generation', optimize_job_attempts: 'schedule_generation', optimization_job_effects: 'schedule_generation',
  optimization_submissions: 'schedule_generation', optimization_idempotency: 'schedule_generation',
  ai_schedule_explanations: 'ai_schedule_explanation', ai_schedule_usage: 'ai_credits', ai_prompt_trials: 'profiles', ai_workspace_requests: 'profiles',
  depot_samples: 'depot_value', invitation_code: 'invitations', invitations: 'invitations',
  qqbot_registration: 'qqbot', qqbot_binding: 'qqbot', qqbot_notifications: 'qqbot',
  metered_personal_claim: 'metered_billing',
  inventory: 'inventory', balance: 'ai_credits', commercial_account: 'metered_billing',
  announcement_reads: 'announcements', notifications: 'notifications', inbox: 'notifications', feedback: 'support',
}

export function projectFeatureDataExport(data: PersonalDataExportV4, access: SiteFeatures): Record<string, unknown> {
  const result: Record<string, unknown> = { ...data }
  const restricted: string[] = []
  const workspaceAccess = access.v2 && access.login
  for (const [field, feature] of Object.entries(exportFeatures)) {
    if (!workspaceAccess || !access[feature]) { delete result[field]; restricted.push(field) }
  }
  if (result.profiles && !access.skland) result.profiles = data.profiles.map(({ skland_binding: _binding, skland_pending_binding: _pending, ...profile }) => profile)
  if (result.workspaces) result.workspaces = data.workspaces.map((workspace) => {
    const projected = projectFeatureWorkspace(workspace, access)
    return projected && !access.schedule_generation ? { ...projected, last_result: null } : projected
  })
  if (result.optimization_results && !access.manual_schedule) result.optimization_results = data.optimization_results.filter((item) => item.source !== 'manual')
  if (result.legacy_workspace && (!access.manual_schedule || !access.schedule_generation)) { delete result.legacy_workspace; restricted.push('legacy_workspace') }
  if (result.optimize_jobs && (!access.manual_schedule || !access.schedule_comparison || !access.scenario_comparison)) {
    const visibleJobs = data.optimize_jobs.filter((job) => access[(job.feature_key as SiteFeatureKey | undefined) ?? 'schedule_generation'])
    const visibleIds = new Set(visibleJobs.map((job) => job.id))
    result.optimize_jobs = visibleJobs
    for (const field of ['optimize_job_attempts', 'optimization_job_effects', 'optimization_idempotency'] as const) {
      result[field] = data[field].filter((item) => visibleIds.has(item.job_id))
    }
  }
  if (!workspaceAccess || !access.schedule_generation || !access.manual_schedule || !access.scenario_comparison) {
    delete result.usage_events; restricted.push('usage_events')
    delete result.optimization_submissions; restricted.push('optimization_submissions')
  }
  if (result.ai_schedule_explanations) {
    const visibleResults = new Set((result.optimization_results as PersonalDataExportV4['optimization_results'] | undefined)?.map((item) => item.id))
    result.ai_schedule_explanations = data.ai_schedule_explanations?.filter((item) => visibleResults.has(item.result_id as string))
  }
  if (result.ai_prompt_trials) {
    const services: Record<string, SiteFeatureKey> = { schedule_explanation: 'ai_schedule_explanation', comparison: 'ai_goal_comparison', cultivation: 'ai_cultivation_advisor', changes: 'ai_change_summary' }
    const visibleResults = new Set((result.optimization_results as PersonalDataExportV4['optimization_results'] | undefined)?.map((item) => item.id))
    result.ai_prompt_trials = data.ai_prompt_trials?.filter((item) => access[services[String(item.task)]!]
      && (item.task !== 'schedule_explanation' || visibleResults.has(item.result_id as string)))
  }
  if (result.ai_workspace_requests) {
    result.ai_workspace_requests = data.ai_workspace_requests?.filter((item) => access[WORKSPACE_ASSISTANT_FEATURES[item.task as keyof typeof WORKSPACE_ASSISTANT_FEATURES]])
  }
  if (result.ai_schedule_usage) {
    const services: Record<string, SiteFeatureKey> = { schedule_explanation: 'ai_schedule_explanation', comparison: 'ai_goal_comparison', cultivation: 'ai_cultivation_advisor', changes: 'ai_change_summary' }
    result.ai_schedule_usage = data.ai_schedule_usage?.filter((item) => access[services[String(item.credit_service)]!])
  }
  if (result.skland_attendance) {
    const allowedUids = new Set(data.profiles.filter((profile) => {
      const binding = profile.skland_binding as { uid?: string; channel_name?: string } | null
      const channel = sklandAttendanceChannelFeature(binding?.channel_name)
      return !channel || access[channel]
    }).map((profile) => (profile.skland_binding as { uid?: string } | null)?.uid))
    result.skland_attendance = { settings: data.skland_attendance?.settings.filter((item) => allowedUids.has(item.uid)),
      days: data.skland_attendance?.days.filter((item) => allowedUids.has(item.uid)) }
  }
  if (result.inventory && (!access.schedule_generation || !access.manual_schedule || !access.maa_export)) {
    result.inventory = { ...data.inventory, operations: data.inventory.operations?.filter((operation) =>
      !['maa_export', 'result_history_mutation'].includes(String(operation.operation_type))) }
    restricted.push('inventory.operations')
  }
  if (!access.onboarding_tasks && result.inventory) {
    result.inventory = { ...(result.inventory as PersonalDataExportV4['inventory']), onboarding_tasks: [] }
    restricted.push('inventory.onboarding_tasks')
  }
  if (restricted.length) {
    result.restricted_fields = restricted
    result.coverage = Object.fromEntries(Object.entries(data.coverage).map(([table, entry]) => [table,
      entry.disposition === 'export' && restricted.some((field) => entry.field === field || entry.field?.startsWith(`${field}.`))
        ? { disposition: 'exclude', reason: '该功能当前未向此账号开放。' } : entry]))
  }
  return result
}
