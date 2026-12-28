import type { ComparisonGoal } from './workspace-assistant'
import type { AppBuildMeta, LicenseConfig, OrundumEconomy } from './types'
import { commonCopy } from '../copy/zh-CN/common'
import { domainCopy } from '../copy/zh-CN/domain'
import { optimizeCopy } from '../copy/zh-CN/optimize'
import { v2Copy } from '../copy/zh-CN/v2'
import { CONFIG_PRESETS, cloneConfig, isVariableShiftScheduleEnabled, normalizeConfig, normalizeScheduleMode, parseShiftHours, valid252Products } from './config'
import { canonicalJson } from './crypto'

const copy = { common: commonCopy, domain: domainCopy, optimize: optimizeCopy, v2: v2Copy }


const SCENARIO_COMPARISON_MAX_SCENARIOS = 24
export const SCENARIO_COMPARISON_MAX_ADDITIONAL_CONFIGS = 3
const SCENARIO_COMPARISON_VERIFY_PER_COST = 3
const SCENARIO_PARETO_EPSILON = 0.01
export const SCENARIO_VARIABLE_SHIFT_CANDIDATE_LIMIT = 13

export type ScenarioLayout = '153' | '243' | '252' | '252-1' | '252-full' | '333'
type ComparisonLayout = ScenarioLayout | 'current'
export type ScenarioMaaSchedule = 'variable' | '8x3'
export type ScenarioDroneStrategy =
  | 'off'
  | 'auto'
  | 'inventory_balance'
  | 'lmd'
  | 'orundum'
  | 'pure_gold'
  | 'battle_record'
  | 'originium_shard'
type ScenarioScheduleMode = 'maa' | 'rotation'

export interface ScenarioProductionPlan {
  trading: {
    lmd: number;
    orundum: number;
  };
  manufacturing: {
    pureGold: number;
    battleRecord: number;
    originiumShard: number;
  };
}

interface ScenarioLayoutFactor {
  layout: ComparisonLayout;
  plans: ScenarioProductionPlan[];
}

export interface ScenarioCombinationFactors {
  layouts: ScenarioLayoutFactor[];
  maaSchedules: ScenarioMaaSchedule[];
  includeRotation: boolean;
  droneStrategies: ScenarioDroneStrategy[];
}

export type ScenarioVariant = 'current' | {
  layout: ComparisonLayout;
  plan: ScenarioProductionPlan | null;
  schedule: ScenarioMaaSchedule | 'rotation' | 'current';
  drone: ScenarioDroneStrategy | 'current';
}
export type ScenarioComparisonFactors = ScenarioCombinationFactors | { variants: ScenarioVariant[] }

interface ScenarioSkipSummary {
  code: 'duplicate' | 'missing_product';
  count: number;
  message: string;
  droneStrategy?: ScenarioDroneStrategy;
}

export interface ScenarioDefinition {
  id: string;
  label: string;
  config: LicenseConfig;
  layout: ComparisonLayout;
  productionPlan: ScenarioProductionPlan;
  scheduleMode: ScenarioScheduleMode;
  scheduleStrategy: ScenarioMaaSchedule | 'rotation' | 'current';
  shiftHours: number[];
  operationsPerDay: number;
  variableShiftFallback: boolean;
  droneStrategy: ScenarioDroneStrategy | 'current';
}

export interface ScenarioExpansion {
  rawCombinationCount: number;
  variableScenarioCount: number;
  scenarios: ScenarioDefinition[];
  skipped: ScenarioSkipSummary[];
}

interface ScenarioOrundumMetrics {
  sustainablePerDay: number;
  shortTermPerDay: number;
  hardLmdCostPerDay: number;
  opportunityCostSanityPerDay: number;
  inventoryDepletionDays: number | null;
  bottleneck: OrundumEconomy['bottleneck'];
  case: OrundumEconomy['case'];
  dailySanityBudget: number;
  monthlyCard: boolean;
}

export interface ScenarioMetrics {
  productionSanityPerDay: number;
  totalEfficiency: number;
  lmdPerDay: number;
  orundumPerDay: number;
  battleRecordPerDay: number;
  pureGoldProducedPerDay: number;
  pureGoldConsumedPerDay: number;
  pureGoldNetPerDay: number;
  originiumShardProducedPerDay: number;
  originiumShardConsumedPerDay: number;
  originiumShardNetPerDay: number;
  dronesGeneratedPerDay: number;
  dronesUsedPerDay: number;
  dronesDiscardedPerDay: number;
  orundumEconomy: ScenarioOrundumMetrics | null;
}

export interface ScenarioComparisonPoint extends ScenarioDefinition {
  status: 'succeeded' | 'failed';
  screening?: ScenarioMetrics;
  verified?: ScenarioMetrics;
  isFrontier: boolean;
  error?: string;
}

// Compare on one basis. A verified-only point cannot join a screening comparison.
export function comparableScenarios(input: ScenarioComparisonPoint[]) {
  const candidates = input.filter(point => point.status === 'succeeded' && (point.screening || point.verified))
  const allVerified = candidates.length > 0 && candidates.every(point => point.verified)
  const points = input.map(point => ({ ...point, verified: allVerified ? point.verified : undefined,
    isFrontier: candidates.length >= 2 && allVerified && point.status === 'succeeded' && point.isFrontier }))
  const available = points.filter(point => point.status === 'succeeded' && (point.verified ?? point.screening))
  return { points, available, allVerified }
}

export interface ScenarioComparisonResult {
  input?: { config: LicenseConfig; factors: ScenarioComparisonFactors };
  goal?: ComparisonGoal;
  kind: 'scenario_comparison';
  scenarioCount: number;
  screeningCount: number;
  verifiedCount: number;
  failedCount: number;
  rawCombinationCount: number;
  skipped: ScenarioSkipSummary[];
  points: ScenarioComparisonPoint[];
  frontierScenarioIds: string[];
  frontierBasis: 'fast_top_3_per_actual_operation_cost_then_layout_aware_verification' | 'all_goal_candidates_then_layout_aware_verification';
  warnings: string[];
  buildMeta: AppBuildMeta;
}

export const SCENARIO_LAYOUT_COUNTS: Record<ScenarioLayout, { trading: number; manufacturing: number }> = {
  '153': { trading: 1, manufacturing: 5 },
  '243': { trading: 2, manufacturing: 4 },
  '252': { trading: 2, manufacturing: 5 },
  '252-1': { trading: 2, manufacturing: 5 },
  '252-full': { trading: 2, manufacturing: 5 },
  '333': { trading: 3, manufacturing: 3 },
}

export const SCENARIO_LAYOUT_LABELS: Record<ComparisonLayout, string> = {
  current: copy.domain.scenarioCurrentLayout,
  '153': '153',
  '243': '243',
  '252': CONFIG_PRESETS['252']!.desc,
  '252-1': CONFIG_PRESETS['252-1']!.desc,
  '252-full': CONFIG_PRESETS['252-full']!.desc,
  '333': '333',
}

const SCHEDULES: Record<Exclude<ScenarioMaaSchedule, 'variable'>, number[]> = {
  '8x3': [8, 8, 8],
}

export const SCENARIO_DRONE_LABELS: Record<ScenarioDroneStrategy, string> = {
  off: copy.domain.lib_scenario_comparison_001,
  auto: copy.common.droneAutoEfficiency,
  inventory_balance: copy.common.droneAutoInventoryBalance,
  lmd: copy.domain.lib_scenario_comparison_003,
  orundum: copy.domain.lib_scenario_comparison_004,
  pure_gold: copy.domain.lib_scenario_comparison_005,
  battle_record: copy.domain.lib_scenario_comparison_006,
  originium_shard: copy.domain.lib_scenario_comparison_007,
}

export function getFixedScenarioProductionPlan(layout: ScenarioLayout): ScenarioProductionPlan | null {
  if (!layout.startsWith('252')) return null
  const requirements = CONFIG_PRESETS[layout]!.product_requirements
  return {
    trading: {
      lmd: requirements.trading_stations.LMD ?? 0,
      orundum: requirements.trading_stations.Orundum ?? 0,
    },
    manufacturing: {
      pureGold: requirements.manufacturing_stations['Pure Gold'] ?? 0,
      battleRecord: requirements.manufacturing_stations['Battle Record'] ?? 0,
      originiumShard: requirements.manufacturing_stations['Originium Shard'] ?? 0,
    },
  }
}

export function getCurrentScenarioProductionPlan(config: LicenseConfig): ScenarioProductionPlan {
  const trading = config.product_requirements.trading_stations
  const manufacturing = config.product_requirements.manufacturing_stations
  return {
    trading: { lmd: trading.LMD ?? 0, orundum: trading.Orundum ?? 0 },
    manufacturing: { pureGold: manufacturing['Pure Gold'] ?? 0, battleRecord: manufacturing['Battle Record'] ?? 0, originiumShard: manufacturing['Originium Shard'] ?? 0 },
  }
}

export function expandScenarioComparison(
  baseConfig: LicenseConfig,
  factors: ScenarioComparisonFactors,
): ScenarioExpansion {
  if (!valid252Products(baseConfig)) throw new Error(copy.domain.invalid252Products)
  if ('variants' in factors) return expandBoundScenarios(baseConfig, factors)
  validateFactors(factors)
  const scenarios: ScenarioDefinition[] = []
  const seen = new Set<string>()
  const skippedTargets = new Map<ScenarioDroneStrategy, number>()
  let duplicateCount = 0
  let rawCombinationCount = 0
  let variableScenarioCount = 0

  for (const layoutFactor of factors.layouts) {
    const current = layoutFactor.layout === 'current'
    const counts = current ? { trading: baseConfig.trading_stations_count, manufacturing: baseConfig.manufacturing_stations_count }
      : SCENARIO_LAYOUT_COUNTS[layoutFactor.layout as ScenarioLayout]
    const plans = current ? [getCurrentScenarioProductionPlan(baseConfig)] : layoutFactor.plans
    for (const plan of plans) {
      validateProductionPlan(layoutFactor.layout, plan, counts)
      for (const schedule of factors.maaSchedules) {
        for (const droneStrategy of factors.droneStrategies) {
          rawCombinationCount += 1
          if (!hasDroneTarget(plan, droneStrategy)) {
            skippedTargets.set(droneStrategy, (skippedTargets.get(droneStrategy) ?? 0) + 1)
            continue
          }
          const scenario = buildScenario(baseConfig, layoutFactor.layout, plan, schedule, droneStrategy)
          const added = addScenario(scenario, scenarios, seen)
          if (schedule === 'variable') variableScenarioCount += added
          duplicateCount += 1 - added
        }
      }
      if (factors.includeRotation) {
        rawCombinationCount += 1
        duplicateCount += 1 - addScenario(
          buildScenario(baseConfig, layoutFactor.layout, plan, 'rotation', 'off'),
          scenarios,
          seen,
        )
      }
    }
  }

  if (scenarios.length === 0) throw new Error(copy.domain.lib_scenario_comparison_008)
  if (scenarios.length > SCENARIO_COMPARISON_MAX_SCENARIOS) {
    throw new Error(`${copy.domain.lib_scenario_comparison_009}${scenarios.length}${copy.domain.lib_scenario_comparison_010}${SCENARIO_COMPARISON_MAX_SCENARIOS}${copy.domain.lib_scenario_comparison_011}`)
  }

  const skipped: ScenarioSkipSummary[] = [...skippedTargets.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([droneStrategy, count]) => ({
      code: 'missing_product' as const,
      count,
      droneStrategy,
      message: `${SCENARIO_DRONE_LABELS[droneStrategy]}${copy.domain.lib_scenario_comparison_012}`,
    }))
  if (duplicateCount > 0) {
    skipped.push({ code: 'duplicate', count: duplicateCount, message: copy.domain.lib_scenario_comparison_013 })
  }
  return { rawCombinationCount, variableScenarioCount, scenarios, skipped }
}

export function selectVerificationScenarioIds(points: ScenarioComparisonPoint[], goal?: ComparisonGoal): string[] {
  if (goal && points.length <= 3) return points.filter((point) => point.status === 'succeeded' && point.screening).map((point) => point.id)
  const groups = new Map<number, ScenarioComparisonPoint[]>()
  for (const point of points) {
    if (point.status !== 'succeeded' || !point.screening || point.operationsPerDay <= 0) continue
    const group = groups.get(point.operationsPerDay) ?? []
    group.push(point)
    groups.set(point.operationsPerDay, group)
  }
  return [...groups.entries()]
    .sort(([left], [right]) => left - right)
    .flatMap(([, group]) => group
      .sort((left, right) =>
        (right.screening?.productionSanityPerDay ?? 0) - (left.screening?.productionSanityPerDay ?? 0)
        || left.id.localeCompare(right.id),
      )
      .slice(0, SCENARIO_COMPARISON_VERIFY_PER_COST)
      .map((point) => point.id))
}

export function calculateVerifiedParetoIds(points: ScenarioComparisonPoint[]): string[] {
  const verified = points.filter((point) => point.status === 'succeeded' && point.verified)
  return verified
    .filter((candidate) => !verified.some((other) => other.id !== candidate.id && dominates(other, candidate)))
    .sort((left, right) => left.operationsPerDay - right.operationsPerDay
      || (left.verified?.productionSanityPerDay ?? 0) - (right.verified?.productionSanityPerDay ?? 0)
      || left.id.localeCompare(right.id))
    .map((point) => point.id)
}

export function freezeVariableScenarioConfig(
  config: LicenseConfig,
  shiftHours: number[],
  description: string,
): LicenseConfig {
  const next = JSON.parse(JSON.stringify(config)) as LicenseConfig
  next.schedule_mode = 'maa'
  next.shift_hours = [...shiftHours]
  next.desc = `${description}${copy.domain.lib_scenario_comparison_014}${formatShiftHours(shiftHours)}`
  next.variable_shift_schedule = {
    ...(next.variable_shift_schedule ?? {}),
    enable: false,
    enabled: false,
  }
  return next
}

export function formatShiftHours(hours: number[]): string {
  return hours.map((value) => `${Number(value.toFixed(2))}h`).join('-')
}

function dominates(left: ScenarioComparisonPoint, right: ScenarioComparisonPoint): boolean {
  const leftOutput = left.verified?.productionSanityPerDay ?? Number.NEGATIVE_INFINITY
  const rightOutput = right.verified?.productionSanityPerDay ?? Number.NEGATIVE_INFINITY
  const outputNoWorse = leftOutput + SCENARIO_PARETO_EPSILON >= rightOutput
  const costNoWorse = left.operationsPerDay <= right.operationsPerDay
  const outputStrictlyBetter = leftOutput > rightOutput + SCENARIO_PARETO_EPSILON
  const costStrictlyBetter = left.operationsPerDay < right.operationsPerDay
  return outputNoWorse && costNoWorse && (outputStrictlyBetter || costStrictlyBetter)
}

function validateFactors(factors: ScenarioCombinationFactors): void {
  assertExactKeys(factors, ['layouts', 'maaSchedules', 'includeRotation', 'droneStrategies'], copy.domain.lib_scenario_comparison_015)
  if (!factors || !Array.isArray(factors.layouts) || !Array.isArray(factors.maaSchedules) || !Array.isArray(factors.droneStrategies)) {
    throw new Error(copy.domain.lib_scenario_comparison_016)
  }
  if (typeof factors.includeRotation !== 'boolean') throw new Error(copy.domain.lib_scenario_comparison_017)
  if (factors.layouts.length === 0) throw new Error(copy.domain.lib_scenario_comparison_018)
  if (factors.maaSchedules.length === 0 && !factors.includeRotation) throw new Error(copy.domain.lib_scenario_comparison_019)
  if (factors.maaSchedules.length > 0 && factors.droneStrategies.length === 0) throw new Error(copy.domain.lib_scenario_comparison_020)
  const additionalConfigCount = factors.layouts.reduce((sum, layout) => sum + (layout.layout === 'current' ? 1 : layout.plans.length), 0)
  if (additionalConfigCount > SCENARIO_COMPARISON_MAX_ADDITIONAL_CONFIGS) {
    throw new Error(copy.domain.lib_scenario_comparison_040(SCENARIO_COMPARISON_MAX_ADDITIONAL_CONFIGS))
  }
  for (const layoutFactor of factors.layouts) {
    assertExactKeys(layoutFactor, ['layout', 'plans'], copy.domain.lib_scenario_comparison_021)
    if (!Array.isArray(layoutFactor.plans) || (layoutFactor.layout === 'current' ? layoutFactor.plans.length !== 0
      : !Object.prototype.hasOwnProperty.call(SCENARIO_LAYOUT_COUNTS, layoutFactor.layout) || layoutFactor.plans.length === 0)) {
      throw new Error(copy.domain.lib_scenario_comparison_022)
    }
  }
  if (factors.maaSchedules.some((value) => !['variable', '8x3'].includes(value))) {
    throw new Error(copy.domain.lib_scenario_comparison_023)
  }
  if (factors.droneStrategies.some((value) => !Object.prototype.hasOwnProperty.call(SCENARIO_DRONE_LABELS, value))) {
    throw new Error(copy.domain.lib_scenario_comparison_024)
  }
}

function validateProductionPlan(
  layout: ComparisonLayout,
  plan: ScenarioProductionPlan,
  counts: { trading: number; manufacturing: number },
): void {
  assertExactKeys(plan, ['trading', 'manufacturing'], `${layout}${copy.domain.lib_scenario_comparison_025}`)
  assertExactKeys(plan?.trading, ['lmd', 'orundum'], `${layout}${copy.domain.lib_scenario_comparison_026}`)
  assertExactKeys(plan?.manufacturing, ['pureGold', 'battleRecord', 'originiumShard'], `${layout}${copy.domain.lib_scenario_comparison_027}`)
  const values = [
    plan?.trading?.lmd,
    plan?.trading?.orundum,
    plan?.manufacturing?.pureGold,
    plan?.manufacturing?.battleRecord,
    plan?.manufacturing?.originiumShard,
  ]
  if (values.some((value) => !Number.isInteger(value) || value < 0 || value > 5)) {
    throw new Error(`${layout}${copy.domain.lib_scenario_comparison_028}`)
  }
  if (plan.trading.lmd + plan.trading.orundum !== counts.trading) {
    throw new Error(`${layout}${copy.domain.lib_scenario_comparison_029}${counts.trading}。`)
  }
  if (plan.manufacturing.pureGold + plan.manufacturing.battleRecord + plan.manufacturing.originiumShard !== counts.manufacturing) {
    throw new Error(`${layout}${copy.domain.lib_scenario_comparison_030}${counts.manufacturing}。`)
  }
  const fixedPlan = layout === 'current' ? null : getFixedScenarioProductionPlan(layout)
  if (fixedPlan && (
    plan.trading.lmd !== fixedPlan.trading.lmd
    || plan.trading.orundum !== fixedPlan.trading.orundum
    || plan.manufacturing.pureGold !== fixedPlan.manufacturing.pureGold
    || plan.manufacturing.battleRecord !== fixedPlan.manufacturing.battleRecord
    || plan.manufacturing.originiumShard !== fixedPlan.manufacturing.originiumShard
  )) {
    throw new Error(`${SCENARIO_LAYOUT_LABELS[layout]}：${copy.domain.scenario252FixedProduction}`)
  }
}

function assertExactKeys(value: unknown, allowed: string[], label: string): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label}${copy.domain.lib_scenario_comparison_031}`)
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key))
  if (unknown.length > 0) throw new Error(`${label}${copy.domain.lib_scenario_comparison_032}${unknown.sort().join('、')}。`)
}

function addScenario(
  scenario: ScenarioDefinition,
  scenarios: ScenarioDefinition[],
  seen: Set<string>,
): 0 | 1 {
  if (seen.has(scenario.id)) return 0
  seen.add(scenario.id)
  scenarios.push(scenario)
  return 1
}

function expandBoundScenarios(baseConfig: LicenseConfig, factors: { variants: ScenarioVariant[] }): ScenarioExpansion {
  assertExactKeys(factors, ['variants'], copy.domain.lib_scenario_comparison_015)
  if (!Array.isArray(factors.variants) || factors.variants.length === 0 || factors.variants.length > SCENARIO_COMPARISON_MAX_SCENARIOS) throw new Error(copy.domain.lib_scenario_comparison_008)
  const scenarios: ScenarioDefinition[] = []
  const seen = new Set<string>()
  const configurations = new Set<string>()
  let duplicates = 0
  for (const variant of factors.variants) {
    let scenario: ScenarioDefinition
    if (variant === 'current') {
      const mode = normalizeScheduleMode(baseConfig.schedule_mode)
      const hours = parseShiftHours(baseConfig.shift_hours) ?? [8, 8, 8]
      scenario = { id: 'current-baseline', label: `${copy.v2.comparison.currentBaseline} · ${currentScheduleLabel(baseConfig)}`, config: cloneConfig(baseConfig), layout: 'current',
        productionPlan: getCurrentScenarioProductionPlan(baseConfig), scheduleMode: mode === 'rotation' ? 'rotation' : 'maa',
        scheduleStrategy: 'current', droneStrategy: 'current', shiftHours: hours, operationsPerDay: isVariableShiftScheduleEnabled(baseConfig) ? 0 : hours.length, variableShiftFallback: false }
    } else {
      assertExactKeys(variant, ['layout', 'plan', 'schedule', 'drone'], copy.domain.lib_scenario_comparison_015)
      if (variant.plan === null && variant.layout !== 'current') throw new Error(copy.v2.comparison.missingPlan)
      const plan = variant.plan ?? getCurrentScenarioProductionPlan(baseConfig)
      if (variant.schedule === 'rotation' && variant.drone !== 'off' && variant.drone !== 'current') throw new Error(copy.v2.comparison.rotationWithoutDrones)
      const config = variant.layout === 'current' ? { ...baseConfig, product_requirements: {
        trading_stations: compactCounts({ LMD: plan.trading.lmd, Orundum: plan.trading.orundum }),
        manufacturing_stations: compactCounts({ 'Pure Gold': plan.manufacturing.pureGold, 'Battle Record': plan.manufacturing.battleRecord, 'Originium Shard': plan.manufacturing.originiumShard }),
      } } : baseConfig
      const expansion = expandScenarioComparison(config, {
        layouts: [{ layout: variant.layout, plans: variant.layout === 'current' ? [] : [plan] }],
        maaSchedules: variant.schedule === 'rotation' ? [] : [variant.schedule === 'current' ? '8x3' : variant.schedule], includeRotation: variant.schedule === 'rotation', droneStrategies: [variant.drone === 'current' ? 'off' : variant.drone],
      })
      scenario = expansion.scenarios[0]!
      const inherited = cloneConfig(baseConfig)
      if (variant.plan === null) {
        scenario.config.product_requirements = inherited.product_requirements
        scenario.config.allow_product_rebalance = inherited.allow_product_rebalance
        scenario.config.auto_balance_source = inherited.auto_balance_source
      }
      if (variant.schedule === 'current') {
        scenario.config.schedule_mode = inherited.schedule_mode
        scenario.config.shift_hours = inherited.shift_hours
        scenario.config.variable_shift_schedule = inherited.variable_shift_schedule
        scenario.scheduleStrategy = 'current'
        scenario.scheduleMode = normalizeScheduleMode(inherited.schedule_mode) === 'rotation' ? 'rotation' : 'maa'
        scenario.shiftHours = parseShiftHours(inherited.shift_hours) ?? [8, 8, 8]
        scenario.operationsPerDay = isVariableShiftScheduleEnabled(inherited) ? 0 : scenario.shiftHours.length
      }
      if (variant.drone === 'current') {
        scenario.config.drones = inherited.drones
        scenario.droneStrategy = 'current'
        const products = { ...scenario.config.product_requirements.trading_stations, ...scenario.config.product_requirements.manufacturing_stations }
        if (inherited.drones?.enable && !inherited.drones.auto && inherited.drones.targets.some((target) => !(products[target] > 0))) throw new Error(copy.v2.comparison.currentDroneMissingProduct)
      }
      if (scenario.scheduleMode === 'rotation' && scenario.config.drones?.enable) throw new Error(copy.v2.comparison.rotationWithoutDrones)
      scenario.id = `${scenario.id}-${variant.plan === null ? 'inherit' : 'fixed'}-${variant.schedule}-${variant.drone}`
      const schedule = variant.schedule === 'current' ? currentScheduleLabel(inherited) : scenarioScheduleLabel(variant.schedule)
      scenario.label = `${productionPlanLabel(variant.layout, plan)} · ${schedule} · ${variant.drone === 'current' ? copy.v2.comparison.currentDrones : SCENARIO_DRONE_LABELS[variant.drone]}`
      scenario.config.desc = scenario.label
    }
    const normalized = normalizeConfig(scenario.config)
    if (!isVariableShiftScheduleEnabled(normalized)) delete normalized.variable_shift_schedule
    normalized.product_requirements = { trading_stations: compactCounts(normalized.product_requirements.trading_stations), manufacturing_stations: compactCounts(normalized.product_requirements.manufacturing_stations) }
    const { desc: _description, ...config } = normalized
    const fingerprint = canonicalJson(config)
    if (seen.has(fingerprint)) { duplicates++; continue }
    seen.add(fingerprint)
    configurations.add(canonicalJson([scenario.layout, scenario.productionPlan]))
    scenarios.push(scenario)
  }
  if (configurations.size > SCENARIO_COMPARISON_MAX_ADDITIONAL_CONFIGS) throw new Error(copy.domain.lib_scenario_comparison_validation_012(SCENARIO_COMPARISON_MAX_ADDITIONAL_CONFIGS))
  return { rawCombinationCount: factors.variants.length, variableScenarioCount: scenarios.filter((scenario) => isVariableShiftScheduleEnabled(scenario.config)).length,
    scenarios, skipped: duplicates ? [{ code: 'duplicate', count: duplicates, message: copy.domain.lib_scenario_comparison_013 }] : [] }
}

function currentScheduleLabel(config: LicenseConfig): string {
  if (isVariableShiftScheduleEnabled(config)) return copy.v2.comparison.currentAutoSchedule
  const hours = (parseShiftHours(config.shift_hours) ?? [8, 8, 8]).join('/')
  return normalizeScheduleMode(config.schedule_mode) === 'rotation' ? copy.v2.comparison.currentRotation(hours) : copy.v2.comparison.currentSchedule(hours)
}

function buildScenario(
  baseConfig: LicenseConfig,
  layout: ComparisonLayout,
  plan: ScenarioProductionPlan,
  scheduleStrategy: ScenarioMaaSchedule | 'rotation',
  droneStrategy: ScenarioDroneStrategy,
): ScenarioDefinition {
  const scheduleMode: ScenarioScheduleMode = scheduleStrategy === 'rotation' ? 'rotation' : 'maa'
  const shifts = scheduleStrategy === 'rotation'
    ? [12, 12]
    : scheduleStrategy === 'variable'
      ? [8, 8, 8]
      : [...SCHEDULES[scheduleStrategy]]
  const config = JSON.parse(JSON.stringify(baseConfig)) as LicenseConfig
  if (layout !== 'current') {
    const counts = SCENARIO_LAYOUT_COUNTS[layout]
    const preset = CONFIG_PRESETS[layout]
    config.layout = preset?.layout ?? `${counts.trading}-${counts.manufacturing}-3`
    delete config.trading_station_levels
    delete config.manufacturing_station_levels
    delete config.station_products
    delete config.facility_layout
    if (preset?.trading_station_levels) config.trading_station_levels = [...preset.trading_station_levels]
    if (preset?.manufacturing_station_levels) config.manufacturing_station_levels = [...preset.manufacturing_station_levels]
    config.trading_stations_count = counts.trading
    config.manufacturing_stations_count = counts.manufacturing
    config.product_requirements = {
      trading_stations: compactCounts({ LMD: plan.trading.lmd, Orundum: plan.trading.orundum }),
      manufacturing_stations: compactCounts({
        'Pure Gold': plan.manufacturing.pureGold,
        'Battle Record': plan.manufacturing.battleRecord,
        'Originium Shard': plan.manufacturing.originiumShard,
      }),
    }
  }
  config.desc = `${productionPlanLabel(layout, plan)} · ${scenarioScheduleLabel(scheduleStrategy)}`
  config.schedule_mode = scheduleStrategy === 'variable' ? 'variable' : scheduleMode
  config.shift_hours = shifts
  delete config.auto_balance_source
  delete config.allow_product_rebalance
  if (scheduleStrategy === 'variable') {
    config.variable_shift_schedule = {
      enable: true,
      max_shifts: 4,
      shift_step_minutes: 60,
      min_low_hours: 3,
      beam_width: 4,
      trace_variable_shifts: false,
      trace_mood_cycle: false,
    }
  } else {
    delete config.variable_shift_schedule
  }
  if (scheduleMode === 'rotation') {
    config.Fiammetta = { enable: false }
    config.drones = { enable: false, auto: false, order: 'pre', targets: [] }
  } else {
    config.drones = buildDroneConfig(droneStrategy)
  }

  const planId = `t${plan.trading.lmd}-${plan.trading.orundum}-m${plan.manufacturing.pureGold}-${plan.manufacturing.battleRecord}-${plan.manufacturing.originiumShard}`
  const id = `${layout}-${planId}-${scheduleStrategy}-${droneStrategy}`
  return {
    id,
    label: `${productionPlanLabel(layout, plan)} · ${scenarioScheduleLabel(scheduleStrategy)} · ${SCENARIO_DRONE_LABELS[droneStrategy]}`,
    config,
    layout,
    productionPlan: JSON.parse(JSON.stringify(plan)) as ScenarioProductionPlan,
    scheduleMode,
    scheduleStrategy,
    shiftHours: shifts,
    operationsPerDay: scheduleStrategy === 'variable' ? 0 : shifts.length,
    variableShiftFallback: false,
    droneStrategy,
  }
}

function hasDroneTarget(plan: ScenarioProductionPlan, strategy: ScenarioDroneStrategy): boolean {
  if (strategy === 'off' || strategy === 'auto' || strategy === 'inventory_balance') return true
  return ({
    lmd: plan.trading.lmd,
    orundum: plan.trading.orundum,
    pure_gold: plan.manufacturing.pureGold,
    battle_record: plan.manufacturing.battleRecord,
    originium_shard: plan.manufacturing.originiumShard,
  })[strategy] > 0
}

function buildDroneConfig(strategy: ScenarioDroneStrategy): NonNullable<LicenseConfig['drones']> {
  if (strategy === 'off') return { enable: false, auto: false, order: 'pre', targets: [] }
  if (strategy === 'auto' || strategy === 'inventory_balance') {
    return { enable: true, auto: true, auto_strategy: strategy === 'auto' ? 'efficiency' : 'inventory_balance', order: 'pre', targets: [] }
  }
  const product = ({
    lmd: 'LMD',
    orundum: 'Orundum',
    pure_gold: 'Pure Gold',
    battle_record: 'Battle Record',
    originium_shard: 'Originium Shard',
  } as const)[strategy]
  return { enable: true, auto: false, order: 'pre', targets: [product] }
}

function compactCounts(counts: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(counts).filter(([, value]) => value > 0))
}

function productionPlanLabel(layout: ComparisonLayout, plan: ScenarioProductionPlan): string {
  return `${SCENARIO_LAYOUT_LABELS[layout]}${copy.domain.lib_scenario_comparison_033}${plan.trading.lmd}${copy.domain.lib_scenario_comparison_034}${plan.trading.orundum}${copy.domain.lib_scenario_comparison_035}${plan.manufacturing.pureGold}${copy.domain.lib_scenario_comparison_036}${plan.manufacturing.battleRecord}${copy.domain.lib_scenario_comparison_037}${plan.manufacturing.originiumShard}`
}

export function scenarioScheduleLabel(strategy: ScenarioMaaSchedule | 'rotation'): string {
  if (strategy === 'variable') return copy.domain.lib_scenario_comparison_038
  if (strategy === '8x3') return copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_002
  return copy.domain.lib_scenario_comparison_039
}
