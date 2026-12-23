import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CONFIG_PRESETS, normalizeConfig } from '../../../src/lib/config'
import { getFacilityIds } from '../../../src/lib/facility-layout'
import { createManualPlans } from '../../../src/lib/manual-schedule'
import { createBlankManualSchedule } from '../../../src/lib/manual-schedule-tool'
import type { LicenseOperator, OptimizeResult } from '../../../src/lib/types'
import { DEFAULT_SITE_FEATURE_SETTINGS } from '../../../src/lib/site-features'
import { requestSchemas } from '../../security/request-policy'

const mocks = vi.hoisted(() => ({
  profile: vi.fn(), baseline: vi.fn(), session: vi.fn(), authorization: vi.fn(),
  features: vi.fn(),
}))
vi.mock('../../handlers/user-auth', () => ({ requireUserSession: mocks.session }))
vi.mock('../../storage/user-store', async (original) => ({
  ...await original<typeof import('../../storage/user-store')>(), getProfileForUser: mocks.profile,
}))
vi.mock('../../storage/optimization-result-store', () => ({ getProfileOptimizationResult: mocks.baseline }))
vi.mock('../../handlers/profile-authorization', () => ({
  resolveProfileAuthorization: mocks.authorization,
}))
vi.mock('../../feature-gate', async (original) => ({
  ...await original<typeof import('../../feature-gate')>(), requireMeteredBillingFeature: vi.fn(async () => null),
}))
vi.mock('../../storage/feature-settings-store', () => ({ getSiteFeatureSettings: mocks.features }))
vi.mock('./job-estimates', () => ({
  resolveOptimizeDurationEstimate: vi.fn(async (bucket) => ({
    estimated_duration_ms: 1000, estimate_bucket: bucket, estimate_source: 'fallback_p95', estimate_sample_count: 0,
  })),
  getOptimizeEstimateBucket: vi.fn(), getEstimateScheduleMode: vi.fn(),
  isEstimateFiammettaEnabled: vi.fn(), buildScenarioComparisonEstimate: vi.fn(),
}))
vi.mock('./entitlements', async (original) => ({
  ...await original<typeof import('./entitlements')>(), recordScheduleGenerate: vi.fn(async () => undefined),
}))
import { prepareOptimizeJob } from './prepare-job'
import { withFeatureAccount } from '../../feature-access'

const operators: LicenseOperator[] = ['芬', '克洛丝'].map((name) => ({
  id: name, name, own: true, elite: 1, rarity: 3,
}))
const source: OptimizeResult = {
  author: 'test', title: 'Baseline', description: '', buildingType: 243, planTimes: '8×3',
  raw_results: [], plans: [{ name: 'Shift', rooms: {
    manufacture: [{ level: 3, product: 'Battle Record', operators: ['芬'], efficiency: 999 }],
  } }],
}
const config = { ...CONFIG_PRESETS['243'], facility_layout: getFacilityIds(CONFIG_PRESETS['243']) }
function request(overrides: Record<string, unknown> = {}): Request {
  return new Request('http://local/api/optimization/jobs', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      kind: 'schedule', identity: { type: 'profile', profileId: 'profile-1' },
      config, operators, includeUpgradeSuggestions: false,
      manualSchedule: { baselineHistoryId: 'history-1', plans: createManualPlans(source) },
      ...overrides,
    }),
  })
}
beforeEach(() => {
  vi.clearAllMocks()
  mocks.features.mockResolvedValue(DEFAULT_SITE_FEATURE_SETTINGS)
  mocks.session.mockResolvedValue({ user: { id: 'user-1' }, tokenHash: 'session' })
  mocks.authorization.mockImplementation(async (profile) => ({ ok: true, permission: 'advanced', cdkRecord: null, subject: { ...profile, permission: 'advanced' } }))
  mocks.profile.mockResolvedValue({ id: 'profile-1', kind: 'cdk', permission: 'advanced' })
  mocks.baseline.mockResolvedValue({ id: 'history-1', result: source, config, archived_at: null })
})
describe('schedule calculation and training permissions', () => {
  it.each([
    ['free_preview', 'growth', false, false], ['free_preview', 'advanced', true, true],
    ['cdk', 'recommended', false, false], ['cdk', 'growth', false, true], ['cdk', 'advanced', false, true],
    ['cdk', 'metered_advanced', false, true], ['cdk', 'ultimate', false, true], ['cdk', 'admin', false, true],
  ] as const)('%s %s trial=%s keeps quick independent of training', async (kind, permission, trial, allowed) => {
    const profile = { id: 'profile-1', kind, permission, skland_binding: { uid: '123' },
      temporary_permission: trial ? { source: 'limited_profile_voucher', activity_id: 'free-preview-limited-cdk-2026',
        starts_at: '2020-01-01', ends_at: '2099-01-01', permission } : null }
    mocks.profile.mockResolvedValue(profile)
    mocks.authorization.mockResolvedValue({ ok: true, permission, cdkRecord: null, subject: profile })
    if (!allowed) {
      const coupon = await prepareOptimizeJob(request({ manualSchedule: undefined, includeUpgradeSuggestions: true,
        use_items: ['training_diagnosis_coupon'], config: { ...config, calculation_mode: 'quick' } }))
      expect(coupon).toMatchObject({ ok: true, prepared: { payload: { effectiveConfig: { calculation_mode: 'quick' },
        request: { include_upgrade_suggestions: true, upgrade_suggestions_allowed: true } } } })
    }
    for (const requested of [false, true]) {
      const result = await prepareOptimizeJob(request({ manualSchedule: undefined, includeUpgradeSuggestions: requested,
        config: { ...config, calculation_mode: 'quick' } }))
      expect(result).toMatchObject({ ok: true, prepared: { payload: {
        effectiveConfig: { calculation_mode: 'quick' }, configPermission: kind === 'free_preview' && !trial ? kind : permission,
        request: { include_upgrade_suggestions: requested, upgrade_suggestions_allowed: allowed },
      } } })
    }
  })
})

describe('manual schedule admission', () => {
  it('admits main scheduling and incremental recompute without a balance quote', async () => {
    for (const billing_operation of ['main_schedule', 'incremental_recompute']) {
      const result = await prepareOptimizeJob(request({ manualSchedule: undefined, billing_operation, baseline_history_id: 'history-1' }))
      expect(result.ok).toBe(true)
      if (!result.ok) throw new Error('Expected scheduling admission')
      expect(result.prepared.billing).toBeUndefined()
    }
  })

  it('enforces the daily-shift audience on direct submissions before admitting work', async () => {
    mocks.features.mockResolvedValue({ ...DEFAULT_SITE_FEATURE_SETTINGS,
      features: { ...DEFAULT_SITE_FEATURE_SETTINGS.features, one_shift_per_day: true }, rollouts: { one_shift_per_day: { mode: 'selected', user_ids: ['user-1'] } } })
    const denied = await withFeatureAccount('other', () => prepareOptimizeJob(request({ manualSchedule: undefined, config: { ...config, shift_hours: [24, 24, 24] } })))
    expect(denied.ok).toBe(false)
    if (denied.ok) throw new Error('Expected audience rejection')
    expect(denied.response.status).toBe(403)
    expect(mocks.profile).not.toHaveBeenCalled()
    const allowed = await withFeatureAccount('user-1', () => prepareOptimizeJob(request({ manualSchedule: undefined, config: { ...config, shift_hours: [24, 24, 24] } })))
    expect(allowed.ok).toBe(true)
  })

  it('rejects obsolete point confirmations before creating a billable schedule', async () => {
    const result = await prepareOptimizeJob(request({ manualSchedule: undefined, billing_quote_id: 'old-quote', pricing_version: 'old', accepted_max_points: '700.00' }))
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('Expected obsolete quote rejection')
    await expect(result.response.json()).resolves.toMatchObject({ error: { code: 'billing_not_applicable' } })
  })

  it('queues expired paid profiles with free limits and personal-use confirmation', async () => {
    mocks.profile.mockResolvedValue({ id: 'profile-1', kind: 'cdk', permission: 'advanced', expires_at: '2020-01-01', skland_binding: { uid: '123' } })
    mocks.authorization.mockResolvedValue({ ok: true, permission: 'recommended', cdkRecord: null,
      subject: { kind: 'free_preview', permission: 'recommended', expires_at: '2020-01-01' } })
    const result = await prepareOptimizeJob(request({ manualSchedule: undefined, config: { ...config, calculation_mode: 'quick' } }))
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('Expected free preview admission')
    expect(result.prepared).toMatchObject({ source: 'free_preview', permission: 'free_preview', priority: 'standard',
      personalUseAudit: { userId: 'user-1', profileId: 'profile-1' },
      payload: { configPermission: 'free_preview', effectiveConfig: { calculation_mode: 'quick' }, cdkUsageRef: null } })
    const diagnosis = await prepareOptimizeJob(request({ manualSchedule: undefined, includeUpgradeSuggestions: true, use_items: ['training_diagnosis_coupon'] }))
    expect(diagnosis.ok).toBe(false)
    if (diagnosis.ok) throw new Error('Expected diagnosis rejection')
    await expect(diagnosis.response.json()).resolves.toMatchObject({ error: { code: 'capability_not_available' } })
  })

  it.each([
    ['manual_schedule', { manualSchedule: { baselineHistoryId: 'history-1', plans: createManualPlans(source) } }],
    ['schedule_comparison', { manualSchedule: { source, plans: createManualPlans(source), purpose: 'comparison' } }],
    ['scenario_comparison', { kind: 'scenario_comparison', manualSchedule: undefined, includeUpgradeSuggestions: undefined,
      factors: { layouts: [{ layout: '243', plans: [{ trading: { lmd: 2, orundum: 0 },
        manufacturing: { pureGold: 2, battleRecord: 2, originiumShard: 0 } }] }],
        maaSchedules: ['8x3'], includeRotation: false, droneStrategies: ['off'] } }],
  ])('rejects disabled %s before authorization, history reads or admission effects', async (feature, override) => {
    mocks.features.mockResolvedValue({ ...DEFAULT_SITE_FEATURE_SETTINGS,
      features: { ...DEFAULT_SITE_FEATURE_SETTINGS.features, [feature]: false } })
    const result = await prepareOptimizeJob(request(override))
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('Expected feature rejection')
    expect(result.response.status).toBe(503)
    await expect(result.response.json()).resolves.toMatchObject({ code: 'feature_disabled', feature })
    expect(mocks.session).not.toHaveBeenCalled()
    expect(mocks.baseline).not.toHaveBeenCalled()
  })

  it('simulates a standalone source without requiring history or changing its facility configuration', async () => {
    const standalone = createBlankManualSchedule({ ...normalizeConfig(CONFIG_PRESETS['333']), facility_layout: getFacilityIds(CONFIG_PRESETS['333']), shift_hours: [12, 12, 12] })
    const result = await prepareOptimizeJob(request({
      manualSchedule: { source: standalone, plans: createManualPlans(standalone) },
    }))
    expect(result.ok).toBe(true)
    if (!result.ok || 'kind' in result.prepared.payload) throw new Error('Expected standalone admission')
    expect(mocks.baseline).not.toHaveBeenCalled()
    expect(result.prepared.billing).toBeUndefined()
    expect(result.prepared.payload.effectiveConfig).toMatchObject({
      layout: '3-3-3', shift_hours: [12, 12, 12], trading_stations_count: 3, manufacturing_stations_count: 3,
    })
    expect(result.prepared.payload.request.manual_schedule?.plans).toHaveLength(3)
  })

  it('preserves comparison purpose through validation without weakening manual simulation authorization', async () => {
    const standalone = createBlankManualSchedule(normalizeConfig(config))
    const body = { manualSchedule: { source: standalone, plans: createManualPlans(standalone), purpose: 'comparison' } }
    mocks.features.mockResolvedValue({ ...DEFAULT_SITE_FEATURE_SETTINGS, features: { ...DEFAULT_SITE_FEATURE_SETTINGS.features, manual_schedule: false } })
    const result = await prepareOptimizeJob(request(body))
    expect(result.ok).toBe(true)
    if (!result.ok || 'kind' in result.prepared.payload) throw new Error('Expected comparison admission')
    expect(result.prepared.payload.request).toMatchObject({ manual_schedule_purpose: 'comparison', manual_schedule: { title: standalone.title } })
    mocks.authorization.mockResolvedValueOnce({ ok: true, permission: 'recommended', cdkRecord: null, subject: { kind: 'cdk', permission: 'recommended' } })
    const denied = await prepareOptimizeJob(request(body))
    expect(denied.ok).toBe(false)
    if (denied.ok) throw new Error('Expected permission rejection')
    expect(denied.response.status).toBe(403)
    expect(requestSchemas.optimizationJob.safeParse(await request({ ...body, manualSchedule: { ...body.manualSchedule, purpose: 'save' } }).json()).success).toBe(false)
  })

  it('requires current advanced authorization for standalone sources and admits active advanced trials', async () => {
    const standalone = createBlankManualSchedule(normalizeConfig(config))
    const body = { manualSchedule: { source: standalone, plans: createManualPlans(standalone) } }
    mocks.authorization.mockResolvedValueOnce({ ok: true, permission: 'recommended', cdkRecord: null, subject: { kind: 'cdk', permission: 'recommended' } })
    const denied = await prepareOptimizeJob(request(body))
    expect(denied.ok).toBe(false)
    if (denied.ok) throw new Error('Expected permission rejection')
    expect(denied.response.status).toBe(403)
    mocks.authorization.mockResolvedValueOnce({ ok: true, permission: 'recommended', cdkRecord: null, subject: { kind: 'free_preview', permission: 'recommended', expires_at: '2020-01-01' } })
    expect((await prepareOptimizeJob(request(body))).ok).toBe(false)
    mocks.profile.mockResolvedValueOnce({
      id: 'profile-1', kind: 'free_preview', permission: 'recommended', temporary_permission: {
        source: 'limited_profile_voucher', activity_id: 'free-preview-limited-cdk-2026',
        permission: 'advanced', starts_at: '2026-01-01', ends_at: '2099-01-01',
      },
    })
    expect((await prepareOptimizeJob(request(body))).ok).toBe(true)
  })

  it('rejects standalone source tampering even when submitted slot arrays are valid', async () => {
    const standalone = createBlankManualSchedule(normalizeConfig(config))
    standalone.plans.forEach((plan) => {
      plan.rooms.manufacture[0].product = 'LMD'
    })
    expect((await prepareOptimizeJob(request({
      manualSchedule: { source: standalone, plans: createManualPlans(standalone) },
    }))).ok).toBe(false)
  })

  it('preserves standalone Fiammetta targets outside the current shift and derives product and level settings', async () => {
    const standalone = createBlankManualSchedule(normalizeConfig(config))
    standalone.plans.forEach((plan) => {
      plan.rooms.manufacture[0].level = 2
      plan.rooms.manufacture[0].product = 'Originium Shard'
    })
    standalone.plans[0].Fiammetta = { enable: true, target: '芬', order: 'post' }
    const plans = createManualPlans(standalone)
    plans[0].rooms.manufacture[0] = ['', '芬']
    const withFiammetta = [...operators, { id: 'char_300_phenxi', name: '菲亚梅塔', own: true, elite: 0, level: 1, rarity: 6 }]
    const body = { operators: withFiammetta, manualSchedule: { source: standalone, plans } }
    const result = await prepareOptimizeJob(request(body))
    expect(result.ok).toBe(true)
    if (!result.ok || 'kind' in result.prepared.payload) throw new Error('Expected standalone admission')
    expect(result.prepared.payload.effectiveConfig.manufacturing_station_levels?.[0]).toBe(2)
    expect(result.prepared.payload.effectiveConfig.product_requirements.manufacturing_stations['Originium Shard']).toBe(1)
    expect(result.prepared.payload.request.manual_schedule?.plans[0].Fiammetta).toMatchObject({ target: '芬', order: 'post' })
    plans[0].rooms.manufacture[0] = ['', '']
    const offShift = await prepareOptimizeJob(request(body))
    expect(offShift.ok).toBe(true)
    if (!offShift.ok || 'kind' in offShift.prepared.payload) throw new Error('Expected off-shift target admission')
    expect(offShift.prepared.payload.request.manual_schedule?.plans[0].Fiammetta).toEqual({ enable: true, target: '芬', order: 'post' })
    expect(offShift.prepared.payload.request.manual_schedule?.plans[0].rooms.manufacture[0].operators).toEqual([])
    plans[0].rooms.manufacture[0] = ['', '芬']
    expect((await prepareOptimizeJob(request({ ...body, operators }))).ok).toBe(false)
  })

  it('derives fixed-plan input and configuration from the owned baseline without billing or workspace effects', async () => {
    const result = await prepareOptimizeJob(request())
    expect(result.ok).toBe(true)
    if (!result.ok || 'kind' in result.prepared.payload) throw new Error('Expected schedule admission')
    expect(mocks.profile).toHaveBeenCalledWith('user-1', 'profile-1')
    expect(mocks.baseline).toHaveBeenCalledWith('profile-1', 'history-1')
    expect(result.prepared.billing).toBeUndefined()
    expect(result.prepared.payload.request.manual_schedule?.plans[0].rooms.manufacture[0]).toEqual({
      level: 3, product: 'Battle Record', operators: ['芬'], autofill: undefined,
    })
    expect(result.prepared.payload.request.include_upgrade_suggestions).toBe(false)
    expect(result.prepared.payload.effectiveConfig).toMatchObject({ layout: config.layout })
  })
  it('rejects missing or archived baselines and preview profiles', async () => {
    mocks.baseline.mockResolvedValueOnce(null)
    expect((await prepareOptimizeJob(request())).ok).toBe(false)
    mocks.baseline.mockResolvedValueOnce({ result: source, config, archived_at: '2026-09-30' })
    expect((await prepareOptimizeJob(request())).ok).toBe(false)
    mocks.profile.mockResolvedValueOnce({ id: 'profile-1', kind: 'free_preview', permission: 'advanced' })
    expect((await prepareOptimizeJob(request())).ok).toBe(false)
  })
  it('retains personal-use auditing for metered profiles without requiring a generation quote', async () => {
    mocks.profile.mockResolvedValueOnce({ id: 'profile-1', kind: 'metered_personal', permission: 'metered_advanced' })
    const result = await prepareOptimizeJob(request())
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('Expected manual simulation admission')
    expect(result.prepared.personalUseAudit).toEqual({ userId: 'user-1', profileId: 'profile-1' })
    expect(result.prepared.billing).toBeUndefined()
    expect(result.prepared.behaviorIdentity).toEqual({ userId: 'user-1', sessionTokenHash: 'session' })
  })
  it('rejects duplicates, incorrect room capacities and unsupported simulation options', async () => {
    const plans = createManualPlans(source)
    plans[0].rooms.manufacture[0] = ['芬', '芬', '']
    expect((await prepareOptimizeJob(request({ manualSchedule: { baselineHistoryId: 'history-1', plans } }))).ok).toBe(false)
    plans[0].rooms.manufacture[0] = ['芬']
    expect((await prepareOptimizeJob(request({ manualSchedule: { baselineHistoryId: 'history-1', plans } }))).ok).toBe(false)
    expect((await prepareOptimizeJob(request({ includeUpgradeSuggestions: true }))).ok).toBe(false)
  })
})
