import { useState, type ComponentProps } from 'react'
import { ExportIcon } from '../../components/icons'
import { copy } from '../../copy'
import type { PreparedResult } from '../../components/result-panel/formatters'
import type { OptimizeResult } from '../../lib/types'
import { useSiteFeatures } from '../../lib/site-feature-context'
import { getMaaExportNotice } from '../tool/optimize/maa-export-notice'
import ResultExportDrawer from './ResultExportDrawer'
import type { V2Workflow } from './WorkspaceSections'

export default function ManualResultExport({ result, resultId, prepared, shift, workflow, onRecover }: {
  result: OptimizeResult
  resultId: string
  prepared: PreparedResult
  shift: number
  workflow: V2Workflow
  onRecover: ComponentProps<typeof ResultExportDrawer>['onRecover']
}) {
  const { features } = useSiteFeatures()
  const [open, setOpen] = useState(false)
  const busy = workflow.state.loading || Boolean(workflow.state.workspaceBusyAction?.startsWith('download'))
  const failure = workflow.view.exportFailure?.resultId === resultId ? workflow.view.exportFailure : null
  return <>
    <button type="button" className="tool-primary-action" disabled={busy} onClick={() => setOpen(true)}>
      <ExportIcon size={16} aria-hidden="true" />{copy.v2.export}
    </button>
    <ResultExportDrawer open={open} onOpenChange={setOpen} result={result} prepared={prepared} shift={shift} busy={busy}
      failure={failure} exportNotice={getMaaExportNotice(result.schedule_mode, features.maa_export, workflow.queries)}
      downloadNotice={workflow.view.downloadNotice?.resultId === resultId ? workflow.view.downloadNotice : null}
      onRecover={(action) => { setOpen(false); onRecover(action) }}
      onDownloadMaa={features.maa_export ? () => void workflow.commands.downloadMaaResult(resultId) : undefined}
      onDownloadFullResult={features.full_result_export && workflow.queries.userCanDownloadFullResult ? () => void workflow.commands.downloadFullResult(resultId) : undefined} />
  </>
}
