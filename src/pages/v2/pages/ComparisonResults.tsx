import { useState } from 'react'
import { copy, CURRENT_LOCALE } from '../../../copy'
import { isVariableShiftScheduleEnabled, normalizeConfig, parseShiftHours } from '../../../lib/config'
import { canonicalJson } from '../../../lib/crypto'
import { describeConfigDiff } from '../../../lib/workspace-history'
import type { LicenseConfig } from '../../../lib/types'
import type { ScenarioComparisonPoint, ScenarioComparisonResult } from '../../../lib/scenario-comparison'
import type { ComparisonGoal } from '../../../lib/workspace-assistant'
import ScenarioParetoChart from '../../tool/optimize/scenario-lab/ScenarioParetoChart'
import { Facts, Notice, SectionTitle } from '../components/WorkspaceUI'

const text = copy.v2.comparison
const legacy = copy.optimize
const productionColumns = [
  { key: 'lmdPerDay', label: text.lmd },
  { key: 'battleRecordPerDay', label: text.experience },
  { key: 'orundumPerDay', label: text.orundum },
  { key: 'pureGoldProducedPerDay', label: text.gold },
  { key: 'originiumShardProducedPerDay', label: text.shard },
] as const
const sanityColumns = [{ key: 'productionSanityPerDay', label: text.sanity }] as const
type MetricKey = (typeof productionColumns)[number]['key'] | 'productionSanityPerDay' | 'operationsPerDay'

const goalMetricKeys = { lmd: 'lmdPerDay', experience: 'battleRecordPerDay', orundum: 'orundumPerDay', sanity: 'productionSanityPerDay', operations: 'operationsPerDay' } as const
export const comparisonMetricLabels = { lmd: text.lmd, experience: text.experience, orundum: text.orundum, sanity: text.sanity, operations: text.operations }

export default function ComparisonResults({ result, goal: requestedGoal, currentConfig, disabled, onApply }: {
  result: ScenarioComparisonResult
  goal?: ComparisonGoal | null
  currentConfig?: LicenseConfig
  disabled: boolean
  onApply: (config: LicenseConfig) => void
}) {
  const goal = result.goal ?? requestedGoal
  const candidates = result.points.filter(point => point.status === 'succeeded' && (point.screening || point.verified))
  const allVerified = candidates.length > 0 && candidates.every(point => point.verified)
  const points = result.points.map(point => ({ ...point, verified: allVerified ? point.verified : undefined,
    isFrontier: candidates.length >= 2 && allVerified && point.status === 'succeeded' && point.isFrontier }))
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [baselineId, setBaselineId] = useState<string | null>(null)
  const [production, setProduction] = useState(Boolean(goal?.metrics.some((metric) => metric === 'lmd' || metric === 'experience' || metric === 'orundum')))
  const [sort, setSort] = useState<{ key: MetricKey; ascending: boolean } | null>(null)
  const available = points.filter((point) => point.status === 'succeeded' && (point.verified ?? point.screening))
  const selected = points.find((point) => point.id === selectedId)
    ?? available.find((point) => point.isFrontier) ?? available[0] ?? points[0]
  const baseline = available.length < 2 ? undefined : available.find((point) => point.id === baselineId) ?? available.find((point) => point.id === 'current-baseline') ?? available[0]
  const columns = production ? productionColumns : sanityColumns
  const sorted = [...points].sort((a, b) => {
    const key = sort?.key ?? (goal?.priority ? goalMetricKeys[goal.priority] : 'productionSanityPerDay')
    const aValue = metricValue(a, key)
    const bValue = metricValue(b, key)
    if (aValue == null || bValue == null) return aValue == null ? (bValue == null ? 0 : 1) : -1
    if (sort) return (aValue - bValue) * (sort.ascending ? 1 : -1)
    return (goal?.priority ? 0 : Number(b.isFrontier) - Number(a.isFrontier)) || (goal?.priority === 'operations' ? aValue - bValue : bValue - aValue)
  })
  const changeSort = (key: MetricKey) => setSort((current) => ({
    key, ascending: current?.key === key ? !current.ascending : key === 'operationsPerDay',
  }))

  return <section className="v2-comparison-outcome">
    <SectionTitle title={text.results} description={baseline ? text.resultsHelp : undefined} />
    <p className="v2-muted">{text.resultBasis(result.buildMeta.data_version)}</p>
    <Facts items={[[text.count, result.scenarioCount], [text.available, available.length], [text.verified, result.verifiedCount], [text.failed, result.failedCount]]} />
    {result.skipped.length > 0 && <ul className="v2-muted">{result.skipped.map(item => <li key={`${item.code}:${item.droneStrategy}`}>{text.skippedItem(item.message, item.count)}</li>)}</ul>}
    {available.length < 2 ? <Notice>{text.insufficientResults}</Notice> : goal && <GoalAdvice points={available} goal={goal} onSelect={setSelectedId} />}
    <div className="v2-comparison-toolbar">
      <div className="v2-view-switch" role="group" aria-label={text.display}>
        <button type="button" aria-pressed={!production} onClick={() => { setProduction(false); setSort(null) }}>{text.sanity}</button>
        <button type="button" aria-pressed={production} onClick={() => { setProduction(true); setSort(null) }}>{text.production}</button>
      </div>
      {baseline && <label className="v2-field"><span>{text.baseline}</span>
        <select className="v2-input" aria-label={text.baseline} value={baseline.id} onChange={(event) => setBaselineId(event.target.value)}>
          {available.map((point) => <option key={point.id} value={point.id}>{point.label}</option>)}
        </select>
      </label>}
    </div>
    {available.length >= 2 && <p className="v2-muted">{text.daily} · {allVerified ? text.verifiedBasis : text.screeningBasis}</p>}
    <div className="v2-comparison-table" role="region" aria-label={text.results} tabIndex={0}>
      <table>
        <thead><tr><th scope="col">{text.scheme}</th>
          {[{ key: 'operationsPerDay' as const, label: text.operations }, ...columns].map((column) => <th scope="col" key={column.key} aria-sort={sort?.key === column.key ? sort.ascending ? 'ascending' : 'descending' : 'none'}>
            <button type="button" onClick={() => changeSort(column.key)}>{column.label}{sort?.key === column.key ? sort.ascending ? ' ↑' : ' ↓' : ''}</button>
          </th>)}
        </tr></thead>
        <tbody>{sorted.map((point) => <tr key={point.id} data-selected={point.id === selected?.id}>
          <th scope="row"><button type="button" aria-pressed={point.id === selected?.id} onClick={() => setSelectedId(point.id)}>
            <strong>{point.label}</strong>
            <small>{point.status === 'failed' ? text.failed : point.verified ? text.verified : text.estimated}{point.isFrontier ? ` · ${text.recommended}` : ''}{point.id === baseline?.id ? ` · ${text.baselineMark}` : ''}</small>
          </button></th>
          <td>{metricValue(point, 'operationsPerDay') ?? '—'}</td>
          {columns.map((column) => {
            const value = metricValue(point, column.key)
            const reference = baseline ? metricValue(baseline, column.key) : null
            const delta = value != null && reference != null && point.id !== baseline?.id ? value - reference : null
            return <td key={column.key}><strong>{format(value)}</strong>
              {delta != null && <small className="v2-comparison-delta" data-direction={delta >= .05 ? 'up' : delta <= -.05 ? 'down' : undefined}>{signed(delta)}</small>}
            </td>
          })}
        </tr>)}</tbody>
      </table>
    </div>
    {selected && <Selected point={selected} currentConfig={currentConfig} production={production} disabled={disabled} onApply={() => onApply(selected.config)} />}
    {result.warnings.map((warning) => <Notice key={warning}>{warning}</Notice>)}
    {available.length >= 2 && <details className="v2-disclosure"><summary>{text.chart}</summary>
      <ScenarioParetoChart points={points} selectedId={selected?.id ?? null} onSelect={setSelectedId} />
    </details>}
  </section>
}

function GoalAdvice({ points, goal, onSelect }: { points: ScenarioComparisonPoint[]; goal: ComparisonGoal; onSelect: (id: string) => void }) {
  const assistant = copy.v2.workspaceAssistant
  const verified = points.filter((point) => point.verified)
  const cohorts: { label: string; points: ScenarioComparisonPoint[] }[] = [{ label: text.verified, points: verified }]
  if (verified.length < points.length) {
    cohorts.push({ label: text.estimated, points: points.filter((point) => point.screening).map((point) => ({ ...point, verified: undefined })) })
  }
  const comparable = cohorts.filter((cohort) => cohort.points.length >= 2)
  return <div className="v2-goal-preview">
    <h3>{assistant.comparisonAdvice}</h3>
    {!comparable.length && <Notice>{assistant.comparisonNoResult}</Notice>}
    {comparable.map((cohort) => {
      const leaders = goal.metrics.flatMap((metric) => {
        const key = goalMetricKeys[metric]
        const values = cohort.points.flatMap((point) => {
          const value = metricValue(point, key)
          return value === null ? [] : [{ point, value }]
        }).sort((a, b) => metric === 'operations' ? a.value - b.value : b.value - a.value)
        if (values.length < 2) return []
        const best = values[0].value
        return [{ metric, leader: values[0].point, value: best, tied: values.filter((row) => format(row.value) === format(best)).length, delta: Math.abs(best - values[1].value) }]
      })
      const priority = leaders.find((row) => row.metric === goal.priority && row.tied === 1)
      return <div key={cohort.label} className="v2-change-list">
        <p className="v2-muted">{assistant.comparisonBasis(cohort.label, cohort.points.length)}</p>
        {priority ? <div>
          <strong>{assistant.comparisonPick(comparisonMetricLabels[priority.metric])}</strong>{' '}
          <button type="button" className="v2-text-button" onClick={() => onSelect(priority.leader.id)}>{priority.leader.label}</button>
          <p>{goal.metrics.map((metric) => `${comparisonMetricLabels[metric]} ${format(metricValue(priority.leader, goalMetricKeys[metric]))}`).join(' · ')}</p>
          <p className="v2-muted">{assistant.comparisonLead(comparisonMetricLabels[priority.metric], format(priority.delta), priority.metric === 'operations')}</p>
        </div> : goal.metrics.length > 1 && new Set(leaders.filter((row) => row.tied === 1).map((row) => row.leader.id)).size > 1 && <p>{assistant.comparisonTradeoff}</p>}
        <ul>{leaders.filter((row) => row !== priority).map(({ metric, leader, value, tied }) => <li key={metric}>{comparisonMetricLabels[metric]} {format(value)} · {tied > 1 ? assistant.comparisonSame : <button type="button" className="v2-text-button" onClick={() => onSelect(leader.id)}>{leader.label}</button>}</li>)}</ul>
      </div>
    })}
  </div>
}

function Selected({ point, currentConfig, production, disabled, onApply }: { point: ScenarioComparisonPoint; currentConfig?: LicenseConfig; production: boolean; disabled: boolean; onApply: () => void }) {
  const current = currentConfig ? normalizeConfig(currentConfig) : null
  const target = normalizeConfig(point.config)
  const changes = current ? describeConfigDiff(target, current) : []
  if (current) {
    if (isVariableShiftScheduleEnabled(current) !== isVariableShiftScheduleEnabled(target)) changes.push({ label: text.automaticShifts, before: isVariableShiftScheduleEnabled(current) ? text.enabledSetting : text.disabledSetting, after: isVariableShiftScheduleEnabled(target) ? text.enabledSetting : text.disabledSetting })
    for (const [key, label] of [['shift_hours', text.shifts], ['trading_station_levels', text.tradingLevels], ['manufacturing_station_levels', text.manufacturingLevels]] as const) {
      const before = key === 'shift_hours' ? parseShiftHours(current[key]) : current[key]
      const after = key === 'shift_hours' ? parseShiftHours(target[key]) : target[key]
      if (canonicalJson(before ?? null) !== canonicalJson(after ?? null)) changes.push({ label, before: before?.join(' / ') ?? text.defaultLevels, after: after?.join(' / ') ?? text.defaultLevels })
    }
    if (canonicalJson(current.facility_layout ?? null) !== canonicalJson(target.facility_layout ?? null)) changes.push({ label: text.facilityPositions, before: text.currentPositions, after: text.selectedPositions })
  }
  const value = point.status === 'succeeded' ? point.verified ?? point.screening : undefined
  const economy = value?.orundumEconomy
  return <aside className="v2-comparison-selected">
    <SectionTitle title={text.selected} action={<button type="button" className="v2-button v2-button-primary" disabled={disabled || point.status !== 'succeeded' || !value} onClick={onApply}>{text.apply}</button>} />
    <h3>{point.label}</h3>
    {value && <p className="v2-muted">{text.applyHelp}</p>}
    {currentConfig && <details open className="v2-disclosure"><summary>{text.applyChanges}</summary>
      {changes.length ? <ul>{changes.map((change) => <li key={change.label}><strong>{change.label}</strong>：{change.before} → {change.after}</li>)}</ul> : <p>{text.sameConfig}</p>}
    </details>}
    <Facts items={[[text.shifts, point.shiftHours.join(' / ')], [text.operations, metricValue(point, 'operationsPerDay') ?? '—'], ...(!production ? [[text.sanityDaily, format(metricValue(point, 'productionSanityPerDay'))] as [string, string]] : [])]} />
    {(point.error || point.status === 'failed') && <Notice error>{point.error ?? text.failed}</Notice>}
    {production && value && point.status === 'succeeded' && <>
      <Facts items={productionColumns.map((column) => [column.label, format(metricValue(point, column.key))])} />
      <h3>{text.balance}</h3>
      <div className="v2-comparison-table"><table>
        <thead><tr><th scope="col">{text.resource}</th><th scope="col">{text.produced}</th><th scope="col">{text.consumed}</th><th scope="col">{text.net}</th></tr></thead>
        <tbody>{([
          [text.gold, value.pureGoldProducedPerDay, value.pureGoldConsumedPerDay, value.pureGoldNetPerDay],
          [text.shard, value.originiumShardProducedPerDay, value.originiumShardConsumedPerDay, value.originiumShardNetPerDay],
        ] as const).map(([label, produced, consumed, net]) => <tr key={label}><th scope="row">{label}</th><td>{format(produced)}</td><td>{format(consumed)}</td><td>{signed(net)}</td></tr>)}</tbody>
      </table></div>
      <Facts items={[[text.dronesGenerated, format(value.dronesGeneratedPerDay)], [text.dronesUsed, format(value.dronesUsedPerDay)], [text.dronesDiscarded, format(value.dronesDiscardedPerDay)]]} />
    </>}
    {value && point.scheduleStrategy === 'variable' && <p className="v2-muted">{point.variableShiftFallback ? legacy.pages_tool_optimize_ScenarioLabSection_033 : legacy.pages_tool_optimize_ScenarioLabSection_034}</p>}
    {economy && <Facts items={[
      [legacy.pages_tool_optimize_ScenarioLabSection_035, `${format(economy.sustainablePerDay)} / ${format(economy.shortTermPerDay)}`],
      [legacy.pages_tool_optimize_ScenarioLabSection_036, `${format(economy.opportunityCostSanityPerDay)}${legacy.pages_tool_optimize_ScenarioLabSection_037}`],
      [legacy.pages_tool_optimize_ScenarioLabSection_038, economy.inventoryDepletionDays == null ? '—' : `${format(economy.inventoryDepletionDays)}${legacy.pages_tool_optimize_ScenarioLabSection_039}`],
      [legacy.pages_tool_optimize_ScenarioLabSection_040, `${({ capacity_limited: legacy.pages_tool_optimize_ScenarioLabSection_044, budget_limited: legacy.pages_tool_optimize_ScenarioLabSection_045, inventory_burst: legacy.pages_tool_optimize_ScenarioLabSection_046 })[economy.case]} · ${({ orirock_budget: legacy.pages_tool_optimize_ScenarioLabSection_047, lmd_budget: text.lmd, manufacture: legacy.pages_tool_optimize_ScenarioLabSection_048, trading: legacy.pages_tool_optimize_ScenarioLabSection_049, inventory: legacy.pages_tool_optimize_ScenarioLabSection_050 })[economy.bottleneck]}${legacy.pages_tool_optimize_ScenarioLabSection_041}${format(economy.dailySanityBudget)}${economy.monthlyCard ? legacy.pages_tool_optimize_ScenarioLabSection_042 : ''}`],
    ]} />}
  </aside>
}

function metricValue(point: ScenarioComparisonPoint, key: MetricKey): number | null {
  if (point.status !== 'succeeded') return null
  const value = key === 'operationsPerDay' ? point.operationsPerDay : (point.verified ?? point.screening)?.[key]
  if (value == null || !Number.isFinite(value)) return null
  return key === 'battleRecordPerDay' ? value * 1000 : value
}

function format(value: number | null | undefined): string {
  return value == null || !Number.isFinite(value) ? '—' : value.toLocaleString(CURRENT_LOCALE, { maximumFractionDigits: 1 })
}

function signed(value: number): string {
  return value.toLocaleString(CURRENT_LOCALE, { maximumFractionDigits: 1, signDisplay: 'exceptZero' })
}
