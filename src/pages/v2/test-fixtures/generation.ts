import type { OptimizationJobSnapshot } from '../../../lib/optimization-contracts'
import type { AuthSuccessResponse, OptimizeJobAccepted, UserGameAccount, UserWorkspace, WorkspaceResultHistorySummary } from '../../../lib/types'
import { SAMPLE_CONFIG, SAMPLE_OPERATORS, SAMPLE_RESULT } from './sample-252'

export const profile: UserGameAccount = {
  id: 'profile-1', user_id: 'user-1', kind: 'cdk', permission: 'ultimate', status: 'active',
  cdk_order_hash: 'order', display_name: 'Doctor', note: '', operator_count: SAMPLE_OPERATORS.length,
  updated_at: null, created_at: '2026-10-04T00:00:00Z',
}
export const previous: WorkspaceResultHistorySummary = {
  id: 'previous-result', name: 'Previous schedule', created_at: profile.created_at,
  operator_count: SAMPLE_OPERATORS.length, source: 'generated', archived: false,
  schedule_mode: 'maa', maa_exportable: true, has_config: true,
}
export const latest = { ...previous, id: 'new-result', job_id: 'new-job', name: 'New schedule' }
// Distinguish this result from the guest demo, which uses the same public schedule.
export const newResult = { ...SAMPLE_RESULT, daily_production: { trading: { LMD: 12345 } } }
export const workspace: UserWorkspace = {
  profile_id: profile.id, operators: SAMPLE_OPERATORS, config: SAMPLE_CONFIG, elite_overrides: {},
  latest_result: previous, result_history: [previous], archived_results: [], saved_configs: [],
  result_history_next_cursor: null, archived_results_next_cursor: null,
  free_schedule_entitlement: null, updated_at: profile.created_at,
}
export const auth: AuthSuccessResponse = {
  user: { id: profile.user_id, email: 'doctor@example.test', permission: profile.permission,
    status: 'active', cdk_status: 'active', cdk_order_hash: 'order', created_at: profile.created_at },
  profiles: [profile], active_profile: profile, workspace,
}
export const accepted: OptimizeJobAccepted = {
  job_id: latest.job_id, status: 'queued', priority: 'standard', priority_label: '', queue_position: 1,
  submitted_at: profile.created_at, poll_after_ms: 500, estimated_duration_ms: 1000,
  estimate_bucket: 'maa_plain', estimate_source: 'fallback_p95', estimate_sample_count: 0,
  estimated_remaining_ms: 1000, estimated_total_ms: 1000, estimate_phase: 'queued',
  estimate_updated_at: profile.created_at, calculation_stage: null, calculation_stage_updated_at: null,
  upgrade_suggestions_requested: false, upgrade_suggestions_allowed: false,
}
export const queued: OptimizationJobSnapshot = {
  id: accepted.job_id, status: 'queued', kind: 'schedule', source: 'generated',
  priority: { kind: 'standard', label: '' }, queuePosition: 1, pollAfterMs: 500,
  timestamps: { submittedAt: profile.created_at }, executionPhase: 'initial_queue', calculationStage: null,
  estimate: { durationMs: 1000, bucket: 'maa_plain', source: 'fallback_p95', sampleCount: 0,
    remainingMs: 1000, totalMs: 1000, phase: 'queued', updatedAt: profile.created_at },
  upgradeSuggestions: { requested: false, allowed: false }, attemptCount: 0, failureCount: 0,
  cancellationRequested: false, canCancel: true, canRetry: false,
}
