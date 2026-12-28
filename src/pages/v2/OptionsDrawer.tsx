import { lazy, Suspense, useRef, useState } from 'react'
import GuestAccountLink from '../../components/GuestAccountLink'
import { describeConfigDiff, type ConfigDiffItem } from '../../lib/workspace-history'
import { NotificationIcon, BalanceIcon, BillingIcon, InventoryIcon, LoadingIcon, NextIcon as ArrowRight, SelectedIcon as Check, SettingsIcon, LogoutIcon as LogOut, AccountIcon as UserRound, SuccessIcon } from '../../components/icons'
import SklandIcon from '../../components/SklandIcon'
import AppearanceSettings from './AppearanceSettings'
import DefaultProfileButton from './DefaultProfileButton'
import { useSklandSnapshot } from '../../hooks/useSklandSnapshot'
import { recordSklandSnapshotError } from '../../lib/skland-snapshot-client'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../components/ui/dialog'
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover'
import { copy } from '../../copy'
import '../v3/drawers.css'
import { validateScheduleConfig } from '../../lib/config'
import { hasConfirmedFacilityLayout } from '../../lib/facility-layout'
import { useSiteFeatures } from '../../lib/site-feature-context'
import { METERED_BILLING_AVAILABLE } from '../../lib/site-features'
import type { LicenseConfig, LicenseOperator, PermissionMode } from '../../lib/types'
import type { useToolSession } from '../tool/useToolSession'
import { getProfileAccessLabel, hasFreePreviewAccess } from '../tool/tool-utils'
import ConfigSaveStatus from '../tool/workspace/ConfigSaveStatus'
import V2Transition from './V2Transition'
import { Loading } from './components/WorkspaceUI'
import { sectionLabels, v2SectionAvailable, type V2Section } from './navigation'

const text = copy.v2
const ConfigCapabilityPreview = lazy(() => import('../../components/ConfigCapabilityPreview'))
const SklandDataActions = lazy(() => import('../../components/SklandDataActions'))
const ConfigEditor = lazy(() => import('../../components/ConfigEditor'))
const OperatorManagementPanel = lazy(() => import('./OperatorManagementPanel'))
export type OptionPanel = 'operators' | 'config' | 'account' | 'settings'
export type V2Session = ReturnType<typeof useToolSession>

const accountEntries = [
  { section: 'messages', icon: NotificationIcon },
  { section: 'skland', icon: SklandIcon },
  { section: 'inventory', icon: InventoryIcon }, { section: 'settings', icon: SettingsIcon },
  { section: 'commercial', icon: BillingIcon },
] as const

const titles: Record<OptionPanel, string> = {
  operators: text.operators, config: text.facilities, settings: text.appearance.title,
  account: text.account,
}

export default function OptionsDrawer({ panel, onClose, onOpenProfile, onNavigate, session, config, operators, onUpdateConfig, permission,
  canEditConfig = true, canUseIntermediateConfig = true, configReadOnly = false, sample, busy, onImportOperators, onAccount, error, configDiffRows, hasPreviousResult, onConfirmConfig, confirmingConfig = false }: {
  panel: OptionPanel | null
  onClose: () => void
  onOpenProfile: (profile: V2Session['profiles'][number]) => Promise<void>
  onNavigate: (section: V2Section) => void
  session: V2Session
  config: LicenseConfig
  operators: LicenseOperator[]
  onUpdateConfig: (mutate: (config: LicenseConfig) => void) => void
  permission?: PermissionMode
  canEditConfig?: boolean
  canUseIntermediateConfig?: boolean
  configReadOnly?: boolean
  sample: boolean
  busy: boolean
  onImportOperators: (operators: LicenseOperator[]) => Promise<void>
  onAccount: () => void
  error?: string | null
  configDiffRows?: ConfigDiffItem[]
  hasPreviousResult?: boolean
  onConfirmConfig?: () => Promise<boolean>
  confirmingConfig?: boolean
}) {
  const opener = useRef<HTMLElement | null>(null)
  const reviewLayout = useRef<() => void>(null)
  const featureState = useSiteFeatures()
  const personalEntries = accountEntries.filter(({ section }) => v2SectionAvailable(section, featureState.features, featureState.access))
  const authorization = useSklandSnapshot(session.user?.id, session.activeProfile, false)
  const [lastPanel, setLastPanel] = useState(panel)
  if (panel !== null && panel !== lastPanel) setLastPanel(panel)
  const shownPanel = panel ?? lastPanel
  const isConfig = shownPanel === 'config'
  const isAccount = shownPanel === 'account'
  const availableProfiles = session.cdkProfiles.filter((profile) => (METERED_BILLING_AVAILABLE && featureState.features.metered_billing) || !profile.kind.startsWith('metered_'))
  const validation = validateScheduleConfig(config)
  const needsLayout = !configReadOnly && !hasConfirmedFacilityLayout(config)
  const differences = isConfig && session.conflictConfig ? describeConfigDiff(config, session.conflictConfig) : []
  const exampleData = sample && !session.license
  const description = shownPanel === 'settings' ? text.appearance.description : isConfig ? exampleData ? text.demoConfigDescription : sample ? text.firstSchedule.firstConfig : text.configDescription
    : shownPanel === 'operators' ? exampleData ? text.sampleOperatorDescription : text.operatorDescription
      : session.user ? text.accountManagementDescription : text.accountDescription

  return (
    <Dialog open={panel !== null} onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className={`v2-drawer ${isConfig ? 'v2-drawer-wide v2-config-drawer' : shownPanel === 'operators' ? 'v2-management-drawer v2-operators-drawer' : isAccount ? 'v2-management-drawer v2-account-drawer' : ''}`} showCloseButton closeLabel={text.close}
        onOpenAutoFocus={() => { opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null }}
        onCloseAutoFocus={(event) => { event.preventDefault(); setLastPanel(null); if (opener.current?.isConnected) opener.current.focus({ preventScroll: true }) }}>
        <div className="v2-drawer-heading">
          <DialogTitle>{shownPanel ? titles[shownPanel] : ''}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
          {isConfig && <div className="v2-config-feedback">
            {validation.ok && <span className="v2-layout-counts">{text.configEditor.roomSummary(config.trading_stations_count, config.manufacturing_stations_count, config.layout.split('-')[2])}</span>}
            {!validation.ok ? <p id="v2-config-validation" role="status" className="tool-alert tool-alert--warning">{validation.message}</p>
              : error && session.configSyncStatus !== 'failed' && session.configSyncStatus !== 'conflict' ? <p role="alert" className="v2-feedback v2-feedback-error">{error}</p>
                : <ConfigSaveStatus status={session.configSyncStatus} onRetry={session.retryConfigSave} sample={exampleData} compact />}
          </div>}
        </div>
        <V2Transition motionKey={shownPanel ?? 'closed'} className="v2-drawer-body" layoutScroll>
        <Suspense fallback={<Loading label={text.loading} />}>
        {isConfig && (
          <>
            {differences.length > 0 && <details open className="v2-config-changes">
              <summary>{copy.workspace.config_compare_conflict}</summary>
              <dl>{differences.map(row => <div key={row.label}><dt>{row.label}</dt><dd>{copy.workspace.config_conflict_values(row.before, row.after)}</dd></div>)}</dl>
            </details>}
            <ConfigCapabilityPreview config={config} enabled={!canEditConfig}>
            <ConfigEditor reviewLayoutRef={reviewLayout} guideSklandImport showOrundumPreference profileId={session.activeProfile?.id}
              sklandAuthorizationMessage={authorization.needsAuthorization ? session.activeProfile?.skland_binding ? copy.skland.configReview.expired : copy.skland.configReview.unbound : undefined}
              sklandActions={authorization.needsAuthorization ? <SklandDataActions secondary session={session} profile={session.activeProfile} /> : undefined}
              onSklandError={(error) => { if (session.user && session.activeProfile) recordSklandSnapshotError(session.user.id, session.activeProfile, error) }} config={config} canEdit={canEditConfig} readOnly={configReadOnly} canEditIntermediateInventory={canUseIntermediateConfig}
              canSelectPreset={canUseIntermediateConfig} canEditFixedShiftHours={canEditConfig || Boolean(session.activeProfile && hasFreePreviewAccess(session.activeProfile))} permission={permission}
              note={session.activeProfile && hasFreePreviewAccess(session.activeProfile) && !canEditConfig
                ? `${copy.common.components_ConfigEditor_024}${getProfileAccessLabel(session.activeProfile)}${copy.common.components_ConfigEditor_025}`
                : undefined}
              validation={validation} onUpdate={onUpdateConfig} embedded hideHeader hideValidation />
            </ConfigCapabilityPreview>
            {hasPreviousResult && <details className="v2-config-changes">
              <summary>{text.configEditor.changes}{Boolean(configDiffRows?.length) && <span>{configDiffRows!.length}</span>}</summary>
              {configDiffRows?.length ? <dl>{configDiffRows.map((row) => <div key={row.label}><dt>{row.label}</dt><dd>{copy.optimize.pages_tool_optimize_ConfigSection_012}{row.before}<br />{copy.optimize.pages_tool_optimize_ConfigSection_013}{row.after}</dd></div>)}</dl>
                : <p role="status">{copy.optimize.pages_tool_optimize_ConfigSection_014}</p>}
            </details>}
          </>
        )}
        {shownPanel === 'operators' && <OperatorManagementPanel key={session.activeProfile?.id ?? 'guest'}
          session={session} config={config} operators={operators} busy={busy} onImportOperators={onImportOperators}
          onAccount={onAccount} onManageProfiles={() => onNavigate('profiles')} />}
        {shownPanel === 'account' && (
          <div className="v2-options-content v2-account-content">
            {session.user ? (
              <>
                <div className="v2-account-card"><span className="v2-account-avatar"><UserRound size={22} aria-hidden="true" /></span>
                  <div><span>{text.accountDrawer.signedIn}</span><strong>{session.user.email}</strong></div>
                  <button type="button" className="v2-button v2-button-secondary" onClick={() => onNavigate('balance')}><BalanceIcon size={18} aria-hidden="true" />{copy.balance.nav}<ArrowRight size={16} aria-hidden="true" /></button>
                </div>
                <section className="v2-account-profiles" aria-label={text.profiles}>
                  <div className="v2-operator-section-heading"><h3>{text.accountDrawer.switchProfile}</h3>
                    {v2SectionAvailable('profiles', featureState.features, featureState.access) && <button type="button" className="v2-text-button" onClick={() => onNavigate('profiles')}>{text.manageProfiles}<ArrowRight size={14} aria-hidden="true" /></button>}
                  </div>
                  <div className="v2-profile-options">{availableProfiles.map((profile) => {
                    const current = profile.id === session.activeProfile?.id
                    const opening = profile.id === session.openingProfileId
                    return <div className="v2-profile-row" key={profile.id}>
                      <button type="button" className="v2-profile-option" aria-pressed={current} aria-busy={opening}
                        disabled={busy || session.openingProfileId !== null} onClick={() => void onOpenProfile(profile)}>
                        <span className="v2-account-avatar" aria-hidden="true">{Array.from(profile.display_name)[0] ?? text.guest[0]}</span>
                        <span className="v2-profile-option-label"><strong>{profile.display_name}</strong><small>
                          {profile.id === session.defaultProfileId && <span className="v2-default-badge">{text.accounts.defaultProfile}</span>}
                          {opening ? text.accountDrawer.opening : getProfileAccessLabel(profile)}
                        </small></span>
                        <span className="v2-profile-option-state">{opening ? <LoadingIcon size={18} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                          : current ? <><span>{text.topbar.profile}</span><Check size={18} aria-hidden="true" /></> : <ArrowRight size={18} aria-hidden="true" />}</span>
                      </button>
                      <DefaultProfileButton session={session} profile={profile} />
                    </div>
                  })}</div>
                  {session.defaultProfileError ? <p role="alert" className="v2-error">{text.accounts.defaultFailed}</p>
                    : session.defaultProfileId && <p className="v2-muted">{text.accounts.defaultHint}</p>}
                  {!availableProfiles.length && <div className="v2-account-empty"><p className="v2-muted">{text.accountDrawer.empty}</p>
                    {v2SectionAvailable('add-account', featureState.features, featureState.access) && <button type="button" className="v2-button v2-button-primary" onClick={() => onNavigate('add-account')}>{text.addAccount}<ArrowRight size={16} aria-hidden="true" /></button>}</div>}
                  {session.workspaceLoadError && <p role="alert" className="v2-error">{session.workspaceLoadError}</p>}
                </section>
                {personalEntries.length > 0 && <section className="v2-account-personal">
                  <h3>{text.personal}</h3>
                  <nav className="v2-account-links" aria-label={text.personal}>{personalEntries.map(({ section, icon: Icon }) =>
                    <button type="button" key={section} onClick={() => onNavigate(section)}><Icon size={20} aria-hidden="true" /><span>{sectionLabels[section]}</span><ArrowRight size={15} aria-hidden="true" /></button>
                  )}</nav>
                </section>}
              </>
            ) : (
              <GuestAccountLink label={text.login} />
            )}
          </div>
        )}
        {shownPanel === 'settings' && <div className="v2-options-content"><AppearanceSettings /></div>}
        </Suspense>
        </V2Transition>
        {isAccount && session.user && <footer className="v2-account-footer">
          <button type="button" className="v2-button v2-button-secondary" disabled={busy || session.openingProfileId !== null} onClick={() => void session.handleLogout()}><LogOut size={18} aria-hidden="true" />{text.logout}</button>
        </footer>}
        {isConfig && <Popover>
          <PopoverTrigger asChild>
            <button type="button" className={`v2-button v2-drawer-done ${needsLayout ? 'v2-button-secondary' : 'v2-button-primary'}`} aria-disabled={!validation.ok && !needsLayout} aria-describedby={validation.ok ? undefined : 'v2-config-validation'}
              disabled={confirmingConfig} aria-busy={confirmingConfig}
              onClick={(event) => {
                if (needsLayout) {
                  event.preventDefault()
                  reviewLayout.current?.()
                  return
                }
                if (!validation.ok) return
                event.preventDefault()
                if (onConfirmConfig) void onConfirmConfig().then((saved) => { if (saved) onClose() })
                else onClose()
              }}>{needsLayout ? <>{text.configEditor.reviewLayout}<ArrowRight size={16} aria-hidden="true" /></> : <><SuccessIcon size={16} aria-hidden="true" />{confirmingConfig ? text.firstSchedule.confirming : onConfirmConfig ? text.firstSchedule.confirmConfig : text.done}</>}</button>
          </PopoverTrigger>
          {!validation.ok && <PopoverContent side="top" align="center" role="alert" className="v2-dialog v2-config-completion-hint" onOpenAutoFocus={(event) => event.preventDefault()}>
            {validation.message}
          </PopoverContent>}
        </Popover>}
      </DialogContent>
    </Dialog>
  )
}
