import { afterEach, describe, expect, it, vi } from 'vitest'
import { scenarioResult } from '../../test-fixtures/scenario-comparison'
import { scenarioComparisonResultSchema } from '../../../src/lib/scenario-comparison-validation'
import { CONFIG_PRESETS } from '../../../src/lib/config'
import { getFacilityIds } from '../../../src/lib/facility-layout'
import type { OptimizeResult, UpgradeTrainingCost } from '../../../src/lib/types'
import * as trainingCost from '../../handlers/training-cost'
import { executeOptimizationJobWithPort } from './optimizer-dispatcher'
import {
  OPTIMIZER_PORT_VERSION,
  type OptimizeExecutionContext,
  type OptimizerPort,
} from './optimizer-port'
import { APP_BUILD_META } from '../../../src/lib/build-meta'

const context: OptimizeExecutionContext = {
  jobId: 'job-1',
  attemptNo: 2,
  workerId: 'worker-1',
  lockToken: 'lock-1',
  deadlineAtMs: 123_456,
  reportStage: vi.fn(),
}

afterEach(() => vi.restoreAllMocks())

describe('optimization job dispatcher', () => {
  it.each([1727, 0])('updates payback after attaching %s missing sanity', async (missing) => {
    const payload = {
      ...schedulePayload(),
      activeProfileId: null,
      request: { include_upgrade_suggestions: true, upgrade_suggestions_allowed: true },
    }
    const suggestion = {
      type: 'single' as const, id: 'op-1', name: 'Operator', current: 0, target: 2, gain: 1,
      roi: { efficiency_gain: 1, daily_sanity_gain: 18.9, payback_days: 0, payback_basis: 'missing_sanity' as const },
    }
    const bucket = (sanity: number) => ({ cash: 0, exp: 0, materials: [], equivalent_sanity: sanity })
    const cost: UpgradeTrainingCost = {
      status: 'available',
      totals: bucket(8912), available: bucket(6591), missing: bucket(missing),
      equivalent_sanity: 8912, unpriced_items: [], warnings: [], operators: [],
      sources: {
        skland: 'ok', yituliu: 'fresh', pricing_snapshot_id: null, pricing_fetched_at: null,
        pricing_age_ms: null, valuation_version: null, lmd_exp: 'fixed_lmd_trade_gold_net_exp_36_per_10000',
      },
    }
    vi.spyOn(trainingCost, 'attachTrainingCostsToUpgradeSuggestions')
      .mockResolvedValueOnce([{ ...suggestion, training_cost: cost }])
    const result = { ...scheduleResult(), upgrade_suggestions: [suggestion] }
    const received = await executeOptimizationJobWithPort(job(payload), context, fakePort({
      executeSchedule: vi.fn(async () => result),
    })) as OptimizeResult
    expect(received.upgrade_suggestions?.[0].roi?.payback_days).toBeCloseTo(missing / 18.9)
    expect(received.upgrade_suggestions?.[0].training_cost).toEqual(cost)
  })

  const suggestion = { type: 'single' as const, name: 'Operator', current: 1, target: 2, gain: 1 }
  it.each([
    { schedule_source: 'manual' },
    { mood_simulation: { valid: false, daily_loop_stable: true, iterations: 1, degrading_operators: [] } },
    { mood_simulation: { valid: true, daily_loop_stable: false, iterations: 1, degrading_operators: [] } },
    { plans: [{ name: 'Shift', rooms: {}, mood_valid: false }] },
    { plans: [{ name: 'Shift', rooms: {}, binding_valid: false }] },
    { plans: [{ name: 'Shift', rooms: {}, mood_assumptions: { cyclic_mood_simulation: true, cyclic_mood_simulation_delta: 1 } }] },
    { upgrade_suggestions: [suggestion], upgrade_suggestions_evaluated_count: 0 },
    { upgrade_suggestions: [suggestion], upgrade_suggestions_candidate_count: 0 },
    { upgrade_suggestions: [suggestion, { ...suggestion, name: 'Second' }], upgrade_suggestions_evaluated_count: 1, upgrade_suggestions_candidate_count: 2 },
    { upgrade_suggestions_evaluated_count: 8, upgrade_suggestions_candidate_count: 7 },
    { upgrade_suggestions_status: 'completed', upgrade_suggestions_evaluated_count: 6, upgrade_suggestions_candidate_count: 7 },
    { upgrade_suggestions_status: 'partial', upgrade_suggestions_evaluated_count: 7, upgrade_suggestions_candidate_count: 7 },
    { upgrade_suggestions_status: 'partial', upgrade_suggestions_evaluated_count: 0, upgrade_suggestions_candidate_count: 0 },
    { upgrade_suggestions_evaluated_count: -1 },
    { upgrade_suggestions_candidate_count: 1.5 },
  ])('rejects explicit automatic schedule failures before settlement: %j', async (fields) => {
    const result = { ...scheduleResult(), ...fields } as OptimizeResult
    await expect(executeOptimizationJobWithPort(job(schedulePayload()), context,
      fakePort({ executeSchedule: async () => result }))).rejects.toMatchObject({
      failure: { code: 'invalid_optimizer_result', kind: 'validation', retryable: false },
    })
  })

  it.each([
    {},
    { upgrade_suggestions_status: 'not_requested' },
    { upgrade_suggestions_status: 'not_allowed' },
    { upgrade_suggestions_status: 'failed' },
    { upgrade_suggestions_status: 'completed', upgrade_suggestions_evaluated_count: 0, upgrade_suggestions_candidate_count: 0 },
    { upgrade_suggestions_status: 'completed', upgrade_suggestions: [suggestion], upgrade_suggestions_candidate_count: 1 },
    { upgrade_suggestions_status: 'completed', upgrade_suggestions: [suggestion], upgrade_suggestions_evaluated_count: 7, upgrade_suggestions_candidate_count: 7 },
    { upgrade_suggestions_status: 'partial', upgrade_suggestions: [suggestion], upgrade_suggestions_evaluated_count: 1 },
    { upgrade_suggestions_status: 'partial', upgrade_suggestions: [suggestion], upgrade_suggestions_evaluated_count: 6, upgrade_suggestions_candidate_count: 7 },
    { upgrade_suggestions_status: 'partial', upgrade_suggestions_evaluated_count: 0, upgrade_suggestions_candidate_count: 17, upgrade_suggestions_truncated_reason: 'simulation_limit' },
    { upgrade_suggestions_status: 'partial', upgrade_suggestions_evaluated_count: 1, upgrade_suggestions_candidate_count: 2, upgrade_suggestions_truncated_reason: 'deadline_budget' },
  ] satisfies Partial<OptimizeResult>[])('keeps rotation and compatible training evidence: %j', async (fields) => {
    const payload = schedulePayload()
    payload.effectiveConfig.schedule_mode = 'rotation'
    const result = { ...scheduleResult(), schedule_mode: 'rotation', ...fields,
      plans: [{ name: 'Queue 1', rooms: { trading: [{ operators: ['Operator'] }] } }] }
    await expect(executeOptimizationJobWithPort(job(payload), context,
      fakePort({ executeSchedule: async () => result }))).resolves.toMatchObject(result)
  })

  it('validates manual dormitory recovery suggestions and retains all degrading operators', async () => {
    const result = {
      ...scheduleResult(),
      mood_simulation: {
        valid: false, daily_loop_stable: false, iterations: 12,
        degrading_operators: Array.from({ length: 13 }, (_, index) => ({ operator: `Operator ${index}`, start: 24, end: 20 })),
        dormitory_recovery: {
          additions: [{ shift_index: 0, room_index: 0, operator: 'Operator' }],
          unassigned: [{ shift_index: 1, operator: 'Another operator' }],
        },
      },
    }
    const payload = schedulePayload()
    const manual = job({ ...payload, request: { ...payload.request, manual_schedule: scheduleResult() } })
    const port = fakePort({ supportsManualScheduleSimulation: true, executeSchedule: async () => result })
    await expect(executeOptimizationJobWithPort(manual, context, port)).resolves.toEqual({ ...result, schedule_source: 'manual' })
    result.mood_simulation.dormitory_recovery.additions[0].room_index = -1
    await expect(executeOptimizationJobWithPort(manual, context, port)).rejects.toMatchObject({
      failure: { code: 'invalid_optimizer_result', kind: 'validation' },
    })
  })
  it('requires explicit manual simulation support before dispatching fixed plans', async () => {
    const baseline = schedulePayload()
    const payload = { ...baseline, request: { ...baseline.request, manual_schedule: scheduleResult() } }
    const port = fakePort()
    await expect(executeOptimizationJobWithPort(job(payload), context, port))
      .rejects.toThrow('does not support manual schedule simulation')
    expect(port.executeSchedule).not.toHaveBeenCalled()
    const result = await executeOptimizationJobWithPort(job(payload), context, { ...port, supportsManualScheduleSimulation: true })
    expect(result).toMatchObject({ schedule_source: 'manual' })
    expect(port.executeSchedule).toHaveBeenCalledWith({ ...payload, operators: [{ ...payload.operators[0], rarity: 5 }] }, { ...context, reportStage: expect.any(Function) })
  })
  it('rejects a worker that regrouped products while preserving the 252 counts', async () => {
    const payload = schedulePayload()
    const station_products = { trading: ['LMD', 'LMD'], manufacture: ['Battle Record', 'Pure Gold', 'Pure Gold', 'Battle Record', 'Battle Record'] }
    payload.effectiveConfig = { ...CONFIG_PRESETS['252'], station_products }
    const rooms = (products: string[]) => products.map(product => ({ product, operators: [] }))
    const result = { ...scheduleResult(), plans: [{ name: 'Shift', rooms: {
      trading: rooms(station_products.trading), manufacture: rooms(station_products.manufacture),
    } }] }
    const port = fakePort({ executeSchedule: async () => result })
    await expect(executeOptimizationJobWithPort(job(payload), context, port)).resolves.toMatchObject(result)
    result.plans[0].rooms.manufacture.reverse()
    await expect(executeOptimizationJobWithPort(job(payload), context, port)).rejects.toMatchObject({ failure: { code: 'invalid_optimizer_result' } })
  })

  it.each(['243', '333', '252', '252-1'])('includes %s positions and room levels in schedule result data', async (preset) => {
    const payload = schedulePayload()
    payload.effectiveConfig = structuredClone(CONFIG_PRESETS[preset])
    payload.effectiveConfig.facility_layout = getFacilityIds(payload.effectiveConfig).reverse()
    const result = {
      ...scheduleResult(),
      plans: [{ name: 'Plan 1', rooms: {
        trading: Array.from({ length: payload.effectiveConfig.trading_stations_count }, () => ({ operators: ['Operator'] })),
        manufacture: Array.from({ length: payload.effectiveConfig.manufacturing_stations_count }, () => ({ operators: ['Operator'] })),
      } }],
    }
    const port = fakePort({ executeSchedule: vi.fn(async () => result) })
    const actual = await executeOptimizationJobWithPort(job(payload), context, port) as OptimizeResult
    expect(actual.facility_layout).toEqual(payload.effectiveConfig.facility_layout)
    expect(actual.facility_layout).not.toBe(payload.effectiveConfig.facility_layout)
    if (payload.effectiveConfig.trading_station_levels) expect(actual.plans[0].rooms.trading.map((room) => room.level)).toEqual(payload.effectiveConfig.trading_station_levels)
    if (payload.effectiveConfig.manufacturing_station_levels) expect(actual.plans[0].rooms.manufacture.map((room) => room.level)).toEqual(payload.effectiveConfig.manufacturing_station_levels)
  })
  it('attaches short-term inventory warnings before capability projection and history serialization', async () => {
    const result: OptimizeResult = {
      ...scheduleResult(),
      intermediate_depletion: [
        { product: 'Pure Gold', stock: 0, net_per_day: -40, days_remaining: 0 },
        { product: 'Originium Shard', stock: 14, net_per_day: -2, days_remaining: 7 },
        { product: 'Orirock Cube', stock: 80, net_per_day: -10, days_remaining: 8 },
      ],
    }
    const actual = await executeOptimizationJobWithPort(job(schedulePayload()), context,
      fakePort({ executeSchedule: vi.fn(async () => result) })) as OptimizeResult

    expect(JSON.parse(JSON.stringify(actual)).inventory_warnings).toEqual([
      { product: 'Pure Gold', days_remaining: 0 },
      { product: 'Originium Shard', days_remaining: 7 },
    ])
  })

  it('clears stale inventory warnings when the current result has sufficient production', async () => {
    const result: OptimizeResult = {
      ...scheduleResult(),
      intermediate_depletion: [{ product: 'Pure Gold', stock: 0, net_per_day: 10, days_remaining: null }],
      inventory_warnings: [{ product: 'Pure Gold', days_remaining: 0 }],
    }
    const actual = await executeOptimizationJobWithPort(job(schedulePayload()), context,
      fakePort({ executeSchedule: vi.fn(async () => result) })) as OptimizeResult

    expect(actual.inventory_warnings).toBeUndefined()
  })

  it('passes zero-based rarity to the port, retains raw cost input and checks the calculation receipt', async () => {
    const payload = { ...schedulePayload(), activeProfileId: null, effectiveConfig: { ...config(), calculation_mode: 'quick' },
      request: { include_upgrade_suggestions: true, upgrade_suggestions_allowed: true },
      operators: [{ id: 'char_002_amiya', name: '阿米娅', own: true, elite: 0, rarity: 5 }] }
    const costs = vi.spyOn(trainingCost, 'attachTrainingCostsToUpgradeSuggestions').mockResolvedValue([])
    const executeSchedule = vi.fn(async () => ({ ...scheduleResult(), calculation_mode: 'quick' as const,
      upgrade_suggestions: [{ type: 'single' as const, name: '阿米娅', current: 0, target: 2, gain: 1 }] }))
    const result = await executeOptimizationJobWithPort(job(payload), context, fakePort({ executeSchedule }))
    expect(result).toMatchObject({ calculation_mode: 'quick' })
    expect(executeSchedule).toHaveBeenCalledWith(expect.objectContaining({ operators: [expect.objectContaining({ rarity: 4 })] }), expect.anything())
    expect(costs.mock.calls[0][0].operators[0].rarity).toBe(5)
    await expect(executeOptimizationJobWithPort(job(payload), context, fakePort())).rejects.toMatchObject({ failure: { code: 'invalid_optimizer_result' } })
  })

  it('dispatches schedule payloads without a kind', async () => {
    const port = fakePort()
    const payload = schedulePayload()

    await executeOptimizationJobWithPort(job(payload), context, port)

    expect(port.executeSchedule).toHaveBeenCalledWith({ ...payload, operators: [{ ...payload.operators[0], rarity: 5 }] }, { ...context, reportStage: expect.any(Function) })
    expect(port.executeScenarioComparison).not.toHaveBeenCalled()
  })

  it.each(['', 'ff', 's', 'sf', 'vs'])('rejects a new comparison without two results on the same basis (%s)', async states => {
    const result = scenarioResult(states)
    expect(scenarioComparisonResultSchema.safeParse(result).success).toBe(true)
    await expect(executeOptimizationJobWithPort(job(scenarioPayload()), context, fakePort({ executeScenarioComparison: async () => result })))
      .rejects.toMatchObject({ failure: { code: 'invalid_optimizer_result', retryable: false, publicMessage: expect.stringContaining('不足两个') } })
  })

  it('dispatches scenario comparison payloads explicitly', async () => {
    const port = fakePort()
    const payload = scenarioPayload()

    await executeOptimizationJobWithPort(job(payload), context, port)

    expect(port.executeScenarioComparison).toHaveBeenCalledWith({ ...payload, operators: [{ ...payload.operators[0], rarity: 5 }] }, { ...context, reportStage: expect.any(Function) })
    expect(port.executeSchedule).not.toHaveBeenCalled()
  })

  it('rejects incompatible versions and unknown kinds before calling the port', async () => {
    const port = fakePort()

    await expect(executeOptimizationJobWithPort(job({ version: 2 }), context, port))
      .rejects.toThrow('Unsupported optimization job payload version: 2')
    await expect(executeOptimizationJobWithPort(job({ version: 3, kind: 'future_kind' }), context, port))
      .rejects.toThrow('Unsupported optimization job payload version: 3')
    expect(port.executeSchedule).not.toHaveBeenCalled()
    expect(port.executeScenarioComparison).not.toHaveBeenCalled()
  })

  it('accepts undefined object properties that JSON serialization safely omits', async () => {
    const result = {
      ...scheduleResult(),
      schedule_mode: undefined,
      plans: [{
        name: 'Plan 1',
        drones: undefined,
        rooms: {
          trading: [{
            operators: ['Operator'],
            mood: { Operator: { start: 24, end: undefined } },
          }],
        },
      }],
    }
    const port = fakePort({ executeSchedule: vi.fn(async () => result) })

    await expect(executeOptimizationJobWithPort(job(schedulePayload()), context, port))
      .resolves.toEqual(result)
  })

  it('accepts finite control-center efficiency breakdowns', async () => {
    const result = {
      ...scheduleResult(),
      plans: [{
        name: 'Plan 1',
        rooms: {
          control: [{
            operators: ['Operator'],
            efficiency: {
              trading: 0.07,
              manufacturing: 0.03,
              meeting: 0,
              mood_recovery: 0.05,
              hire: 0,
            },
          }],
        },
      }],
    }
    const port = fakePort({ executeSchedule: vi.fn(async () => result) })

    await expect(executeOptimizationJobWithPort(job(schedulePayload()), context, port))
      .resolves.toEqual(result)
  })

  it('accepts the current generated application build metadata', async () => {
    const result = {
      ...scheduleResult(),
      build_meta: { ...APP_BUILD_META },
    }
    const port = fakePort({ executeSchedule: vi.fn(async () => result) })

    await expect(executeOptimizationJobWithPort(job(schedulePayload()), context, port))
      .resolves.toEqual(result)
  })

  it('accepts the current generated application build metadata for scenario comparisons', async () => {
    const result = {
      ...scenarioResult(),
      buildMeta: { ...APP_BUILD_META },
    }
    const port = fakePort({ executeScenarioComparison: vi.fn(async () => result) })

    await expect(executeOptimizationJobWithPort(job(scenarioPayload()), context, port))
      .resolves.toEqual(result)
  })

  it.each([
    { ...scheduleResult(), plans: undefined },
    { ...scheduleResult(), upgrade_suggestions: [{ type: 'bundle', gain: 1 }] },
  ])('classifies malformed output before local enrichment as permanent validation failure', async (result) => {
    const port = fakePort({ executeSchedule: vi.fn(async () => result as unknown as OptimizeResult) })
    await expect(executeOptimizationJobWithPort(job(schedulePayload()), context, port)).rejects.toMatchObject({
      failure: { code: 'invalid_optimizer_result', kind: 'validation', retryable: false },
    })
  })

  it('accepts rotation-only factors and rejects an empty set of schedule modes', async () => {
    const payload = scenarioPayload()
    if ('variants' in payload.factors) throw new Error('Expected a manual combination fixture')
    payload.factors.maaSchedules = []
    payload.factors.includeRotation = true
    const port = fakePort()
    await expect(executeOptimizationJobWithPort(job(payload), context, port)).resolves.toMatchObject({ kind: 'scenario_comparison' })
    payload.factors.includeRotation = false
    await expect(executeOptimizationJobWithPort(job(payload), context, port)).rejects.toMatchObject({
      failure: { code: 'invalid_job_payload', retryable: false },
    })
    expect(port.executeScenarioComparison).toHaveBeenCalledOnce()
  })

  it('still rejects non-finite optimizer result values', async () => {
    const port = fakePort({
      executeSchedule: vi.fn(async () => ({
        ...scheduleResult(),
        total_efficiency: Number.POSITIVE_INFINITY,
      })),
    })

    await expect(executeOptimizationJobWithPort(job(schedulePayload()), context, port))
      .rejects.toMatchObject({
        failure: {
          code: 'invalid_optimizer_result',
          kind: 'validation',
          retryable: false,
        },
      })
  })

  it('still rejects non-finite control-center efficiency values', async () => {
    const port = fakePort({
      executeSchedule: vi.fn(async () => ({
        ...scheduleResult(),
        plans: [{
          name: 'Plan 1',
          rooms: {
            control: [{ efficiency: { trading: Number.POSITIVE_INFINITY } }],
          },
        }],
      })),
    })

    await expect(executeOptimizationJobWithPort(job(schedulePayload()), context, port))
      .rejects.toMatchObject({
        failure: {
          code: 'invalid_optimizer_result',
          kind: 'validation',
          retryable: false,
        },
      })
  })

  it('keeps finalization progress and stable ids without using independent worker egress', async () => {
    const payload = {
      ...schedulePayload(),
      activeProfileId: 'bound-profile',
      request: { include_upgrade_suggestions: true, upgrade_suggestions_allowed: true },
    }
    const result = {
      ...scheduleResult(),
      upgrade_suggestions: [{
        type: 'single' as const,
        suggestion_id: 'private-unstable-id',
        id: 'op-1',
        name: 'Operator',
        current: 1,
        target: 2,
        gain: 0.1,
        roi: { efficiency_gain: 0.1, daily_sanity_gain: 18.9, payback_days: 0, payback_basis: 'missing_sanity' as const },
      }],
    }
    const reportStage = vi.fn()
    const executionContext = { ...context, reportStage }
    const port = fakePort({ executeSchedule: vi.fn(async (_payload: unknown, execution: OptimizeExecutionContext) => {
      await execution.reportStage?.('formatting_result')
      await execution.reportStage?.('persisting_result')
      return result
    }) })

    const received = await executeOptimizationJobWithPort(job(payload), executionContext, port)
    expect('upgrade_suggestions' in received && received.upgrade_suggestions?.[0]).toMatchObject({
      suggestion_id: expect.stringMatching(/^upgrade-[a-f0-9]{20}$/),
      training_cost: { status: 'unavailable', warnings: [expect.stringContaining('重新核算')] },
      roi: { payback_days: null },
    })
    expect(reportStage.mock.calls.map(([stage]) => stage)).toEqual([
      'formatting_result', 'persisting_result', 'persisting_result',
    ])
  })
})

function fakePort(overrides: Partial<OptimizerPort> = {}): OptimizerPort {
  return {
    version: OPTIMIZER_PORT_VERSION,
    executeSchedule: vi.fn(async () => scheduleResult()),
    executeScenarioComparison: vi.fn(async () => scenarioResult()),
    ...overrides,
  }
}

function job(payload: unknown) {
  return { payload_json: payload } as never
}

function config() {
  return {
    layout: '243', desc: 'test', schedule_mode: 'maa', trading_stations_count: 2,
    manufacturing_stations_count: 4,
    product_requirements: { trading_stations: { lmd: 2 }, manufacturing_stations: { pure_gold: 4 } },
  }
}

function operators() {
  return [{ id: 'op-1', name: 'Operator', own: true, elite: 2, rarity: 6 }]
}

function estimate(bucket = 'maa_plain') {
  return { estimated_duration_ms: 2_000, estimate_bucket: bucket, estimate_source: 'fallback_p95', estimate_sample_count: 0 }
}

function schedulePayload() {
  return {
    version: 3, submittedAt: 1, operators: operators(), effectiveConfig: config(), scheduleUsageBase: {},
    activeProfileId: 'profile-1', isPreviewProfile: false, isPreviewTrial: false,
    freeScheduleDecision: null, estimate: estimate(),
    request: { include_upgrade_suggestions: false, upgrade_suggestions_allowed: false },
    configPermission: 'advanced', cdkUsageRef: null,
  }
}

function scenarioPayload() {
  return {
    version: 3, kind: 'scenario_comparison', submittedAt: 1, operators: operators(), effectiveConfig: config(),
    activeProfileId: 'profile-1',
    factors: {
      layouts: [{ layout: '243', plans: [{ trading: { lmd: 2, orundum: 0 }, manufacturing: { pureGold: 4, battleRecord: 0, originiumShard: 0 } }] }],
      maaSchedules: ['8x3'], includeRotation: false, droneStrategies: ['off'],
    },
    estimate: estimate('scenario_comparison'),
  }
}

function scheduleResult() {
  return { author: 'test', title: 'result', description: 'result', buildingType: 253, planTimes: '8h', plans: [], raw_results: [] }
}
