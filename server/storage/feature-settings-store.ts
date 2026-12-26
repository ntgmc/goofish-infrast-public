import { buildFeatureRollouts, normalizeAdminSiteFeatureSettings } from '../../src/lib/feature-test-plans'
import type { AdminSiteFeatureSettingsV1, FeaturePauseNotices, FeatureRollouts, FeatureTestPlan, SiteFeatureKey, SiteFeatures } from '../../shared/site-features'
import {
  DEFAULT_SITE_FEATURE_SETTINGS,
  SITE_FEATURE_KEYS,
  MODEL_FEATURES,
  normalizeSiteFeatureSettings,
} from '../../shared/site-features'
import { eq } from 'drizzle-orm'
import { aiSettingsSchema, DEFAULT_AI_SETTINGS } from '../../src/lib/ai-settings'
import { requireAiConfiguration } from './ai-enablement'
import { getDrizzle } from './drizzle'
import { featureSettings } from './drizzle-schema'
import { retryPostgresQuery, withTransaction } from './postgres'
import { recordAdminOperationAuditInTransaction, type AdminOperationAuditInput } from './admin-operation-audit-store'
import { ensureDatabaseSchema as ensureSchema } from './schema'
import { SettingsConflictError } from './settings-conflict'

const FEATURE_SETTINGS_KEY = 'global'

export { DEFAULT_SITE_FEATURE_SETTINGS, normalizeSiteFeatureSettings }

export function validateSiteFeatures(value: unknown): SiteFeatures {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('功能开关必须是对象。')
  }
  const source = value as Record<string, unknown>
  const unknownKeys = Object.keys(source).filter((key) => !SITE_FEATURE_KEYS.includes(key as never))
  if (unknownKeys.length > 0) throw new Error(`存在未知功能开关：${unknownKeys.join('、')}。`)
  const features = {} as SiteFeatures
  for (const key of SITE_FEATURE_KEYS) {
    if (typeof source[key] !== 'boolean') throw new Error(`功能开关 ${key} 必须是布尔值。`)
    features[key] = source[key]
  }
  return features
}

export async function getSiteFeatureSettings(): Promise<AdminSiteFeatureSettingsV1> {
  await ensureSchema()
  const rows = await retryPostgresQuery(() => getDrizzle()
    .select({ recordJson: featureSettings.recordJson, revision: featureSettings.revision })
    .from(featureSettings)
    .where(eq(featureSettings.key, FEATURE_SETTINGS_KEY)))
  const row = rows[0]
  return { ...normalizeAdminSiteFeatureSettings(row?.recordJson), revision: row?.revision ?? 0 }
}

export async function saveSiteFeatureSettings(features: SiteFeatures, expectedRevision: number, pauseNotices?: FeaturePauseNotices,
  rollouts?: FeatureRollouts, audit?: Pick<AdminOperationAuditInput, 'actorUsername' | 'reason' | 'requestId'>): Promise<AdminSiteFeatureSettingsV1> {
  return saveSettings({ features, pause_notices: pauseNotices, rollouts }, expectedRevision, audit)
}

export async function saveFeatureTestPlans(plans: FeatureTestPlan[], expectedRevision: number,
  audit: Pick<AdminOperationAuditInput, 'actorUsername' | 'reason' | 'requestId'>, enableFeatures?: SiteFeatureKey[]): Promise<AdminSiteFeatureSettingsV1> {
  return saveSettings({ test_plans: plans, rollouts: buildFeatureRollouts(plans) }, expectedRevision, audit, enableFeatures)
}

async function saveSettings(patch: Partial<Pick<AdminSiteFeatureSettingsV1, 'features' | 'pause_notices' | 'rollouts' | 'test_plans'>>, expectedRevision: number,
  audit?: Pick<AdminOperationAuditInput, 'actorUsername' | 'reason' | 'requestId'>, enableFeatures: SiteFeatureKey[] = []): Promise<AdminSiteFeatureSettingsV1> {
  await ensureSchema()
  return withTransaction(async (client) => {
    await client.query("select pg_advisory_xact_lock(hashtext('ai-settings'))")
    const previous = await client.query<{ record_json: unknown; revision: number }>('select record_json, revision from feature_settings where key = $1 for update', [FEATURE_SETTINGS_KEY])
    const row = previous.rows[0]
    if ((row?.revision ?? 0) !== expectedRevision) throw new SettingsConflictError()
    const before = normalizeAdminSiteFeatureSettings(row?.record_json)
    const saved = { ...normalizeSiteFeatureSettings({ features: { ...(patch.features ?? before.features), ...Object.fromEntries(enableFeatures.map((feature) => [feature, true])) }, pause_notices: patch.pause_notices ?? before.pause_notices,
      rollouts: patch.rollouts ?? before.rollouts, updated_at: new Date().toISOString() }),
      ...((patch.test_plans ?? before.test_plans) && { test_plans: patch.test_plans ?? before.test_plans }) }
    if (MODEL_FEATURES.some(key => saved.features[key] && !before.features[key])) {
      const ai = (await client.query('select settings, encrypted_api_key is not null as has_key from ai_settings where key=$1', [FEATURE_SETTINGS_KEY])).rows[0]
      requireAiConfiguration(aiSettingsSchema.parse(ai?.settings ?? DEFAULT_AI_SETTINGS), Boolean(ai?.has_key))
    }
    const revision = expectedRevision + 1
    await client.query(`insert into feature_settings (key, record_json, revision, updated_at) values ($1, $2::jsonb, $3, $4)
      on conflict (key) do update set record_json = excluded.record_json, revision = excluded.revision, updated_at = excluded.updated_at`,
    [FEATURE_SETTINGS_KEY, JSON.stringify(saved), revision, saved.updated_at])
    if (audit) await recordAdminOperationAuditInTransaction(client, { ...audit, action: patch.test_plans ? 'feature.test_plans.update' : 'feature.settings.update',
      targetType: 'feature_settings', targetId: FEATURE_SETTINGS_KEY, before, after: saved })
    return { ...saved, revision }
  })
}
