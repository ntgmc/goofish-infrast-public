import { CONFIG_PRESETS } from '../../src/lib/config'
import { expandScenarioComparison, type ScenarioComparisonResult } from '../../src/lib/scenario-comparison'

const config = CONFIG_PRESETS['243']!
const factors = { variants: ['current', ...(['off', 'lmd', 'pure_gold'] as const).map(drone => ({ layout: 'current' as const, plan: null, schedule: 'current' as const, drone }))] } as const

export function comparisonPayload(codeHash: string, activeProfileId = 'profile-1') {
  return { version: 3, kind: 'scenario_comparison', submittedAt: 1, activeProfileId, effectiveConfig: config, factors,
    operators: [{ id: 'op-1', name: 'Operator', own: true, elite: 2, rarity: 6 }], cdkUsageRef: { code_hash: codeHash },
    estimate: { estimated_duration_ms: 2_000, estimate_bucket: 'scenario_comparison', estimate_source: 'fallback_p95', estimate_sample_count: 0 } }
}

export function scenarioResult(states = 'ss'): ScenarioComparisonResult {
  const scenarios = expandScenarioComparison(config, { variants: [...factors.variants] }).scenarios
  const points: ScenarioComparisonResult['points'] = scenarios.slice(0, states.length).map((scenario, index) => {
    const metrics = { productionSanityPerDay: index + 1, totalEfficiency: 1, lmdPerDay: 0, orundumPerDay: 0, battleRecordPerDay: 0,
      pureGoldProducedPerDay: 0, pureGoldConsumedPerDay: 0, pureGoldNetPerDay: 0,
      originiumShardProducedPerDay: 0, originiumShardConsumedPerDay: 0, originiumShardNetPerDay: 0,
      dronesGeneratedPerDay: 0, dronesUsedPerDay: 0, dronesDiscardedPerDay: 0, orundumEconomy: null }
    return { ...scenario, isFrontier: false, status: states[index] === 'f' ? 'failed' as const : 'succeeded' as const,
      ...(states[index] === 'v' ? { verified: metrics } : { screening: metrics }) }
  })
  return { kind: 'scenario_comparison', scenarioCount: points.length, rawCombinationCount: scenarios.length,
    screeningCount: points.filter(p => p.screening).length, verifiedCount: points.filter(p => p.verified).length,
    failedCount: points.filter(p => p.status === 'failed').length, points, skipped: [], frontierScenarioIds: [], warnings: [],
    frontierBasis: 'fast_top_3_per_actual_operation_cost_then_layout_aware_verification',
    buildMeta: { frontend_version: '1', backend_version: '1', data_version: '1', generated_at: '2026-07-31T00:00:00.000Z', source_summary: 'test' } }
}
