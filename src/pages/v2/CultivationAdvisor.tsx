import { useState } from 'react'
import CultivationProjectImport from '../../components/CultivationProjectImport'
import { copy } from '../../copy'
import { ConfigIcon } from '../../components/icons'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger, DialogClose } from '../../components/ui/dialog'
import { matchesSearch } from '../../lib/search'
import type { CultivationProject } from '../../lib/cultivation-projects'
import type { CultivationProjectScope } from '../../lib/cultivation-project-import'
import { allocateCultivationMaterials } from '../../lib/cultivation-planner'
import type { CultivationData } from '../../lib/cultivation-contract'
import WorkspaceAssistant from './WorkspaceAssistant'
import { Field, Notice } from './components/WorkspaceUI'

const text = copy.v2.workspaceAssistant
const format = (value: number) => value.toLocaleString('zh-CN', { maximumFractionDigits: 1 })
export type AdvisorRow = { id: string; title: string; facts: string[]; projects?: CultivationProject[]; partial?: boolean }

export function cultivationMaterialFacts(items: Record<string, number>, data: CultivationData, warnings: string[]) {
  if (warnings.length) return [text.unknownCost]
  const estimate = allocateCultivationMaterials(items, data.inventory, data)
  const missing = Object.keys(estimate.missing).length
  return [missing ? text.missingKinds(missing) : text.readyMaterials,
    ...(missing ? [estimate.sanity === null ? text.materialUnknown : text.missingSanity(format(estimate.sanity))] : [])]
}

type Props = { scope: CultivationProjectScope; rows: AdvisorRow[]; title?: string; description?: string }

export default function CultivationAdvisor(props: Props) {
  return props.rows.length ? <Advisor key={`${props.scope.userId}:${props.scope.profileId}`} {...props} /> : null
}

function Advisor({ scope, rows, title = text.cultivation, description = text.cultivationHelp }: Props) {
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<string[]>(() => rows.slice(0, 3).map((row) => row.id))
  const chosen = rows.filter((row) => selected.includes(row.id)).slice(0, 8).map((row, index) => ({ ...row, key: `candidate-${index + 1}` }))
  const visible = rows.filter((row) => matchesSearch(row.title, search))
  if (!rows.length) return null
  return <details className="v2-workspace-assistant v2-candidate-comparison">
    <summary className="v2-assistant-heading"><span className="v2-assistant-title"><strong>{text.candidateComparison}</strong><small>{text.candidateComparisonHelp}</small></span></summary>
    <div className="v2-workspace-assistant-body"><div className="v2-advisor-selection">
        <div className="v2-advisor-selection-heading"><strong>{text.cultivationSelected(chosen.length)}</strong>
          <Dialog onOpenChange={(open) => { if (open) setSearch('') }}>
            <DialogTrigger className="v2-button v2-button-secondary"><ConfigIcon size={15} aria-hidden="true" />{text.cultivationEdit}</DialogTrigger>
            <DialogContent className="v2-dialog v2-advisor-picker" showCloseButton closeLabel={copy.v2.close}>
              <DialogTitle>{text.cultivationCandidates}</DialogTitle>
              <DialogDescription aria-live="polite">{text.cultivationSelected(chosen.length)}</DialogDescription>
              <Field label={copy.tools.cultivation.search} type="search" value={search} onChange={(event) => setSearch(event.currentTarget.value)} />
              <div className="v2-advisor-options">
                {!visible.length && <p className="v2-muted">{copy.tools.cultivation.noMatches}</p>}
                {visible.map((row) => <label key={row.id}><input type="checkbox" checked={selected.includes(row.id)} disabled={chosen.length >= 8 && !selected.includes(row.id)} onChange={(event) => {
                  const checked = event.currentTarget.checked
                  setSelected((previous) => checked ? [...previous, row.id] : previous.filter((id) => id !== row.id))
                }} /><span>{row.title}</span></label>)}
              </div>
              <div className="v2-advisor-picker-footer"><DialogClose className="v2-button v2-button-primary">{text.cultivationDone}</DialogClose></div>
            </DialogContent>
          </Dialog>
        </div>
        {chosen.length ? <ul className="v2-advisor-results">{chosen.map((row) => <li key={row.id}><strong>{row.title}</strong><ul>{row.facts.map((fact) => <li key={fact}>{fact}</li>)}</ul>
          {row.projects?.length ? <CultivationProjectImport scope={scope} projects={row.projects} partial={row.partial} v2 /> : null}</li>)}</ul> : <p className="v2-muted">{text.cultivationEmpty}</p>}
      </div>
      <WorkspaceAssistant task="cultivation" title={title} userId={scope.userId} profileId={scope.profileId} description={description} example={text.cultivationExample} disabled={!chosen.length}
      buildRequest={(question) => ({ task: 'cultivation', profile_id: scope.profileId, question, candidates: chosen.map(({ key, title, facts }) => ({ key, title, facts })) })}
      renderReply={(reply) => 'keys' in reply && reply.keys.length ? <><h3>{text.cultivationResults}</h3><ol className="v2-advisor-results">{reply.keys.map((key) => {
        const row = chosen.find((candidate) => candidate.key === key)
        if (!row) return null
        return <li key={row.id}><strong>{row.title}</strong><ul>{row.facts.map((fact) => <li key={fact}>{fact}</li>)}</ul>
          {row.projects?.length ? <CultivationProjectImport key={row.id} scope={scope} projects={row.projects} partial={row.partial} v2 /> : null}</li>
      })}</ol></> : <Notice>{text.noCandidate}</Notice>} />
    </div>
  </details>
}
