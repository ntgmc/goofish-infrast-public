import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  applyScheduleGenerateEffects: vi.fn(),
  recordGeneratedBehaviorEvent: vi.fn(),
  getTrackedGenerationEvent: vi.fn(),
  onboarding: vi.fn(),
  usage: vi.fn(),
}))

vi.mock('../../storage/inventory-store', () => ({ markOnboardingTaskComplete: mocks.onboarding }))
vi.mock('../../handlers/usage-stats', () => ({ recordUsageEvent: mocks.usage }))
vi.mock('../../storage/postgres', () => ({
  hasDatabaseUrl: () => true,
  query: mocks.query,
}))
vi.mock('./entitlements', () => ({
  applyScheduleGenerateEffects: mocks.applyScheduleGenerateEffects,
}))
vi.mock('../../behavior-risk/service', () => ({
  recordGeneratedBehaviorEvent: mocks.recordGeneratedBehaviorEvent,
}))
vi.mock('../../storage/behavior-risk-store', () => ({
  getTrackedGenerationEvent: mocks.getTrackedGenerationEvent,
}))
import { processPendingOptimizationJobEffects } from './job-effects'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.query.mockResolvedValue({ rowCount: 1 })
  mocks.applyScheduleGenerateEffects.mockResolvedValue(undefined)
  mocks.recordGeneratedBehaviorEvent.mockResolvedValue(true)
  mocks.getTrackedGenerationEvent.mockResolvedValue(null)
})

describe('optimization completion effect outbox', () => {
  it('retries preview fulfillment with the same job key and original completion time', async () => {
    const row = pendingEffect()
    row.payload_json.isPreviewProfile = true
    mocks.query.mockResolvedValue({ rows: [row], rowCount: 1 })
    mocks.recordGeneratedBehaviorEvent.mockResolvedValueOnce(false)
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await expect(processPendingOptimizationJobEffects()).resolves.toBe(0)
    await expect(processPendingOptimizationJobEffects()).resolves.toBe(1)
    for (const attempt of [1, 2]) {
      expect(mocks.onboarding).toHaveBeenNthCalledWith(attempt, 'user-1', 'first_main_schedule', row.finished_at)
      expect(mocks.usage).toHaveBeenNthCalledWith(attempt, 'free_preview',
        expect.objectContaining({ duration_ms: 1999, created_at: row.finished_at }), 'optimize-job/job-1/free-preview')
    }
  })

  it.each([
    { plans: [{ name: 'Old plan', rooms: {}, mood_valid: false }] },
    { upgrade_suggestions_status: 'completed', upgrade_suggestions_evaluated_count: 6, upgrade_suggestions_candidate_count: 7 },
  ])('replays settled schedules without applying current completion checks: %j', async (fields) => {
    const row = pendingEffect()
    mocks.query.mockResolvedValueOnce({ rows: [{ ...row, result_json: { ...row.result_json, ...fields } }] })
    await expect(processPendingOptimizationJobEffects('job-1')).resolves.toBe(1)
    expect(mocks.recordGeneratedBehaviorEvent).toHaveBeenCalledOnce()
  })

  it('reports a settled comparison without applying schedule rewards or charging its quota again', async () => {
    const row = pendingEffect()
    const { operators, effectiveConfig, estimate } = row.payload_json
    mocks.query.mockResolvedValueOnce({ rows: [{
      ...row, status: 'succeeded', effect_type: 'execution_usage', result_json: null,
      payload_json: {
        version: 3, kind: 'scenario_comparison', submittedAt: 1, operators, effectiveConfig, activeProfileId: 'profile-1',
        factors: {
          layouts: [{ layout: '243', plans: [{ trading: { lmd: 2, orundum: 0 }, manufacturing: { pureGold: 4, battleRecord: 0, originiumShard: 0 } }] }],
          maaSchedules: ['8x3'], includeRotation: false, droneStrategies: ['off'],
        },
        estimate: { ...estimate, estimate_bucket: 'scenario_comparison' },
      },
    }] })
    await expect(processPendingOptimizationJobEffects('job-1')).resolves.toBe(1)
    expect(mocks.applyScheduleGenerateEffects).toHaveBeenCalledWith(null,
      expect.objectContaining({ status: 'success', source: 'scenario_comparison' }),
      expect.objectContaining({ finishedAt: 2000 }), 'job-1', false)
    expect(mocks.onboarding).not.toHaveBeenCalled()
    expect(mocks.recordGeneratedBehaviorEvent).not.toHaveBeenCalled()
  })

  it('applies idempotent usage/CDK and generate behavior effects before marking the outbox row applied', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [pendingEffect()] })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })

    await expect(processPendingOptimizationJobEffects('job-1')).resolves.toBe(1)

    expect(mocks.applyScheduleGenerateEffects).toHaveBeenCalledWith(
      null,
      expect.objectContaining({ status: 'success', reason_code: 'ok', profile_id: 'profile-1' }),
      expect.objectContaining({ submittedAt: 1, attemptStartedAt: 10, finishedAt: 2_000 }),
      'job-1',
      true,
    )
    expect(mocks.recordGeneratedBehaviorEvent).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'user-1',
      profileId: 'profile-1',
      jobId: 'job-1',
      result: expect.objectContaining({ title: 'result' }),
    }))
    expect(JSON.parse(String(mocks.query.mock.calls[1]?.[1]?.[2]))).toMatchObject({ status: 'applied' })
  })
})

function pendingEffect() {
  return {
    job_id: 'job-1',
    effect_type: 'schedule_completion',
    profile_id: 'profile-1',
    user_id: 'user-1',
    started_at: '1970-01-01T00:00:00.010Z',
    finished_at: '1970-01-01T00:00:02.000Z',
    profile_record: { skland_binding: { uid: '123456' } },
    payload_json: {
      version: 3,
      submittedAt: 1,
      operators: [{ id: 'op-1', name: 'Operator', own: true, elite: 2, rarity: 6 }],
      effectiveConfig: {
        layout: '243', desc: 'test', schedule_mode: 'maa', trading_stations_count: 2,
        manufacturing_stations_count: 4,
        product_requirements: { trading_stations: { lmd: 2 }, manufacturing_stations: { pure_gold: 4 } },
      },
      scheduleUsageBase: {}, activeProfileId: 'profile-1', isPreviewProfile: false, isPreviewTrial: false,
      freeScheduleDecision: null,
      estimate: { estimated_duration_ms: 2_000, estimate_bucket: 'maa_plain', estimate_source: 'fallback_p95', estimate_sample_count: 0 },
      request: { include_upgrade_suggestions: false, upgrade_suggestions_allowed: false },
      configPermission: 'advanced', cdkUsageRef: null,
    },
    result_json: {
      author: 'test', title: 'result', description: 'result', buildingType: 2, planTimes: '8h', plans: [], raw_results: [],
    },
  }
}
