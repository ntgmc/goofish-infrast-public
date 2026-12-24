import { useEffect, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useAttendanceStatus } from '../../../lib/skland-attendance-query'
import { attendanceCopy as text } from '../../../copy/zh-CN/attendance'
import { apiJson } from '../../../lib/api-client'
import { attendanceComplete, type AttendanceStatus, type AttendanceDay, type AttendanceDiagnostic, type AttendanceRequest } from '../../../lib/skland-attendance'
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
  const mutation = useMutation({ mutationFn: (body: AttendanceRequest) => apiJson<AttendanceStatus>('/api/user/skland/attendance', { method: 'POST', json: body, fallbackMessage: body.action === 'schedule' ? text.timeUpdateError : text.updateError }),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: prefix }); void client.invalidateQueries({ queryKey: ['user', userId, null, 'notifications'] }) },
    onError: () => { void client.invalidateQueries({ queryKey: prefix }) },
  })
  const [confirm, setConfirm] = useState(false)
  const [consent, setConsent] = useState(false)
  const [endfield, setEndfield] = useState(false)
  const [timeDraft, setTimeDraft] = useState<string | null>(null)
  const [now, setNow] = useState(Date.now)
  const data = status.data
  const scheduledTime = timeDraft ?? data?.settings?.scheduled_time ?? ''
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
  async function operate(action: 'enable' | 'disable' | 'sign' | 'endfield' | 'schedule', includeEndfield = endfield) {
    const body: AttendanceRequest = action === 'disable' ? { action, profile_id: profile.id }
      : action === 'schedule' ? { action, profile_id: profile.id, scheduled_time: scheduledTime }
      : action === 'enable' ? { action, profile_id: profile.id, consent: true, endfield_enabled: includeEndfield, ...(scheduledTime ? { scheduled_time: scheduledTime } : {}) }
      : action === 'endfield' ? { action, profile_id: profile.id, consent: true, enabled: includeEndfield }
      : { action, profile_id: profile.id, consent: true }
    try {
      await mutation.mutateAsync(body)
      if (action === 'schedule' || action === 'enable') setTimeDraft(null)
      if (action !== 'schedule') { setConfirm(false); setConsent(false) }
    } catch { /* The persistent error below keeps the user's input available. */ }
  }
  return <section className="v2-panel skland-attendance" aria-labelledby="attendance-title">
    <header className="skland-attendance-heading">
      <h2 id="attendance-title">{text.title}</h2>
      <div className="skland-attendance-controls">
        <button type="button" className="v2-text-button" disabled={status.isFetching} onClick={() => void status.refetch()}><RefreshIcon size={14} aria-hidden="true" />{text.refresh}</button>
        {data && <button type="button" className={`v2-button ${completed ? 'v2-button-secondary' : 'v2-button-primary'}`} disabled={completed || busy || !data.available || cooldown > now || profile.status !== 'active' || !!profile.archived_at} onClick={() => void operate('sign')}>{completed ? text.states.already : busy ? text.signing : text.sign}</button>}
      </div>
    </header>
    {(status.error || mutation.error) && <Notice error>{mutation.error?.message ?? text.loadError}</Notice>}
    {status.isLoading && <p role="status" className="v2-muted">{text.signing}</p>}
    {data && <>
      <div className="skland-attendance-today">
        <p className="v2-label">{text.today}</p>
        <div className="skland-attendance-results">
          <AttendanceResult title={text.arknights} role={role} result={data.today} />
          <AttendanceResult title={text.endfield} result={data.endfield.today} />
        </div>
        {!completed && <p className="v2-muted skland-attendance-manual-consent">{text.manualConsent}</p>}
        {!completed && cooldown > now && <p className="v2-muted">{text.cooldown}：{formatShanghaiDateTime(data.retry_after!)}</p>}
      </div>
      <div className="skland-attendance-automatic">
        <div className="skland-attendance-preferences">
          <label className="skland-attendance-setting">
            <span><span className="skland-attendance-setting-title"><span className="font-medium">{text.automatic}</span><span className="v2-muted" aria-hidden="true">{enabled ? paused ? text.settingStates.paused : text.settingStates.on : text.settingStates.off}</span></span><span className="skland-attendance-schedule">{data.settings?.scheduled_time ? text.scheduleAt(data.settings.scheduled_time) : text.schedule}</span></span>
            <Switch aria-label={text.automatic} checked={enabled} disabled={mutation.isPending || !enabled && (!data.eligible || !data.available)} onChange={(event) => { if (event.target.checked) openConfirmation(); else void operate('disable') }} />
          </label>
          {enabled && <label className="skland-attendance-setting">
            <span><span className="font-medium">{text.endfieldAutomatic}</span><span className="skland-attendance-schedule">{text.endfieldHelp}</span></span>
            <Switch aria-label={text.endfieldAutomatic} checked={!!data.settings?.endfield_enabled} disabled={mutation.isPending || !data.settings?.endfield_enabled && (paused || data.execution_profile?.id !== profile.id)} onChange={(event) => void operate('endfield', event.target.checked)} />
          </label>}
          <form className="skland-attendance-time" aria-label={text.saveTime} onSubmit={(event) => { event.preventDefault(); void operate('schedule') }}>
            <label className="v2-field"><span>{text.timeLabel}</span><input className="v2-input" type="time" required step={60} value={scheduledTime} aria-describedby="attendance-time-help" disabled={mutation.isPending || profile.status !== 'active' || !!profile.archived_at} onChange={(event) => setTimeDraft(event.target.value)} /></label>
            <button type="submit" className="v2-button v2-button-secondary" disabled={mutation.isPending || timeDraft === null || timeDraft === data.settings?.scheduled_time}>{mutation.isPending && mutation.variables?.action === 'schedule' ? text.savingTime : text.saveTime}</button>
            <p id="attendance-time-help" className="v2-muted">{text.timeHelp}</p>
            {mutation.isSuccess && mutation.variables.action === 'schedule' && timeDraft === null && <p role="status" className="v2-muted">{text.timeSaved}</p>}
          </form>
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
        </div>
        {confirm && <form className="skland-attendance-confirm" aria-label={text.automatic} onSubmit={(event) => { event.preventDefault(); if (consent) void operate('enable', endfield) }}>
          <label className="skland-attendance-consent"><input type="checkbox" required checked={consent} aria-describedby="attendance-consent-help" onChange={(event) => setConsent(event.target.checked)} /><span>{text.consent}</span></label>
          <p id="attendance-consent-help" className="v2-muted">{text.consentHelp}</p>
          <label className="skland-attendance-consent"><input type="checkbox" checked={endfield} onChange={(event) => setEndfield(event.target.checked)} /><span>{text.endfieldConsent}</span></label>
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

function AttendanceResult({ title, role, result }: { title: string; role?: string; result: AttendanceDay | null }) {
  return <div className="skland-attendance-result">
    <div className="skland-attendance-result-heading">
      <h3>{title}</h3>
      <strong className="skland-attendance-state" role="status" data-state={result?.state ?? 'pending'}>{attendanceComplete(result) && <SuccessIcon size={14} aria-hidden="true" />}{result ? text.states[result.state] : text.pending}</strong>
    </div>
    {role && <p className="skland-attendance-role">{role}</p>}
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
      <div><dt>{copy.region}</dt><dd>{diagnostic.region ? copy.regions[diagnostic.region] : copy.noRegion}</dd></div>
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
