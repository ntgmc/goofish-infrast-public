import { createHash } from 'node:crypto'
import type { ScenarioComparisonResult } from '../../../src/lib/scenario-comparison'
import type { OptimizeResult } from '../../../src/lib/types'
import { inventoryDepletionWarnings } from '../../../src/lib/inventory-warnings'
import { getUpgradePaybackDays } from '../../../src/lib/upgrade-suggestion-roi'
import { toOptimizerOperator } from '../../../src/lib/operator-rarity'
import { attachTrainingCostsToUpgradeSuggestions } from '../../handlers/training-cost'
import type { OptimizeJobRecord } from '../../storage/optimize-job-store'
import { getProfileById } from '../../storage/user-store'
import {
  requireRegisteredOptimizerPort,
  OptimizerExecutionError,
  type OptimizeExecutionContext,
  type OptimizerPort,
} from './optimizer-port'
import {
  normalizePersistedOptimizationJobPayload,
  type OptimizationJobPayload,
} from './shared'
import { parseOptimizationJobResult } from './runtime-contracts'
import { observeOptimizationExecution } from './execution-observation'

export type OptimizationJobExecutionResult = OptimizeResult | ScenarioComparisonResult

export async function executeOptimizationJobWithPort(
  job: OptimizeJobRecord,
  context: OptimizeExecutionContext,
  port: OptimizerPort,
): Promise<OptimizationJobExecutionResult> {
  return observeOptimizationExecution(job, context, (observedContext) => executeJob(job, observedContext, port))
}

async function executeJob(
  job: OptimizeJobRecord,
  context: OptimizeExecutionContext,
  port: OptimizerPort,
): Promise<OptimizationJobExecutionResult> {
  let payload: OptimizationJobPayload
  try {
    payload = normalizePersistedOptimizationJobPayload(job.payload_json)
  } catch (error) {
    throw new OptimizerExecutionError({
      code: 'invalid_job_payload',
      kind: 'validation',
      retryable: false,
      publicMessage: '任务数据版本无效，请重新提交任务。',
      internalMessage: error instanceof Error ? error.message : String(error),
    })
  }
  const dispatchedResult = await dispatchOptimizationJobPayload(payload, context, port)
  const result = await enrichScheduleTrainingCosts(payload, dispatchedResult, context)
  return validateOptimizerResult(payload, result)
}

function validateOptimizerResult(payload: OptimizationJobPayload, result: unknown): OptimizationJobExecutionResult {
  try {
    return parseOptimizationJobResult(payload, result)
  } catch (error) {
    throw new OptimizerExecutionError({
      code: 'invalid_optimizer_result',
      kind: 'validation',
      retryable: false,
      publicMessage: '优化器返回了无效结果，请联系支持并提供任务编号。',
      internalMessage: error instanceof Error ? error.message : String(error),
    })
  }
}

async function enrichScheduleTrainingCosts(
  payload: OptimizationJobPayload,
  result: OptimizationJobExecutionResult,
  context: OptimizeExecutionContext,
): Promise<OptimizationJobExecutionResult> {
  if ('kind' in payload) return result
  const scheduleResult = result as OptimizeResult
  if (!scheduleResult.upgrade_suggestions) return scheduleResult
  const suggestions = scheduleResult.upgrade_suggestions.map((suggestion) => ({
    ...suggestion,
    suggestion_id: createSuggestionId(suggestion),
  }))
  const resultWithSuggestionIds = { ...scheduleResult, upgrade_suggestions: suggestions }
  if (!payload.request.include_upgrade_suggestions || !payload.request.upgrade_suggestions_allowed) {
    return resultWithSuggestionIds
  }
  if (suggestions.length === 0) return scheduleResult

  await context.reportStage?.('persisting_result')
  const profile = payload.activeProfileId
    ? await getProfileById(payload.activeProfileId).catch(() => null)
    : null
  const enriched = await attachTrainingCostsToUpgradeSuggestions({
    suggestions,
    operators: payload.operators,
    profile,
  })
  return {
    ...resultWithSuggestionIds,
    upgrade_suggestions: (enriched as typeof suggestions).map((suggestion) => suggestion.roi ? {
      ...suggestion,
      roi: { ...suggestion.roi, payback_days: getUpgradePaybackDays(suggestion) },
    } : suggestion),
  }
}

function createSuggestionId(suggestion: NonNullable<OptimizeResult['upgrade_suggestions']>[number]): string {
  const identity = suggestion.type === 'single'
    ? {
      type: suggestion.type,
      id: suggestion.id ?? null,
      name: suggestion.name,
      current: suggestion.current,
      target: suggestion.target,
      specialType: suggestion.specialType ?? null,
    }
    : {
      type: suggestion.type,
      ops: suggestion.ops.map((operator) => ({
        id: operator.id ?? null,
        name: operator.name,
        current: operator.current ?? operator.current_elite ?? null,
        target: operator.target ?? operator.target_elite ?? null,
      })).sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right))),
      specialType: suggestion.specialType ?? null,
    }
  return `upgrade-${createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0, 20)}`
}

export async function executeRegisteredOptimizationJob(
  job: OptimizeJobRecord,
  context: OptimizeExecutionContext,
): Promise<OptimizationJobExecutionResult> {
  return executeOptimizationJobWithPort(job, context, requireRegisteredOptimizerPort())
}

async function dispatchOptimizationJobPayload(
  payload: OptimizationJobPayload,
  context: OptimizeExecutionContext,
  port: OptimizerPort,
): Promise<OptimizationJobExecutionResult> {
  if (!('kind' in payload)) {
    if (payload.request.manual_schedule && !port.supportsManualScheduleSimulation) {
      throw new OptimizerExecutionError({
        code: 'manual_simulation_unavailable', kind: 'permanent', retryable: false,
        publicMessage: '手动排班测算暂时不可用，请稍后重试。',
        internalMessage: 'OptimizerPort does not support manual schedule simulation.',
      })
    }
    const solverPayload = { ...payload, operators: payload.operators.map(toOptimizerOperator) }
    const result = validateOptimizerResult(payload, await port.executeSchedule(solverPayload, context)) as OptimizeResult
    const inventoryWarnings = inventoryDepletionWarnings(result.intermediate_depletion)
    if (inventoryWarnings.length > 0) result.inventory_warnings = inventoryWarnings
    else delete result.inventory_warnings
    if (payload.effectiveConfig.facility_layout) {
      result.facility_layout = [...payload.effectiveConfig.facility_layout]
    } else {
      delete result.facility_layout
    }
    for (const plan of result.plans) {
      for (const [roomType, levels] of [
        ['trading', payload.effectiveConfig.trading_station_levels],
        ['manufacture', payload.effectiveConfig.manufacturing_station_levels],
      ] as const) {
        if (!levels) continue
        for (const [index, room] of (plan.rooms[roomType] ?? []).entries()) {
          if (levels[index] !== undefined) room.level = levels[index]
        }
      }
    }
    return result
  }
  switch (payload.kind) {
    case 'scenario_comparison':
      return port.executeScenarioComparison({ ...payload, operators: payload.operators.map(toOptimizerOperator) }, context)
  }
}
