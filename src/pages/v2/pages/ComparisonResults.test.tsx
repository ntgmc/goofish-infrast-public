// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { copy } from '../../../copy'
import { CONFIG_PRESETS } from '../../../lib/config'
import { expandScenarioComparison, type ScenarioComparisonResult, type ScenarioMetrics } from '../../../lib/scenario-comparison'
import ComparisonResults from './ComparisonResults'

afterEach(cleanup)
const text = copy.v2.comparison
function metrics(value: number): ScenarioMetrics {
  return { productionSanityPerDay: value, totalEfficiency: 1, lmdPerDay: value, orundumPerDay: 0, battleRecordPerDay: value,
    pureGoldProducedPerDay: 0, pureGoldConsumedPerDay: 0, pureGoldNetPerDay: 0,
    originiumShardProducedPerDay: 0, originiumShardConsumedPerDay: 0, originiumShardNetPerDay: 0,
    dronesGeneratedPerDay: 0, dronesUsedPerDay: 0, dronesDiscardedPerDay: 0, orundumEconomy: null }
}
function result(complete: boolean): ScenarioComparisonResult {
  const scenarios = expandScenarioComparison(CONFIG_PRESETS['243']!, { variants: ['current', { layout: 'current', plan: null, schedule: 'current', drone: 'off' }] }).scenarios
  return { kind: 'scenario_comparison', scenarioCount: 2, screeningCount: 2, verifiedCount: complete ? 2 : 1, failedCount: 0,
    rawCombinationCount: 2, skipped: [], warnings: [], frontierScenarioIds: [scenarios[0].id],
    frontierBasis: 'fast_top_3_per_actual_operation_cost_then_layout_aware_verification',
    buildMeta: { frontend_version: 'test', backend_version: 'test', data_version: 'test', generated_at: '2026-12-08T00:00:00Z', source_summary: '' },
    points: scenarios.map((scenario, i) => ({ ...scenario, label: `方案${i + 1}`, status: 'succeeded', isFrontier: i === 0,
      screening: metrics((i + 1) * 100), ...(i === 0 || complete ? { verified: metrics(i === 0 ? 900 : 300) } : {}) })),
  }
}

it('uses screening for every row and delta while any successful candidate lacks verification', () => {
  render(<ComparisonResults result={result(false)} disabled={false} onApply={vi.fn()} />)
  expect(screen.getByText(new RegExp(text.screeningBasis))).toBeInTheDocument()
  const table = within(screen.getByRole('region', { name: text.results })).getByRole('table')
  const rows = within(table).getAllByRole('row')
  expect(rows[1]).toHaveTextContent('方案2')
  expect(rows[1]).toHaveTextContent('200')
  expect(rows[1]).toHaveTextContent('+100')
  expect(rows[2]).toHaveTextContent('100')
  expect(table).not.toHaveTextContent('900')
  expect(table).not.toHaveTextContent(text.recommended)
})

it('does not recommend a lone survivor and keeps the saved skip reasons visible', () => {
  const data = result(true)
  data.points[1].status = 'failed'
  data.failedCount = 1
  data.verifiedCount = 1
  data.skipped = [{ code: 'duplicate', message: '重复组合已合并', count: 2 }]
  render(<ComparisonResults result={data} disabled={false} onApply={vi.fn()} />)
  expect(screen.getByText(text.insufficientResults)).toBeVisible()
  expect(screen.getByText(/重复组合已合并/)).toBeVisible()
  expect(screen.queryByRole('combobox', { name: text.baseline })).not.toBeInTheDocument()
  expect(screen.getByRole('table')).not.toHaveTextContent(text.recommended)
})

it('shows website configuration changes and only applies the selected saved configuration', () => {
  const onApply = vi.fn()
  const data = result(true)
  const current = { ...CONFIG_PRESETS['243']!, shift_hours: [12, 6, 6], trading_station_levels: [2, 2], variable_shift_schedule: { enable: true } }
  render(<ComparisonResults result={data} currentConfig={current} disabled={false} onApply={onApply} />)
  expect(screen.getByText(text.applyChanges)).toBeVisible()
  expect(screen.getByText(/开启 → 关闭/)).toBeVisible()
  expect(screen.getByText(/12 \/ 6 \/ 6 → 8 \/ 8 \/ 8/)).toBeVisible()
  expect(onApply).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: text.apply }))
  expect(onApply).toHaveBeenCalledOnce()
  expect(onApply).toHaveBeenCalledWith(data.points[0].config)
})

it('uses verified results consistently once all candidates are verified and restores the saved goal', () => {
  const data = { ...result(true), goal: { metrics: ['experience'] as const, priority: 'experience' as const } }
  render(<ComparisonResults result={{ ...data, goal: { ...data.goal, metrics: [...data.goal.metrics] } }} disabled={false} onApply={vi.fn()} />)
  expect(screen.getByText(new RegExp(text.verifiedBasis))).toBeInTheDocument()
  const table = within(screen.getByRole('region', { name: text.results })).getByRole('table')
  const rows = within(table).getAllByRole('row')
  expect(rows[1]).toHaveTextContent('方案1')
  expect(rows[1]).toHaveTextContent('900,000')
  expect(rows[2]).toHaveTextContent('300,000')
  expect(rows[2]).toHaveTextContent('-600,000')
})
