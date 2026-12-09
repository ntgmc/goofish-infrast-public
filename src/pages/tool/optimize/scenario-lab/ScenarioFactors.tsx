import type {
  ScenarioDroneStrategy,
  ScenarioLayout,
  ScenarioMaaSchedule,
  ScenarioProductionPlan,
} from '../../../../lib/scenario-comparison'
import { copy } from '../../../../copy/index'

export const LAYOUTS: Array<{ id: ScenarioLayout; trading: number; manufacturing: number }> = [
  { id: '153', trading: 1, manufacturing: 5 },
  { id: '243', trading: 2, manufacturing: 4 },
  { id: '252', trading: 2, manufacturing: 5 },
  { id: '252-1', trading: 2, manufacturing: 5 },
  { id: '252-full', trading: 2, manufacturing: 5 },
  { id: '333', trading: 3, manufacturing: 3 },
]

export const SCHEDULES: Array<{ id: ScenarioMaaSchedule; label: string }> = [
  { id: 'variable', label: copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_001 },
  { id: '8x3', label: copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_002 },
]

export const DRONES: Array<{ id: ScenarioDroneStrategy; label: string }> = [
  { id: 'auto', label: copy.common.droneAutoEfficiency },
  { id: 'inventory_balance', label: copy.common.droneAutoInventoryBalance },
  { id: 'lmd', label: copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_006 },
  { id: 'orundum', label: copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_007 },
  { id: 'pure_gold', label: copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_008 },
  { id: 'battle_record', label: copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_009 },
  { id: 'originium_shard', label: copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_010 },
]

export function buildPlan(
  layout: { trading: number; manufacturing: number },
  orundum: number,
  originiumShard: number,
  pureGold: number,
): ScenarioProductionPlan {
  return {
    trading: { lmd: layout.trading - orundum, orundum },
    manufacturing: {
      pureGold,
      battleRecord: layout.manufacturing - originiumShard - pureGold,
      originiumShard,
    },
  }
}

export function planLabel(plan: ScenarioProductionPlan): string {
  return `${copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_028}${plan.trading.lmd}${copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_029}${plan.trading.orundum}${copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_030}${plan.manufacturing.pureGold}${copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_031}${plan.manufacturing.battleRecord}${copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_032}${plan.manufacturing.originiumShard}`
}

export function planKey(plan: ScenarioProductionPlan): string {
  return `${plan.trading.lmd}-${plan.trading.orundum}-${plan.manufacturing.pureGold}-${plan.manufacturing.battleRecord}-${plan.manufacturing.originiumShard}`
}
