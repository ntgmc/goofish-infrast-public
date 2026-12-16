import { describe, expect, it } from 'vitest'
import { buildFeatureRollouts, featureTestPlansSchema, getFeatureTestPlans } from './feature-test-plans'
import { computeEffectiveSiteFeatures, computeFeatureAccess, DEFAULT_SITE_FEATURE_SETTINGS, normalizeSiteFeatureSettings, type FeatureTestPlan } from './site-features'

const plan = (patch: Partial<FeatureTestPlan> = {}): FeatureTestPlan => ({ id: 'one', name: '新功能内测', status: 'active', features: ['faq', 'ai_credits'], user_ids: ['alpha'], ...patch })

describe('feature test plans', () => {
  it('unions overlapping active plans, keeps paused features restricted and releases only the last restriction', () => {
    const plans = [plan(), plan({ id: 'two', features: ['faq'], user_ids: ['beta', 'alpha'] }), plan({ id: 'three', status: 'paused', features: ['pricing'], user_ids: ['alpha'] })]
    expect(buildFeatureRollouts(plans)).toEqual({ faq: { mode: 'selected', user_ids: ['alpha', 'beta'] }, ai_credits: { mode: 'selected', user_ids: ['alpha'] }, pricing: { mode: 'selected', user_ids: [] } })
    plans[0].status = 'released'
    expect(buildFeatureRollouts(plans).faq).toEqual({ mode: 'selected', user_ids: ['beta', 'alpha'] })
    plans[1].status = 'released'
    const settings = { ...DEFAULT_SITE_FEATURE_SETTINGS, rollouts: buildFeatureRollouts(plans) }
    expect(computeFeatureAccess(settings, 'outsider')).toMatchObject({ faq: true, ai_credits: true, pricing: false })
    expect(buildFeatureRollouts([])).toEqual({})
  })

  it('keeps V3 opt-in and applies each version’s test audience independently', () => {
    const legacy = normalizeSiteFeatureSettings({ features: { v2: true } })
    expect(legacy.features).toMatchObject({ v3_alpha: false, v3_beta: false })
    const plans = featureTestPlansSchema.parse([
      plan({ features: ['v3_alpha'] }),
      plan({ id: 'two', features: ['v3_beta'], user_ids: ['beta'] }),
    ])
    const settings = { ...legacy, features: { ...legacy.features, v3_alpha: true, v3_beta: true }, rollouts: buildFeatureRollouts(plans) }
    expect(computeEffectiveSiteFeatures(settings)).toMatchObject({ v2: true, v3_alpha: false, v3_beta: false })
    expect(computeEffectiveSiteFeatures(settings, 'alpha')).toMatchObject({ v3_alpha: true, v3_beta: false })
    expect(computeEffectiveSiteFeatures(settings, 'beta')).toMatchObject({ v3_alpha: false, v3_beta: true })
    settings.features.v3_beta = false
    expect(computeEffectiveSiteFeatures(settings, 'beta')).toMatchObject({ v2: true, v3_beta: false })
  })

  it('keeps old account audiences, including empty and all-account lists, through conversion', () => {
    const settings = { rollouts: { faq: { mode: 'selected' as const, user_ids: ['alpha'] }, pricing: { mode: 'selected' as const, user_ids: [] }, ai_credits: { mode: 'all' as const, user_ids: ['beta'] } } }
    const plans = getFeatureTestPlans(settings)
    expect(featureTestPlansSchema.safeParse(plans).success).toBe(true)
    expect(buildFeatureRollouts(plans)).toEqual(settings.rollouts)
    expect(getFeatureTestPlans({ ...settings, test_plans: [] })).toEqual([])
  })

  it('validates names, IDs, feature eligibility, duplicates and the combined account limit', () => {
    for (const plans of [[plan({ name: ' ' })], [plan(), plan()], [plan({ features: ['registration'] })], [plan({ features: [] })], [plan({ user_ids: ['alpha', 'alpha'] })]]) {
      expect(featureTestPlansSchema.safeParse(plans).success).toBe(false)
    }
    const users = Array.from({ length: 500 }, (_, index) => `user-${index}`)
    expect(featureTestPlansSchema.safeParse([plan({ user_ids: users }), plan({ id: 'two', user_ids: ['extra'] })]).success).toBe(false)
    expect(featureTestPlansSchema.safeParse([plan({ user_ids: users }), plan({ id: 'two', status: 'paused', user_ids: ['extra'] })]).success).toBe(true)
  })
})
