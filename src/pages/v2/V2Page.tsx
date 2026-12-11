import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { LoadingIcon as LoaderCircle, StopIcon as Square } from '../../components/icons'
import { ResultErrorBoundary } from '../tool/optimize/ResultSection'
import OptimizationTaskCenterDialog, { OptimizationTaskCenterButton } from '../tool/optimize/OptimizationTaskCenter'
import { restoreScenarioComparisonJob } from '../tool/optimize/scenario-lab/useScenarioComparison'
import type { WorkspaceResultHistorySummary } from '../../lib/types'
import { DialogSurfaceProvider } from '../../components/ui/dialog'
import { NotificationCenterProvider } from '../../components/NotificationCenter'
import { InternalLinkProvider } from '../../components/InternalLink'
import { useLocation, useNavigate, useSearchParams } from 'react-router'
import { copy } from '../../copy'
import V2GenerationProgress from './V2GenerationProgress'
import { normalizeConfig } from '../../lib/config'
import { hasCapability } from '../../lib/product-catalog'
import { useSiteFeatures } from '../../lib/site-feature-context'
import type { LicenseConfig, LicenseOperator, OptimizeResult } from '../../lib/types'
import { getEffectiveProfilePermission, isFreePreviewProfile, isSchedulableProfile } from '../tool/tool-utils'
import { useToolSession } from '../tool/useToolSession'
import { useOptimizeWorkflow } from '../tool/optimize/useOptimizeWorkflow'
import { useOptimizationTaskCenter } from '../tool/optimize/useOptimizationTaskCenter'
import V2Dashboard from './V2Dashboard'
import V2LoadingScreen from './V2LoadingScreen'
import AnimationInspector from './AnimationInspector'
import type { V2Session } from './OptionsDrawer'
import { SAMPLE_CONFIG, SAMPLE_OPERATORS, SAMPLE_RESULT } from './sample-result'
import { V2_PUBLIC_SECTIONS, v2Href, v2Path, v2Section } from './navigation'
import { METERED_BILLING_AVAILABLE } from '../../lib/site-features'
import { useTaskDraft } from '../../lib/task-drafts'
import './v2.css'
import './workspace-pages.css'

export default function V2Page() {
  const [params] = useSearchParams()
  const { hash, pathname } = useLocation()
  const section = v2Section(params, hash, pathname)
  const publicPage = V2_PUBLIC_SECTIONS.includes(section)
  const session = useToolSession(params.get('profile_id'), true, section !== 'announcements')
  const features = useSiteFeatures()
  const [config, setConfig] = useTaskDraft<LicenseConfig>('guest:config', () => normalizeConfig(SAMPLE_CONFIG))
  const [operators, setOperators] = useTaskDraft('guest:operators', SAMPLE_OPERATORS)
  const [changed, setChanged] = useTaskDraft('guest:changed', false)
  useEffect(() => {
    const root = document.documentElement
    const visibility = () => root.toggleAttribute('data-v2-hidden', document.hidden)
    visibility()
    document.addEventListener('visibilitychange', visibility)
    return () => { document.removeEventListener('visibilitychange', visibility); root.removeAttribute('data-v2-hidden') }
  }, [])
  const activeConfig = session.configOverride ?? session.workspace?.config ?? config
  const profile = session.activeProfile
  const permission = profile ? getEffectiveProfilePermission(profile) : undefined
  const updateConfig = (mutate: (config: LicenseConfig) => void) => {
    const next = normalizeConfig(activeConfig)
    mutate(next)
    if (session.user && session.activeProfile) session.setConfigOverride(normalizeConfig(next))
    else setConfig(normalizeConfig(next))
    setChanged(true)
  }
  async function importOperators(next: LicenseOperator[]) {
    if (session.user && session.activeProfile) {
      if (!await session.flushConfigSave()) throw new Error(copy.v2.saveFailed)
      await session.persistWorkspacePatch({ operators: next, elite_overrides: {}, ...(!session.workspace?.config ? { config: activeConfig } : {}) })
    } else {
      setOperators(next)
      setChanged(true)
    }
  }

  if (features.status === 'loading') return <V2LoadingScreen />
  if (features.status === 'error') return <V2LoadingScreen error={copy.features.load_failed_body} onRetry={features.retry} retryLabel={copy.features.retry} />
  if (!publicPage && session.authStatus === 'loading') return <V2LoadingScreen />
  if (!publicPage && session.authStatus === 'error') return <V2LoadingScreen error={copy.common.pages_ToolPage_003} onRetry={session.retryAuth} retryLabel={copy.common.pages_ToolPage_005} />

  if (session.authStatus === 'authenticated' && features.features.site && features.features.profiles && features.access?.schedule_generation !== false && session.user && session.activeProfile && session.license && isSchedulableProfile(session.activeProfile)) {
    return <SessionProviders session={session}><ConnectedDashboard key={`${session.activeProfile.id}:${JSON.stringify(features.access)}`} session={session} /></SessionProviders>
  }

  return <SessionProviders session={session}><V2Dashboard session={session} result={SAMPLE_RESULT} operators={session.workspace?.operators ?? operators} config={activeConfig}
    sample sampleOperators={!session.workspace?.operators && operators === SAMPLE_OPERATORS} configChanged={changed} onUpdateConfig={updateConfig} onImportOperators={importOperators}
    permission={permission} canEditConfig={!profile || hasCapability({ permission }, 'edit_full_config')}
    canUseIntermediateConfig={!profile || isFreePreviewProfile(profile) || hasCapability({ permission }, 'use_intermediate_auto_config')}
    canViewAnalysis={!profile || hasCapability({ kind: profile.kind, permission }, 'view_full_data')} /></SessionProviders>
}

function SessionProviders({ session, children }: { session: V2Session; children: ReactNode }) {
  const resolveHref = useCallback((href: string) => v2Href(href, session.activeProfile?.id), [session.activeProfile?.id])
  return <InternalLinkProvider value={resolveHref}><DialogSurfaceProvider value="v2-dialog v2-feature-content"><AnimationInspector userId={session.authStatus === 'authenticated' ? session.user?.id ?? null : null}>{session.authStatus === 'authenticated' && session.user ? <NotificationCenterProvider userId={session.user.id}>{children}</NotificationCenterProvider> : children}</AnimationInspector></DialogSurfaceProvider></InternalLinkProvider>
}

function ConnectedDashboard({ session }: { session: V2Session }) {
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
  const onReset = useCallback(() => { void navigate(`${v2Path('overview', profile.id)}&panel=operators`) }, [navigate, profile.id])
  const workflow = useOptimizeWorkflow({
    profileId: profile.id,
    profile,
    license,
    workspace: session.workspace,
    setLicense: session.setLicense,
    eliteOverrides: session.eliteOverrides,
    configOverride: session.configOverride,
    setConfigOverride: session.setConfigOverride,
    configSyncStatus: session.configSyncStatus,
    flushConfigSave: session.flushConfigSave,
    retryConfigSave: session.retryConfigSave,
    onWorkspacePatch: session.persistWorkspacePatch,
    onWorkspaceUpdated: session.applyWorkspaceSnapshot,
    section: section === 'lab' ? 'lab' : section === 'plans' ? 'plans' : section === 'generation' ? 'overview' : 'result',
    onSectionChange,
    onReset,
    onLogout: session.handleLogout,
    announcement: session.banner,
    redeemedNotice: null,
    onProfileUpgraded: session.applyAuthPayload,
  })
  const tasks = useOptimizationTaskCenter(session.user!.id, profile.id, taskCenterOpen || workflow.loading)
  const activeJob = tasks.jobs.find((job) => job.id === workflow.progress?.jobId && job.canCancel)
  const latest = workflow.latestWorkspaceResult
  const current = workflow.finalResult ?? workflow.currentResult ?? workflow.historyItem?.result ?? null
  const metered = METERED_BILLING_AVAILABLE && profile.kind.startsWith('metered_')
  const generationDisabledReason = !features.features.schedule_generation ? copy.features.schedule_read_only
    : metered && workflow.billingQuoteLoading ? copy.metered.quote.loading
      : metered && (workflow.billingQuoteError || !workflow.billingQuote) ? copy.metered.quote.load_failed
        : metered && !workflow.billingQuote?.sufficient ? copy.metered.quote.insufficient : null
  const readLatestResult = useCallback(async () => {
    if (!latest) return
    loadedId.current = latest.id
    readingLatest.current = true
    setReading(true)
    setError(null)
    try {
      await workflow.handleViewHistory(latest)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : copy.v2.resultLoadFailed)
    } finally {
      readingLatest.current = false
      setReading(false)
    }
  }, [latest, workflow.handleViewHistory])

  useEffect(() => { if (current) setRetained(current) }, [current])
  useEffect(() => { if (workflow.currentResult || workflow.finalResult) setOperatorsChanged(false) }, [workflow.currentResult, workflow.finalResult])
  useEffect(() => {
    if ((section !== 'overview' && section !== 'generation') || !latest || loadedId.current === latest.id || workflow.loading) return
    if (workflow.currentResult || workflow.finalResult) { loadedId.current = latest.id; return }
    let cancelled = false
    // Let mount effects settle before starting a request that StrictMode cleanup would abort.
    queueMicrotask(() => { if (!cancelled) void readLatestResult() })
    return () => { cancelled = true }
  }, [section, latest, readLatestResult, workflow.loading, workflow.currentResult, workflow.finalResult])

  async function generate() {
    if (!confirmResultChange()) return
    if (generationDisabledReason) { setError(generationDisabledReason); return }
    setError(null)
    await workflow.handleGenerate()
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
      const summary: WorkspaceResultHistorySummary = [...workflow.resultHistory, ...workflow.archivedResults].find((item) => item.id === id) ?? {
        id, job_id: job.id, name: copy.optimize.pages_tool_optimize_OptimizeWorkflowPage_002(new Date(job.timestamps.submittedAt).toLocaleString()),
        created_at: job.timestamps.finishedAt ?? job.timestamps.submittedAt, operator_count: workflow.mergedOperators.filter((operator) => operator.own).length,
        source: 'generated', archived: false, schedule_mode: null, maa_exportable: true, has_config: false,
      }
      await workflow.handleViewHistory(summary)
      closeTaskCenter()
      void navigate(v2Path('overview', profile.id))
    })().catch((caught) => setError(caught instanceof Error ? caught.message : copy.v2.resultLoadFailed)) }} />
  const result = current ?? retained
  const stopping = Boolean(activeJob && (tasks.busyJobId === activeJob.id || activeJob.cancellationRequested))
  const stopAction = workflow.loading && activeJob && <button type="button" className="v2-button v2-button-secondary v2-stop-schedule" disabled={stopping} aria-busy={stopping}
    onClick={() => void tasks.cancel(activeJob)}>{stopping ? <LoaderCircle size={16} className="v2-spin" aria-hidden="true" /> : <Square size={16} aria-hidden="true" />}{stopping ? copy.v2.stopping : copy.v2.stopSchedule}</button>
  const progress = workflow.progress && <V2GenerationProgress progress={workflow.progress} resultReady={Boolean(current)} action={stopAction}>
    {tasks.error && <p role="alert" className="v2-error">{tasks.error}</p>}
    {tasks.notice && <p role="status" className="v2-muted">{tasks.notice}</p>}
  </V2GenerationProgress>
  if (!result && latest && section === 'overview') {
    const pending = reading || loadedId.current !== latest.id
    return <V2LoadingScreen error={pending ? null : error ?? workflow.workspaceError ?? copy.v2.resultLoadFailed} onRetry={() => void readLatestResult()}>
      {progress}
    </V2LoadingScreen>
  }
  return <ResultErrorBoundary resetKey={[profile.id, workflow.historyItem?.id ?? workflow.progress?.jobId ?? 'none', section].join(':')} onDownloadDiagnostic={features.features.full_result_export && workflow.userCanDownloadFullResult ? workflow.handleDownloadFullResult : undefined} diagnosticDownloadBusy={Boolean(workflow.workspaceBusyAction?.startsWith('download'))}
    loadErrorFallback={<V2LoadingScreen error={copy.common.pageLoadFailed} onRetry={() => window.location.reload()} retryLabel={copy.common.pageReload} />}><V2Dashboard session={session} workflow={{ ...workflow, optimizationTasks: tasks, handleGenerate: generate, handleViewHistory: async (item) => {
      if (!confirmResultChange()) return
      await workflow.handleViewHistory(item)
    }, handleIncrementalRecompute: async () => {
      if (!confirmResultChange()) return
      if (generationDisabledReason) { setError(generationDisabledReason); return }
      setError(null)
      await workflow.handleIncrementalRecompute()
    } }} taskCenterAction={taskCenterAction} generationProgress={progress} result={result ?? SAMPLE_RESULT} operators={workflow.mergedOperators} config={workflow.activeConfig}
    sample={!result} configChanged={Boolean(result && !workflow.resultIsCurrent && (operatorsChanged || workflow.resultConfigChanged))}
    onUpdateConfig={workflow.updateConfig}
    onImportOperators={async (operators) => {
      if (!await session.flushConfigSave()) throw new Error(copy.v2.saveFailed)
      await session.persistWorkspacePatch({ operators, elite_overrides: {} })
      setOperatorsChanged(true)
    }}
    onManualDirtyChange={onManualDirtyChange} onGenerate={() => void generate()} onExport={features.features.maa_export ? workflow.handleDownloadMAA : undefined}
    busy={workflow.loading || Boolean(workflow.workspaceBusyAction?.startsWith('download'))} loadingResult={reading} generationDisabledReason={generationDisabledReason}
    onRetryResult={latest ? () => void readLatestResult() : undefined}
    error={error ?? workflow.inlineError?.message ?? (workflow.configValidation.ok ? workflow.configToast?.message : null) ?? workflow.workspaceError ?? (session.configSyncStatus === 'failed' ? copy.v2.saveFailed : null)}
    notice={workflow.workspaceNotice ?? (!features.features.schedule_generation ? copy.features.schedule_read_only : !result && !reading ? copy.v2.dataPending : null)}
    permission={workflow.permission} canEditConfig={workflow.userCanEditConfig} canViewAnalysis={workflow.userCanViewFullData && !result?.preview_limit}
    canUseIntermediateConfig={workflow.userCanUseIntermediateAutoConfig}>
    {taskCenterDialog}
    {workflow.declarationDialog}
  </V2Dashboard></ResultErrorBoundary>
}
