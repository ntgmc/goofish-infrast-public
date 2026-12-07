import { z } from 'zod'
import { featuresCopy } from '../copy/zh-CN/features'
import { FEATURE_ROLLOUT_ACCOUNT_LIMIT, ROLLOUT_FEATURE_KEYS, normalizeSiteFeatureSettings, type AdminSiteFeatureSettingsV1, type FeatureRollouts, type FeatureTestPlan, type SiteFeatureKey } from './site-features'

const identifier = z.string().trim().min(1).max(128)
export const featureTestPlansSchema = z.array(z.object({
  id: identifier,
  name: z.string().trim().min(1, featuresCopy.test_plans.name_required).max(80),
  status: z.enum(['active', 'paused', 'released']),
  user_ids: z.array(identifier).max(FEATURE_ROLLOUT_ACCOUNT_LIMIT).refine((ids) => new Set(ids).size === ids.length, featuresCopy.test_plans.duplicate_users),
  features: z.array(z.enum(ROLLOUT_FEATURE_KEYS as [SiteFeatureKey, ...SiteFeatureKey[]])).min(1, featuresCopy.test_plans.features_required)
    .max(ROLLOUT_FEATURE_KEYS.length).refine((keys) => new Set(keys).size === keys.length, featuresCopy.test_plans.duplicate_features),
}).strict()).max(100).superRefine((plans, ctx) => {
  if (new Set(plans.map((plan) => plan.id)).size !== plans.length) ctx.addIssue({ code: 'custom', message: featuresCopy.test_plans.duplicate_ids })
  const rollouts = buildFeatureRollouts(plans)
  for (const feature of ROLLOUT_FEATURE_KEYS) {
    const rollout = rollouts[feature]
    if (rollout?.mode === 'selected' && rollout.user_ids.length > FEATURE_ROLLOUT_ACCOUNT_LIMIT) ctx.addIssue({ code: 'custom', message: featuresCopy.test_plans.combined_limit(featuresCopy.feature_labels[feature], FEATURE_ROLLOUT_ACCOUNT_LIMIT) })
  }
})

export function normalizeAdminSiteFeatureSettings(value: unknown): Omit<AdminSiteFeatureSettingsV1, 'revision'> {
  const plans = value && typeof value === 'object' && 'test_plans' in value ? featureTestPlansSchema.parse(value.test_plans) : undefined
  return { ...normalizeSiteFeatureSettings(value), ...(plans && { test_plans: plans }) }
}

export function getFeatureTestPlans(settings: { test_plans?: FeatureTestPlan[]; rollouts?: FeatureRollouts }): FeatureTestPlan[] {
  if (settings.test_plans) return settings.test_plans
  return ROLLOUT_FEATURE_KEYS.flatMap((feature) => {
    const rollout = settings.rollouts?.[feature]
    return rollout ? [{ id: `legacy-${feature}`, name: featuresCopy.test_plans.legacy_name(featuresCopy.feature_labels[feature]), status: rollout.mode === 'selected' ? 'active' as const : 'released' as const,
      features: [feature], user_ids: rollout.user_ids }] : []
  })
}

export function buildFeatureRollouts(plans: FeatureTestPlan[]): FeatureRollouts {
  const rollouts: FeatureRollouts = {}
  for (const feature of ROLLOUT_FEATURE_KEYS) {
    const related = plans.filter((plan) => plan.features.includes(feature))
    if (!related.length) continue
    const restricted = related.filter((plan) => plan.status !== 'released')
    rollouts[feature] = { mode: restricted.length ? 'selected' : 'all', user_ids: [...new Set(
      (restricted.length ? restricted.filter((plan) => plan.status === 'active') : related).flatMap((plan) => plan.user_ids),
    )] }
  }
  return rollouts
}
