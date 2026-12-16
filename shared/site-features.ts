export const SITE_FEATURE_KEYS = [
  'site',
  'registration',
  'login',
  'profiles',
  'tools',
  'building_rating_radar',
  'base_value_dashboard',
  'cdk_redemption',
  'free_preview',
  'schedule_generation',
  'one_shift_per_day',
  'metered_billing',
  'ai_credits',
  'depot_value',
  'skland',
  'skland_attendance',
  'skland_attendance_official',
  'skland_attendance_bilibili',
  'invitations',
  'inventory',
  'onboarding_tasks',
  'announcements',
  'v2',
  'v3_alpha',
  'v3_beta',
  'faq',
  'support',
  'pricing',
  'changelog',
  'thanks',
  'service_status',
  'cultivation_plan',
  'cultivation_projects',
  'training_ratio',
  'material_demand',
  'manual_schedule',
  'schedule_comparison',
  'scenario_comparison',
  'ai_schedule_explanation',
  'schedule_explanation_avatar',
  'ai_goal_comparison',
  'ai_cultivation_advisor',
  'workspace_page_help',
  'ai_change_summary',
  'notifications',
  'website_events',
  'qqbot',
  'maa_export',
  'full_result_export',
  'thanks_recruitment',
] as const

export type SiteFeatureKey = typeof SITE_FEATURE_KEYS[number]
export type SiteFeatures = Record<SiteFeatureKey, boolean>

export const ROLLOUT_FEATURE_KEYS = SITE_FEATURE_KEYS.filter((key) => key !== 'registration' && key !== 'website_events')
export type FeatureRollout = { mode: 'all' | 'selected'; user_ids: string[] }
export type FeatureRollouts = Partial<Record<SiteFeatureKey, FeatureRollout>>
export type FeatureTestPlan = { id: string; name: string; status: 'active' | 'paused' | 'released'; user_ids: string[]; features: SiteFeatureKey[] }
export const FEATURE_ROLLOUT_ACCOUNT_LIMIT = 500

export const WORKSPACE_ASSISTANT_FEATURES = {
  comparison: 'ai_goal_comparison',
  cultivation: 'ai_cultivation_advisor',
  changes: 'ai_change_summary',
} as const

export const MODEL_FEATURES = ['ai_schedule_explanation', ...Object.values(WORKSPACE_ASSISTANT_FEATURES)] as const
export type ModelFeature = typeof MODEL_FEATURES[number]

export const PAUSABLE_SITE_FEATURES = [
  'manual_schedule', 'schedule_comparison', 'scenario_comparison', 'cultivation_plan', 'cultivation_projects',
  'training_ratio', 'thanks_recruitment', 'material_demand', 'depot_value', 'skland_attendance', ...MODEL_FEATURES,
] as const
export type PausableSiteFeature = typeof PAUSABLE_SITE_FEATURES[number]
export type FeaturePauseNotices = Partial<Record<PausableSiteFeature, string>>
export const FEATURE_PAUSE_NOTICE_LIMIT = 280

export function isPausableSiteFeature(feature: SiteFeatureKey): feature is PausableSiteFeature {
  return (PAUSABLE_SITE_FEATURES as readonly SiteFeatureKey[]).includes(feature)
}

// Legacy schedule billing stays closed; AI credits have their own switch.
export const METERED_BILLING_AVAILABLE = false

export interface SiteFeatureSettingsV1 {
  version: 1
  features: SiteFeatures
  pause_notices?: FeaturePauseNotices
  rollouts?: FeatureRollouts
  updated_at: string | null
}

export type AdminSiteFeatureSettingsV1 = SiteFeatureSettingsV1 & {
  test_plans?: FeatureTestPlan[]
  revision: number
}

export const DEFAULT_SITE_FEATURES: SiteFeatures = Object.freeze({
  site: true,
  registration: true,
  login: true,
  profiles: true,
  tools: true,
  building_rating_radar: false,
  base_value_dashboard: false,
  cdk_redemption: true,
  free_preview: true,
  schedule_generation: true,
  one_shift_per_day: false,
  metered_billing: false,
  ai_credits: false,
  depot_value: true,
  skland: true,
  skland_attendance: false,
  skland_attendance_official: false,
  skland_attendance_bilibili: false,
  invitations: true,
  inventory: true,
  onboarding_tasks: true,
  announcements: true,
  v2: true,
  v3_alpha: false,
  v3_beta: false,
  faq: true,
  support: true,
  pricing: true,
  changelog: true,
  thanks: true,
  service_status: true,
  cultivation_plan: true,
  cultivation_projects: true,
  training_ratio: true,
  material_demand: true,
  manual_schedule: true,
  schedule_comparison: true,
  scenario_comparison: true,
  ai_schedule_explanation: false,
  schedule_explanation_avatar: true,
  ai_goal_comparison: false,
  ai_cultivation_advisor: false,
  workspace_page_help: true,
  ai_change_summary: false,
  notifications: true,
  website_events: true,
  qqbot: true,
  maa_export: true,
  full_result_export: true,
  thanks_recruitment: true,
})

export const DEFAULT_SITE_FEATURE_SETTINGS: SiteFeatureSettingsV1 = Object.freeze({
  version: 1,
  features: DEFAULT_SITE_FEATURES,
  updated_at: null,
})

export function normalizeSiteFeatureSettings(value: unknown): SiteFeatureSettingsV1 {
  const source = isRecord(value) ? value : {}
  const storedFeatures = isRecord(source.features) ? source.features : {}
  const defaults = {
    ...DEFAULT_SITE_FEATURES,
    cultivation_projects: storedFeatures.cultivation_plan !== false,
    schedule_comparison: storedFeatures.manual_schedule !== false,
  }
  // Older records used the explanation switch for all model-backed assistants.
  if (storedFeatures.ai_schedule_explanation === true) {
    for (const feature of Object.values(WORKSPACE_ASSISTANT_FEATURES)) defaults[feature] = true
  }
  const features = Object.fromEntries(SITE_FEATURE_KEYS.map((key) => [
    key,
    typeof storedFeatures[key] === 'boolean' ? storedFeatures[key] : defaults[key],
  ])) as unknown as SiteFeatures
  const storedNotices = isRecord(source.pause_notices) ? source.pause_notices : {}
  const pauseNotices: FeaturePauseNotices = {}
  for (const feature of PAUSABLE_SITE_FEATURES) {
    const value = storedNotices[feature]
    if (features[feature] || typeof value !== 'string') continue
    const notice = value.trim()
    if (notice && notice.length <= FEATURE_PAUSE_NOTICE_LIMIT) pauseNotices[feature] = notice
  }
  const storedRollouts = isRecord(source.rollouts) ? source.rollouts : {}
  return {
    version: 1,
    features,
    ...(Object.keys(storedRollouts).length > 0 && { rollouts: Object.fromEntries(ROLLOUT_FEATURE_KEYS
      .filter((key) => isRecord(storedRollouts[key]) && Array.isArray(storedRollouts[key].user_ids))
      .map((key) => {
        const rollout = storedRollouts[key] as FeatureRollout
        return [key, { mode: rollout.mode === 'all' ? 'all' : 'selected', user_ids: [...new Set(rollout.user_ids.filter((id) => typeof id === 'string' && id.length > 0))] }]
      })) }),
    ...(Object.keys(pauseNotices).length > 0 && { pause_notices: pauseNotices }),
    updated_at: typeof source.updated_at === 'string' ? source.updated_at : null,
  }
}

export function computeEffectiveSiteFeatures(settings: SiteFeatureSettingsV1, userId?: string | null): SiteFeatures {
  const normalized = normalizeSiteFeatureSettings(settings)
  return effectiveSiteFeatures(applyFeatureRollouts(normalized.features, normalized.rollouts, userId))
}

export function sklandAttendanceChannelFeature(channelName: string | undefined): 'skland_attendance_official' | 'skland_attendance_bilibili' | undefined {
  const channel = channelName?.trim().toLowerCase() ?? ''
  if (/^(官方|官服|official)$/.test(channel)) return 'skland_attendance_official'
  if (/^(b服|bilibili|哔哩哔哩|bilibili服)$/.test(channel)) return 'skland_attendance_bilibili'
  return undefined
}

// Audience access is independent of maintenance switches, so revocation also blocks saved content.
export function computeFeatureAccess(settings: SiteFeatureSettingsV1, userId?: string | null): SiteFeatures {
  const all = Object.fromEntries(SITE_FEATURE_KEYS.map((key) => [key, true])) as SiteFeatures
  const access = effectiveSiteFeatures(applyFeatureRollouts(all, settings.rollouts, userId))
  access.metered_billing = access.profiles && applyFeatureRollouts(all, settings.rollouts, userId).metered_billing
  return access
}

function applyFeatureRollouts(features: SiteFeatures, rollouts: FeatureRollouts | undefined, userId?: string | null): SiteFeatures {
  const next = { ...features }
  for (const key of ROLLOUT_FEATURE_KEYS) {
    const rollout = rollouts?.[key]
    if (rollout?.mode === 'selected' && (!userId || !rollout.user_ids.includes(userId))) next[key] = false
  }
  return next
}

function effectiveSiteFeatures(raw: SiteFeatures): SiteFeatures {
  const site = raw.site
  const login = site && raw.login
  const profiles = login && raw.profiles
  const tools = site && raw.tools
  const v2 = site && raw.v2
  const scenarioComparison = profiles && raw.schedule_generation && raw.scenario_comparison
  return {
    site,
    registration: site && raw.registration,
    login,
    profiles,
    tools,
    building_rating_radar: tools && v2 && raw.building_rating_radar,
    base_value_dashboard: tools && v2 && raw.base_value_dashboard,
    cdk_redemption: profiles && raw.cdk_redemption,
    free_preview: profiles && raw.free_preview,
    schedule_generation: profiles && raw.schedule_generation,
    one_shift_per_day: profiles && raw.schedule_generation && raw.one_shift_per_day,
    metered_billing: METERED_BILLING_AVAILABLE && profiles && raw.schedule_generation && raw.metered_billing,
    ai_credits: login && v2 && raw.ai_credits,
    depot_value: tools && raw.depot_value,
    skland: profiles && raw.skland,
    skland_attendance: profiles && raw.skland && raw.skland_attendance,
    skland_attendance_official: profiles && raw.skland && raw.skland_attendance && raw.skland_attendance_official,
    skland_attendance_bilibili: profiles && raw.skland && raw.skland_attendance && raw.skland_attendance_bilibili,
    invitations: login && raw.invitations,
    inventory: login && raw.inventory,
    onboarding_tasks: login && raw.inventory && raw.onboarding_tasks,
    announcements: site && raw.announcements,
    v2,
    v3_alpha: site && raw.v3_alpha,
    v3_beta: site && raw.v3_beta,
    faq: raw.faq,
    support: raw.support,
    pricing: raw.pricing,
    changelog: raw.changelog,
    thanks: raw.thanks,
    service_status: raw.service_status,
    cultivation_plan: tools && raw.cultivation_plan,
    cultivation_projects: tools && v2 && raw.cultivation_projects,
    training_ratio: tools && raw.training_ratio,
    material_demand: tools && v2 && raw.material_demand,
    manual_schedule: tools && profiles && raw.schedule_generation && raw.manual_schedule,
    schedule_comparison: tools && v2 && profiles && raw.schedule_generation && raw.schedule_comparison,
    scenario_comparison: scenarioComparison,
    ai_schedule_explanation: v2 && profiles && raw.ai_schedule_explanation,
    schedule_explanation_avatar: v2 && raw.schedule_explanation_avatar,
    ai_goal_comparison: v2 && scenarioComparison && raw.ai_goal_comparison,
    ai_cultivation_advisor: v2 && profiles && raw.ai_cultivation_advisor,
    workspace_page_help: v2 && raw.workspace_page_help,
    ai_change_summary: v2 && profiles && raw.ai_change_summary,
    notifications: login && raw.notifications,
    website_events: raw.website_events,
    qqbot: login && raw.qqbot,
    maa_export: profiles && raw.inventory && raw.maa_export,
    full_result_export: profiles && raw.full_result_export,
    thanks_recruitment: tools && raw.cultivation_plan && raw.thanks_recruitment,
  }
}

export function computeVisiblePauseNotices(settings: SiteFeatureSettingsV1, userId?: string | null): FeaturePauseNotices {
  const normalized = normalizeSiteFeatureSettings(settings)
  const features = applyFeatureRollouts(normalized.features, normalized.rollouts, userId)
  const { pause_notices } = normalized
  const access = computeFeatureAccess(normalized, userId)
  const visible: FeaturePauseNotices = {}
  for (const feature of PAUSABLE_SITE_FEATURES) {
    const notice = pause_notices?.[feature]
    if (notice && access[feature] && effectiveSiteFeatures({ ...features, [feature]: true })[feature]) visible[feature] = notice
  }
  return visible
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}
