import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { DEFAULT_AI_SETTINGS, type AiSettingsUpdate } from '../../src/lib/ai-settings'
import { closePool, query } from './postgres'
import { migrateDatabaseSchema } from './schema'
import { AiSettingsValidationError, getAdminAiSettings, getScheduleExplanationConfig, saveAdminAiSettings, getAdminAiPrompts, saveAdminAiPrompt } from './ai-settings-store'
import { DEFAULT_AI_PROMPTS } from '../ai-prompts'
import { getSiteFeatureSettings, saveFeatureTestPlans, saveSiteFeatureSettings } from './feature-settings-store'
import { SettingsConflictError } from './settings-conflict'
let container: StartedPostgreSqlContainer
beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start()
  vi.stubEnv('DATABASE_URL', container.getConnectionUri())
  vi.stubEnv('MAA_ADMIN_SECRET', 'ai-settings-test-encryption-secret-at-least-32')
  await migrateDatabaseSchema()
})
afterAll(async () => { await closePool(); if (container) await container.stop(); vi.unstubAllEnvs() })
const settings = { ...DEFAULT_AI_SETTINGS, provider: '测试服务商', baseURL: 'https://example.test/v1', model: 'chat', inputPrice: 1, outputPrice: 2 }
async function update(patch: Partial<AiSettingsUpdate> = {}) {
  const current = await getAdminAiSettings()
  await saveAdminAiSettings({ settings, enabled: true, clear_api_key: false, expected_revision: current.revision,
    expected_feature_revision: current.feature_revision, reason: '测试修改', ...patch }, 'test-admin', 'test-request')
}
it('defaults closed and validates enablement without committing partial settings', async () => {
  expect(await getAdminAiSettings()).toMatchObject({ enabled: false, has_api_key: false, revision: 0 })
  await expect(update()).rejects.toBeInstanceOf(AiSettingsValidationError)
  expect((await getAdminAiSettings()).revision).toBe(0)
  expect((await getScheduleExplanationConfig()).enabled).toBe(false)
})
it('encrypts the API key, projects only presence, audits changes and makes saved configuration live', async () => {
  await update({ api_key: 'private-api-token' })
  const admin = await getAdminAiSettings()
  expect(admin).toMatchObject({ has_api_key: true, enabled: true, effective_enabled: true, revision: 1, feature_revision: 1 })
  expect(JSON.stringify(admin)).not.toContain('private-api-token')
  const raw = await query('select * from ai_settings')
  expect(JSON.stringify(raw.rows)).not.toContain('private-api-token')
  expect(raw.rows[0].encrypted_api_key).toBeTruthy()
  expect(await getScheduleExplanationConfig()).toMatchObject({ apiKey: 'private-api-token', enabled: true, reservation: 9600 })
  const audit = await query('select before_json, after_json from admin_operation_audit where action = $1', ['ai.settings.update'])
  expect(audit.rows).toHaveLength(1)
  expect(JSON.stringify(audit.rows)).not.toContain('private-api-token')
  expect(audit.rows[0].after_json).toMatchObject({ api_key_action: 'replaced', has_api_key: true })
})
it('serializes edits and rolls back credential and feature changes on conflicts', async () => {
  const current = await getAdminAiSettings()
  const patch = { settings, enabled: true, clear_api_key: false, expected_revision: current.revision,
    expected_feature_revision: current.feature_revision, reason: '并发测试' }
  const results = await Promise.allSettled(['first-token', 'second-token'].map((api_key) => saveAdminAiSettings({ ...patch, api_key }, 'test-admin', 'parallel')))
  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
  const rejected = results.find((result) => result.status === 'rejected') as PromiseRejectedResult
  expect(rejected.reason).toBeInstanceOf(SettingsConflictError)
  const next = await getAdminAiSettings()
  await expect(saveAdminAiSettings({ ...patch, expected_revision: next.revision, api_key: 'must-not-save' }, 'test-admin', 'stale-feature')).rejects.toBeInstanceOf(SettingsConflictError)
  expect((await getScheduleExplanationConfig()).apiKey).not.toBe('must-not-save')
  expect((await getAdminAiSettings()).revision).toBe(next.revision)
})
it('publishes one prompt atomically while preserving credentials and model settings and rejects stale publications', async () => {
  const previous = await getAdminAiSettings()
  const key = (await query('select encrypted_api_key from ai_settings')).rows[0].encrypted_api_key
  await saveAdminAiPrompt({ task: 'cultivation', prompt: '只选择最合适的一项', expected_revision: previous.revision, reason: '调整候选排序' }, 'test-admin', 'prompt-publish')
  expect(await getAdminAiPrompts()).toMatchObject({ prompts: { cultivation: '只选择最合适的一项', comparison: DEFAULT_AI_PROMPTS.comparison }, revision: previous.revision + 1 })
  expect((await query('select encrypted_api_key from ai_settings')).rows[0].encrypted_api_key).toBe(key)
  expect((await getAdminAiSettings()).settings.model).toBe(previous.settings.model)
  expect((await getScheduleExplanationConfig('ai_cultivation_advisor')).prompts.cultivation).toBe('只选择最合适的一项')
  await expect(saveAdminAiPrompt({ task: 'cultivation', prompt: '不能覆盖', expected_revision: previous.revision, reason: '旧版本修改' }, 'test-admin', 'stale-prompt')).rejects.toBeInstanceOf(SettingsConflictError)
  const audit = await query('select before_json, after_json from admin_operation_audit where action = $1 and request_id = $2', ['ai.prompt.publish', 'prompt-publish'])
  expect(audit.rows).toHaveLength(1)
  expect(audit.rows[0].after_json).toMatchObject({ prompt: '只选择最合适的一项', revision: previous.revision + 1 })
  await saveAdminAiPrompt({ task: 'cultivation', prompt: DEFAULT_AI_PROMPTS.cultivation, expected_revision: previous.revision + 1, reason: '恢复默认' }, 'test-admin', 'prompt-default')
  expect((await getAdminAiSettings()).settings.prompts.cultivation).toBeNull()
})

it('preserves test plans and their audiences when updating AI service configuration', async () => {
  const before = await getSiteFeatureSettings()
  const plans = [{ id: 'ai-related', name: '联合测试', status: 'paused' as const, features: ['faq' as const], user_ids: ['alpha'] }]
  const saved = await saveFeatureTestPlans(plans, before.revision, { actorUsername: 'test-admin', reason: '测试计划保留', requestId: 'ai-plans' })
  await update({ enabled: false })
  const after = await getSiteFeatureSettings()
  expect(after.test_plans).toEqual(plans)
  expect(after.rollouts).toEqual(saved.rollouts)
})

it('preserves an omitted key, accepts rotation, follows feature switches and clears only explicitly', async () => {
  await update({ api_key: 'rotated-token', settings: { ...settings, protocol: 'openai_responses', dailyAttemptLimit: 25 } })
  await update({ settings: { ...settings, protocol: 'anthropic_messages', concurrencyLimit: 5 } })
  expect(await getScheduleExplanationConfig()).toMatchObject({ apiKey: 'rotated-token', protocol: 'anthropic_messages', concurrencyLimit: 5 })
  vi.stubEnv('MAA_ADMIN_SECRET_PREVIOUS', process.env.MAA_ADMIN_SECRET!)
  vi.stubEnv('MAA_ADMIN_SECRET', 'replacement-admin-secret-at-least-32-characters')
  expect((await getScheduleExplanationConfig()).apiKey).toBe('rotated-token')
  const current = await getAdminAiSettings()
  const { DEFAULT_SITE_FEATURES } = await import('../../src/lib/site-features')
  const assistantOnly = { ...DEFAULT_SITE_FEATURES, ai_cultivation_advisor: true, schedule_explanation_avatar: false }
  await saveSiteFeatureSettings(assistantOnly, current.feature_revision)
  expect(await getAdminAiSettings()).toMatchObject({ enabled: false })
  expect(await getScheduleExplanationConfig()).toMatchObject({ enabled: false, apiKey: '' })
  expect(await getScheduleExplanationConfig('ai_cultivation_advisor')).toMatchObject({ enabled: true, apiKey: 'rotated-token' })
  expect(await getScheduleExplanationConfig('ai_goal_comparison')).toMatchObject({ enabled: false, apiKey: '' })
  await update({ enabled: false })
  expect((await getScheduleExplanationConfig('ai_cultivation_advisor')).enabled).toBe(true)
  await expect(update({ clear_api_key: true, enabled: false })).rejects.toBeInstanceOf(AiSettingsValidationError)
  await saveSiteFeatureSettings(DEFAULT_SITE_FEATURES, (await getAdminAiSettings()).feature_revision)
  await update({ clear_api_key: true, enabled: false })
  expect(await getAdminAiSettings()).toMatchObject({ enabled: false, has_api_key: false })
  expect((await query('select encrypted_api_key from ai_settings')).rows[0].encrypted_api_key).toBeNull()
})
