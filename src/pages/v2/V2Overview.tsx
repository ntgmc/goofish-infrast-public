import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { AnimatePresence, motion, useIsPresent } from 'motion/react'
import { useNavigate } from 'react-router'
import type V2Dashboard from './V2Dashboard'
import type { V2Section } from './navigation'
import type { OptionPanel, V2Session } from './OptionsDrawer'
import { normalizeScheduleMode, SCHEDULE_MODE_LABELS } from '../../lib/config'
import { hasFreePreviewAccess, isFreePreviewTrialActive } from '../tool/tool-utils'
import V2Transition from './V2Transition'
import { useAppReducedMotion } from '../../lib/motion-preference'
import { authPath } from '../../lib/auth-navigation'
import { NextIcon as ArrowRight, ExportIcon as Download, GenerateIcon, LoadingIcon, ConfigIcon as Settings2, InfoIcon as Sparkles, ManualScheduleIcon, RevenueIcon, EditIcon, CultivationIcon } from '../../components/icons'
import FeedbackButton from '../../components/FeedbackDialog'
import { copy } from '../../copy'
import { Loading } from './components/WorkspaceUI'
import { MotionNavIndicator, motionTokens } from '../../components/MotionPrimitives'
import { prepareResult } from '../../components/result-panel/formatters'
import InventoryDepletionWarning from '../../components/result-panel/InventoryDepletionWarning'
import { getMaaExportNotice } from '../tool/optimize/maa-export-notice'
import { manualSourceKey } from '../../lib/manual-schedule'
import { hasCapability, isProfileExpired } from '../../lib/product-catalog'
import { LockedCapabilityPreview, UpgradeSuggestionStatusNotice } from '../tool/optimize/ResultSection'
import ScheduleBoard from './ScheduleBoard'
import ScheduleContext from './ScheduleContext'
import ProductionSummary from './ProductionSummary'
import ScheduleExplanation from './ScheduleExplanation'
import ResultChanges from './ResultChanges'
import PageHelp from './pages/PageHelp'
import ResultExportDrawer from './ResultExportDrawer'
import ManualResultExport from './ManualResultExport'
import { useSiteFeatures } from '../../lib/site-feature-context'
import ProfileRenewalDialog from './ProfileRenewalDialog'
import { ProfileUpgradeEntry } from './ProfileUpgrade'
import { normalizeUpgradeSuggestions } from '../tool/optimize/workflow-utils'

const text = copy.v2
const IncomeAnalysis = lazy(() => import('./IncomeAnalysis'))
type View = 'schedule' | 'analysis' | 'manual' | 'training'
const ManualScheduleEditor = lazy(() => import('../../components/result-panel/ManualScheduleEditor'))
const ReadOnlyScheduleBoard = lazy(() => import('../../components/result-panel/ResultBoardV2'))
const UpgradeSuggestions = lazy(() => import('../../components/UpgradeSuggestions'))
const LiveUpgradeSuggestions = lazy(() => import('./LiveUpgradeSuggestions'))


type Props = ComponentProps<typeof V2Dashboard> & {
  displayedSection: V2Section
  section: V2Section
  returnTo: string
  owned: ComponentProps<typeof V2Dashboard>['operators']
  openPanel: (panel: OptionPanel) => void
  navigateSection: (section: V2Section) => void
  openProfile: (profile: V2Session['profiles'][number], next: V2Section, mode: 'renew') => void
  setManualDirty: (dirty: boolean) => void
}

const SampleOverview = lazy(() => import('./sample-result').then(({ SAMPLE_RESULT, SAMPLE_OPERATORS }) => ({
  default: (props: Props) => <OverviewContent {...props} result={SAMPLE_RESULT} operators={SAMPLE_OPERATORS} />,
})))

export default function V2Overview(props: Props) {
  return props.result ? <OverviewContent {...props} result={props.result} /> : <SampleOverview {...props} />
}

function OverviewContent({ session, workflow, generationProgress, result, operators, config, sample, configChanged,
  onGenerate, onExport, sampleOperators = false, busy = false, loadingResult = false, generationDisabledReason, onRetryResult, error, notice,
  permission, canViewAnalysis = true, section, displayedSection, openPanel, navigateSection, openProfile, setManualDirty, owned, returnTo }: Props & { result: NonNullable<Props['result']> }) {
  const { features, pauseNotices } = useSiteFeatures()
  const navigate = useNavigate()
  const startDisabledReason = generationDisabledReason ?? (!features.profiles || !features.schedule_generation ? copy.features.schedule_read_only : null)
  const [manualOpened, setManualOpened] = useState(false)
  const [view, setView] = useState<View>('schedule')
  const [expanded, setExpanded] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [renewalFeature, setRenewalFeature] = useState<string | null>(null)
  function getRenewalProfile() {
    const profile = session.activeProfile
    return profile?.kind === 'cdk' && profile.status === 'active' && !profile.archived_at
      && isProfileExpired(profile) && features.profiles && features.cdk_redemption ? profile : null
  }
  function selectResultView(id: View, label: string) {
    const expiredProfile = getRenewalProfile()
    if (expiredProfile && (id === 'training' || id === 'analysis') && hasCapability({ permission: expiredProfile.permission }, id === 'training' ? 'view_upgrade_suggestions' : 'view_full_data')) {
      setRenewalFeature(label); return
    }
    setView(id); if (id === 'manual') setManualOpened(true)
  }
  const renewalProfile = getRenewalProfile()
  useEffect(() => { setRenewalFeature(null) }, [session.activeProfile?.id, session.activeProfile?.expires_at, section])
  const [shift, setShift] = useState(0)
  const [boardView, setBoardView] = useState<'grid' | 'list'>('grid')
  const [downloadNotice, setDownloadNotice] = useState(false)
  const feedback = loadingResult ? text.loadingResult : error ?? notice ?? (downloadNotice ? text.exported : null)
  const reduceMotion = useAppReducedMotion()
  const prepared = useMemo(() => prepareResult(result, result.schedule_mode === 'rotation', result.dormitory_rule === 'maa_pure_autofill', operators), [result, operators])
  const sampleSuggestions = useMemo(() => sample ? normalizeUpgradeSuggestions(result.upgrade_suggestions) : [], [sample, result.upgrade_suggestions])
  const resultMode = normalizeScheduleMode(result.schedule_mode)
  const signedIn = Boolean(session.user)
  const restrictedPreview = Boolean(session.activeProfile && hasFreePreviewAccess(session.activeProfile) && !isFreePreviewTrialActive(session.activeProfile))
  const canManual = Boolean(features.manual_schedule && !sample && session.activeProfile && session.activeProfile.kind !== 'free_preview' && !result.preview_limit
    && hasCapability({ kind: session.activeProfile.kind, permission }, 'edit_full_config') && result.plans.length)
  const showSampleManual = sample && (features.manual_schedule || Boolean(pauseNotices?.manual_schedule))
  const showManual = showSampleManual || canManual || (!sample && features.manual_schedule && restrictedPreview)
  const canViewTraining = Boolean(!isProfileExpired(session.activeProfile ?? {}) && (workflow?.userCanUseUpgradeFeatures || workflow?.suggestions?.length))
  const lockedView = !sample && (
    view === 'analysis' && !canViewAnalysis ? [text.previewAnalysisTitle, text.previewAnalysis] :
    view === 'manual' && showManual && !canManual ? [copy.optimize.paid_preview.manual_title, copy.optimize.paid_preview.manual_description] :
    view === 'training' && !canViewTraining ? [copy.optimize.pages_tool_optimize_ResultSection_016, copy.optimize.pages_tool_optimize_ResultSection_017] : null
  )
  const manualKey = useMemo(() => manualSourceKey(result), [result])
  const exportResultId = workflow?.currentResult || workflow?.finalResult ? workflow.progress?.historyResultId ?? workflow.progress?.jobId : workflow?.historyItem?.id ?? workflow?.latestWorkspaceResult?.id
  const resultContent = useRef<HTMLDivElement>(null)
  const arrivalKey = exportResultId ?? manualKey
  const previousResult = exportResultId && workflow?.latestWorkspaceResult?.id === exportResultId
    ? workflow.resultHistory?.find((item) => item.id !== exportResultId && item.source !== 'manual' && Date.parse(item.created_at) <= Date.parse(workflow.latestWorkspaceResult!.created_at))
    : undefined
  const lastArrival = useRef(arrivalKey)
  const revealedCharts = useMemo(() => new Set<string>(), [arrivalKey])
  useLayoutEffect(() => {
    if (section !== 'overview') return
    const changed = lastArrival.current !== arrivalKey
    lastArrival.current = arrivalKey
    if (!changed || reduceMotion || !(workflow?.currentResult || workflow?.finalResult)) return
    const animations = [...(resultContent.current?.querySelectorAll<HTMLElement>('.v2-overview-metrics, .v2-room-group') ?? [])]
      .filter((element) => typeof element.animate === 'function')
      .map((element, index) => element.animate([{ opacity: 0.6, transform: 'translateY(6px)' }, { opacity: 1, transform: 'translateY(0)' }],
        { duration: 280, delay: index * 60, fill: 'backwards', easing: 'cubic-bezier(0.16, 1, 0.3, 1)' }))
    return () => { for (const animation of animations) animation.cancel() }
  }, [arrivalKey, reduceMotion, section, workflow?.currentResult, workflow?.finalResult])
  const exportFailure = !sample && workflow?.exportFailure?.resultId === exportResultId ? workflow?.exportFailure : null
  const exportNotice = getMaaExportNotice(sample ? config.schedule_mode : result.schedule_mode, features.maa_export, workflow)
  const simulationBaseline = workflow?.historyItem?.config ? { id: workflow.historyItem.id, config: workflow.historyItem.config }
    : workflow?.progress?.historyResultId || workflow?.progress?.jobId || workflow?.latestWorkspaceResult?.id
      ? { id: workflow.progress?.historyResultId ?? workflow.progress?.jobId ?? workflow.latestWorkspaceResult!.id, config } : undefined
  useEffect(() => { setShift(0); setManualOpened(false); setManualDirty(false) }, [manualKey, setManualDirty])
  useEffect(() => { if (!showManual && view === 'manual') setView('schedule') }, [showManual, view])
  function downloadSample() {
    const url = URL.createObjectURL(new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'maatool-example-schedule.json'
    document.body.append(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 0)
    setDownloadNotice(true)
  }

  return <>
    <div className="v2-page-title v2-overview-heading">
      <div className="v2-overview-title"><h1>{sample ? text.exampleSchedule : text.title}</h1><span className="v2-ready-tag">{sample ? text.sampleSource : SCHEDULE_MODE_LABELS[resultMode]}</span>
        {!sample && <span className="sr-only">{text.ownSource}</span>}
      </div>
      <div className="v2-banner-actions">
        <button type="button" className="v2-button v2-button-white" aria-label={text.configure} title={text.configure} onClick={() => openPanel('config')}><Settings2 size={16} aria-hidden="true" /><span>{text.configure}</span></button>
        <button type="button" className="v2-button v2-button-primary" disabled={busy || loadingResult || Boolean(sample ? startDisabledReason : generationDisabledReason)}
          aria-describedby={sample && startDisabledReason ? 'v2-start-unavailable' : undefined} title={sample ? startDisabledReason ?? undefined : generationDisabledReason ?? undefined}
          onClick={() => sample ? navigateSection('generation') : onGenerate?.()}>{busy ? <LoadingIcon size={16} className="v2-spin" aria-hidden="true" /> : <GenerateIcon size={16} aria-hidden="true" />}{busy ? text.generating : sample ? text.generateMine : text.regenerate}</button>
      </div>
      {sample && startDisabledReason && <p id="v2-start-unavailable" role="status">{startDisabledReason}</p>}
    </div>
    {session.activeProfile && <ProfileUpgradeEntry profile={session.activeProfile} />}
    <InventoryDepletionWarning result={result} className="v2-inventory-warning" action={<button type="button" className="v2-button v2-button-secondary" onClick={() => openPanel('config')}><Settings2 size={16} aria-hidden="true" />{text.configure}</button>} />
    <AnimatePresence initial={false}>
    {feedback && <FeedbackRegion key="feedback" immediate={Boolean(error)}>
    <div className={`v2-feedback ${error ? 'v2-feedback-error' : loadingResult ? 'tool-loading-status' : ''}`} role={error ? 'alert' : 'status'} aria-busy={loadingResult && !error} aria-live="polite">
      {feedback}
      {error && (workflow?.inlineError?.retry === 'save'
        ? <button type="button" disabled={busy || session.configSyncStatus === 'pending' || session.configSyncStatus === 'saving'} onClick={session.retryConfigSave}>{session.configSyncStatus === 'pending' || session.configSyncStatus === 'saving' ? copy.optimize.generation.saving : copy.optimize.generation.retry_save}</button>
        : onRetryResult && <button type="button" onClick={onRetryResult}>{text.retry}</button>)}
      {error === workflow?.inlineError?.message && workflow?.inlineError?.jobId && <FeedbackButton key={workflow.inlineError.jobId} failureJobId={workflow.inlineError.jobId} className="v2-button v2-button-secondary" />}
    </div></FeedbackRegion>}
    {configChanged && !workflow?.loading && !loadingResult && <FeedbackRegion key="config-changed">
      <div className="v2-feedback v2-overview-stale" role={feedback && !error ? undefined : 'status'}>
        <Settings2 size={16} aria-hidden="true" />{sample ? text.demoConfigChanged : text.configChanged}
      </div>
    </FeedbackRegion>}
    </AnimatePresence>
    {generationProgress}
    <div ref={resultContent}>
    <div className="v2-overview-metrics"><ProductionSummary result={result} prepared={prepared} sample={sample} userId={session.user?.id} profileId={session.activeProfile?.id} resultId={exportResultId}
      resultConfig={workflow?.historyItem?.result === result ? workflow.historyItem.config : undefined}
      history={[...(workflow?.resultHistory ?? []), ...(workflow?.archivedResults ?? [])]} newResult={Boolean(workflow?.currentResult || workflow?.finalResult)} onConfigure={() => openPanel('config')} /></div>
    <div className="v2-result-toolbar">
    <div className="v2-content-tabs" role="group" aria-label={text.resultTabs}>
      {([['schedule', text.scheduleTab, ManualScheduleIcon], ['analysis', text.analysisTab, RevenueIcon], ...(showManual ? [['manual', text.manualTab, EditIcon] as const] : []), ...(sample || restrictedPreview || workflow?.suggestions?.length || result.upgrade_suggestions_status ? [['training', text.trainingTab, CultivationIcon] as const] : [])] as const).map(([id, label, Icon]) => <button type="button" key={id} aria-pressed={view === id} onClick={() => selectResultView(id, label)}>
        <Icon size={17} aria-hidden="true" />{label}{view === id && <MotionNavIndicator layoutId="result-tab" variant="underline" />}
      </button>)}
    </div>
    {(sample || lockedView ? view === 'schedule' : view !== 'manual') && <div className="v2-result-actions" role="group" aria-label={text.result}>
      <button className="v2-button v2-button-secondary" type="button" disabled={busy || loadingResult} onClick={() => setExportOpen(true)}><Download size={16} aria-hidden="true" />{text.export}</button>
      {displayedSection === 'overview' && !sample && view === 'schedule' && session.activeProfile && <PageHelp key={`${session.activeProfile.id}:${arrivalKey}`} page="result" profileId={session.activeProfile.id} maaAvailable={features.maa_export && result.schedule_mode !== 'rotation' && Boolean(exportResultId)} maaDirect={workflow?.userCanExportMaaWithoutCoupon} inventoryIssue={Boolean(workflow?.inventoryError)} couponBalance={workflow?.inventoryLoaded && !workflow.inventoryError ? workflow.itemBalances.maa_export_trial_coupon ?? 0 : undefined} onOpenExport={() => setExportOpen(true)} />}
      {displayedSection === 'overview' && <ScheduleExplanation userId={session.user?.id} profileId={session.activeProfile?.id} resultId={exportResultId} sample={sample} result={result} />}
    </div>}
    </div>
    <div className="v2-feature-content v2-manual-workspace" hidden={view !== 'manual'}>
      {showSampleManual && view === 'manual' && <section className="v2-sample-manual">
        <SampleCapabilityNotice description={pauseNotices?.manual_schedule ?? text.advancedSample.manual} />
        <Suspense fallback={<Loading label={text.loading} />}><ReadOnlyScheduleBoard prepared={prepared} isRotationMode={resultMode === 'rotation'} shiftHours={result.shift_hours} activePlan={shift} onPlanChange={setShift} /></Suspense>
      </section>}
      {canManual && manualOpened && session.activeProfile && <Suspense fallback={<Loading label={text.loading} />}><ManualScheduleEditor revealCandidates showSimulationProgress key={manualKey} source={result} profileId={session.activeProfile.id} operators={operators} simulationBaseline={simulationBaseline} onDirtyChange={setManualDirty} renderExport={(props) => workflow && <ManualResultExport key={props.resultId} {...props} workflow={workflow}
        onRecover={(action) => { if (action === 'login') void navigate(authPath('login', returnTo)); else navigateSection(action) }} />} /></Suspense>}
    </div>
    <div className="v2-result-view" hidden={view === 'manual' && !lockedView}>
    <V2Transition motionKey={view}>
      {lockedView ? <LockedCapabilityPreview className="v2-locked-capability" title={lockedView[0]} description={lockedView[1]} /> : view === 'training' ? (
        <section className="v2-panel v2-feature-content v2-training-workspace v2-section-loading">
          {sample && <SampleCapabilityNotice />}
          <Suspense fallback={<Loading label={text.loading} />}>
            {!sample && <UpgradeSuggestionStatusNotice result={result} />}
            {sample ? <UpgradeSuggestions suggestions={sampleSuggestions} description={text.advancedSample.training} sortByCost={false} embedded />
              : <LiveUpgradeSuggestions suggestions={workflow?.suggestions ?? []} session={session} resultId={exportResultId} />}
          </Suspense>
        </section>
      ) : view === 'analysis' ? (
        <section className="v2-panel v2-analysis"><div className="v2-panel-heading"><h2>{text.analysisTab}</h2><span className="v2-neutral-tag">24h</span></div>
          {sample && <SampleCapabilityNotice description={text.advancedSample.analysis} />}
          <Suspense fallback={<Loading label={text.loading} />}>
            <IncomeAnalysis key={arrivalKey} result={result} prepared={prepared} revealedCharts={revealedCharts} />
          </Suspense>
        </section>
      ) : (
        <ScheduleBoard key={arrivalKey} result={result} prepared={prepared} expanded={expanded} onExpandedChange={setExpanded} shift={shift} onShiftChange={setShift}
          view={boardView} onViewChange={setBoardView} showProduction={!sample && canViewAnalysis && !result.preview_limit} />
      )}
    </V2Transition>
    </div>
    {view === 'schedule' && <ScheduleContext result={result} prepared={prepared} config={config} operators={owned} sampleOperators={sampleOperators}
      onConfigure={() => openPanel('config')} onOperators={() => openPanel('operators')} />}
    {!sample && session.user && session.activeProfile && previousResult && <ResultChanges key={`${arrivalKey}:${previousResult.id}`} userId={session.user.id} profileId={session.activeProfile.id} result={result} previous={previousResult} />}
    </div>
    <div className="v2-sample-notice"><span className="v2-notice-icon"><Sparkles size={16} /></span><p>{text.estimateNotice}</p>{sample && signedIn && <button type="button" onClick={() => openPanel('account')}>{text.account}<ArrowRight size={14} /></button>}</div>
      <ResultExportDrawer key={`${session.activeProfile?.id ?? 'sample'}:${exportResultId ?? manualKey}`} open={exportOpen} onOpenChange={setExportOpen} result={result} prepared={prepared} shift={shift} busy={busy} failure={exportFailure} exportNotice={exportNotice}
        onRecover={(action) => { setExportOpen(false); if (action === 'login') void navigate(authPath('login', returnTo)); else navigateSection(action) }}
        onDownloadMaa={!sample && features.maa_export ? onExport : undefined} onDownloadSample={sample ? downloadSample : undefined}
        onDownloadFullResult={!sample && canViewAnalysis && !result.preview_limit && features.full_result_export && workflow?.userCanDownloadFullResult ? workflow.handleDownloadFullResult : undefined}
        onRenewMaa={renewalProfile && features.maa_export && hasCapability({ permission: renewalProfile.permission }, 'export_maa_json') && workflow?.inventoryLoaded && !workflow.inventoryError && !workflow.userCanExportMaaWithoutCoupon && !(workflow.itemBalances.maa_export_trial_coupon ?? 0) ? () => setRenewalFeature(text.maaFile) : undefined}
        onRenewFullResult={renewalProfile && features.full_result_export && hasCapability({ permission: renewalProfile.permission }, 'export_full_result_json') ? () => setRenewalFeature(text.calculationFile) : undefined} />
      {renewalProfile?.expires_at && <ProfileRenewalDialog feature={renewalFeature} name={renewalProfile.display_name || text.account} expiresAt={renewalProfile.expires_at}
        onDismiss={() => setRenewalFeature(null)} onRenew={() => { setRenewalFeature(null); setExportOpen(false); void openProfile(renewalProfile, 'add-account', 'renew') }} />}
  </>
}

function SampleCapabilityNotice({ description }: { description?: string }) {
  return <div className="v2-sample-capability"><span className="v2-ready-tag">{text.advancedSample.readonly}</span>{description && <p>{description}</p>}</div>
}

function FeedbackRegion({ children, immediate = false }: { children: ReactNode; immediate?: boolean }) {
  const reduceMotion = useAppReducedMotion()
  const isPresent = useIsPresent()
  return (
    <motion.div className="v2-feedback-region" aria-hidden={isPresent ? undefined : true} inert={isPresent ? undefined : true}
      initial={immediate || reduceMotion ? false : { opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }}
      exit={{ opacity: 0, height: reduceMotion ? 'auto' : 0 }}
      transition={{ duration: reduceMotion ? 0 : motionTokens.duration.enter, ease: motionTokens.ease.enter }}>
      {children}
    </motion.div>
  )
}
