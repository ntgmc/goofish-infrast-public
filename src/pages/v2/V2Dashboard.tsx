import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, LayoutGroup, motion } from 'motion/react'
import { useAppReducedMotion } from '../../lib/motion-preference'
import { authPath } from '../../lib/auth-navigation'
import './auth.css'
import './christmas.css'
import { useOptionalTheme } from '../../lib/theme'
import { ExpandIcon as ChevronDown, BreadcrumbIcon, MenuIcon as Menu, CloseIcon as X, GenerateIcon, LoadingIcon, ConfigIcon as Settings2 } from '../../components/icons'
import { useLocation, useNavigate, useSearchParams } from 'react-router'
import Link from '../../components/InternalLink'
import { copy } from '../../copy'
import { ToolActive } from '../../lib/tool-active'
import { V2SectionLoading } from './WorkspaceLoading'
import { motionTokens } from '../../components/MotionPrimitives'
import { FIRST_SCHEDULE_INTENT_KEY } from '../../lib/first-schedule'
import { canonicalJson } from '../../lib/crypto'
import { NotificationBell } from '../../components/NotificationCenter'
import AnnouncementPopup from '../../components/AnnouncementPopup'
import WorkspaceSections, { type V2Workflow } from './WorkspaceSections'
import { sectionLabels, V2_GUEST_SECTIONS, v2Path, v2Section, v2SectionAvailable, type V2Section } from './navigation'
import V2Navigation from './V2Navigation'
import V2TopbarTools from './V2TopbarTools'
import { normalizeScheduleMode, SCHEDULE_MODE_LABELS, validateScheduleConfig } from '../../lib/config'
import type { AuthSuccessResponse, LicenseConfig, LicenseOperator, OptimizeResult, PermissionMode } from '../../lib/types'
import OptionsDrawer, { type OptionPanel, type V2Session } from './OptionsDrawer'
import { sortOperatorsForPreview } from '../tool/tool-utils'
import { V2PageTransition } from './V2Transition'
import { useSiteFeatures } from '../../lib/site-feature-context'
import ThemeSwitcher from '../../components/ThemeSwitcher'
import ProfileExpiryBanner from './ProfileExpiryBanner'
import GenerationAvailability from './GenerationAvailability'
import { reportPageVisit } from '../../lib/usage-tracking'

const text = copy.v2
const AnnouncementBanner = lazy(() => import('../../components/AnnouncementBanner'))
export const loadOverview = () => import('./V2Overview')
const V2Overview = lazy(loadOverview)

type DashboardProps = {
  session: V2Session
  workflow?: V2Workflow
  taskCenterAction?: ReactNode
  generationProgress?: ReactNode
  result: OptimizeResult | null
  operators: LicenseOperator[]
  config: LicenseConfig
  sample: boolean
  sampleOperators?: boolean
  configChanged?: boolean
  onUpdateConfig: (mutate: (config: LicenseConfig) => void) => void
  onImportOperators: (operators: LicenseOperator[]) => Promise<void>
  onGenerate?: () => void
  onManualDirtyChange?: (dirty: boolean) => void
  onExport?: () => void
  busy?: boolean
  loadingResult?: boolean
  generationDisabledReason?: string | null
  onRetryResult?: () => void
  errorAction?: 'save' | 'generation' | 'authorize'
  error?: string | null
  notice?: string | null
  permission?: PermissionMode
  canEditConfig?: boolean
  canViewAnalysis?: boolean
  canUseIntermediateConfig?: boolean
  children?: ReactNode
}

export default function V2Dashboard(props: DashboardProps) {
  const { session, workflow, taskCenterAction, generationProgress, operators, config, sample, onUpdateConfig,
    onImportOperators, sampleOperators = false, busy = false, loadingResult, generationDisabledReason, onGenerate, error, permission,
    onManualDirtyChange, canEditConfig = true, canUseIntermediateConfig = true, children } = props
  const { features } = useSiteFeatures()
  const startDisabledReason = generationDisabledReason ?? (sample && (!features.profiles || !features.schedule_generation) ? copy.features.schedule_read_only : null)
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
  const [navigationError, setNavigationError] = useState<string | null>(null)
  const [manualDirty, setManualDirty] = useState(false)
  const [toolDirty, setToolDirty] = useState(false)
  useEffect(() => { onManualDirtyChange?.(manualDirty) }, [manualDirty, onManualDirtyChange])
  const firstSchedule = sample && !workflow?.view.hasResult && !workflow?.queries.latestWorkspaceResult && !session.workspace?.latest_result
    && !workflow?.queries.archivedResults?.length && !session.workspace?.archived_results?.length && !session.workspace?.free_schedule_entitlement?.first_generated_at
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
  const reduceMotion = useAppReducedMotion()
  const christmas = useOptionalTheme()?.christmasEnabled
  const motionId = useId()
  const sortedOperators = useMemo(() => sortOperatorsForPreview(operators), [operators])
  const owned = useMemo(() => sortedOperators.filter((operator) => operator.own), [sortedOperators])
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
    if (payload.active_profile?.id === session.activeProfile?.id) void workflow?.commands.refreshInventory()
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
  return (
    <LayoutGroup id={motionId}>
    <div className="v2-app" data-christmas={christmas || undefined}>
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
            {christmas && <span className="v2-christmas-station" aria-hidden="true"><span /></span>}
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
          {overviewOpened && sample && workflow?.scheduleActivity ? <div hidden={displayedSection !== 'overview'}>
            <div className="v2-page-title"><h1>{text.generationProgress}</h1></div>
            {error && <p className="v2-feedback v2-feedback-error" role="alert">{error}</p>}
            {generationProgress}
          </div> : overviewOpened && <div hidden={displayedSection !== 'overview'}>
            <div className="v2-page-title v2-overview-heading">
              <div className="v2-overview-title"><h1>{sample ? text.exampleSchedule : text.title}</h1><span className="v2-ready-tag">{sample ? text.sampleSource : SCHEDULE_MODE_LABELS[normalizeScheduleMode(props.result?.schedule_mode)]}</span>
                {!sample && <span className="sr-only">{text.ownSource}</span>}
              </div>
              <div className="v2-banner-actions">
                <button type="button" className="v2-button v2-button-white" aria-label={text.configure} title={text.configure} onClick={() => openPanel('config')}><Settings2 size={16} aria-hidden="true" /><span>{text.configure}</span></button>
                {workflow?.scheduleActivity ? null : workflow?.view.resultIsCurrent && !busy ? <button type="button" className="v2-button v2-button-secondary" onClick={() => navigateSection('plans')}>{text.history}</button> :
                <button type="button" className={`v2-button ${workflow?.view.resultCheck === 'unverified' ? 'v2-button-secondary' : 'v2-button-primary'}`} disabled={busy || loadingResult || workflow?.view.resultCheck === 'checking' || Boolean(startDisabledReason)}
                  aria-describedby={sample && startDisabledReason ? 'v2-start-unavailable' : undefined} title={startDisabledReason ?? undefined}
                  onClick={() => sample ? navigateSection('generation') : onGenerate?.()}>{busy ? <LoadingIcon size={16} className="v2-spin" aria-hidden="true" /> : <GenerateIcon size={16} aria-hidden="true" />}{busy ? text.generating : sample ? text.generateMine : text.regenerate}</button>}
              </div>
              {sample && startDisabledReason && <p id="v2-start-unavailable" role="status">{startDisabledReason}</p>}
            </div>
            {displayedSection === 'overview' && !sample && !workflow?.scheduleActivity && !busy && !loadingResult && !startDisabledReason
              && !workflow?.view.resultIsCurrent && <GenerationAvailability />}
            <Suspense fallback={<V2SectionLoading section="overview" />}>
              <ToolActive.Provider value={displayedSection === 'overview'}>
              <V2Overview {...props} section={section} displayedSection={displayedSection} openPanel={openPanel} navigateSection={navigateSection}
                openProfile={openProfile} owned={owned} setManualDirty={setManualDirty} returnTo={returnTo} />
              </ToolActive.Provider>
            </Suspense>
          </div>}
          </>}</V2PageTransition>
          <footer className="v2-footer"><span>{text.brand}</span><nav>{(['pricing', 'status', 'support', 'terms', 'privacy', 'disclaimer'] as const).filter((entry) => v2SectionAvailable(entry, features)).map((entry) => <Link key={entry} to={v2Path(entry, session.activeProfile?.id)}>{sectionLabels[entry]}</Link>)}</nav></footer>
        </main>
      </div>
      {children}
      <OptionsDrawer panel={panel} onClose={closePanel} onOpenProfile={openProfile} onNavigate={navigateSection} session={guardedSession} config={config} operators={session.workspace?.operators ?? session.license?.operators ?? operators}
        onUpdateConfig={onUpdateConfig} permission={permission} canEditConfig={canEditConfig} canUseIntermediateConfig={canUseIntermediateConfig}
        sample={sample} busy={busy} configReadOnly={workflow?.state.loading} onImportOperators={onImportOperators} configDiffRows={workflow?.view.configDiffRows} hasPreviousResult={Boolean(workflow?.queries.latestWorkspaceResult)}
        onAccount={() => openPanel('account')} error={navigationError ?? error}
        onConfirmConfig={firstSchedule && section === 'generation' && session.license ? confirmConfig : undefined} confirmingConfig={confirmingConfig} />
      {signedIn && features.announcements && section !== 'announcements' && <AnnouncementPopup announcements={session.popups ?? []} userId={session.user?.id} onUnreadCountChange={session.setAnnouncementUnreadCount} announcementsPath={v2Path('announcements', session.activeProfile?.id)} />}
    </div>
    </LayoutGroup>
  )
}
