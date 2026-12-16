import { useCallback, useEffect, useMemo, useState } from 'react'
import type {
  UpgradeImpactRoom,
  UpgradePartialOutcome,
  UpgradeSuggestion,
  UpgradeTrainingCost,
  UpgradeTrainingCostBucket,
  UpgradeTrainingMaterial,
} from '../lib/types'
import { getUpgradeSuggestionId } from '../lib/upgrade-suggestion-id'
import { getUpgradePaybackDays } from '../lib/upgrade-suggestion-roi'
import { isUpgradeSuggestionCompleted } from '../lib/upgrade-suggestion-completion'
import { copy, CURRENT_LOCALE } from '../copy/index'
import { PRODUCT_LABELS } from './result-panel/labels'
import { projectsFromUpgradeSuggestion, type CultivationProjectScope } from '../lib/cultivation-project-import'
import CultivationProjectImport from './CultivationProjectImport'
import './upgrade-suggestions.css'


interface Props {
  suggestions: UpgradeSuggestion[];
  embedded?: boolean;
  description?: string;
  sortByCost?: boolean;
  projectScope?: CultivationProjectScope;
  inventoryLoading?: boolean;
}

type SortMode = 'payback' | 'gain' | 'stock'

const SORT_OPTIONS: { id: SortMode; label: string }[] = [
  { id: 'payback', label: copy.optimize.components_UpgradeSuggestions_001 },
  { id: 'gain', label: copy.optimize.components_UpgradeSuggestions_002 },
  { id: 'stock', label: copy.optimize.components_UpgradeSuggestions_003 },
]

export default function UpgradeSuggestions({ suggestions, embedded = false, description = copy.optimize.components_UpgradeSuggestions_005, sortByCost = true, projectScope, inventoryLoading = false }: Props) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [sortMode, setSortMode] = useState<SortMode>('payback')
  const [singleOnly, setSingleOnly] = useState(false)

  const visibleSuggestions = useMemo(() => {
    const sort = sortByCost ? sortMode : 'gain'
    return suggestions
      .map((suggestion, index) => ({ suggestion, index, id: getUpgradeSuggestionId(suggestion, index) }))
      .filter((item) => !singleOnly || item.suggestion.type === 'single')
      .sort((left, right) => compareSuggestions(left.suggestion, right.suggestion, sort, left.index, right.index))
  }, [singleOnly, sortByCost, sortMode, suggestions])
  const visibleIdSet = useMemo(() => new Set(visibleSuggestions.map((item) => item.id)), [visibleSuggestions])

  useEffect(() => {
    const prune = (current: Set<string>) => {
      const next = new Set(Array.from(current).filter((id) => visibleIdSet.has(id)))
      return next.size === current.size ? current : next
    }
    setExpanded(prune)
  }, [visibleIdSet])

  const toggleExpanded = useCallback((id: string) => {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  return (
    <div className={`upgrade-suggestions ${embedded ? 'space-y-4' : 'tool-panel space-y-6 p-3 sm:p-6'}`}>
      <div className="upgrade-suggestions-toolbar">
        <div>
          {!embedded && (
            <h2 className="mb-2 text-xl font-semibold text-ink-primary">
              {copy.optimize.components_UpgradeSuggestions_004}</h2>
          )}
          <p className="text-sm leading-6 text-ink-secondary">
            {description}</p>
        </div>
        <div className="upgrade-suggestions-filters">
          {sortByCost && <div className="upgrade-suggestions-sort" role="group" aria-label={copy.optimize.components_UpgradeSuggestions_006}>
            {SORT_OPTIONS.map((option) => (
              <button
                key={option.id}
                type="button"
                onClick={() => setSortMode(option.id)}
                aria-pressed={sortMode === option.id}
                className={`tool-secondary-action ${
                  sortMode === option.id
                    ? 'tool-option-selected'
                    : 'border-transparent bg-transparent text-ink-secondary hover:border-transparent hover:bg-surface-2 hover:text-ink-primary'
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>}
          <label className="upgrade-suggestions-single">
            <input
              type="checkbox"
              checked={singleOnly}
              onChange={(event) => setSingleOnly(event.currentTarget.checked)}
              className="h-4 w-4 accent-brand-500"
            />
            {copy.optimize.components_UpgradeSuggestions_007}</label>
        </div>
      </div>

      <div className="space-y-3">
        {visibleSuggestions.map(({ suggestion, id }, displayIndex) => (
          <SuggestionCard
            key={id}
            suggestion={suggestion}
            rank={displayIndex + 1}
            expanded={expanded.has(id)}
            onToggleExpanded={() => toggleExpanded(id)}
            embedded={embedded}
            projectScope={projectScope}
            inventoryLoading={inventoryLoading}
          />
        ))}
      </div>

      {visibleSuggestions.length === 0 && (
        <div className="tool-inset p-4 text-sm text-ink-secondary">
          {copy.optimize.components_UpgradeSuggestions_013}</div>
      )}
    </div>
  )
}

function SuggestionCard({
  suggestion,
  rank,
  expanded,
  onToggleExpanded,
  embedded,
  projectScope,
  inventoryLoading,
}: {
  suggestion: UpgradeSuggestion;
  rank: number;
  expanded: boolean;
  onToggleExpanded: () => void;
  embedded: boolean;
  projectScope?: CultivationProjectScope;
  inventoryLoading: boolean;
}) {
  const title = suggestion.name || suggestion.ops?.map((op) => op.name).join(' + ') || copy.optimize.components_UpgradeSuggestions_017
  const cost = suggestion.training_cost
  const completed = isUpgradeSuggestionCompleted(suggestion)
  const stockEnough = isStockEnough(cost)
  const stockLabel = completed ? copy.optimize.upgradeCompleted : inventoryLoading ? copy.optimize.upgradeInventoryLoading : getStockLabel(cost)
  const projects = projectScope ? projectsFromUpgradeSuggestion(suggestion) : []

  return (
    <article className={`tool-panel upgrade-suggestion ${embedded ? 'bg-surface-2/60' : ''}`}>
      <header className="upgrade-suggestion-header">
        <div className="upgrade-suggestion-identity">
          <OperatorPortraits suggestion={suggestion} />
          <div className="min-w-0">
            <div className="upgrade-suggestion-title"><span className="upgrade-suggestion-rank">#{rank}</span><h3>{title}</h3></div>
            <span className={`tool-status ${completed || stockEnough ? 'tool-status--success' : ''}`}>{stockLabel}</span>
          </div>
        </div>
        <div className="upgrade-suggestion-actions">
          {projectScope && !completed && <CultivationProjectImport key={`${projectScope.userId}:${projectScope.profileId}:${JSON.stringify(projects)}`} scope={projectScope} projects={projects} />}
          <button type="button" onClick={onToggleExpanded} className="tool-secondary-action" aria-expanded={expanded}>
            {expanded ? copy.optimize.components_UpgradeSuggestions_021 : copy.optimize.components_UpgradeSuggestions_022}
          </button>
        </div>
      </header>
      {(suggestion.desc || suggestion.rooms || suggestion.impact?.summary) && <div className="upgrade-suggestion-summary">
        {suggestion.desc && <p className="text-sm leading-6 text-ink-secondary">{suggestion.desc}</p>}
        {(suggestion.rooms || suggestion.impact?.summary) && <p className="text-xs leading-5 text-ink-muted">{suggestion.impact?.summary || `${copy.optimize.components_UpgradeSuggestions_020}${suggestion.rooms}`}</p>}
      </div>}
      {completed ? <p className="text-sm leading-6 text-ink-secondary">{copy.optimize.upgradeCompletedHelp}</p> : <MetricGrid suggestion={suggestion} cost={cost} />}
      {expanded && <div className="space-y-3 border-t border-surface-3 pt-4">
        {!completed && <TrainingCostPanel cost={cost} />}
        <ImpactPanel suggestion={suggestion} />
      </div>}
    </article>
  )
}

function OperatorPortraits({ suggestion }: { suggestion: UpgradeSuggestion }) {
  if (suggestion.type === 'single' && suggestion.id) {
    return (
      <img
        src={`/webp96/${suggestion.id}.webp`}
        alt=""
        className="h-12 w-12 rounded-lg bg-surface-2 object-cover"
        width={48}
        height={48}
        loading="lazy"
        decoding="async"
        onError={(event) => (event.currentTarget.style.display = 'none')}
      />
    )
  }
  if (suggestion.type === 'bundle' && suggestion.ops) {
    return (
      <div className="flex -space-x-2">
        {suggestion.ops.slice(0, 4).map((op) => (
          <img
            key={op.id || op.name}
            src={`/webp96/${op.id}.webp`}
            alt=""
            className="h-10 w-10 rounded-lg border-2 border-surface-1 bg-surface-2 object-cover"
            width={40}
            height={40}
            loading="lazy"
            decoding="async"
            onError={(event) => (event.currentTarget.style.display = 'none')}
          />
        ))}
      </div>
    )
  }
  return <div className="h-12 w-12 rounded-lg bg-surface-2" aria-hidden="true" />
}

function MetricGrid({ suggestion, cost }: { suggestion: UpgradeSuggestion; cost?: UpgradeTrainingCost }) {
  const roi = suggestion.roi
  const orundumRoi = suggestion.orundum_roi
  const totalSanity = cost?.status === 'available' ? cost.totals.equivalent_sanity ?? cost.equivalent_sanity : null
  const missingSanity = missingCost(cost)
  const metrics = [
    orundumRoi
      ? { label: copy.optimize.components_UpgradeSuggestions_024, value: formatSignedAmount(orundumRoi.daily_orundum_gain), tone: 'success' as const }
      : { label: copy.optimize.components_UpgradeSuggestions_025, value: formatSignedSanity(roi?.daily_sanity_gain), tone: 'success' as const },
    orundumRoi
      ? { label: copy.optimize.components_UpgradeSuggestions_026, value: `${formatSignedAmount(orundumRoi.opportunity_cost_delta)}${copy.optimize.components_UpgradeSuggestions_027}`, tone: 'warning' as const }
      : { label: copy.optimize.components_UpgradeSuggestions_028, value: formatPayback(getUpgradePaybackDays(suggestion)), tone: 'warning' as const },
    { label: copy.optimize.components_UpgradeSuggestions_029, value: formatSanity(totalSanity), tone: 'default' as const },
    { label: copy.optimize.components_UpgradeSuggestions_030, value: formatSanity(missingSanity), tone: 'default' as const },
  ]

  return (
    <div className="upgrade-suggestion-metrics">
      {metrics.map((metric) => (
        <div key={metric.label}>
          <p className="text-xs font-medium text-ink-muted">{metric.label}</p>
          <p className={`mt-1 break-words text-sm font-semibold ${metricToneClass(metric.tone)}`}>{metric.value}</p>
        </div>
      ))}
    </div>
  )
}

function TrainingCostPanel({ cost }: { cost?: UpgradeTrainingCost }) {
  if (!cost || cost.status === 'unavailable') {
    return (
      <div className="tool-inset space-y-2 px-3 py-2 text-sm leading-6 text-ink-muted">
        {(cost?.warnings.length ? cost.warnings : [copy.optimize.components_UpgradeSuggestions_032]).map((warning, index) => (
          <p key={`${index}:${warning}`}>{warning}</p>
        ))}
      </div>
    )
  }

  const available = cost.available ?? deriveAvailableBucket(cost)
  const partial = cost.status === 'partial'
  return (
    <div className="space-y-3">
      <div className="grid gap-3 lg:grid-cols-3">
        <CostColumn title={copy.optimize.components_UpgradeSuggestions_033} bucket={cost.totals} partial={partial} emptyLabel={copy.optimize.components_UpgradeSuggestions_034} />
        <CostColumn title={copy.optimize.components_UpgradeSuggestions_035} bucket={available} partial={partial} emptyLabel={copy.optimize.components_UpgradeSuggestions_036} />
        <CostColumn title={copy.optimize.components_UpgradeSuggestions_037} bucket={cost.missing} partial={partial} emptyLabel={copy.optimize.components_UpgradeSuggestions_038} emphasizeMissing />
      </div>
      {(cost.status === 'partial' || cost.warnings.length > 0 || cost.unpriced_items.length > 0) && (
        <div className="tool-alert tool-alert--warning space-y-2 text-sm leading-6" role="status">
          {cost.status === 'partial' && <p>{copy.optimize.components_UpgradeSuggestions_076}</p>}
          {cost.warnings.map((warning, index) => <p key={`${index}:${warning}`}>{warning}</p>)}
          {cost.unpriced_items.length > 0 && (
            <p>{copy.optimize.components_UpgradeSuggestions_077}{cost.unpriced_items.map((item) => item.name).join('、')}</p>
          )}
        </div>
      )}
      <p className="text-xs text-ink-muted">
        {copy.optimize.components_UpgradeSuggestions_078}{formatPricingSource(cost)}
      </p>
    </div>
  )
}

function CostColumn({
  title,
  bucket,
  emptyLabel,
  partial,
  emphasizeMissing = false,
}: {
  title: string;
  bucket: UpgradeTrainingCostBucket;
  emptyLabel: string;
  partial: boolean;
  emphasizeMissing?: boolean;
}) {
  const materials = topMaterials(bucket.materials)
  const materialTotal = bucket.materials.reduce((sum, item) => sum + item.count, 0)
  const isEmpty = bucket.cash === 0 && bucket.exp === 0 && materialTotal === 0
  if (partial && isEmpty) return null

  return (
    <div className="tool-inset p-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-semibold text-ink-primary">{title}</p>
        <p className={`text-xs font-semibold ${emphasizeMissing ? 'text-warning' : 'text-ink-muted'}`}>
          {partial ? copy.optimize.components_UpgradeSuggestions_079 : formatSanity(bucket.equivalent_sanity)}
        </p>
      </div>
      <div className="mt-2 grid gap-1 text-xs text-ink-secondary">
        <span>{copy.optimize.components_UpgradeSuggestions_039}<span className="font-mono text-ink-primary">{formatCostNumber(bucket.cash)}</span></span>
        <span>{copy.optimize.components_UpgradeSuggestions_040}<span className="font-mono text-ink-primary">{formatCostNumber(bucket.exp)}</span></span>
        <span>{copy.optimize.components_UpgradeSuggestions_041}<span className="font-mono text-ink-primary">{formatCostNumber(materialTotal)}</span></span>
      </div>
      {isEmpty ? (
        <p className="mt-2 text-xs text-ink-muted">{emptyLabel}</p>
      ) : (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {materials.map((item) => (
            <span key={item.id} className="rounded-md bg-surface-2 px-2 py-1 text-xs text-ink-secondary">
              {item.name} x{formatCostNumber(item.count)}
            </span>
          ))}
          {bucket.materials.length > materials.length && (
            <span className="rounded-md bg-surface-2 px-2 py-1 text-xs text-ink-muted">
              +{bucket.materials.length - materials.length} {copy.optimize.components_UpgradeSuggestions_042}</span>
          )}
        </div>
      )}
    </div>
  )
}

function ImpactPanel({ suggestion }: { suggestion: UpgradeSuggestion }) {
  const impactRooms = suggestion.impact?.rooms ?? []
  const partials = suggestion.partial_outcomes ?? []
  return (
    <div className="grid gap-3 xl:grid-cols-[1fr_0.95fr]">
      <div className="tool-inset p-3">
        <p className="text-sm font-semibold text-ink-primary">{copy.optimize.components_UpgradeSuggestions_043}</p>
        {impactRooms.length > 0 ? (
          <div className="mt-2 space-y-2">
            {impactRooms.slice(0, 6).map((room, index) => (
              <ImpactRoomRow key={`${room.room_name}-${room.rule_description}-${index}`} room={room} />
            ))}
            {impactRooms.length > 6 && (
              <p className="text-xs text-ink-muted">{copy.optimize.components_UpgradeSuggestions_044}{impactRooms.length - 6} {copy.optimize.components_UpgradeSuggestions_045}</p>
            )}
          </div>
        ) : (
          <p className="mt-2 text-sm leading-6 text-ink-muted">
            {suggestion.rooms ? `${copy.optimize.components_UpgradeSuggestions_046}${suggestion.rooms}` : copy.optimize.components_UpgradeSuggestions_047}
          </p>
        )}
      </div>

      <div className="tool-inset p-3">
        <p className="text-sm font-semibold text-ink-primary">{copy.optimize.components_UpgradeSuggestions_048}</p>
        {suggestion.type !== 'bundle' ? (
          <p className="mt-2 text-sm leading-6 text-ink-muted">{copy.optimize.components_UpgradeSuggestions_049}</p>
        ) : partials.length > 0 ? (
          <div className="mt-2 space-y-2">
            <p className="text-xs leading-5 text-ink-muted">{summarizePartialOutcomes(partials)}</p>
            {partials.map((outcome) => (
              <PartialOutcomeRow key={outcome.missing_operator.name} outcome={outcome} />
            ))}
            {suggestion.partial_outcomes_truncated && (
              <p className="text-xs text-warning">{suggestion.partial_outcomes_unavailable_reason || copy.optimize.components_UpgradeSuggestions_050}</p>
            )}
          </div>
        ) : (
          <p className="mt-2 text-sm leading-6 text-ink-muted">{copy.optimize.components_UpgradeSuggestions_051}</p>
        )}
      </div>
    </div>
  )
}

function ImpactRoomRow({ room }: { room: UpgradeImpactRoom }) {
  const operators = room.operators.join(' + ') || '-'
  const missing = room.missing_operators.join(' + ') || '-'
  return (
    <div className="tool-inset px-3 py-2">
      <p className="text-sm font-semibold text-ink-primary">{room.room_name || room.room_type}</p>
      <p className="mt-1 text-xs leading-5 text-ink-secondary">
        {(room.product && (PRODUCT_LABELS[room.product] ?? room.product)) || copy.optimize.components_UpgradeSuggestions_052} · {room.rule_description || copy.optimize.components_UpgradeSuggestions_053}
      </p>
      <p className="mt-1 text-xs leading-5 text-ink-muted">{copy.optimize.components_UpgradeSuggestions_054}{operators}{copy.optimize.components_UpgradeSuggestions_055}{missing}</p>
    </div>
  )
}

function PartialOutcomeRow({ outcome }: { outcome: UpgradePartialOutcome }) {
  return (
    <div className="tool-inset px-3 py-2">
      <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm font-semibold text-ink-primary">{copy.optimize.components_UpgradeSuggestions_056}{outcome.missing_operator.name}</p>
        <p className={`text-xs font-semibold ${outcome.has_benefit ? 'text-success' : 'text-ink-muted'}`}>
          {outcome.has_benefit ? copy.optimize.components_UpgradeSuggestions_057 : copy.optimize.components_UpgradeSuggestions_058}
        </p>
      </div>
      <p className="mt-1 text-xs leading-5 text-ink-secondary">
        {copy.optimize.components_UpgradeSuggestions_059}{outcome.remaining_ops.map((op) => op.name).join(' + ') || '-'} · {formatSignedSanity(outcome.daily_sanity_gain)}
      </p>
      {outcome.rooms && <p className="mt-1 text-xs text-ink-muted">{copy.optimize.components_UpgradeSuggestions_060}{outcome.rooms}</p>}
    </div>
  )
}

function compareSuggestions(left: UpgradeSuggestion, right: UpgradeSuggestion, mode: SortMode, leftIndex: number, rightIndex: number): number {
  const completionOrder = Number(isUpgradeSuggestionCompleted(left)) - Number(isUpgradeSuggestionCompleted(right))
  if (completionOrder) return completionOrder
  if (mode === 'gain') {
    return compareEconomicGain(left, right)
      || leftIndex - rightIndex
  }
  if (mode === 'stock') {
    return Number(isStockEnough(right.training_cost)) - Number(isStockEnough(left.training_cost))
      || compareNullableAsc(missingCost(left.training_cost), missingCost(right.training_cost))
      || compareNullableAsc(getUpgradePaybackDays(left), getUpgradePaybackDays(right))
      || leftIndex - rightIndex
  }
  return compareNullableAsc(getUpgradePaybackDays(left), getUpgradePaybackDays(right))
    || compareEconomicGain(left, right)
    || leftIndex - rightIndex
}

function compareEconomicGain(left: UpgradeSuggestion, right: UpgradeSuggestion): number {
  if (left.orundum_roi || right.orundum_roi) {
    return compareNullableDesc(left.orundum_roi?.daily_orundum_gain, right.orundum_roi?.daily_orundum_gain)
      || compareNullableDesc(left.orundum_roi?.sustainable_orundum_gain, right.orundum_roi?.sustainable_orundum_gain)
      || compareNullableDesc(left.orundum_roi?.opportunity_cost_delta, right.orundum_roi?.opportunity_cost_delta)
  }
  return compareNullableDesc(left.roi?.daily_sanity_gain, right.roi?.daily_sanity_gain)
}

function compareNullableAsc(left: number | null | undefined, right: number | null | undefined): number {
  const leftFinite = typeof left === 'number' && Number.isFinite(left)
  const rightFinite = typeof right === 'number' && Number.isFinite(right)
  if (leftFinite && rightFinite) return left - right
  if (leftFinite) return -1
  if (rightFinite) return 1
  return 0
}

function compareNullableDesc(left: number | null | undefined, right: number | null | undefined): number {
  const leftFinite = typeof left === 'number' && Number.isFinite(left)
  const rightFinite = typeof right === 'number' && Number.isFinite(right)
  if (leftFinite && rightFinite) return right - left
  if (leftFinite) return -1
  if (rightFinite) return 1
  return 0
}

function missingCost(cost?: UpgradeTrainingCost) {
  return cost?.status === 'available' ? cost.missing.equivalent_sanity : null
}

function isStockEnough(cost?: UpgradeTrainingCost): boolean {
  if (!cost || cost.status !== 'available' || cost.operators.some((operator) => operator.status !== 'complete')) return false
  return cost.missing.cash === 0 && cost.missing.exp === 0 && cost.missing.materials.length === 0
}

function getStockLabel(cost?: UpgradeTrainingCost): string {
  if (!cost || cost.status === 'unavailable') return copy.optimize.components_UpgradeSuggestions_061
  if (cost.status === 'partial' || cost.operators.some((operator) => operator.status !== 'complete')) {
    return copy.optimize.components_UpgradeSuggestions_079
  }
  if (isStockEnough(cost) && cost.available && cost.totals.materials.some((item) =>
    item.count > (cost.available?.materials.find((available) => available.id === item.id)?.count ?? 0)
  )) return copy.optimize.components_UpgradeSuggestions_081
  return isStockEnough(cost) ? copy.optimize.components_UpgradeSuggestions_062 : copy.optimize.components_UpgradeSuggestions_063
}

function formatPricingSource(cost: UpgradeTrainingCost): string {
  const fetchedAt = cost.sources.pricing_fetched_at
    ? new Date(cost.sources.pricing_fetched_at).toLocaleString(CURRENT_LOCALE)
    : copy.optimize.components_UpgradeSuggestions_080
  const snapshot = cost.sources.pricing_snapshot_id?.slice(0, 12) ?? copy.optimize.components_UpgradeSuggestions_080
  const valuationVersion = cost.sources.valuation_version ?? copy.optimize.components_UpgradeSuggestions_080
  return `${cost.sources.yituliu} · ${fetchedAt} · ${snapshot} · ${valuationVersion}`
}

function metricToneClass(tone: 'brand' | 'success' | 'warning' | 'default'): string {
  if (tone === 'brand') return 'text-brand-300'
  if (tone === 'success') return 'text-success'
  if (tone === 'warning') return 'text-warning'
  return 'text-ink-primary'
}

function deriveAvailableBucket(cost: UpgradeTrainingCost): UpgradeTrainingCostBucket {
  const missingById = new Map(cost.missing.materials.map((item) => [item.id, item.count]))
  const materials = cost.totals.materials
    .map((item) => ({ ...item, count: Math.max(0, item.count - (missingById.get(item.id) ?? 0)) }))
    .filter((item) => item.count > 0)
  const available: UpgradeTrainingCostBucket = {
    cash: Math.max(0, cost.totals.cash - cost.missing.cash),
    exp: Math.max(0, cost.totals.exp - cost.missing.exp),
    materials,
    equivalent_sanity: null,
  }
  return available
}

function topMaterials(materials: UpgradeTrainingMaterial[]): UpgradeTrainingMaterial[] {
  return [...materials]
    .sort((left, right) => (
      (right.equivalent_sanity ?? 0) - (left.equivalent_sanity ?? 0) ||
      right.count - left.count ||
      left.name.localeCompare(right.name)
    ))
    .slice(0, 4)
}

function summarizePartialOutcomes(outcomes: UpgradePartialOutcome[]): string {
  if (outcomes.every((outcome) => outcome.has_benefit)) return copy.optimize.components_UpgradeSuggestions_064
  if (outcomes.some((outcome) => outcome.has_benefit)) return copy.optimize.components_UpgradeSuggestions_065
  return copy.optimize.components_UpgradeSuggestions_066
}

function formatPayback(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return copy.optimize.components_UpgradeSuggestions_067
  if (value === 0) return copy.optimize.components_UpgradeSuggestions_068
  return `${copy.optimize.components_UpgradeSuggestions_069}${formatCostNumber(value)}${copy.optimize.components_UpgradeSuggestions_070}`
}

function formatSignedSanity(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return copy.optimize.components_UpgradeSuggestions_071
  const sign = value > 0 ? '+' : ''
  return `${sign}${formatCostNumber(value)}${copy.optimize.components_UpgradeSuggestions_072}`
}

function formatSignedAmount(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return copy.optimize.components_UpgradeSuggestions_073
  const sign = value > 0 ? '+' : ''
  return `${sign}${formatCostNumber(value)}`
}

function formatSanity(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return copy.optimize.components_UpgradeSuggestions_074
  return `${formatCostNumber(value)}${copy.optimize.components_UpgradeSuggestions_075}`
}

function formatCostNumber(value: number): string {
  if (!Number.isFinite(value)) return '-'
  if (Math.abs(value) >= 1000) return Math.round(value).toLocaleString(CURRENT_LOCALE)
  return value % 1 === 0 ? String(value) : value.toFixed(1)
}
