import type { SiteFeatureKey } from '../shared/site-features'
import { computeEffectiveSiteFeatures, isPausableSiteFeature, WORKSPACE_ASSISTANT_FEATURES } from '../shared/site-features'
import { rememberFeatureSettings, resolveFeatureState, withFeatureRequest } from './feature-access'
import { getSiteFeatureSettings } from './storage/feature-settings-store'

export async function enforceFeatureGate(req: Request): Promise<Response | null> {
  if (req.method === 'OPTIONS') return null
  try { return await withFeatureRequest(req, () => enforceRequestFeatures(req)) } catch {
    return jsonResponse({ error: '功能状态暂时无法获取。', code: 'feature_settings_unavailable' }, 503, { 'Cache-Control': 'no-store' })
  }
}

async function enforceRequestFeatures(req: Request): Promise<Response | null> {
  const url = new URL(req.url)
  if (url.pathname.startsWith('/api/admin/')) return requireGlobalSiteFeatures(requiredFeatures(url.pathname, req.method))
  const required = requiredFeatures(url.pathname, req.method)
  if (url.pathname.startsWith('/api/auth/') || url.pathname.startsWith('/api/integrations/')) {
    const settings = await getSiteFeatureSettings()
    rememberFeatureSettings(settings)
    const effective = computeEffectiveSiteFeatures({ ...settings, rollouts: undefined })
    const disabled = required.find((key) => !effective[key])
    return disabled ? featureDisabledResponse(disabled) : null
  }
  const gated = await requireSiteFeatures(required)
  if (gated) return gated
  const audience = audienceFeatures(url.pathname, req.method, url.searchParams)
  if (!audience.length) return null
  const state = await resolveFeatureState(await getSiteFeatureSettings())
  const denied = audience.find((key) => !state.access[key])
  return denied ? featureAccessDeniedResponse(denied) : null
}

export async function requireSiteFeatures(features: readonly SiteFeatureKey[], userId?: string | null): Promise<Response | null> {
  if (features.length === 0) return null
  try {
    const settings = await getSiteFeatureSettings()
    const state = await resolveFeatureState(settings, userId)
    const denied = features.find((feature) => !state.access[feature])
    if (denied) return featureAccessDeniedResponse(denied)
    const disabled = features.find((feature) => !state.features[feature])
    if (!disabled) return null
    return featureDisabledResponse(disabled, isPausableSiteFeature(disabled) ? state.pauseNotices[disabled] : undefined)
  } catch (error) {
    console.error('feature gate settings error:', error)
    return jsonResponse({ error: '功能状态暂时无法获取。', code: 'feature_settings_unavailable' }, 503, {
      'Cache-Control': 'no-store',
    })
  }
}

export async function requireFeatureAccess(features: readonly SiteFeatureKey[], userId?: string | null): Promise<Response | null> {
  const state = await resolveFeatureState(await getSiteFeatureSettings(), userId)
  const denied = features.find((key) => !state.access[key])
  return denied ? featureAccessDeniedResponse(denied) : null
}

export async function requireGlobalSiteFeatures(features: readonly SiteFeatureKey[]): Promise<Response | null> {
  if (!features.length) return null
  const settings = await getSiteFeatureSettings()
  const disabled = features.find((key) => !computeEffectiveSiteFeatures({ ...settings, rollouts: undefined })[key])
  return disabled ? featureDisabledResponse(disabled) : null
}

export function requireMeteredBillingFeature(profileKind: string): Promise<Response | null> {
  return profileKind === 'metered_personal' || profileKind === 'metered_commercial'
    ? requireSiteFeatures(['metered_billing'])
    : Promise.resolve(null)
}

function requiredFeatures(pathname: string, method: string): SiteFeatureKey[] {
  if (pathname === '/api/auth/register') return ['registration']
  if (pathname === '/api/auth/login' || pathname === '/api/auth/me') return ['login']
  if (pathname === '/api/announcement') return ['announcements']
  if (pathname === '/api/changelog') return ['changelog']
  if (pathname === '/api/status') return ['service_status']
  if (pathname === '/api/depot-value') return ['depot_value']
  if (pathname === '/api/cultivation-plan') return ['tools', 'skland']
  if (pathname === '/api/usage-stats') return ['login']

  if (pathname === '/api/user/data/credential/clear') return ['profiles']
  if (pathname === '/api/user/announcements') return ['login', 'announcements']
  if (pathname === '/api/user/qqbot' || pathname.startsWith('/api/user/qqbot/')) return ['login', 'qqbot']
  if (pathname === '/api/user/notifications') return ['login', 'notifications']
  if (pathname === '/api/integrations/qqbot/events') return ['website_events']
  if (pathname.startsWith('/api/integrations/qqbot/')) return ['qqbot']
  if (pathname === '/api/user/profiles/preview') return ['free_preview']
  if (pathname === '/api/user/profiles/redeem') return ['cdk_redemption']
  if (pathname === '/api/user/cdk/redeem') return ['cdk_redemption']
  if (pathname === '/api/user/balance') return ['ai_credits']
  if (pathname === '/api/user/balance/redeem') return ['ai_credits', 'cdk_redemption']
  if (pathname === '/api/admin/balance') return ['ai_credits']
  if (pathname === '/api/admin/commercial') return ['metered_billing']
  if (pathname === '/api/user/profiles/depot-value') return ['profiles', 'depot_value']
  if (pathname === '/api/user/profiles/metered-personal' || pathname === '/api/user/commercial/profiles'
    || pathname === '/api/user/billing/quote') return ['profiles', 'schedule_generation', 'metered_billing']
  if (pathname === '/api/user/profiles' || pathname === '/api/user/status') return ['profiles']
  if (pathname === '/api/user/schedule-explanation') return method === 'POST' ? ['profiles', 'ai_schedule_explanation'] : ['profiles']
  if (pathname === '/api/user/workspace') return ['profiles']
  if (pathname === '/api/user/maa-export'
    || (pathname.startsWith('/api/user/results/') && pathname.endsWith('/maa-export'))) return ['inventory', 'maa_export']
  if (pathname === '/api/user/full-result-export'
    || (pathname.startsWith('/api/user/results/') && pathname.endsWith('/full-result-export'))) return ['full_result_export']
  if (pathname === '/api/user/results' || pathname.startsWith('/api/user/results/')) return ['profiles']
  if (pathname === '/api/user/inventory' || pathname === '/api/user/inventory/lifetime-profile' || pathname === '/api/user/result-archive') {
    return ['inventory']
  }
  if (pathname === '/api/user/onboarding-tasks' || pathname === '/api/user/onboarding-tasks/claim'
    || /^\/api\/user\/onboarding-tasks\/[^/]+\/claim$/.test(pathname)) {
    return ['inventory', 'onboarding_tasks']
  }
  if (pathname === '/api/user/invitations' || pathname === '/api/user/invitations/code' || pathname === '/api/user/priority-coupon-balance') {
    return ['invitations']
  }
  if (pathname.startsWith('/api/user/skland/free-preview/')) return ['free_preview', 'skland']
  if (pathname.startsWith('/api/user/skland/lifetime-voucher/')) return ['inventory', 'skland']
  if (pathname === '/api/skland/regions' || pathname.startsWith('/api/user/skland/')) return ['skland']

  if (pathname === '/api/optimization/jobs') return method === 'POST' ? ['schedule_generation'] : ['profiles']
  if (pathname.startsWith('/api/optimization/jobs/')) return ['profiles']
  return []
}

function audienceFeatures(pathname: string, method: string, params: URLSearchParams): SiteFeatureKey[] {
  if (pathname.startsWith('/api/admin/') || pathname.startsWith('/api/auth/') || pathname.startsWith('/api/integrations/')) return []
  if (pathname.startsWith('/api/user/data/')) return []
  const required = requiredFeatures(pathname, method)
  if (pathname === '/api/depot-value' || pathname === '/api/cultivation-plan' || pathname.startsWith('/api/optimization/jobs')) required.push('v2')
  if (pathname === '/api/user/feedback') required.push('support')
  if (pathname === '/api/user/inbox') required.push('notifications')
  if (pathname === '/api/user/schedule-explanation') required.push('ai_schedule_explanation', 'schedule_generation')
  if (pathname === '/api/user/workspace-assistant') {
    const task = params.get('task') as keyof typeof WORKSPACE_ASSISTANT_FEATURES
    if (task in WORKSPACE_ASSISTANT_FEATURES) required.push(WORKSPACE_ASSISTANT_FEATURES[task])
  }
  if (pathname === '/api/user/results' || pathname.startsWith('/api/user/results/') || pathname.startsWith('/api/optimization/jobs')) required.push('schedule_generation')
  if (pathname.startsWith('/api/user/') && pathname !== '/api/user/behavior-risk/engagement') required.push('v2', 'login')
  return required
}

export function featureAccessDeniedResponse(feature: SiteFeatureKey): Response {
  return jsonResponse({ error: '该功能当前未向此账号开放。', code: 'feature_access_denied', feature }, 403, { 'Cache-Control': 'no-store' })
}

export function featureDisabledResponse(feature: SiteFeatureKey, pauseNotice?: string): Response {
  return jsonResponse({ error: pauseNotice ?? '该功能当前未开放。', code: 'feature_disabled', feature }, 503, {
    'Cache-Control': 'no-store',
  })
}

function jsonResponse(body: unknown, status: number, headers: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })
}
