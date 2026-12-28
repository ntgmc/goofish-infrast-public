import { useState } from 'react'
import { useSearchParams } from 'react-router'
import Invitations from './Invitations'
import { NextIcon as ArrowRight, SelectedIcon as Check, SearchIcon as Search, AccountIcon as UserRound } from '../../../components/icons'
import { copy } from '../../../copy'
import { useInterfaceVersion } from '../../../lib/theme'
import { filterSearch } from '../../../lib/search'
import type { V2Session } from '../OptionsDrawer'
import { useProfiles, useProfileDetails } from '../../tool/dashboard/ProfilesSection'
import { formatDate, formatShanghaiDateTime, getProfileAccessLabel, isFreePreviewProfile } from '../../tool/tool-utils'
import type { UserGameAccount } from '../../../lib/types'
import DefaultProfileButton from '../DefaultProfileButton'
import { EmptyState, Facts, Field, Notice } from '../components/WorkspaceUI'
import { useSiteFeatures } from '../../../lib/site-feature-context'
import { ProfileUpgradeEntry } from '../ProfileUpgrade'

const text = copy.dashboard

export default function Accounts({ session, onOpen, onUpgrade }: { session: V2Session; onOpen: (profile: UserGameAccount) => Promise<void>; onUpgrade: (profile: UserGameAccount) => Promise<void> }) {
  const { features, access } = useSiteFeatures()
  const [params, setParams] = useSearchParams()
  const showInvitations = features.invitations && access?.invitations !== false && Boolean(session.user)
  const inviting = showInvitations && params.get('view') === 'invitations'
  const model = useProfiles({ profiles: session.cdkProfiles, onEdit: session.applyAuthPayload, meteredEnabled: features.metered_billing })
  const [chosen, setChosen] = useState(session.activeProfile?.id ?? '')
  const [search, setSearch] = useState('')
  const version = useInterfaceVersion()
  const showIndex = version === '2.5' || model.profiles.length > 1
  const profiles = filterSearch(model.profiles, showIndex ? search : '', (profile) => `${profile.display_name} ${profile.note ?? ''}`)
  const selected = profiles.find((profile) => profile.id === chosen) ?? profiles[0]
  return <div className="v2-accounts">
    {showInvitations && <nav className="v2-view-switch" aria-label={copy.v2.account}>
      <button aria-pressed={!inviting} onClick={() => setParams(current => { current.delete('view'); return current })}>{copy.v2.profiles}</button>
      <button aria-pressed={Boolean(inviting)} onClick={() => setParams(current => { current.set('view', 'invitations'); return current })}>{copy.v2.invitations.title}</button>
    </nav>}
    {inviting && session.user ? <Invitations key={session.user.id} userId={session.user.id} profileId={session.activeProfile?.id ?? null} /> : <>
    <Notice error>{model.meteredError}</Notice>
    {model.meteredEnabled && !model.profiles.some((profile) => profile.kind === 'metered_personal') && <button className="v2-button v2-button-secondary" disabled={model.meteredBusy} aria-busy={model.meteredBusy} onClick={() => model.createMetered()}>{copy.metered.personal_profiles.create}</button>}
    {model.profiles.length === 0 ? <EmptyState title={text.pages_tool_dashboard_ProfilesSection_001}>{copy.v2.accounts.empty}</EmptyState> : <div className="v2-selection-workspace">
      {showIndex && <aside className="v2-account-index">
        <label className="v2-search"><Search size={18} aria-hidden="true" /><input aria-label={copy.v2.profileSearch} placeholder={copy.v2.profileSearch} value={search} onChange={(event) => setSearch(event.target.value)} /></label>
        <div className="v2-selection-list" role="group" aria-label={copy.v2.account}>
          {profiles.map((profile, index) => {
            const name = profile.display_name || `${text.pages_tool_dashboard_ProfilesSection_003}${index + 1}`
            const choice = <button key={profile.id} type="button" className="v2-account-choice" aria-pressed={selected?.id === profile.id} onClick={() => setChosen(profile.id)}>
              <span className="v2-account-monogram">{(profile.display_name || 'D').slice(0, 1)}</span>
              <span><strong>{name}</strong><small>
                {profile.id === session.defaultProfileId && <span className="v2-default-badge">{copy.v2.accounts.defaultProfile}</span>}
                {getProfileAccessLabel(profile)}
              </small></span>
              {profile.id === session.activeProfile?.id && <Check size={16} aria-label={copy.v2.currentAccount} />}
            </button>
            return version === '3' ? <div className="v3-profile-row" key={profile.id}>{choice}
              <button type="button" className="v2-icon-button" disabled={Boolean(session.openingProfileId)} aria-busy={session.openingProfileId === profile.id}
                aria-label={copy.v2.openProfile(name)} title={copy.v2.accounts.open} onClick={() => void onOpen(profile)}><ArrowRight size={18} aria-hidden="true" /></button>
            </div> : choice
          })}
        </div>
        {!profiles.length && <p className="v2-muted">{copy.v2.noMatches}</p>}
      </aside>}
      {selected && <AccountDetails key={selected.id} profile={selected} session={session} onOpen={() => void onOpen(selected)} onUpgrade={() => void onUpgrade(selected)} onConvert={() => model.createMetered(selected.id)} meteredEnabled={model.meteredEnabled} converting={model.meteredBusy} />}
    </div>}
    {model.declarationDialog}
    </>}
  </div>
}

function AccountDetails({ profile, session, onOpen, onUpgrade, onConvert, meteredEnabled, converting }: { profile: UserGameAccount; session: V2Session; onOpen: () => void; onUpgrade: () => void; onConvert: () => void; meteredEnabled: boolean; converting: boolean }) {
  const opening = session.openingProfileId === profile.id
  const model = useProfileDetails(profile, text.pages_tool_dashboard_ProfilesSection_003, (payload) => {
    const saved = payload.profiles.find(item => item.id === profile.id)
    if (saved) session.applyProfileMetadata(saved)
  })
  return <article className="v2-account-detail">
    <div className="v2-detail-heading"><UserRound size={28} aria-hidden="true" /><div><span className="v2-label">{getProfileAccessLabel(profile)}</span><h2>{profile.display_name || text.pages_tool_dashboard_ProfilesSection_003}</h2></div></div>
    {model.description && <p className="v2-lead">{model.description}</p>}
    <ProfileUpgradeEntry profile={profile} onUpgrade={onUpgrade} disabled={opening} />
    <Facts items={[
      [copy.v2.operatorData, profile.operator_count ?? 0],
      [copy.v2.updated, formatDate(profile.updated_at)],
      [copy.v2.validity, model.activeTrial ? formatShanghaiDateTime(model.activeTrial.ends_at) : profile.expires_at ? formatShanghaiDateTime(profile.expires_at) : copy.inventory.permanent],
    ]} />
    <div className="v2-actions">
      <button className="v2-button v2-button-primary" disabled={opening} aria-busy={opening} onClick={onOpen}>{opening ? copy.v2.accounts.opening : copy.v2.accounts.open}<ArrowRight size={16} /></button>
      <DefaultProfileButton session={session} profile={profile} />
      <button className="v2-text-button" onClick={() => model.setEditing(!model.editing)} aria-expanded={model.editing}>{text.pages_tool_dashboard_ProfilesSection_011}</button>
    </div>
    {session.defaultProfileError ? <Notice error>{copy.v2.accounts.defaultFailed}</Notice>
      : session.defaultProfileId === profile.id && <p className="v2-muted">{copy.v2.accounts.defaultHint}</p>}
    {meteredEnabled && isFreePreviewProfile(profile) && <button className="v2-button v2-button-secondary" disabled={converting} aria-busy={converting} onClick={onConvert}>{copy.metered.personal_profiles.convert}</button>}
    {model.editing && <form className="v2-inline-editor" onSubmit={(event) => { event.preventDefault(); void model.save() }}>
      <Notice error>{model.error}</Notice>
      {model.conflict && <p className="break-words">{copy.v2.profileConflict(formatDate(model.conflict.updated_at), model.conflict.display_name, model.conflict.note || '—')}</p>}
      <Field label={text.pages_tool_dashboard_ProfilesSection_012} value={model.displayName} maxLength={40} onChange={(event) => model.setDisplayName(event.target.value)} />
      <label className="v2-field"><span>{text.pages_tool_dashboard_ProfilesSection_013}</span><textarea className="v2-input" value={model.note ?? ''} maxLength={500} rows={3} onChange={(event) => model.setNote(event.target.value)} /></label>
      <button className="v2-button v2-button-primary" type="submit">{model.conflict ? copy.v2.overwriteProfile : text.pages_tool_dashboard_ProfilesSection_015}</button>
    </form>}
  </article>
}
