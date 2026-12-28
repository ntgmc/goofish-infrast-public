import { useCallback, useEffect, useRef, useState } from 'react'
import type { OptimizationJobListItem } from '../../lib/optimization-contracts'
import { ResultErrorBoundary } from '../tool/optimize/ResultSection'
import OptimizationTaskCenterDialog, { OptimizationTaskCenterButton } from '../tool/optimize/OptimizationTaskCenter'
import { restoreScenarioComparisonJob } from '../tool/optimize/scenario-lab/useScenarioComparison'
import type { WorkspaceResultHistorySummary } from '../../lib/types'
import { useLocation, useNavigate, useSearchParams } from 'react-router'
import { copy } from '../../copy'
import { useScheduleActivity } from './useScheduleActivity'
import { useSiteFeatures } from '../../lib/site-feature-context'
import type { OptimizeResult } from '../../lib/types'
import { useOptimizeWorkflow } from '../tool/optimize/useOptimizeWorkflow'
import { useOptimizationTaskCenter } from '../tool/optimize/useOptimizationTaskCenter'
import V2Dashboard from './V2Dashboard'
import V2LoadingScreen from './V2LoadingScreen'
import WorkspaceLoading from './WorkspaceLoading'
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
  const [error, setError] = useState<{ message: string; read?: WorkspaceResultHistorySummary } | null>(null)
  const [retained, setRetained] = useState<OptimizeResult | null>(null)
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
    getSavedWorkspace: session.getSavedWorkspace,
    retryConfigSave: session.retryConfigSave,
    onWorkspacePatch: session.persistWorkspacePatch,
    onWorkspaceUpdated: session.applyWorkspaceSnapshot,
    onSectionChange,
  })
  const tasks = useOptimizationTaskCenter(session.user!.id, profile.id, taskCenterOpen, workflow.state.loading ? workflow.state.progress?.jobId : undefined)
  const activity = useScheduleActivity(workflow, tasks, openTaskResult, () => void navigate(`${v2Path('generation', profile.id)}&panel=config`))
  const latest = workflow.queries.latestWorkspaceResult
  const current = workflow.state.finalResult ?? workflow.state.currentResult ?? workflow.state.historyItem?.result ?? null
  const metered = METERED_BILLING_AVAILABLE && profile.kind.startsWith('metered_')
  const generationDisabledReason = !features.features.schedule_generation ? copy.features.schedule_read_only
    : metered && workflow.queries.billingQuoteLoading ? copy.metered.quote.loading
      : metered && (workflow.queries.billingQuoteError || !workflow.queries.billingQuote) ? copy.metered.quote.load_failed
        : metered && !workflow.queries.billingQuote?.sufficient ? copy.metered.quote.insufficient : null
  const readResult = useCallback(async (item: WorkspaceResultHistorySummary) => {
    readingLatest.current = true
    setReading(true)
    setError(null)
    try {
      await workflow.commands.handleViewHistory(item)
    } catch (caught) {
      setError({ message: caught instanceof Error ? caught.message : copy.v2.resultLoadFailed, read: item })
    } finally {
      readingLatest.current = false
      setReading(false)
    }
  }, [workflow.commands.handleViewHistory])

  useEffect(() => { if (current) setRetained(current) }, [current])
  useEffect(() => {
    if ((section !== 'overview' && section !== 'generation') || !latest || loadedId.current === latest.id || workflow.state.loading) return
    // A visit can start in history, where the player already chose a result.
    if (workflow.state.currentResult || workflow.state.finalResult || (!loadedId.current && workflow.state.historyItem?.id)) {
      loadedId.current = latest.id
      return
    }
    let cancelled = false
    // Let mount effects settle before starting a request that StrictMode cleanup would abort.
    queueMicrotask(() => {
      if (cancelled) return
      loadedId.current = latest.id
      void readResult(latest)
    })
    return () => { cancelled = true }
  }, [section, latest, readResult, workflow.state.loading, workflow.state.currentResult, workflow.state.finalResult, workflow.state.historyItem?.id])

  async function generate() {
    if (activity.showActivity || !confirmResultChange()) return
    if (generationDisabledReason) { setError({ message: generationDisabledReason }); return }
    setError(null)
    await workflow.commands.handleGenerate()
  }

  function closeTaskCenter() {
    setTaskCenterOpen(false)
    taskCenterButton.current?.focus()
  }
  const taskCenterAction = <OptimizationTaskCenterButton controller={tasks} open={taskCenterOpen} onOpen={() => setTaskCenterOpen(true)} buttonRef={taskCenterButton} iconOnly />
  function openTaskResult(job: OptimizationJobListItem) {
    void (async () => {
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
      setError(null)
      await workflow.commands.handleViewHistory(summary)
      closeTaskCenter()
      void navigate(v2Path('overview', profile.id))
    })().catch((caught) => setError({ message: caught instanceof Error ? caught.message : copy.v2.resultLoadFailed }))
  }
  const taskCenterDialog = <OptimizationTaskCenterDialog open={taskCenterOpen} controller={tasks} onClose={closeTaskCenter} retryEnabled={features.features.schedule_generation} feedbackEnabled
    onRetrySchedule={activity.showActivity ? undefined : () => { closeTaskCenter(); void generate() }} onOpenScenario={() => { closeTaskCenter(); void navigate(v2Path('lab', profile.id)) }}
    onOpenProgress={() => { closeTaskCenter(); void navigate(v2Path('generation', profile.id)) }} onOpenResult={openTaskResult} />
  const result = current ?? retained
  const progress = section === 'overview' && activity.checkingTasks ? null : activity.content
  const resultRead = !result && latest ? {
    error: reading || loadedId.current !== latest.id || workflow.state.workspaceBusyAction === `detail:${latest.id}`
      ? null : error?.message ?? workflow.view.workspaceError ?? copy.v2.resultLoadFailed,
    retry: () => void readResult(latest),
  } : undefined
  if (section === 'overview' && !result && (resultRead || activity.checkingTasks)) {
    if (!resultRead?.error) return <WorkspaceLoading section={section} progress={progress} />
    return <V2LoadingScreen error={resultRead.error} onRetry={resultRead.retry}>
      {progress}
    </V2LoadingScreen>
  }
  const { inlineError, configValidation, configToast, workspaceError, failedRead } = workflow.view
  const feedback: { message: string; read?: WorkspaceResultHistorySummary; action?: 'save' | 'generation' | 'authorize' } | null = error
    ?? (failedRead && workspaceError ? { message: workspaceError, read: failedRead }
    : inlineError ? { message: inlineError.message, action: inlineError.retry === 'save' ? 'save'
      : inlineError.recoveryAction === 'reauthorize' || inlineError.code === 'skland_credential_invalid' ? 'authorize' : 'generation' }
    : configValidation.ok && configToast ? { message: configToast.message }
    : workspaceError ? { message: workspaceError }
    : session.configSyncStatus === 'failed' ? { message: copy.v2.saveFailed, action: 'save' } : null)
  const retryRead = feedback?.read
  return <ResultErrorBoundary resetKey={[profile.id, workflow.state.historyItem?.id ?? workflow.state.progress?.jobId ?? 'none', section].join(':')} onDownloadDiagnostic={features.features.full_result_export && workflow.queries.userCanDownloadFullResult ? workflow.commands.handleDownloadFullResult : undefined} diagnosticDownloadBusy={Boolean(workflow.state.workspaceBusyAction?.startsWith('download'))}
    loadErrorFallback={<V2LoadingScreen error={copy.common.pageLoadFailed} onRetry={() => window.location.reload()} retryLabel={copy.common.pageReload} />}><V2Dashboard session={session} workflow={{ ...workflow, resultRead, optimizationTasks: tasks, scheduleActivity: activity.showActivity, commands: { ...workflow.commands, handleGenerate: generate, handleViewHistory: async (item) => {
      if (!confirmResultChange()) return
      setError(null)
      await workflow.commands.handleViewHistory(item)
    }, handleIncrementalRecompute: async () => {
      if (activity.showActivity || !confirmResultChange()) return
      if (generationDisabledReason) { setError({ message: generationDisabledReason }); return }
      setError(null)
      await workflow.commands.handleIncrementalRecompute()
    } } }} taskCenterAction={taskCenterAction} generationProgress={progress} result={result} operators={workflow.state.mergedOperators} config={workflow.state.activeConfig}
    sample={!result}
    onUpdateConfig={workflow.commands.updateConfig}
    onImportOperators={async (operators) => {
      if (!await session.flushConfigSave()) throw new Error(copy.v2.saveFailed)
      await session.persistWorkspacePatch({ operators, elite_overrides: {} })
    }}
    onManualDirtyChange={onManualDirtyChange} onGenerate={() => void generate()} onExport={features.features.maa_export ? workflow.commands.handleDownloadMAA : undefined}
    busy={activity.running || workflow.state.loading || Boolean(workflow.state.workspaceBusyAction?.startsWith('download'))} loadingResult={reading} generationDisabledReason={generationDisabledReason}
    onRetryResult={retryRead ? () => { if (confirmResultChange()) void readResult(retryRead) } : undefined}
    error={feedback?.message} errorAction={feedback?.action}
    notice={activity.showActivity ? null : workflow.view.workspaceNotice ?? (!features.features.schedule_generation ? copy.features.schedule_read_only : !result && !reading ? copy.v2.dataPending : null)}
    permission={workflow.queries.permission} canEditConfig={workflow.queries.userCanEditConfig} canViewAnalysis={workflow.queries.userCanViewFullData && !result?.preview_limit}
    canUseIntermediateConfig={workflow.queries.userCanUseIntermediateAutoConfig}>
    {taskCenterDialog}
    {workflow.view.declarationDialog}
  </V2Dashboard></ResultErrorBoundary>
}
