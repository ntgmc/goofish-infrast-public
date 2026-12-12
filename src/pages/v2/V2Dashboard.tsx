import { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, LayoutGroup, motion, useIsPresent } from 'motion/react'
import { useAppReducedMotion } from '../../lib/motion-preference'
import { authPath } from '../../lib/auth-navigation'
import './auth.css'
import { NextIcon as ArrowRight, ExpandIcon as ChevronDown, BreadcrumbIcon, ExportIcon as Download, MenuIcon as Menu, GenerateIcon, LoadingIcon, ConfigIcon as Settings2, InfoIcon as Sparkles, CloseIcon as X, ManualScheduleIcon, RevenueIcon, EditIcon, CultivationIcon } from '../../components/icons'
import { useLocation, useNavigate, useSearchParams } from 'react-router'
import Link from '../../components/InternalLink'
import FeedbackButton from '../../components/FeedbackDialog'
import { copy } from '../../copy'
import { Loading } from './components/WorkspaceUI'
import { MotionNavIndicator, motionTokens } from '../../components/MotionPrimitives'
import { prepareResult } from '../../components/result-panel/formatters'
import InventoryDepletionWarning from '../../components/result-panel/InventoryDepletionWarning'
import { getMaaExportNotice } from '../tool/optimize/maa-export-notice'
import { manualSourceKey } from '../../lib/manual-schedule'
import { hasCapability, isProfileExpired } from '../../lib/product-catalog'
import { FIRST_SCHEDULE_INTENT_KEY } from '../../lib/first-schedule'
import { canonicalJson } from '../../lib/crypto'
import { NotificationBell } from '../../components/NotificationCenter'
import AnnouncementPopup from '../../components/AnnouncementPopup'
import { LockedCapabilityPreview, UpgradeSuggestionStatusNotice } from '../tool/optimize/ResultSection'
import WorkspaceSections, { type V2Workflow } from './WorkspaceSections'
import { sectionLabels, V2_GUEST_SECTIONS, v2Path, v2Section, v2SectionAvailable, type V2Section } from './navigation'
import V2Navigation from './V2Navigation'
import V2TopbarTools from './V2TopbarTools'
import { normalizeScheduleMode, SCHEDULE_MODE_LABELS, validateScheduleConfig } from '../../lib/config'
import type { AuthSuccessResponse, LicenseConfig, LicenseOperator, OptimizeResult, PermissionMode } from '../../lib/types'
import ScheduleBoard from './ScheduleBoard'
import ScheduleContext from './ScheduleContext'
import IncomeAnalysis from './IncomeAnalysis'
import ProductionSummary from './ProductionSummary'
import ScheduleExplanation from './ScheduleExplanation'
import ResultChanges from './ResultChanges'
import PageHelp from './pages/PageHelp'
import ResultExportDrawer from './ResultExportDrawer'
import ManualResultExport from './ManualResultExport'
import OptionsDrawer, { type OptionPanel, type V2Session } from './OptionsDrawer'
import { hasFreePreviewAccess, isFreePreviewTrialActive, sortOperatorsForPreview } from '../tool/tool-utils'
import V2Transition, { V2PageTransition } from './V2Transition'
import { useSiteFeatures } from '../../lib/site-feature-context'
import ThemeSwitcher from '../../components/ThemeSwitcher'
import ProfileExpiryBanner from './ProfileExpiryBanner'
import ProfileRenewalDialog from './ProfileRenewalDialog'
import { ProfileUpgradeEntry } from './ProfileUpgrade'
import { reportPageVisit } from '../../lib/usage-tracking'
import { normalizeUpgradeSuggestions } from '../tool/optimize/workflow-utils'
import { SAMPLE_OPERATORS } from './sample-result'

const text = copy.v2
type View = 'schedule' | 'analysis' | 'manual' | 'training'
const AnnouncementBanner = lazy(() => import('../../components/AnnouncementBanner'))
const ManualScheduleEditor = lazy(() => import('../../components/result-panel/ManualScheduleEditor'))
const ReadOnlyScheduleBoard = lazy(() => import('../../components/result-panel/ResultBoardV2'))
const UpgradeSuggestions = lazy(() => import('../../components/UpgradeSuggestions'))
const LiveUpgradeSuggestions = lazy(() => import('./LiveUpgradeSuggestions'))

export default function V2Dashboard({ session, workflow, taskCenterAction, generationProgress, result, operators, config, sample, configChanged, onUpdateConfig,
  onImportOperators, onGenerate, onExport, sampleOperators = false, busy = false, loadingResult = false, generationDisabledReason, onRetryResult, error, notice,
  permission, onManualDirtyChange, canEditConfig = true, canViewAnalysis = true, canUseIntermediateConfig = true, children }: {
  session: V2Session
  workflow?: V2Workflow
  taskCenterAction?: ReactNode
  generationProgress?: ReactNode
  result: OptimizeResult
  operators: LicenseOperator[]
  config: LicenseConfig
  sample: boolean
  sampleOperators?: boolean
  configChanged: boolean
  onUpdateConfig: (mutate: (config: LicenseConfig) => void) => void
  onImportOperators: (operators: LicenseOperator[]) => Promise<void>
  onGenerate?: () => void
  onManualDirtyChange?: (dirty: boolean) => void
  onExport?: () => void
  busy?: boolean
  loadingResult?: boolean
  generationDisabledReason?: string | null
  onRetryResult?: () => void
  error?: string | null
  notice?: string | null
  permission?: PermissionMode
  canEditConfig?: boolean
  canViewAnalysis?: boolean
  canUseIntermediateConfig?: boolean
  children?: ReactNode
}) {
  const { features, pauseNotices } = useSiteFeatures()
  const [params, setParams] = useSearchParams()
  const { hash, pathname } = useLocation()
  const navigate = useNavigate()
  const section = v2Section(params, hash, pathname)
  const banner = session.banner ?? (features.announcements && section !== 'announcements' ? session.popups?.find((item) => item.active) ?? null : null)
  const [overviewOpened, setOverviewOpened] = useState(section === 'overview')
  if (section === 'overview' && !overviewOpened) setOverviewOpened(true)
  const reportedPage = useRef<string | null>(null)
  useEffect(() => {
    const report = () => {
      if (document.visibilityState === 'hidden' || !v2SectionAvailable(section, features) || reportedPage.current === section) return
      reportedPage.current = section
      void reportPageVisit(section)
    }
    report()
    document.addEventListener('visibilitychange', report)
    return () => document.removeEventListener('visibilitychange', report)
  }, [section, features])
  const startDisabledReason = generationDisabledReason ?? (!features.profiles || !features.schedule_generation ? copy.features.schedule_read_only : null)
  const [navigationError, setNavigationError] = useState<string | null>(null)
  const [manualOpened, setManualOpened] = useState(false)
  const [manualDirty, setManualDirty] = useState(false)
  const [toolDirty, setToolDirty] = useState(false)
  useEffect(() => { onManualDirtyChange?.(manualDirty) }, [manualDirty, onManualDirtyChange])
  const firstSchedule = sample && !workflow?.hasResult && !workflow?.latestWorkspaceResult && !session.workspace?.latest_result
    && !workflow?.archivedResults?.length && !session.workspace?.archived_results?.length && !session.workspace?.free_schedule_entitlement?.first_generated_at
  const confirmationKey = `maatool:first-schedule:config:${session.user?.id}:${session.activeProfile?.id}`
  const [confirmedConfig, setConfirmedConfig] = useState(() => {
    try { return window.sessionStorage.getItem(confirmationKey) } catch { return null }
  })
  const [confirmingConfig, setConfirmingConfig] = useState(false)
  const configConfirmed = confirmedConfig === canonicalJson(config)
  useEffect(() => {
    try {
      if (firstSchedule && section === 'generation' && !session.user) window.localStorage.setItem(FIRST_SCHEDULE_INTENT_KEY, 'true')
      if (!sample) window.localStorage.removeItem(FIRST_SCHEDULE_INTENT_KEY)
    } catch { /* Storage may be disabled. */ }
  }, [firstSchedule, section, session.user, sample])
  const [panel, setPanel] = useState<OptionPanel | null>(null)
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
  const [mobileNavigation, setMobileNavigation] = useState(false)
  const menuButton = useRef<HTMLButtonElement>(null)
  const navigationClose = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!mobileNavigation) return
    navigationClose.current?.focus()
    const previousOverflow = document.documentElement.style.overflow
    document.documentElement.style.overflow = 'hidden'
    const mobileViewport = window.matchMedia('(max-width: 60rem)')
    const closeOnDesktop = () => { if (!mobileViewport.matches) setMobileNavigation(false) }
    mobileViewport.addEventListener('change', closeOnDesktop)
    return () => {
      document.documentElement.style.overflow = previousOverflow
      mobileViewport.removeEventListener('change', closeOnDesktop)
      if (mobileViewport.matches && !document.querySelector('[data-slot="dialog-content"]')) menuButton.current?.focus()
    }
  }, [mobileNavigation])
  const [downloadNotice, setDownloadNotice] = useState(false)
  const feedback = loadingResult ? text.loadingResult : error ?? notice ?? (downloadNotice ? text.exported : null)
  const reduceMotion = useAppReducedMotion()
  const motionId = useId()
  const resultOperators = sample ? SAMPLE_OPERATORS : operators
  const prepared = useMemo(() => prepareResult(result, result.schedule_mode === 'rotation', result.dormitory_rule === 'maa_pure_autofill', resultOperators), [result, resultOperators])
  const sampleSuggestions = useMemo(() => sample ? normalizeUpgradeSuggestions(result.upgrade_suggestions) : [], [sample, result.upgrade_suggestions])
  const sortedOperators = useMemo(() => sortOperatorsForPreview(operators), [operators])
  const owned = useMemo(() => sortedOperators.filter((operator) => operator.own), [sortedOperators])
  const resultMode = normalizeScheduleMode(result.schedule_mode)
  const profileName = session.activeProfile?.display_name
  const signedIn = Boolean(session.user)
  const profileLabel = profileName ?? (signedIn ? text.account : text.login)
  const returnTo = `${pathname}${params.size ? `?${params}` : ''}${hash}`
  const openPanel = useCallback((next: OptionPanel) => {
    setMobileNavigation(false)
    if (next === 'account' && !session.user) { void navigate(authPath('login', returnTo)); return }
    setPanel(next)
  }, [navigate, returnTo, session.user])
  useEffect(() => {
    if (['new', 'history'].includes(params.get('feedback') ?? '') && !session.user) void navigate(authPath('login', returnTo), { replace: true })
  }, [params, session.user, navigate, returnTo])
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
  useEffect(() => { setShift(0); setManualOpened(false); setManualDirty(false) }, [manualKey])
  useEffect(() => { if (!showManual && view === 'manual') setView('schedule') }, [showManual, view])
  useEffect(() => { setPanel(null) }, [section])
  useEffect(() => {
    const requested = params.get('panel')
    if (requested === 'operators' || requested === 'config') setPanel(requested)
  }, [params])

  function navigateSection(next: V2Section) {
    setMobileNavigation(false)
    setPanel(null)
    const target = v2Path(next, session.activeProfile?.id)
    if (!session.user && !V2_GUEST_SECTIONS.includes(next) && v2SectionAvailable(next, features)) {
      void navigate(authPath('login', target, undefined, returnTo))
      return
    }
    void navigate(target)
  }
  async function openProfile(profile: V2Session['profiles'][number], next: V2Section = 'overview', mode: 'upgrade' | 'renew' = 'upgrade') {
    if (busy || session.openingProfileId || ((manualDirty || toolDirty) && !window.confirm(text.discardManual))) return
    if (!await session.flushConfigSave()) { setNavigationError(text.saveFailed); return }
    try {
      if (!await session.refreshProfileWorkspace(profile)) return
      setManualDirty(false)
      setToolDirty(false)
      setPanel(null)
      void navigate(`${v2Path(next, profile.id)}${next === 'add-account' ? `&mode=${mode}` : ''}`)
    } catch (caught) { setNavigationError(caught instanceof Error ? caught.message : text.resultLoadFailed) }
  }
  async function accountAdded(payload: AuthSuccessResponse) {
    let keepCurrent = false
    if (session.activeProfile && payload.active_profile?.id !== session.activeProfile.id) {
      keepCurrent = (manualDirty || toolDirty) && !window.confirm(text.discardManual)
      if (!keepCurrent && !await session.flushConfigSave()) { keepCurrent = true; setNavigationError(text.saveFailed) }
    }
    const next = keepCurrent ? { ...payload, active_profile: session.activeProfile, workspace: session.workspace } : payload
    session.applyAuthPayload(next)
    setPanel(null)
    void navigate(v2Path(section === 'generation' ? 'generation' : 'profiles', next.active_profile?.id))
  }
  async function logout() {
    if ((manualDirty || toolDirty) && !window.confirm(text.discardManual)) return
    if (!await session.flushConfigSave()) { setNavigationError(text.saveFailed); return }
    await session.handleLogout()
  }
  const guardedSession = { ...session, handleLogout: logout }
  function closePanel() {
    setPanel(null)
    if (params.has('panel')) setParams((current) => { const next = new URLSearchParams(current); next.delete('panel'); return next }, { replace: true })
  }
  async function confirmConfig() {
    if (confirmingConfig) return false
    setConfirmingConfig(true)
    try {
      const validation = validateScheduleConfig(config)
      if (!validation.ok) { setNavigationError(validation.message); return false }
      if (!await session.flushConfigSave()) { setNavigationError(text.firstSchedule.configFailed); return false }
      const confirmed = canonicalJson(config)
      setConfirmedConfig(confirmed)
      try { window.sessionStorage.setItem(confirmationKey, confirmed) } catch { /* Storage may be disabled. */ }
      setNavigationError(null)
      return true
    } catch (caught) {
      setNavigationError(caught instanceof Error ? caught.message : text.firstSchedule.configFailed)
      return false
    } finally { setConfirmingConfig(false) }
  }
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

  return (
    <LayoutGroup id={motionId}>
    <div className="v2-app">
      <AnimatePresence>
        {mobileNavigation && <motion.button key="navigation-scrim" className="v2-nav-scrim" type="button" onClick={() => setMobileNavigation(false)} aria-label={text.close}
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: reduceMotion ? 0 : motionTokens.duration.exit }} />}
      </AnimatePresence>
      <aside id="v2-navigation" className={`v2-sidebar ${mobileNavigation ? 'v2-sidebar-open' : ''}`} role={mobileNavigation ? 'dialog' : undefined} aria-modal={mobileNavigation || undefined} aria-label={text.navigation}
        onKeyDown={(event) => {
          if (!mobileNavigation) return
          if (event.key === 'Escape') { event.preventDefault(); setMobileNavigation(false) }
          if (event.key !== 'Tab') return
          const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('a[href], button:not(:disabled), summary'))
            .filter((node) => node.getClientRects().length > 0 && (node.tagName === 'SUMMARY' || !node.closest('details:not([open])')))
          const first = controls[0], last = controls[controls.length - 1]
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
        }}>
        <div className="v2-sidebar-header">
          <Link to={v2Path('overview', session.activeProfile?.id)} className="v2-brand" onClick={() => setMobileNavigation(false)}><img className="v2-brand-mark" src="/assets/maatool-v2-icon.svg" width="36" height="36" alt="" />
            <span><strong>{text.brand}</strong><small>{text.brandDescription}</small></span></Link>
          <button ref={navigationClose} className="v2-mobile-close v2-icon-button" type="button" onClick={() => setMobileNavigation(false)} aria-label={text.sidebar.close}><X size={20} aria-hidden="true" /></button>
        </div>
        <V2Navigation section={section} session={session} operatorCount={owned.length} sampleOperators={sampleOperators}
          onPanel={openPanel} onClose={() => setMobileNavigation(false)} />
      </aside>
      <div className="v2-workspace" inert={mobileNavigation || undefined}>
        <header className="v2-topbar">
          <div className="v2-topbar-context">
            <button ref={menuButton} className="v2-menu-button v2-icon-button" type="button" onClick={() => setMobileNavigation(true)} aria-label={text.menu} aria-expanded={mobileNavigation} aria-controls="v2-navigation"><Menu size={20} aria-hidden="true" /></button>
            <nav className="v2-breadcrumb" aria-label={text.topbar.location}>
              <ol>
                <li><Link to={v2Path('overview', session.activeProfile?.id)}>{text.workspace}</Link></li>
                <li><BreadcrumbIcon size={14} aria-hidden="true" /><span aria-current="page">{sectionLabels[section]}</span></li>
              </ol>
            </nav>
          </div>
          <div className="v2-topbar-actions">
            <div className="v2-topbar-tools" role="group" aria-label={text.topbar.actions}>
              <V2TopbarTools>
                {taskCenterAction && <div className="v2-feature-content" title={copy.optimize.pages_tool_optimize_OptimizationTaskCenter_033}>{taskCenterAction}<span className="v2-tool-label">{copy.optimize.pages_tool_optimize_OptimizationTaskCenter_033}</span></div>}
                <div className="v2-feature-content" title={text.topbar.theme}><ThemeSwitcher iconOnly /><span className="v2-tool-label">{text.topbar.theme}</span></div>
              </V2TopbarTools>
              <div title={copy.notifications.title}><NotificationBell iconOnly onInventory={() => navigateSection('inventory')} /></div>
            </div>
            {!signedIn ? <div className="v2-auth-actions"><Link to={authPath('login', returnTo)} className="v2-button v2-button-secondary">{copy.auth.components_AuthForm_008}</Link><Link to={authPath('register', returnTo)} className="v2-button v2-button-primary">{copy.auth.components_AuthForm_009}</Link></div> : <button className="v2-profile-button" type="button" aria-label={profileLabel} title={profileLabel} aria-haspopup="dialog" aria-expanded={panel === 'account'} onClick={() => openPanel('account')}>
              {profileName && <span className="v2-profile-avatar" aria-hidden="true">{Array.from(profileName)[0]}</span>}
              <span className="v2-profile-label">{profileName && <small>{text.topbar.profile}</small>}<span>{profileLabel}</span></span>
              <ChevronDown className="v2-profile-chevron" size={14} aria-hidden="true" />
            </button>}
          </div>
        </header>
        <main className="v2-main" tabIndex={-1} data-route-focus>
          {session.authStatus === 'error' && <p className="v2-feedback v2-feedback-error" role="alert">{text.loginServiceUnavailable}<button type="button" onClick={session.retryAuth}>{copy.common.pages_ToolPage_005}</button></p>}
          {navigationError && <p className="v2-feedback v2-feedback-error" role="alert">{navigationError}<button type="button" onClick={() => { session.retryConfigSave(); setNavigationError(null) }}>{text.loginRetry}</button></p>}
          {session.user && session.activeProfile && features.profiles && <ProfileExpiryBanner userId={session.user.id} profile={session.activeProfile}
            onRenew={() => void openProfile(session.activeProfile!, 'add-account', session.activeProfile!.kind === 'cdk' ? 'renew' : 'upgrade')} />}
          {banner?.active && <Suspense fallback={null}><AnnouncementBanner announcement={banner} /></Suspense>}
          <V2PageTransition motionKey={section} className="v2-page-transition">{(displayedSection) => <>
          <WorkspaceSections section={displayedSection} session={guardedSession} workflow={workflow} generationProgress={generationProgress} onAccountAdded={accountAdded} onToolDirtyChange={setToolDirty} onOpenProfile={(profile) => openProfile(profile, section === 'skland' ? 'skland' : section === 'manual-tool' ? 'manual-tool' : 'overview')} onUpgradeProfile={(profile) => openProfile(profile, 'add-account')} onNavigate={navigateSection} onConfig={() => openPanel('config')} onOperators={() => openPanel('operators')} generationDisabledReason={generationDisabledReason}
            firstSchedule={firstSchedule} configConfirmed={configConfirmed} />
          {overviewOpened && <div hidden={displayedSection !== 'overview'}>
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
          {children}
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
                <IncomeAnalysis key={arrivalKey} result={result} prepared={prepared} revealedCharts={revealedCharts} />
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
          </div>}
          </>}</V2PageTransition>
          <footer className="v2-footer"><span>{text.brand}</span><nav>{(['pricing', 'status', 'support', 'terms', 'privacy', 'disclaimer'] as const).filter((entry) => v2SectionAvailable(entry, features)).map((entry) => <Link key={entry} to={v2Path(entry, session.activeProfile?.id)}>{sectionLabels[entry]}</Link>)}</nav></footer>
        </main>
      </div>
      <ResultExportDrawer key={`${session.activeProfile?.id ?? 'sample'}:${exportResultId ?? manualKey}`} open={exportOpen} onOpenChange={setExportOpen} result={result} prepared={prepared} shift={shift} busy={busy} failure={exportFailure} exportNotice={exportNotice}
        onRecover={(action) => { setExportOpen(false); if (action === 'login') void navigate(authPath('login', returnTo)); else navigateSection(action) }}
        onDownloadMaa={!sample && features.maa_export ? onExport : undefined} onDownloadSample={sample ? downloadSample : undefined}
        onDownloadFullResult={!sample && canViewAnalysis && !result.preview_limit && features.full_result_export && workflow?.userCanDownloadFullResult ? workflow.handleDownloadFullResult : undefined}
        onRenewMaa={renewalProfile && features.maa_export && hasCapability({ permission: renewalProfile.permission }, 'export_maa_json') && workflow?.inventoryLoaded && !workflow.inventoryError && !workflow.userCanExportMaaWithoutCoupon && !(workflow.itemBalances.maa_export_trial_coupon ?? 0) ? () => setRenewalFeature(text.maaFile) : undefined}
        onRenewFullResult={renewalProfile && features.full_result_export && hasCapability({ permission: renewalProfile.permission }, 'export_full_result_json') ? () => setRenewalFeature(text.calculationFile) : undefined} />
      <OptionsDrawer panel={panel} onClose={closePanel} onOpenProfile={openProfile} onNavigate={navigateSection} session={guardedSession} config={config} operators={session.workspace?.operators ?? session.license?.operators ?? operators}
        onUpdateConfig={onUpdateConfig} permission={permission} canEditConfig={canEditConfig} canUseIntermediateConfig={canUseIntermediateConfig}
        sample={sample} busy={busy} configReadOnly={workflow?.loading} onImportOperators={onImportOperators} configDiffRows={workflow?.configDiffRows} hasPreviousResult={Boolean(workflow?.latestWorkspaceResult)}
        onAccount={() => openPanel('account')} error={navigationError ?? error}
        onConfirmConfig={firstSchedule && section === 'generation' && session.license ? confirmConfig : undefined} confirmingConfig={confirmingConfig} />
      {renewalProfile?.expires_at && <ProfileRenewalDialog feature={renewalFeature} name={renewalProfile.display_name || text.account} expiresAt={renewalProfile.expires_at}
        onDismiss={() => setRenewalFeature(null)} onRenew={() => { setRenewalFeature(null); setExportOpen(false); void openProfile(renewalProfile, 'add-account', 'renew') }} />}
      {signedIn && features.announcements && section !== 'announcements' && <AnnouncementPopup announcements={session.popups ?? []} userId={session.user?.id} onUnreadCountChange={session.setAnnouncementUnreadCount} announcementsPath={v2Path('announcements', session.activeProfile?.id)} />}
    </div>
    </LayoutGroup>
  )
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
