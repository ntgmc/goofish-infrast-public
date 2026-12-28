import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SITE_FEATURE_SETTINGS, computeEffectiveSiteFeatures, computeFeatureAccess, type FeatureRollouts } from '../../src/lib/site-features'
import { createApiServer } from '../http-server'
import { flushPerformanceDurations } from '../performance-observation'
import { getSiteFeatureSettings, saveFeatureTestPlans, saveSiteFeatureSettings } from './feature-settings-store'
import { closePool, query } from './postgres'
import { ensureDatabaseSchema } from './schema'
import { DEFAULT_AI_SETTINGS } from '../../src/lib/ai-settings'
import { AiSettingsValidationError, saveAdminAiSettings } from './ai-settings-store'
import { SettingsConflictError } from './settings-conflict'

let container: StartedPostgreSqlContainer | undefined
beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start()
  vi.stubEnv('DATABASE_URL', container.getConnectionUri())
  await ensureDatabaseSchema()
})
beforeEach(async () => {
  await query('delete from feature_settings')
})
afterAll(async () => {
  await closePool()
  await container?.stop()
  vi.unstubAllEnvs()
})

describe('Drizzle feature settings storage', () => {
  it('reads defaults before the first save and preserves the stored JSON and timestamp', async () => {
    expect(await getSiteFeatureSettings()).toEqual({ ...DEFAULT_SITE_FEATURE_SETTINGS, revision: 0 })
    const features = { ...DEFAULT_SITE_FEATURE_SETTINGS.features, faq: false }
    const saved = await saveSiteFeatureSettings(features, 0)
    expect(saved).toMatchObject({ version: 1, features, revision: 1 })
    expect(await getSiteFeatureSettings()).toEqual(saved)
    const stored = await query<{ record_json: unknown; updated_at: Date }>(
      "select record_json, updated_at from feature_settings where key = 'global'",
    )
    const { revision: _revision, ...document } = saved
    expect(stored.rows[0]?.record_json).toEqual(document)
    expect(stored.rows[0]?.updated_at.toISOString()).toBe(saved.updated_at)
  })

  it('preserves pause notices during ordinary writes and honors explicit removal', async () => {
    const features = { ...DEFAULT_SITE_FEATURE_SETTINGS.features, schedule_comparison: false, cultivation_projects: false }
    const pauseNotices = { schedule_comparison: '正在维护', cultivation_projects: '正在更新数据' }
    const paused = await saveSiteFeatureSettings(features, 0, pauseNotices)
    expect((await getSiteFeatureSettings()).pause_notices).toEqual(pauseNotices)
    const reopened = await saveSiteFeatureSettings({ ...features, schedule_comparison: true }, paused.revision)
    expect(reopened.pause_notices).toEqual({ cultivation_projects: pauseNotices.cultivation_projects })
    await saveSiteFeatureSettings(reopened.features, reopened.revision, {})
    expect((await getSiteFeatureSettings()).pause_notices).toBeUndefined()
  })

  it('retains the stored billing setting while keeping the effective feature retired', async () => {
    const saved = await saveSiteFeatureSettings({ ...DEFAULT_SITE_FEATURE_SETTINGS.features, metered_billing: true }, 0)
    const stored = await getSiteFeatureSettings()
    expect(stored).toEqual(saved)
    expect(stored.features.metered_billing).toBe(true)
    expect(computeEffectiveSiteFeatures(stored).metered_billing).toBe(false)
    expect(computeEffectiveSiteFeatures(stored).schedule_generation).toBe(true)
  })

  it('preserves audiences across pauses and records the change atomically with its reason', async () => {
    const rollouts: FeatureRollouts = { faq: { mode: 'selected', user_ids: ['alpha'] }, ai_schedule_explanation: { mode: 'selected', user_ids: [] } }
    const saved = await saveSiteFeatureSettings(DEFAULT_SITE_FEATURE_SETTINGS.features, 0, undefined, rollouts,
      { actorUsername: 'rollout-admin', reason: '测试指定账号开放', requestId: 'rollout-first' })
    const paused = await saveSiteFeatureSettings({ ...saved.features, faq: false }, saved.revision)
    expect(paused.rollouts).toEqual(rollouts)
    expect(computeFeatureAccess(paused, 'alpha').faq).toBe(true)
    expect(computeFeatureAccess(paused, 'beta').faq).toBe(false)
    const audit = await query<{ before_json: unknown; after_json: unknown; reason: string }>(
      "select before_json,after_json,reason from admin_operation_audit where request_id='rollout-first'",
    )
    expect(audit.rows[0]).toMatchObject({ after_json: { rollouts }, reason: '测试指定账号开放' })
    await expect(saveSiteFeatureSettings(saved.features, 0, undefined, {},
      { actorUsername: 'rollout-admin', reason: '不应写入', requestId: 'rollout-conflict' })).rejects.toBeInstanceOf(SettingsConflictError)
    expect((await query("select 1 from admin_operation_audit where request_id='rollout-conflict'")).rows).toHaveLength(0)
    expect((await getSiteFeatureSettings()).rollouts).toEqual(rollouts)
  })

  it('saves test plans atomically while preserving switches and detects cross-editor conflicts', async () => {
    const original = await saveSiteFeatureSettings({ ...DEFAULT_SITE_FEATURE_SETTINGS.features, schedule_comparison: false }, 0, { schedule_comparison: '维护中' })
    const plans = [{ id: 'first', name: '常见问题内测', status: 'active' as const, features: ['faq' as const], user_ids: ['alpha'] },
      { id: 'paused', name: '暂停计划', status: 'paused' as const, features: ['faq' as const, 'pricing' as const], user_ids: ['beta'] }]
    const audit = { actorUsername: 'plan-admin', reason: '新增测试计划', requestId: 'plans-first' }
    const saved = await saveFeatureTestPlans(plans, original.revision, audit)
    expect(await getSiteFeatureSettings()).toEqual(saved)
    expect(saved).toMatchObject({ features: original.features, pause_notices: original.pause_notices, test_plans: plans,
      rollouts: { faq: { mode: 'selected', user_ids: ['alpha'] }, pricing: { mode: 'selected', user_ids: [] } } })
    expect((await query("select action,after_json from admin_operation_audit where request_id='plans-first'")).rows[0]).toMatchObject({ action: 'feature.test_plans.update', after_json: { test_plans: plans } })
    await expect(saveSiteFeatureSettings(original.features, original.revision)).rejects.toBeInstanceOf(SettingsConflictError)
    const switches = await saveSiteFeatureSettings({ ...saved.features, support: false }, saved.revision)
    expect(switches.test_plans).toEqual(plans)
    expect(switches.rollouts).toEqual(saved.rollouts)
    await expect(saveFeatureTestPlans([], saved.revision, audit)).rejects.toBeInstanceOf(SettingsConflictError)
    const cleared = await saveFeatureTestPlans([], switches.revision, { ...audit, requestId: 'plans-clear' })
    expect(cleared).toMatchObject({ test_plans: [], features: switches.features })
    expect(computeFeatureAccess(cleared, 'outsider').faq).toBe(true)
  })

  it('opens selected assistants with their audiences and audit in one revision while preserving other switches', async () => {
    const original = await saveSiteFeatureSettings({ ...DEFAULT_SITE_FEATURE_SETTINGS.features, ai_cultivation_advisor: false, ai_change_summary: false }, 0,
      { ai_cultivation_advisor: '等待测试', ai_change_summary: '维护中' })
    const plans = [{ id: 'assistant', name: '助手内测', status: 'active' as const, features: ['ai_credits' as const, 'ai_cultivation_advisor' as const], user_ids: ['alpha'] }]
    const audit = { actorUsername: 'plan-admin', reason: '开启助手内测', requestId: 'plans-enable' }
    await expect(saveFeatureTestPlans(plans, original.revision, audit, ['ai_credits', 'ai_cultivation_advisor'])).rejects.toBeInstanceOf(AiSettingsValidationError)
    await expect(saveSiteFeatureSettings({ ...original.features, ai_cultivation_advisor: true }, original.revision)).rejects.toBeInstanceOf(AiSettingsValidationError)
    expect(await getSiteFeatureSettings()).toEqual(original)
    expect((await query('select 1 from admin_operation_audit where request_id=$1', [audit.requestId])).rowCount).toBe(0)
    const settings = { ...DEFAULT_AI_SETTINGS, provider: '测试', model: 'test', baseURL: 'https://example.test/v1', inputPrice: 1, outputPrice: 2 }
    await query(`insert into ai_settings(key, settings, encrypted_api_key, revision, updated_at) values('global',$1,'fixture',1,now())`, [settings])
    const saved = await saveFeatureTestPlans(plans, original.revision, audit, ['ai_credits', 'ai_cultivation_advisor'])
    expect(saved).toMatchObject({ revision: original.revision + 1, features: { ...original.features, ai_credits: true, ai_cultivation_advisor: true },
      pause_notices: { ai_change_summary: '维护中' }, test_plans: plans })
    expect(saved.pause_notices).not.toHaveProperty('ai_cultivation_advisor')
    expect(await getSiteFeatureSettings()).toEqual(saved)
    expect(computeEffectiveSiteFeatures(saved, 'alpha')).toMatchObject({ ai_credits: true, ai_cultivation_advisor: true })
    for (const id of ['outsider', null]) expect(computeEffectiveSiteFeatures(saved, id)).toMatchObject({ ai_credits: false, ai_cultivation_advisor: false })
    const events = await query("select action, before_json, after_json from admin_operation_audit where request_id='plans-enable'")
    expect(events.rows).toEqual([expect.objectContaining({ action: 'feature.test_plans.update', before_json: expect.objectContaining({ features: original.features }),
      after_json: expect.objectContaining({ features: saved.features, rollouts: saved.rollouts }) })])
    await expect(saveFeatureTestPlans(plans, original.revision, { ...audit, requestId: 'plans-enable-stale' }, ['ai_change_summary'])).rejects.toBeInstanceOf(SettingsConflictError)
    expect(await getSiteFeatureSettings()).toEqual(saved)
    expect((await query("select 1 from admin_operation_audit where request_id='plans-enable-stale'")).rows).toHaveLength(0)
    const paused = await saveSiteFeatureSettings({ ...saved.features, ai_cultivation_advisor: false }, saved.revision, { ai_cultivation_advisor: '维护中' })
    expect(computeEffectiveSiteFeatures(paused, 'alpha').ai_cultivation_advisor).toBe(false)
    expect(computeFeatureAccess(paused, 'alpha').ai_cultivation_advisor).toBe(true)
    const race = await Promise.allSettled([
      saveFeatureTestPlans(plans, paused.revision, { ...audit, requestId: 'race' }, ['ai_cultivation_advisor']),
      saveAdminAiSettings({ enabled: false, clear_api_key: true, expected_feature_revision: paused.revision, expected_revision: 1,
        settings, reason: '并发清除' }, 'admin', 'clear'),
    ])
    expect(race.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect((await getSiteFeatureSettings()).features.ai_cultivation_advisor).toBe(Boolean((await query('select encrypted_api_key from ai_settings')).rows[0].encrypted_api_key))
  })

  it('rejects an update to a missing revision without inserting a row', async () => {
    await expect(saveSiteFeatureSettings(DEFAULT_SITE_FEATURE_SETTINGS.features, 1)).rejects.toBeInstanceOf(
      SettingsConflictError,
    )
    expect((await getSiteFeatureSettings()).revision).toBe(0)
  })

  it('allows only one concurrent first save', async () => {
    const results = await Promise.allSettled([
      saveSiteFeatureSettings({ ...DEFAULT_SITE_FEATURE_SETTINGS.features, faq: false }, 0),
      saveSiteFeatureSettings({ ...DEFAULT_SITE_FEATURE_SETTINGS.features, announcements: false }, 0),
    ])
    const success = results.filter((result) => result.status === 'fulfilled')
    const failure = results.filter((result) => result.status === 'rejected')
    expect(success).toHaveLength(1)
    expect(failure).toHaveLength(1)
    expect(failure[0]?.reason).toBeInstanceOf(SettingsConflictError)
    expect(await getSiteFeatureSettings()).toEqual(success[0]?.value)
  })

  it('allows one writer per revision and rejects stale writes without changing settings', async () => {
    const original = await saveSiteFeatureSettings(DEFAULT_SITE_FEATURE_SETTINGS.features, 0)
    const results = await Promise.allSettled([
      saveSiteFeatureSettings({ ...original.features, faq: false }, original.revision),
      saveSiteFeatureSettings({ ...original.features, announcements: false }, original.revision),
    ])
    const success = results.filter((result) => result.status === 'fulfilled')
    const failure = results.filter((result) => result.status === 'rejected')
    expect(success).toHaveLength(1)
    expect(failure).toHaveLength(1)
    expect(failure[0]?.reason).toBeInstanceOf(SettingsConflictError)
    expect(success[0]?.value.revision).toBe(2)
    await expect(saveSiteFeatureSettings(original.features, original.revision)).rejects.toBeInstanceOf(
      SettingsConflictError,
    )
    expect(await getSiteFeatureSettings()).toEqual(success[0]?.value)
  })

  it('serves persisted settings through Fastify and the real HTTP boundary', async () => {
    const saved = await saveSiteFeatureSettings({ ...DEFAULT_SITE_FEATURE_SETTINGS.features, faq: false }, 0)
    const server = createApiServer()
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Expected an HTTP listener')
      const response = await fetch(`http://127.0.0.1:${address.port}/api/site/features`)
      expect(response.status).toBe(200)
      expect(response.headers.get('X-Request-ID')).toBeTruthy()
      expect(response.headers.get('Cache-Control')).toBe('private, no-store')
      await expect(response.json()).resolves.toEqual({
        version: saved.version,
        features: computeEffectiveSiteFeatures(saved),
        access: computeFeatureAccess(saved), gray_features: [], user_id: null, login_available: true,
        updated_at: saved.updated_at,
      })
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
    }
  })

  it('keeps Drizzle queries in the existing PostgreSQL performance observations', async () => {
    const events: Array<Record<string, unknown>> = []
    const consoleInfo = vi.spyOn(console, 'info').mockImplementation((line: string) => {
      events.push(JSON.parse(line))
    })
    try {
      await getSiteFeatureSettings()
      flushPerformanceDurations()
      events.length = 0
      await saveSiteFeatureSettings(DEFAULT_SITE_FEATURE_SETTINGS.features, 0)
      await getSiteFeatureSettings()
      flushPerformanceDurations()
      for (const operation of ['INSERT', 'SELECT']) {
        expect(events).toContainEqual(
          expect.objectContaining({
            event: 'performance.duration',
            metric: 'postgres.query',
            labels: { operation, outcome: 'success' },
            count: expect.any(Number),
          }),
        )
      }
    } finally {
      consoleInfo.mockRestore()
    }
  })
})
