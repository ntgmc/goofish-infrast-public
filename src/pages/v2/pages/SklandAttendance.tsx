import { useEffect, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useAttendanceStatus } from '../../../lib/skland-attendance-query'
import { attendanceCopy as text } from '../../../copy/zh-CN/attendance'
import { apiJson } from '../../../lib/api-client'
import { attendanceComplete, type AttendanceStatus, type AttendanceDay, type AttendanceDiagnostic } from '../../../lib/skland-attendance'
import type { UserGameAccount } from '../../../lib/types'
import Link from '../../../components/InternalLink'
import { Notice } from '../components/WorkspaceUI'
import { formatShanghaiDateTime } from '../../tool/tool-utils'
import { Switch } from '../../../components/ui/switch'
import { RefreshIcon, SuccessIcon } from '../../../components/icons'
import './skland-attendance.css'

export default function SklandAttendance({ userId, profile, onAuthorize }: { userId: string; profile: UserGameAccount; onAuthorize: () => void }) {
  const client = useQueryClient()
  const prefix = ['user', userId, null, 'skland-attendance']
  const status = useAttendanceStatus(userId, profile.id)
  const mutation = useMutation({ mutationFn: ({ action, endfield }: { action: 'enable' | 'disable' | 'sign' | 'endfield' | 'check'; endfield?: boolean }) => apiJson<AttendanceStatus>('/api/user/skland/attendance', { method: 'POST', json: { action, profile_id: profile.id, ...(action !== 'disable' && action !== 'check' ? { consent: true } : {}), ...(action === 'enable' ? { endfield_enabled: endfield } : action === 'endfield' ? { enabled: endfield } : {}) }, fallbackMessage: text.updateError }),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: prefix }); void client.invalidateQueries({ queryKey: ['user', userId, null, 'notifications'] }) },
    onError: () => { void client.invalidateQueries({ queryKey: prefix }) },
  })
  const [confirm, setConfirm] = useState(false)
  const [consent, setConsent] = useState(false)
  const [endfield, setEndfield] = useState(false)
  const [now, setNow] = useState(Date.now)
  const data = status.data
  const cooldown = data?.retry_after ? Date.parse(data.retry_after) : 0
  useEffect(() => {
    setNow(Date.now())
    if (cooldown <= Date.now()) return
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(cooldown - Date.now() + 10, 2147483647))
    return () => window.clearTimeout(timer)
  }, [cooldown])
  const enabled = !!data?.settings?.enabled
  const busy = mutation.isPending || data?.today?.state === 'running' || data?.endfield.today?.state === 'running'
  const paused = enabled && (!!data?.reason || !!data?.settings?.requires_confirmation)
  const completed = attendanceComplete(data?.today) && attendanceComplete(data?.endfield.today)
  const needsAuthorization = profile.skland_binding?.credential_status === 'invalid' || data?.today?.state === 'needs_action' || data?.endfield.today?.state === 'needs_action'
  const canRestore = enabled && data?.eligible && data.available && (data.settings?.requires_confirmation || data.execution_profile?.id !== profile.id)
  const role = [profile.skland_binding?.channel_name, profile.skland_binding?.nickname || profile.display_name].filter(Boolean).join(' · ')
  const history = new Map<string, AttendanceDay[]>()
  for (const result of [...data?.history ?? [], ...data?.endfield.history ?? []]) {
    const results = history.get(result.day) ?? []
    results.push(result)
    history.set(result.day, results)
  }
  function openConfirmation() { setEndfield(data?.settings?.endfield_enabled ?? false); setConfirm(true) }
  async function operate(action: 'enable' | 'disable' | 'sign' | 'endfield' | 'check', includeEndfield = endfield) {
    try { await mutation.mutateAsync({ action, endfield: includeEndfield }); setConfirm(false); setConsent(false) } catch { /* The persistent error below keeps the user's confirmation available. */ }
  }
  return <section className="v2-panel skland-attendance" aria-labelledby="attendance-title">
    <header className="skland-attendance-heading">
      <h2 id="attendance-title">{text.title}</h2>
      <button type="button" className="v2-text-button" disabled={status.isFetching} onClick={() => void status.refetch()}><RefreshIcon size={14} aria-hidden="true" />{text.refresh}</button>
    </header>
    {(status.error || mutation.error) && <Notice error>{mutation.error?.message ?? text.loadError}</Notice>}
    {status.isLoading && <p role="status" className="v2-muted">{text.signing}</p>}
    {data && <>
      <div className="skland-attendance-today">
        <div className="skland-attendance-results">
          <AttendanceResult title={`${text.arknights} · ${role}`} result={data.today} />
          <AttendanceResult title={text.endfield} result={data.endfield.today} />
        </div>
        <div className="skland-attendance-action">
          <button type="button" className={`v2-button ${completed ? 'v2-button-secondary' : 'v2-button-primary'}`} disabled={completed || busy || !data.available || cooldown > now || profile.status !== 'active' || !!profile.archived_at} onClick={() => void operate('sign')}>{completed ? text.states.already : busy ? text.signing : text.sign}</button>
          {!completed && <p className="v2-muted">{text.manualConsent}</p>}
          {!completed && <button type="button" className="v2-button v2-button-secondary" disabled={busy || !data.available || cooldown > now || profile.status !== 'active' || !!profile.archived_at} onClick={() => void operate('check')}>{text.check}</button>}
          {!completed && <p className="v2-muted">{text.checkHelp}</p>}
          {!completed && cooldown > now && <p className="v2-muted">{text.cooldown}：{formatShanghaiDateTime(data.retry_after!)}</p>}
        </div>
      </div>
      <div className="skland-attendance-automatic">
        <label className="skland-attendance-setting">
          <span><span className="skland-attendance-setting-title"><span className="font-medium">{text.automatic}</span><span className="v2-muted" aria-hidden="true">{enabled ? paused ? text.settingStates.paused : text.settingStates.on : text.settingStates.off}</span></span><span className="skland-attendance-schedule">{text.schedule}</span></span>
          <Switch aria-label={text.automatic} checked={enabled} disabled={mutation.isPending || !enabled && (!data.eligible || !data.available)} onChange={(event) => { if (event.target.checked) openConfirmation(); else void operate('disable') }} />
        </label>
        {enabled && <label className="skland-attendance-setting">
          <span><span className="font-medium">{text.endfieldAutomatic}</span><span className="skland-attendance-schedule">{text.endfieldHelp}</span></span>
          <Switch aria-label={text.endfieldAutomatic} checked={!!data.settings?.endfield_enabled} disabled={mutation.isPending || !data.settings?.endfield_enabled && (paused || data.execution_profile?.id !== profile.id)} onChange={(event) => void operate('endfield', event.target.checked)} />
        </label>}
        {data.reason && <Notice>{data.reason}</Notice>}
        {enabled && (data.execution_profile || data.next_at) && <dl className="skland-attendance-details">
          {data.execution_profile && <div><dt>{text.execution}</dt><dd>{data.execution_profile.name}</dd></div>}
          {data.next_at && <div><dt>{text.next}</dt><dd><time dateTime={data.next_at}>{formatShanghaiDateTime(data.next_at)}</time></dd></div>}
        </dl>}
        {(needsAuthorization || !data.eligible || canRestore) && <div className="v2-actions">
          {needsAuthorization && <button type="button" className="v2-button v2-button-secondary" onClick={onAuthorize}>{text.authorize}</button>}
          {!data.eligible && <Link className="v2-text-button" to="/v2?section=pricing">{text.compare}</Link>}
          {canRestore && <button type="button" className="v2-button v2-button-secondary" onClick={openConfirmation}>{data.execution_profile?.id !== profile.id ? text.transfer : text.restore}</button>}
        </div>}
        {confirm && <form className="skland-attendance-confirm" onSubmit={(event) => { event.preventDefault(); if (consent) void operate('enable', endfield) }}>
          <label className="flex items-start gap-3"><input className="mt-1 h-5 w-5 shrink-0 accent-brand-500" type="checkbox" required checked={consent} onChange={(event) => setConsent(event.target.checked)} /><span className="text-sm leading-6">{text.consent}</span></label><p className="v2-muted">{text.consentHelp}</p>
          <label className="flex min-h-11 items-center gap-3"><input className="h-5 w-5 shrink-0 accent-brand-500" type="checkbox" checked={endfield} onChange={(event) => setEndfield(event.target.checked)} /><span className="text-sm leading-6">{text.endfieldConsent}</span></label>
          <div className="v2-actions"><button type="submit" className="v2-button v2-button-primary" disabled={mutation.isPending}>{text.enable}</button><button type="button" className="v2-button v2-button-secondary" onClick={() => { setConfirm(false); setConsent(false) }}>{text.cancel}</button></div>
        </form>}
      </div>
      <details className="v2-disclosure skland-attendance-history"><summary>{text.history}</summary>
        {history.size ? <ul>{[...history].sort(([a], [b]) => b.localeCompare(a)).map(([day, results]) => <li key={day}>
          <time className="skland-attendance-history-date" dateTime={day}>{day}</time>
          <div className="skland-attendance-results">{results.map((result) => <div className="skland-attendance-result" key={result.game}>
            <div className="skland-attendance-history-heading"><span>{text[result.game]}</span><strong>{text.states[result.state]}</strong></div>
            <AttendanceDetails result={result} />
            {result.attempted_at && <p className="v2-muted"><time dateTime={result.attempted_at}>{formatShanghaiDateTime(result.attempted_at)}</time></p>}
          </div>)}</div>
        </li>)}</ul> : <p className="v2-muted">{text.empty}</p>}
      </details>
    </>}
  </section>
}

function AttendanceResult({ title, result }: { title: string; result: AttendanceDay | null }) {
  return <div className="skland-attendance-result">
    <p className="skland-attendance-role">{text.today}<span>{title}</span></p>
    <strong className="skland-attendance-state" role="status">{attendanceComplete(result) && <SuccessIcon size={20} aria-hidden="true" />}{result ? text.states[result.state] : text.pending}</strong>
    {result && <AttendanceDetails result={result} />}
  </div>
}
function AttendanceDetails({ result }: { result: AttendanceDay }) {
  return <>
    {result.state === 'skipped' ? <p className="v2-muted">{text.endfieldSkipped}</p> : result.roles.length ? <ul className="skland-attendance-roles">{result.roles.map((role) => <li key={`${role.gameId}:${role.roleId}:${role.serverId}`}>
      <p>{[role.serverName, role.nickname].filter(Boolean).join(' · ')} · {text.states[role.state]}</p>
      {(role.state === 'success' || role.state === 'already') && <p className="skland-attendance-awards">{role.awards ? role.awards.map((award) => `${award.name} × ${award.count}`).join('、') || text.noAwards : text.unknownAwards}</p>}
      {role.error && <p className="v2-muted">{role.error}</p>}
      {role.diagnostic && <DiagnosticDetails key={role.diagnostic.id} diagnostic={role.diagnostic} />}
    </li>)}</ul> : attendanceComplete(result) && <p className="skland-attendance-awards">{result.awards ? result.awards.map((award) => `${award.name} × ${award.count}`).join('、') || text.noAwards : text.unknownAwards}</p>}
    {result.error && <p className="v2-muted">{result.error}</p>}
    {result.diagnostic && !result.roles.some((role) => role.diagnostic?.id === result.diagnostic?.id) && <DiagnosticDetails key={result.diagnostic.id} diagnostic={result.diagnostic} />}
  </>
}

function DiagnosticDetails({ diagnostic }: { diagnostic: AttendanceDiagnostic }) {
  const [feedback, setFeedback] = useState('')
  const copy = text.diagnostics
  return <details className="skland-attendance-diagnostic">
    <summary>{copy.title}</summary>
    <dl className="skland-attendance-details">
      <div><dt>{copy.id}</dt><dd>{diagnostic.id}</dd></div>
      <div><dt>{copy.at}</dt><dd><time dateTime={diagnostic.at}>{formatShanghaiDateTime(diagnostic.at)}</time></dd></div>
      <div><dt>{copy.region}</dt><dd>{copy.regions[diagnostic.region]}</dd></div>
      <div><dt>{copy.stage}</dt><dd>{copy.stages[diagnostic.stage]}</dd></div>
      <div><dt>{copy.category}</dt><dd>{copy.categories[diagnostic.category]}</dd></div>
      {diagnostic.http_status !== null && <div><dt>{copy.http}</dt><dd>{diagnostic.http_status}</dd></div>}
      {diagnostic.upstream_code !== null && <div><dt>{copy.upstream}</dt><dd>{diagnostic.upstream_code}</dd></div>}
      {diagnostic.verification && <div><dt>{copy.verification}</dt><dd>{copy.verifications[diagnostic.verification]}</dd></div>}
      {diagnostic.verification_failure && <div><dt>{copy.verificationFailure}</dt><dd>{copy.stages[diagnostic.verification_failure.stage]} · {copy.categories[diagnostic.verification_failure.category]}{diagnostic.verification_failure.http_status !== null && ` · ${copy.http} ${diagnostic.verification_failure.http_status}`}{diagnostic.verification_failure.upstream_code !== null && ` · ${copy.upstream} ${diagnostic.verification_failure.upstream_code}`}</dd></div>}
    </dl>
    <button type="button" className="v2-text-button" onClick={async () => {
      try { await navigator.clipboard.writeText(diagnostic.id); setFeedback(copy.copied) } catch { setFeedback(copy.copyFailed) }
    }}>{copy.copy}</button>
    <p role="status" className="v2-muted">{feedback}</p>
  </details>
}
