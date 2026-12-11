import { copy } from '../../copy/index'
import type { CultivationCandidate } from '../../lib/cultivation-contract'

const label = copy.tools.cultivation
export const number = (value: number) => new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 }).format(value)

function progress(row: CultivationCandidate, target = false) {
  return target ? label.targetProgress(row.target.elite, row.target.level, row.target.skill, row.target.skillLevel, row.target.moduleLevel)
    : label.progress(row.current.elite, row.current.level, row.target.skill, row.current.skillLevel, row.current.masteries[row.skillId], row.target.moduleId ? row.current.modules[row.target.moduleId] ?? 0 : undefined)
}

export function CultivationTraining({ row }: { row: CultivationCandidate }) {
  const { current, target, skillId } = row
  const upgrades = [
    current.elite < target.elite || current.elite === target.elite && current.level < target.level ? label.levelTarget(target.elite, target.level) : null,
    target.skillLevel > 1 && (current.skillLevel === null || current.skillLevel < Math.min(7, target.skillLevel) || target.skillLevel > 7 && (current.masteries[skillId] ?? -1) < target.skillLevel - 7) ? label.skillTarget(target.skill, target.skillLevel) : null,
    target.moduleId && (current.modulesKnown === false || (current.modules[target.moduleId] ?? 0) < (target.moduleLevel ?? 1)) ? `${row.moduleName ?? label.module} · ${label.moduleRank(target.moduleLevel ?? 1)}` : null,
    current.potential < target.potential ? label.potentialTarget(target.potential) : null,
  ].filter((value): value is string => value !== null)
  return <div className="mt-3 space-y-2">
    {upgrades.length > 0 ? <><span className="text-xs text-ink-secondary">{label.upgrades}</span><ul aria-label={label.upgrades} className="flex flex-wrap gap-2">{upgrades.map((upgrade) => <li key={upgrade} className="rounded bg-brand-500/10 px-3 py-2 text-sm font-semibold text-brand-500">{upgrade}</li>)}</ul></> : <p className="text-sm">{row.source === 'community' ? label.communityTarget : label.target} · {progress(row, true)}</p>}
    <p className="text-xs leading-5 text-ink-muted">{label.current} · {progress(row)}</p>
    {target.moduleId && target.moduleLevel === null && <small className="text-ink-muted">{label.moduleOpening}</small>}
  </div>
}

export function CultivationEvidence({ row }: { row: CultivationCandidate }) {
  if (!row.evidence) return null
  const { status, families, coverage, completeness } = row.evidence
  return <details className="mt-2 text-xs leading-5 text-ink-muted"><summary className="min-h-11 cursor-pointer content-center">{label.evidenceDetails} · {label.evidenceStates[status]}</summary><p>{label.demand} {number(row.frequency)} · {label.stageCount} {row.stageCount} · {label.evidenceSummary(families, coverage)}</p><p>{label.completeness(completeness.training, completeness.skill, completeness.module)}</p></details>
}
