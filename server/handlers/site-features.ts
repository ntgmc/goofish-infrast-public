import { computeEffectiveSiteFeatures, SITE_FEATURE_KEYS } from '../../src/lib/site-features'
import { resolveFeatureState, resolveFeatureUserId, withFeatureRequest } from '../feature-access'
import { getSiteFeatureSettings } from '../storage/feature-settings-store'
import { jsonResponse } from './user-auth'

export default async function siteFeaturesHandler(req: Request): Promise<Response> {
  if (req.method !== 'GET') return jsonResponse({ error: 'Method not allowed' }, 405)
  try {
    const settings = await getSiteFeatureSettings()
    const { state, userId } = await withFeatureRequest(req, async () => ({ state: await resolveFeatureState(settings),
      userId: await resolveFeatureUserId() }))
    return jsonResponse({
      version: settings.version,
      features: state.features,
      access: state.access,
      user_id: userId,
      gray_features: SITE_FEATURE_KEYS.filter((key) => settings.rollouts?.[key]?.mode === 'selected' && state.access[key]),
      login_available: computeEffectiveSiteFeatures({ ...settings, rollouts: undefined }).login,
      ...(Object.keys(state.pauseNotices).length > 0 && { pause_notices: state.pauseNotices }),
      updated_at: settings.updated_at,
    }, 200, { 'Cache-Control': 'private, no-store', Vary: 'Cookie' })
  } catch (error) {
    console.error('site feature settings error:', error)
    return jsonResponse({ error: '功能状态暂时无法获取。', code: 'feature_settings_unavailable' }, 503, {
      'Cache-Control': 'no-store',
    })
  }
}
