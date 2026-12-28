import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { NextIcon as ArrowRight, RefreshIcon, SearchIcon, UploadIcon, CloseIcon } from '../../components/icons'
import GuestAccountLink from '../../components/GuestAccountLink'
import SklandBindingDialog, { type SklandPayload } from '../../components/SklandBindingDialog'
import SklandIcon from '../../components/SklandIcon'
import { copy, CURRENT_LOCALE } from '../../copy'
import { ApiError, apiJson } from '../../lib/api-client'
import { useSklandSnapshot } from '../../hooks/useSklandSnapshot'
import { recordSklandSnapshotError, notifySklandAuthorization } from '../../lib/skland-snapshot-client'
import { filterSearch } from '../../lib/search'
import { operatorBuildingSkills } from '../../components/result-panel/building-skills'
import { ROOM_LABELS } from '../../components/result-panel/labels'
import { useInterfaceVersion } from '../../lib/theme'
import { useSiteFeatures } from '../../lib/site-feature-context'
import type { LicenseConfig, LicenseOperator } from '../../lib/types'
import { extensibleLicenseOperatorsSchema } from '../../lib/workspace-validation'
import { countOwnedOperators, hasFreePreviewAccess, parseOperatorsText, sortOperatorsForPreview } from '../tool/tool-utils'
import OperatorRows from './OperatorRows'
import type { V2Session } from './OptionsDrawer'

const text = copy.v2.operatorManagement

type Notice = { kind: 'success' | 'warning' | 'error'; message: string; detail?: string; recovery?: 'retry' | 'rebind' | 'reload' }

export default function OperatorManagementPanel({ session, config, operators, busy, onImportOperators, onAccount, onManageProfiles }: {
  session: V2Session
  config: LicenseConfig
  operators: LicenseOperator[]
  busy: boolean
  onImportOperators: (operators: LicenseOperator[]) => Promise<void>
  onAccount: () => void
  onManageProfiles: () => void
}) {
  const { features } = useSiteFeatures()
  const version = useInterfaceVersion()
  const [search, setSearch] = useState('')
  const [stage, setStage] = useState('')
  const searchInput = useRef<HTMLInputElement>(null)
  const [sklandOpen, setSklandOpen] = useState(false)
  const [action, setAction] = useState<'refresh' | 'file' | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [verifiedAt, setVerifiedAt] = useState<string | null>(null)
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const fileInput = useRef<HTMLInputElement>(null)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const profile = session.activeProfile
  const binding = profile?.skland_binding
  const snapshot = useSklandSnapshot(session.user?.id, profile, false)
  const invalid = Boolean(binding && snapshot.needsAuthorization)
  const canUpload = !profile || !hasFreePreviewAccess(profile)
  const disabled = busy || action !== null || sklandOpen
  const sortedOperators = useMemo(() => sortOperatorsForPreview(operators)
    .sort((left, right) => Number(right.own !== false) - Number(left.own !== false)), [operators])
  const ownedCount = useMemo(() => countOwnedOperators(operators), [operators])
  const deferredSearch = useDeferredValue(search)
  const filtered = useMemo(() => {
    const matches = filterSearch(sortedOperators, deferredSearch, (operator) => {
      if (version !== '3') return operator.name
      const skills = operatorBuildingSkills(operator).filter(skill => skill.state === 'active' || skill.state === 'unknown')
      return [operator.name, ...skills.map(skill => `${ROOM_LABELS[skill.room]} ${skill.name}`)].join(' ')
    })
    if (!stage) return matches
    if (stage === 'missing') return matches.filter((operator) => operator.own === false)
    return matches.filter((operator) => operator.own !== false && (stage === 'owned' || String(operator.elite) === stage))
  }, [sortedOperators, deferredSearch, stage, version])

  function clearFilters() {
    setSearch('')
    setStage('')
    searchInput.current?.focus()
  }

  function openBinding() {
    setNotice(null)
    if (session.user && profile) setSklandOpen(true)
    else onAccount()
  }

  async function refreshSkland() {
    if (!profile || disabled || invalid || !features.skland) return
    setAction('refresh')
    setNotice(null)
    try {
      if (!await session.flushConfigSave()) throw new Error(copy.v2.saveFailed)
      if (!mounted.current) return
      const payload = await apiJson<SklandPayload>('/api/user/skland/import/refresh', {
        method: 'POST', json: { profile_id: profile.id }, fallbackMessage: text.refreshFailed,
      })
      if (!mounted.current) return
      if (!payload.user) throw new Error(text.refreshFailed)
      session.applyAuthPayload(payload)
      const imported = payload.skland_import
      if (imported?.credential_verified_at) setVerifiedAt(imported.credential_verified_at)
      setNotice(imported?.refresh_warning
        ? { kind: 'warning', message: text.retainedOperators, recovery: 'retry' }
        : { kind: imported?.inventory_warning ? 'warning' : 'success',
            message: imported?.credential_verified_at ? text.refreshSuccess(imported.operator_count) : text.cachedSuccess,
            detail: imported?.inventory_warning ? text.inventoryWarning : undefined })
    } catch (caught) {
      if (!mounted.current) return
      const payload = caught instanceof ApiError ? caught.data as Partial<SklandPayload> | null : null
      if (payload?.user) session.applyAuthPayload(payload as SklandPayload)
      const needsRebind = payload?.code === 'skland_credential_invalid' || payload?.recovery_action === 'rebind' || payload?.recovery_action === 'bind_first'
      if (session.user) recordSklandSnapshotError(session.user.id, profile, caught)
      setNotice({ kind: 'error', message: needsRebind ? text.credentialInvalid : text.refreshFailed,
        detail: caught instanceof Error ? caught.message : undefined, recovery: needsRebind ? 'rebind' : 'retry' })
    } finally { if (mounted.current) setAction(null) }
  }

  async function importFile(file: File) {
    if (!canUpload || disabled) return
    setAction('file')
    setNotice(null)
    try {
      const parsed = extensibleLicenseOperatorsSchema.safeParse(parseOperatorsText(await file.text()))
      if (!parsed.success) throw new Error(copy.v2.uploadFailed)
      if (!mounted.current) return
      await onImportOperators(parsed.data)
      if (mounted.current) setNotice({ kind: 'success', message: session.user ? copy.v2.importSuccess : copy.v2.sampleImportSuccess })
    } catch (caught) {
      if (mounted.current) setNotice({ kind: 'error', message: caught instanceof Error && !(caught instanceof SyntaxError) ? caught.message : copy.v2.uploadFailed,
        recovery: caught instanceof ApiError && caught.code === 'operator_conflict' ? 'reload' : undefined })
    } finally {
      if (mounted.current) setAction(null)
      if (fileInput.current) fileInput.current.value = ''
    }
  }

  async function copyUid() {
    if (!binding) return
    try {
      await navigator.clipboard.writeText(binding.uid)
      if (mounted.current) setCopyState('copied')
    } catch { if (mounted.current) setCopyState('failed') }
  }

  return <>
    <div className="v2-options-content v2-operator-management">
      <section className="v2-operator-account" aria-label={text.currentProfile}>
        {session.user && <div className="v2-operator-section-heading">
          <p className="v2-operator-profile"><span>{text.currentProfile}</span><strong>{profile?.display_name ?? copy.v2.noProfiles}</strong></p>
          {features.profiles && <button type="button" className="v2-text-button" onClick={onManageProfiles}>{copy.v2.manageProfiles}<ArrowRight size={14} aria-hidden="true" /></button>}
        </div>}
        {binding ? <div className="v2-operator-source">
          <div className="v2-operator-identity"><SklandIcon /><h3>{binding.nickname}</h3><span className={`v2-neutral-tag${invalid ? ' v2-error' : ''}`}>{invalid ? text.authorizationExpired : text.bound}</span></div>
          <div className="v2-operator-uid"><span>UID <span className="v2-selectable-uid">{binding.uid}</span></span><span>{binding.channel_name}</span></div>
        </div> : session.user && <div className="v2-operator-unbound"><h3><SklandIcon />{text.unbound}</h3><p>{text.unboundDescription}</p></div>}
        <div className="v2-operator-import-actions">
          {features.skland && session.user && <button type="button" className={`v2-button ${canUpload && (!binding || invalid) ? 'v2-button-secondary' : 'v2-button-primary'}`} disabled={disabled} aria-busy={action === 'refresh'}
            onClick={() => { if (!binding || invalid) openBinding(); else void refreshSkland() }}>
            {binding && !invalid && <RefreshIcon size={16} aria-hidden="true" />}{action === 'refresh' ? text.refreshing : !binding ? text.bind : invalid ? text.reauthorize : text.refresh}
          </button>}
          <div className="v2-operator-file" role="group" aria-label={text.maaTitle}>
            <button type="button" className="v2-button v2-button-secondary" disabled={!canUpload || disabled} aria-busy={action === 'file'}
              onClick={() => fileInput.current?.click()}><UploadIcon size={15} aria-hidden="true" />{action === 'file' ? text.importing : text.chooseFile}</button>
            <input className="sr-only" ref={fileInput} tabIndex={-1} type="file" accept=".json,application/json" disabled={!canUpload || disabled} aria-label={copy.v2.uploadMaa}
              onChange={(event) => { const file = event.target.files?.[0]; if (file) void importFile(file) }} />
          </div>
          {features.skland && session.authStatus === 'anonymous' && <GuestAccountLink label={copy.v2.guestAccount.bindSkland} />}
        </div>
        {!features.skland && <p className="v2-muted">{text.syncUnavailable}</p>}
        {!canUpload && <p className="v2-muted">{text.previewImport}</p>}
        {binding && <details className="v2-operator-binding-details">
          <summary>{text.bindingDetails}</summary>
          <dl className="v2-operator-binding-data">
            <div><dt>{text.boundAt}</dt><dd>{bindingTime(binding.bound_at, text.unavailableValue)}</dd></div>
            <div><dt>{text.refreshedAt}</dt><dd>{bindingTime(binding.last_imported_at, text.neverRefreshed)}</dd></div>
            <div><dt>{text.credentialStatus}</dt><dd className={invalid ? 'v2-error' : ''}>
              {invalid ? text.credentialInvalid : action === 'refresh' ? text.refreshing : verifiedAt ? <>{text.credentialVerified}{bindingTime(verifiedAt, text.unavailableValue)}</> : text.credentialSaved}
            </dd></div>
          </dl>
          <div className="v2-operator-sync-actions">
            <button type="button" className="v2-text-button" onClick={() => void copyUid()} aria-label={text.copyUid}>{copyState === 'copied' ? text.copied : text.copyUid}</button>
          </div>
          {copyState !== 'idle' && <p role="status" className="v2-muted">{copyState === 'failed' ? text.copyFailed : text.copied}</p>}
        </details>}
      </section>
      {notice && <div className={`v2-operator-notice ${notice.kind === 'error' ? 'v2-error' : ''}`} role={notice.kind === 'error' ? 'alert' : 'status'}>
        <p>{notice.message}</p>{notice.detail && notice.detail !== notice.message && <p>{notice.detail}</p>}
        {notice.recovery === 'reload' && profile ? <button type="button" className="v2-text-button" disabled={disabled}
          onClick={async () => {
            setAction('refresh')
            try {
              if (await session.flushConfigSave() && await session.refreshProfileWorkspace(profile)) setNotice(null)
            } catch (error) { setNotice({ kind: 'error', message: error instanceof Error ? error.message : text.refreshFailed, recovery: 'reload' }) }
            finally { if (mounted.current) setAction(null) }
          }}>{copy.v2.reloadOperators}</button> : features.skland && notice.recovery && <button type="button" className="v2-text-button" disabled={disabled}
          onClick={() => { if (notice.recovery === 'rebind') openBinding(); else void refreshSkland() }}>{notice.recovery === 'rebind' ? text.reauthorize : text.retry}</button>}
      </div>}
      <section className="v2-operator-list" aria-label={text.list}>
        <div className="v2-operator-list-toolbar">
          <div className="v2-operator-section-heading">
            <h3>{text.list}</h3>
            <span className="v2-muted" aria-live="polite">{stage || deferredSearch.trim() ? text.matchingCount(filtered.length) : text.ownedCount(ownedCount)}</span>
            <select className="tool-field" aria-label={text.filterStage} value={stage} onChange={(event) => setStage(event.target.value)}>
              <option value="">{text.allOperators}</option>
              <option value="owned">{copy.v2.ownedLabel}</option>
              {[2, 1, 0].map((level) => <option value={level} key={level}>{copy.v2.elite(level)}</option>)}
              {(ownedCount < operators.length || stage === 'missing') && <option value="missing">{copy.v2.notOwnedLabel}</option>}
            </select>
          </div>
          <div className="v2-search">
            {stage || search
              ? <button type="button" className="v2-icon-button" aria-label={stage ? text.resetFilters : text.clearSearch} onClick={clearFilters}><CloseIcon size={16} aria-hidden="true" /></button>
              : <SearchIcon size={17} aria-hidden="true" />}
            <input ref={searchInput} value={search} placeholder={version === '3' ? text.searchSkills : text.searchPlaceholder} onChange={(event) => setSearch(event.target.value)} aria-label={copy.v2.searchOperators} />
          </div>
        </div>
        <div className="v2-operator-rows" aria-busy={search !== deferredSearch}>
          <OperatorRows operators={filtered} roster={operators} config={config} reveal={!search.trim() && !deferredSearch.trim()} />
          {filtered.length === 0 && <div className="v2-operator-empty"><p className="v2-muted">{operators.length ? copy.v2.noOperators : text.empty}</p>
          </div>}
        </div>
      </section>
    </div>
    <SklandBindingDialog open={sklandOpen} profile={profile} purpose={binding ? 'reauthorize' : undefined} onOpenChange={setSklandOpen}
      onPayload={(payload) => {
        if (!mounted.current || !payload.user) return
        if (binding) session.applySklandAuthorizationPayload(payload)
        else {
          session.applyAuthPayload(payload)
          if (!payload.workspace?.config) session.setConfigOverride(config)
        }
      }}
      onCompleted={() => {
        if (!mounted.current) return
        setSklandOpen(false)
        if (session.user && profile) notifySklandAuthorization(session.user.id, profile)
        setVerifiedAt(null)
        setNotice({ kind: 'success', message: binding ? copy.skland.authorized : copy.v2.importSuccess })
      }} />
  </>
}

function bindingTime(value: string | null, empty: string) {
  if (!value || Number.isNaN(Date.parse(value))) return empty
  return <time dateTime={value}>{new Date(value).toLocaleString(CURRENT_LOCALE, {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).replace(/\//g, '-')}</time>
}
