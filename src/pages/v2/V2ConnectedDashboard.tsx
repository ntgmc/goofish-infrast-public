import { useCallback, useEffect, useRef, useState } from 'react'
import { LoadingIcon as LoaderCircle, StopIcon as Square } from '../../components/icons'
import { ResultErrorBoundary } from '../tool/optimize/ResultSection'
import OptimizationTaskCenterDialog, { OptimizationTaskCenterButton } from '../tool/optimize/OptimizationTaskCenter'
import { restoreScenarioComparisonJob } from '../tool/optimize/scenario-lab/useScenarioComparison'
import type { WorkspaceResultHistorySummary } from '../../lib/types'
import { useLocation, useNavigate, useSearchParams } from 'react-router'
import { copy } from '../../copy'
import V2GenerationProgress from './V2GenerationProgress'
import { useSiteFeatures } from '../../lib/site-feature-context'
import type { OptimizeResult } from '../../lib/types'
import { useOptimizeWorkflow } from '../tool/optimize/useOptimizeWorkflow'
import { useOptimizationTaskCenter } from '../tool/optimize/useOptimizationTaskCenter'
import V2Dashboard from './V2Dashboard'
import V2LoadingScreen from './V2LoadingScreen'
import type { V2Session } from './OptionsDrawer'
import { v2Path, v2Section } from './navigation'
import { METERED_BILLING_AVAILABLE } from '../../lib/site-features'

export default function ConnectedDashboard({ session }: { session: V2Session }) {
  const profile = session.activeProfile!
  const license = session.license!
  const features = useSiteFeatures()
  const [taskCenterOpen, setTaskCenterOpen] = useState(false)
  const taskCenterButton = useRef<HTMLButtonElement>(null)
  const [reading, setReading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [retained, setRetained] = useState<OptimizeResult | null>(null)
  const [operatorsChanged, setOperatorsChanged] = useState(false)
  const loadedId = useRef<string | null>(null)
  const readingLatest = useRef(false)
  const manualDirty = useRef(false)
  const onManualDirtyChange = useCallback((dirty: boolean) => { manualDirty.current = dirty }, [])
  const confirmResultChange = () => !manualDirty.current || window.confirm(copy.v2.discardManual)
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const { hash, pathname } = useLocation()
  const section = v2Section(params, hash, pathname)
  const onSectionChange = useCallback((section: 'overview' | 'plans' | 'config' | 'result' | 'lab') => {
    if (section === 'result') {
      if (!readingLatest.current) void navigate(v2Path('overview', profile.id))
      return
    }
    void navigate(section === 'config' ? `${v2Path('overview', profile.id)}&panel=config` : v2Path(section === 'overview' ? 'generation' : section, profile.id))
  }, [navigate, profile.id])
  const workflow = useOptimizeWorkflow({
    profileId: profile.id,
    profile,
    license,
    workspace: session.workspace,
    eliteOverrides: session.eliteOverrides,
    configOverride: session.configOverride,
    setConfigOverride: session.setConfigOverride,
    configSyncStatus: session.configSyncStatus,
    flushConfigSave: session.flushConfigSave,
    retryConfigSave: session.retryConfigSave,
    onWorkspacePatch: session.persistWorkspacePatch,
    onWorkspaceUpdated: session.applyWorkspaceSnapshot,
    onSectionChange,
  })
  const tasks = useOptimizationTaskCenter(session.user!.id, profile.id, taskCenterOpen, workflow.state.loading ? workflow.state.progress?.jobId : undefined)
  const activeJob = tasks.jobs.find((job) => job.id === workflow.state.progress?.jobId && job.canCancel)
  const latest = workflow.queries.latestWorkspaceResult
  const current = workflow.state.finalResult ?? workflow.state.currentResult ?? workflow.state.historyItem?.result ?? null
  const metered = METERED_BILLING_AVAILABLE && profile.kind.startsWith('metered_')
  const generationDisabledReason = !features.features.schedule_generation ? copy.features.schedule_read_only
    : metered && workflow.queries.billingQuoteLoading ? copy.metered.quote.loading
      : metered && (workflow.queries.billingQuoteError || !workflow.queries.billingQuote) ? copy.metered.quote.load_failed
        : metered && !workflow.queries.billingQuote?.sufficient ? copy.metered.quote.insufficient : null
  const readLatestResult = useCallback(async () => {
    if (!latest) return
    loadedId.current = latest.id
    readingLatest.current = true
    setReading(true)
    setError(null)
    try {
      await workflow.commands.handleViewHistory(latest)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : copy.v2.resultLoadFailed)
    } finally {
      readingLatest.current = false
      setReading(false)
    }
  }, [latest, workflow.commands.handleViewHistory])

  useEffect(() => { if (current) setRetained(current) }, [current])
  useEffect(() => { if (workflow.state.currentResult || workflow.state.finalResult) setOperatorsChanged(false) }, [workflow.state.currentResult, workflow.state.finalResult])
  useEffect(() => {
    if ((section !== 'overview' && section !== 'generation') || !latest || loadedId.current === latest.id || workflow.state.loading) return
    if (workflow.state.currentResult || workflow.state.finalResult) { loadedId.current = latest.id; return }
    let cancelled = false
    // Let mount effects settle before starting a request that StrictMode cleanup would abort.
    queueMicrotask(() => { if (!cancelled) void readLatestResult() })
    return () => { cancelled = true }
  }, [section, latest, readLatestResult, workflow.state.loading, workflow.state.currentResult, workflow.state.finalResult])

  async function generate() {
    if (!confirmResultChange()) return
    if (generationDisabledReason) { setError(generationDisabledReason); return }
    setError(null)
    await workflow.commands.handleGenerate()
  }

  function closeTaskCenter() {
    setTaskCenterOpen(false)
    taskCenterButton.current?.focus()
  }
  const taskCenterAction = <OptimizationTaskCenterButton controller={tasks} open={taskCenterOpen} onOpen={() => setTaskCenterOpen(true)} buttonRef={taskCenterButton} iconOnly />
  const taskCenterDialog = <OptimizationTaskCenterDialog open={taskCenterOpen} controller={tasks} onClose={closeTaskCenter} retryEnabled={features.features.schedule_generation} feedbackEnabled
    onRetrySchedule={() => { closeTaskCenter(); void generate() }} onOpenScenario={() => { closeTaskCenter(); void navigate(v2Path('lab', profile.id)) }}
    onOpenResult={(job) => { void (async () => {
      if (!confirmResultChange()) return
      if (job.kind === 'scenario_comparison') {
        restoreScenarioComparisonJob(profile.id, job.id, true)
        closeTaskCenter()
        void navigate(v2Path('lab', profile.id))
        return
      }
      const id = job.historyResultId ?? job.id
      const summary: WorkspaceResultHistorySummary = [...workflow.queries.resultHistory, ...workflow.queries.archivedResults].find((item) => item.id === id) ?? {
        id, job_id: job.id, name: copy.optimize.pages_tool_optimize_OptimizeWorkflowPage_002(new Date(job.timestamps.submittedAt).toLocaleString()),
        created_at: job.timestamps.finishedAt ?? job.timestamps.submittedAt, operator_count: workflow.state.mergedOperators.filter((operator) => operator.own).length,
        source: 'generated', archived: false, schedule_mode: null, maa_exportable: true, has_config: false,
      }
      await workflow.commands.handleViewHistory(summary)
      closeTaskCenter()
      void navigate(v2Path('overview', profile.id))
    })().catch((caught) => setError(caught instanceof Error ? caught.message : copy.v2.resultLoadFailed)) }} />
  const result = current ?? retained
  const stopping = Boolean(activeJob && (tasks.busyJobId === activeJob.id || activeJob.cancellationRequested))
  const stopAction = workflow.state.loading && activeJob && <button type="button" className="v2-button v2-button-secondary v2-stop-schedule" disabled={stopping} aria-busy={stopping}
    onClick={() => void tasks.cancel(activeJob)}>{stopping ? <LoaderCircle size={16} className="v2-spin" aria-hidden="true" /> : <Square size={16} aria-hidden="true" />}{stopping ? copy.v2.stopping : copy.v2.stopSchedule}</button>
  const progress = workflow.state.progress && <V2GenerationProgress progress={workflow.state.progress} resultReady={Boolean(current)} action={stopAction}>
    {tasks.error && <p role="alert" className="v2-error">{tasks.error}</p>}
    {tasks.notice && <p role="status" className="v2-muted">{tasks.notice}</p>}
  </V2GenerationProgress>
  if (!result && latest && section === 'overview') {
    const pending = reading || loadedId.current !== latest.id
    return <V2LoadingScreen error={pending ? null : error ?? workflow.view.workspaceError ?? copy.v2.resultLoadFailed} onRetry={() => void readLatestResult()}>
      {progress}
    </V2LoadingScreen>
  }
  return <ResultErrorBoundary resetKey={[profile.id, workflow.state.historyItem?.id ?? workflow.state.progress?.jobId ?? 'none', section].join(':')} onDownloadDiagnostic={features.features.full_result_export && workflow.queries.userCanDownloadFullResult ? workflow.commands.handleDownloadFullResult : undefined} diagnosticDownloadBusy={Boolean(workflow.state.workspaceBusyAction?.startsWith('download'))}
    loadErrorFallback={<V2LoadingScreen error={copy.common.pageLoadFailed} onRetry={() => window.location.reload()} retryLabel={copy.common.pageReload} />}><V2Dashboard session={session} workflow={{ ...workflow, optimizationTasks: tasks, commands: { ...workflow.commands, handleGenerate: generate, handleViewHistory: async (item) => {
      if (!confirmResultChange()) return
      await workflow.commands.handleViewHistory(item)
    }, handleIncrementalRecompute: async () => {
      if (!confirmResultChange()) return
      if (generationDisabledReason) { setError(generationDisabledReason); return }
      setError(null)
      await workflow.commands.handleIncrementalRecompute()
    } } }} taskCenterAction={taskCenterAction} generationProgress={progress} result={result} operators={workflow.state.mergedOperators} config={workflow.state.activeConfig}
    sample={!result} configChanged={Boolean(result && !workflow.view.resultIsCurrent && (operatorsChanged || workflow.view.resultConfigChanged))}
    onUpdateConfig={workflow.commands.updateConfig}
    onImportOperators={async (operators) => {
      if (!await session.flushConfigSave()) throw new Error(copy.v2.saveFailed)
      await session.persistWorkspacePatch({ operators, elite_overrides: {} })
      setOperatorsChanged(true)
    }}
    onManualDirtyChange={onManualDirtyChange} onGenerate={() => void generate()} onExport={features.features.maa_export ? workflow.commands.handleDownloadMAA : undefined}
    busy={workflow.state.loading || Boolean(workflow.state.workspaceBusyAction?.startsWith('download'))} loadingResult={reading} generationDisabledReason={generationDisabledReason}
    onRetryResult={latest ? () => void readLatestResult() : undefined}
    error={error ?? workflow.view.inlineError?.message ?? (workflow.view.configValidation.ok ? workflow.view.configToast?.message : null) ?? workflow.view.workspaceError ?? (session.configSyncStatus === 'failed' ? copy.v2.saveFailed : null)}
    notice={workflow.view.workspaceNotice ?? (!features.features.schedule_generation ? copy.features.schedule_read_only : !result && !reading ? copy.v2.dataPending : null)}
    permission={workflow.queries.permission} canEditConfig={workflow.queries.userCanEditConfig} canViewAnalysis={workflow.queries.userCanViewFullData && !result?.preview_limit}
    canUseIntermediateConfig={workflow.queries.userCanUseIntermediateAutoConfig}>
    {taskCenterDialog}
    {workflow.view.declarationDialog}
  </V2Dashboard></ResultErrorBoundary>
}
