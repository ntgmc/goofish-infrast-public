import { describe, expect, it } from 'vitest'
import {
  calculateVerifiedParetoIds,
  expandScenarioComparison,
  freezeVariableScenarioConfig,
  selectVerificationScenarioIds,
  type ScenarioComparisonFactors,
  type ScenarioComparisonPoint,
  type ScenarioMetrics,
  type ScenarioProductionPlan,
} from './scenario-comparison'
import { CONFIG_PRESETS, normalizeConfig, validateConfig } from './config'
import { scenarioComparisonFactorsSchema } from './scenario-comparison-validation'
import { comparisonAssistantFactors, parseWorkspaceAssistantReply } from './workspace-assistant'

const balancedPlan: ScenarioProductionPlan = {
  trading: { lmd: 2, orundum: 0 },
  manufacturing: { pureGold: 2, battleRecord: 2, originiumShard: 0 },
}

const orundumPlan: ScenarioProductionPlan = {
  trading: { lmd: 1, orundum: 1 },
  manufacturing: { pureGold: 2, battleRecord: 0, originiumShard: 2 },
}

const baseFactors: ScenarioComparisonFactors = {
  layouts: [{ layout: '243', plans: [balancedPlan] }],
  maaSchedules: ['variable', '8x3'],
  includeRotation: true,
  droneStrategies: ['off', 'auto', 'inventory_balance', 'lmd', 'orundum', 'pure_gold', 'battle_record', 'originium_shard'],
}

describe('expandScenarioComparison', () => {
  it('keeps the real room positions, levels and production when the goal only changes drone policy', () => {
    const config = { ...CONFIG_PRESETS['252-1'], shift_hours: [12, 6, 6], facility_layout: ['trading_2', 'manufacture_3', 'power_1'], intermediate_inventory: { 'Pure Gold': 30 } }
    const reply = parseWorkspaceAssistantReply(JSON.stringify({ status: 'ready', preserve: ['layout'], answer: '保留当前布局', plans: [
      { layout: 'current', allocation: null, schedule: 'current', drone: 'off' }, { layout: 'current', allocation: null, schedule: 'current', drone: 'lmd' },
    ], goal: { metrics: ['lmd'], priority: 'lmd' } }),
    { task: 'comparison', profile_id: 'test', question: '保持布局，比较无人机。', config, context: { layout: '2-5-2', schedule: 'maa' } })
    if (!reply || !('plans' in reply)) throw new Error('Expected a structured comparison')
    const factors = scenarioComparisonFactorsSchema.parse(comparisonAssistantFactors(reply, config))
    const expansion = expandScenarioComparison(config, factors)
    expect(expansion.scenarios.map(({ droneStrategy }) => droneStrategy)).toEqual(['off', 'lmd'])
    for (const { config: scenario } of expansion.scenarios) {
      expect(scenario).toMatchObject({ shift_hours: [12, 6, 6], facility_layout: config.facility_layout, trading_station_levels: config.trading_station_levels,
        manufacturing_station_levels: config.manufacturing_station_levels, product_requirements: config.product_requirements, intermediate_inventory: config.intermediate_inventory })
    }
    expect(expansion.scenarios[0].config.drones?.enable).toBe(false)
    expect(expansion.scenarios[1].config.drones?.targets).toEqual(['LMD'])
  })

  it('expands automatic, fixed and rotation schedules with exact production plans', () => {
    const base = {
      ...CONFIG_PRESETS['243'],
      orundum_planning: { daily_sanity_budget: 300, monthly_card: true },
      allow_product_rebalance: true,
      auto_balance_source: 'intermediate_inventory',
    }
    const result = expandScenarioComparison(base, scenarioComparisonFactorsSchema.parse(baseFactors))
    expect(result.scenarios).toHaveLength(13)
    expect(result.variableScenarioCount).toBe(6)
    for (const scenario of result.scenarios.filter((item) => item.config.drones?.auto)) {
      expect(scenario.config.drones?.auto_strategy).toBe(scenario.droneStrategy === 'auto' ? 'efficiency' : 'inventory_balance')
    }
    for (const scenario of result.scenarios) {
      expect(scenario.config.allow_product_rebalance).toBeUndefined()
      expect(scenario.config.auto_balance_source).toBeUndefined()
    }
    expect(result.scenarios.filter((item) => item.scheduleStrategy === 'rotation')).toHaveLength(1)
    const variable = result.scenarios.find((item) => item.scheduleStrategy === 'variable')
    expect(variable?.config.variable_shift_schedule).toEqual(expect.objectContaining({
      enable: true,
      max_shifts: 4,
      shift_step_minutes: 60,
      min_low_hours: 3,
      beam_width: 4,
    }))
    expect(variable?.config.orundum_planning).toEqual(base.orundum_planning)
    expect(result.scenarios.find((item) => item.scheduleStrategy === '8x3')?.shiftHours).toEqual([8, 8, 8])
  })

  it('supports sustainable, inventory-only, and shard-stockpiling production plans', () => {
    const factors: ScenarioComparisonFactors = {
      layouts: [{
        layout: '243',
        plans: [
          orundumPlan,
          { ...orundumPlan, manufacturing: { pureGold: 2, battleRecord: 2, originiumShard: 0 } },
          { ...balancedPlan, manufacturing: { pureGold: 1, battleRecord: 1, originiumShard: 2 } },
        ],
      }],
      maaSchedules: ['8x3'],
      includeRotation: false,
      droneStrategies: ['off'],
    }
    const result = expandScenarioComparison(CONFIG_PRESETS['243'], factors)
    expect(result.scenarios).toHaveLength(3)
    expect(result.scenarios[0]?.config.product_requirements.trading_stations).toBeDefined()
  })

  it.each(['252', '252-1', '252-full'] as const)('builds %s with its own facility levels for every schedule', (layout) => {
    const base = {
      ...CONFIG_PRESETS['252-1']!,
      facility_layout: ['power_1'],
      intermediate_inventory: { 'Pure Gold': 800 },
    }
    const original = JSON.stringify(base)
    const factors = scenarioComparisonFactorsSchema.parse({
      layouts: [{ layout, plans: [{ ...balancedPlan, manufacturing: { pureGold: 2, battleRecord: 3, originiumShard: 0 } }] }],
      maaSchedules: ['variable', '8x3'],
      includeRotation: true,
      droneStrategies: ['off'],
    })
    const result = expandScenarioComparison(base, factors)

    expect(result.scenarios).toHaveLength(3)
    for (const scenario of result.scenarios) {
      expect(scenario.id).toMatch(new RegExp(`^${layout}-t2-0-m2-3-0-`))
      expect(scenario.label).toContain(CONFIG_PRESETS[layout]!.desc)
      expect(scenario.config).toMatchObject({
        layout: '2-5-2',
        trading_stations_count: 2,
        manufacturing_stations_count: 5,
        trading_station_levels: CONFIG_PRESETS[layout]!.trading_station_levels,
        manufacturing_station_levels: CONFIG_PRESETS[layout]!.manufacturing_station_levels,
        intermediate_inventory: { 'Pure Gold': 800 },
      })
      expect(scenario.config.facility_layout).toBeUndefined()
      expect(scenario.config.trading_station_levels).not.toBe(CONFIG_PRESETS[layout]!.trading_station_levels)
      expect(scenario.config.manufacturing_station_levels).not.toBe(CONFIG_PRESETS[layout]!.manufacturing_station_levels)
      expect(validateConfig(normalizeConfig(scenario.config))).toEqual({ ok: true })
    }
    expect(JSON.stringify(base)).toBe(original)
  })

  it.each(['252', '252-1', '252-full'] as const)('rejects custom production allocations for %s even when station totals match', (layout) => {
    const plans: ScenarioProductionPlan[] = [
      { trading: { lmd: 1, orundum: 1 }, manufacturing: { pureGold: 2, battleRecord: 3, originiumShard: 0 } },
      { trading: { lmd: 2, orundum: 0 }, manufacturing: { pureGold: 3, battleRecord: 2, originiumShard: 0 } },
      { trading: { lmd: 2, orundum: 0 }, manufacturing: { pureGold: 2, battleRecord: 2, originiumShard: 1 } },
    ]
    for (const plan of plans) {
      expect(() => expandScenarioComparison(CONFIG_PRESETS['243'], {
        layouts: [{ layout, plans: [plan] }],
        maaSchedules: ['8x3'],
        includeRotation: false,
        droneStrategies: ['auto'],
      })).toThrow(/252 预设沿用默认产物/)
    }
  })

  it('retains per-room products only for current-layout comparisons and rejects conflicting counts', () => {
    const station_products = { trading: ['LMD', 'LMD'], manufacture: ['Battle Record', 'Pure Gold', 'Battle Record', 'Pure Gold', 'Battle Record'] }
    const base = { ...CONFIG_PRESETS['252-1'], station_products }
    const result = expandScenarioComparison(base, {
      layouts: [{ layout: 'current', plans: [] }, { layout: '243', plans: [balancedPlan] }],
      maaSchedules: ['8x3'], includeRotation: false, droneStrategies: ['off'],
    })
    expect(result.scenarios[0].config.station_products).toEqual(station_products)
    expect(result.scenarios[1].config.station_products).toBeUndefined()
    expect(() => expandScenarioComparison(base, { variants: ['current', { layout: 'current', schedule: '8x3', drone: 'off',
      plan: { ...balancedPlan, manufacturing: { pureGold: 4, battleRecord: 1, originiumShard: 0 } } }] })).toThrow(/252/)
  })

  it('clears 252 facility levels when comparing three-power-station layouts', () => {
    const result = expandScenarioComparison({ ...CONFIG_PRESETS['252-full']!, facility_layout: ['power_1'] }, {
      layouts: [
        { layout: '153', plans: [{ trading: { lmd: 1, orundum: 0 }, manufacturing: { pureGold: 2, battleRecord: 3, originiumShard: 0 } }] },
        { layout: '243', plans: [balancedPlan] },
        { layout: '333', plans: [{ trading: { lmd: 3, orundum: 0 }, manufacturing: { pureGold: 2, battleRecord: 1, originiumShard: 0 } }] },
      ],
      maaSchedules: ['8x3'],
      includeRotation: false,
      droneStrategies: ['off'],
    })
    for (const { config } of result.scenarios) {
      expect(config.layout).toMatch(/-3$/)
      expect(config.trading_station_levels).toBeUndefined()
      expect(config.manufacturing_station_levels).toBeUndefined()
      expect(config.facility_layout).toBeUndefined()
      expect(validateConfig(normalizeConfig(config))).toEqual({ ok: true })
    }
  })

  it('skips each missing drone target with a specific reason', () => {
    const result = expandScenarioComparison(CONFIG_PRESETS['243'], {
      ...baseFactors,
      maaSchedules: ['8x3'],
      includeRotation: false,
    })
    expect(result.rawCombinationCount).toBe(8)
    expect(result.scenarios.map((item) => item.droneStrategy)).toEqual(['off', 'auto', 'inventory_balance', 'lmd', 'pure_gold', 'battle_record'])
    expect(result.skipped).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'missing_product', droneStrategy: 'orundum', count: 1 }),
      expect.objectContaining({ code: 'missing_product', droneStrategy: 'originium_shard', count: 1 }),
    ]))
  })

  it.each([
    ['153', { trading: { lmd: 1, orundum: 0 }, manufacturing: { pureGold: 2, battleRecord: 2, originiumShard: 1 } }],
    ['243', balancedPlan],
    ['333', { trading: { lmd: 2, orundum: 1 }, manufacturing: { pureGold: 1, battleRecord: 1, originiumShard: 1 } }],
  ] as const)('accepts legal %s station totals', (layout, plan) => {
    expect(() => expandScenarioComparison(CONFIG_PRESETS['243'], {
      layouts: [{ layout, plans: [plan] }],
      maaSchedules: ['8x3'],
      includeRotation: false,
      droneStrategies: ['off'],
    })).not.toThrow()
  })

  it('rejects invalid totals and more than 24 effective scenarios', () => {
    expect(() => expandScenarioComparison(CONFIG_PRESETS['243'], {
      ...baseFactors,
      layouts: [{ layout: '333', plans: [balancedPlan] }],
    })).toThrow(/贸易线数合计必须为 3/)

    expect(() => expandScenarioComparison(CONFIG_PRESETS['243'], {
      ...baseFactors,
      layouts: [{
        layout: '243',
        plans: [
          balancedPlan,
          orundumPlan,
          { trading: { lmd: 2, orundum: 0 }, manufacturing: { pureGold: 1, battleRecord: 3, originiumShard: 0 } },
        ],
      }],
    })).toThrow(/最多允许 24/)
  })

  it('rejects more than three additional base configurations before expansion', () => {
    expect(() => expandScenarioComparison(CONFIG_PRESETS['243'], {
      layouts: [{
        layout: '243',
        plans: [
          balancedPlan,
          orundumPlan,
          { trading: { lmd: 2, orundum: 0 }, manufacturing: { pureGold: 1, battleRecord: 3, originiumShard: 0 } },
          { trading: { lmd: 2, orundum: 0 }, manufacturing: { pureGold: 3, battleRecord: 1, originiumShard: 0 } },
        ],
      }],
      maaSchedules: ['8x3'],
      includeRotation: false,
      droneStrategies: ['off'],
    })).toThrow(/最多可提交 3 个额外基建配置/)
  })

  it('rejects legacy and unknown factor fields instead of silently ignoring them', () => {
    expect(() => expandScenarioComparison(CONFIG_PRESETS['243'], {
      ...baseFactors,
      maaShiftHours: [6],
    } as unknown as ScenarioComparisonFactors)).toThrow(/未知字段：maaShiftHours/)
    expect(() => expandScenarioComparison(CONFIG_PRESETS['243'], {
      ...baseFactors,
      layouts: [{ layout: '243', plans: [{ ...balancedPlan, extra: true } as unknown as ScenarioProductionPlan] }],
    })).toThrow(/未知字段：extra/)
  })

  it('deduplicates repeated plans and keeps stable ids', () => {
    const result = expandScenarioComparison(CONFIG_PRESETS['243'], {
      layouts: [{ layout: '243', plans: [balancedPlan, balancedPlan] }],
      maaSchedules: ['8x3'],
      includeRotation: false,
      droneStrategies: ['off'],
    })
    expect(result.scenarios).toHaveLength(1)
    expect(result.scenarios[0]?.id).toBe('243-t2-0-m2-2-0-8x3-off')
    expect(result.skipped).toContainEqual(expect.objectContaining({ code: 'duplicate', count: 1 }))
  })

  it('freezes a selected automatic pattern into a reproducible MAA config', () => {
    const expanded = expandScenarioComparison(CONFIG_PRESETS['243'], {
      ...baseFactors,
      maaSchedules: ['variable'],
      droneStrategies: ['off'],
      includeRotation: false,
    })
    const frozen = freezeVariableScenarioConfig(expanded.scenarios[0]!.config, [12, 6, 6], '自动场景')
    expect(frozen.schedule_mode).toBe('maa')
    expect(frozen.shift_hours).toEqual([12, 6, 6])
    expect(frozen.variable_shift_schedule).toEqual(expect.objectContaining({ enable: false, enabled: false }))
    expect(frozen.desc).toMatch(/12h-6h-6h/)
  })
})

describe('two-stage Pareto helpers', () => {
  it('selects at most the top three screening points per actual operation cost', () => {
    const points = [10, 40, 30, 20].map((output, index) => point(`p${index}`, 3, output))
    expect(selectVerificationScenarioIds(points)).toEqual(['p1', 'p2', 'p3'])
  })

  it('keeps non-dominated verified points and respects the output epsilon', () => {
    const points = [
      verifiedPoint('low', 2, 100),
      verifiedPoint('balanced', 3, 120),
      verifiedPoint('dominated', 4, 119),
      verifiedPoint('tie', 3, 120.005),
      point('screening-only', 2, 1000),
    ]
    expect(calculateVerifiedParetoIds(points)).toEqual(['low', 'balanced', 'tie'])
  })
})

function point(id: string, operationsPerDay: number, output: number): ScenarioComparisonPoint {
  return {
    id,
    label: id,
    config: CONFIG_PRESETS['243'],
    layout: '243',
    productionPlan: balancedPlan,
    scheduleMode: 'maa',
    scheduleStrategy: '8x3',
    shiftHours: [8, 8, 8],
    operationsPerDay,
    variableShiftFallback: false,
    droneStrategy: 'off',
    status: 'succeeded',
    screening: metrics(output),
    isFrontier: false,
  }
}

function verifiedPoint(id: string, operationsPerDay: number, output: number): ScenarioComparisonPoint {
  return { ...point(id, operationsPerDay, output), verified: metrics(output) }
}

function metrics(productionSanityPerDay: number): ScenarioMetrics {
  return {
    productionSanityPerDay,
    totalEfficiency: 0,
    lmdPerDay: 0,
    orundumPerDay: 0,
    battleRecordPerDay: 0,
    pureGoldProducedPerDay: 0,
    pureGoldConsumedPerDay: 0,
    pureGoldNetPerDay: 0,
    originiumShardProducedPerDay: 0,
    originiumShardConsumedPerDay: 0,
    originiumShardNetPerDay: 0,
    dronesGeneratedPerDay: 0,
    dronesUsedPerDay: 0,
    dronesDiscardedPerDay: 0,
    orundumEconomy: null,
  }
}
