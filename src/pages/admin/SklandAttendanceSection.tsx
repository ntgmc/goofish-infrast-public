import { useState } from 'react'
import { Link } from 'react-router'
import { attendanceCopy as text } from '../../copy/zh-CN/attendance'
import { useAdminPanelQuery } from '../../lib/admin-panel-query'
import { adminApiJson } from '../../lib/admin-api-client'
import type { AttendanceAdminPage } from '../../lib/skland-attendance'
import { formatShanghaiDateTime } from '../tool/tool-utils'

export default function SklandAttendanceSection() {
  const [search, setSearch] = useState('')
  const [input, setInput] = useState('')
  const [page, setPage] = useState(1)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const data = useAdminPanelQuery<AttendanceAdminPage>('skland-attendance', `/api/admin/skland-attendance?page=${page}&search=${encodeURIComponent(search)}`, true, { refetchInterval: 15_000 })
  return <div className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3"><p className="text-sm text-ink-secondary">{text.admin.description}</p><Link className="tool-secondary-action" to="/admin/features">{text.admin.service}</Link></div>
    {data.data && <dl className="grid gap-3 sm:grid-cols-3">{([['completed', text.admin.completed], ['failed', text.admin.failed], ['pending', text.admin.pending]] as const).map(([key, label]) => <div key={key} className="tool-panel p-4"><dt className="text-sm text-ink-secondary">{label}</dt><dd className="mt-2 text-2xl font-semibold">{data.data!.summary[key]}</dd></div>)}</dl>}
    {data.data?.summary.latest && <p className="text-sm text-ink-secondary">{text.admin.latest}：{formatShanghaiDateTime(data.data.summary.latest)}</p>}
    <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => { event.preventDefault(); setPage(1); setSearch(input.trim()); if (input.trim() === search) void data.refetch() }}><label className="min-w-0 flex-1"><span className="mb-2 block text-sm">{text.admin.search}</span><input type="search" className="tool-field w-full" maxLength={320} value={input} onChange={(event) => setInput(event.target.value)} /></label><button type="submit" className="tool-primary-action">{text.admin.find}</button><button type="button" className="tool-secondary-action" disabled={data.isFetching} onClick={() => void data.refetch()}>{text.refresh}</button></form>
    <div><label className="block"><span className="mb-2 block text-sm">{text.admin.reason}</span><input className="tool-field w-full" aria-describedby="attendance-retry-help" maxLength={280} value={reason} onChange={(event) => setReason(event.target.value)} /></label><p id="attendance-retry-help" className="mt-2 text-sm text-ink-secondary">{text.admin.retryHelp}</p></div>
    {(error || data.error) && <p className="tool-alert tool-alert--error" role="alert">{error ?? text.loadError}</p>}{notice && <p className="tool-alert" role="status">{notice}</p>}
    <div className="space-y-3">{data.data?.rows.map((row) => <article key={`${row.user_id}:${row.uid}`} className="tool-panel space-y-3 p-4"><div className="flex flex-wrap justify-between gap-3"><div className="min-w-0"><h2 className="break-all font-semibold">{row.email}</h2><p className="break-all text-sm text-ink-secondary">{row.user_id}</p><p className="text-sm text-ink-secondary">UID {row.uid}</p></div><div><p className="font-medium">{text.arknights} · {row.day ? text.states[row.day.state] : text.pending}</p>{row.endfield_day && <p className="font-medium">{text.endfield} · {text.states[row.endfield_day.state]}</p>}<p className="text-sm text-ink-secondary">{row.enabled ? text.on : text.off}</p></div></div>
      {(row.pause_reason || row.day?.error || row.endfield_day?.error) && <p className="text-sm text-ink-secondary">{row.pause_reason ?? row.day?.error ?? row.endfield_day?.error}</p>}
      {row.day?.attempted_at && <p className="text-sm text-ink-secondary">{formatShanghaiDateTime(row.day.attempted_at)}</p>}
      {row.enabled && [row.day, ...(row.endfield_enabled ? [row.endfield_day] : [])].some((day) => day && ['failed', 'retrying', 'unknown'].includes(day.state)) && <button type="button" className="tool-secondary-action" disabled={busy || !reason.trim()} onClick={async () => {
        setBusy(true); setError(null); setNotice(null)
        try { await adminApiJson('/api/admin/skland-attendance', { method: 'POST', json: { action: 'retry', user_id: row.user_id, uid: row.uid, reason: reason.trim() }, fallbackMessage: text.updateError }); setNotice(text.admin.retried); await data.refetch() }
        catch (cause) { setError(cause instanceof Error ? cause.message : text.updateError) } finally { setBusy(false) }
      }}>{text.admin.retry}</button>}
    </article>)}{data.data && !data.data.rows.length && <p className="text-sm text-ink-secondary">{text.admin.empty}</p>}</div>
    {data.data && <div className="flex flex-wrap items-center justify-between gap-3"><p className="text-sm text-ink-secondary">{data.data.total} {text.admin.count}</p><div className="flex gap-2"><button type="button" className="tool-secondary-action" disabled={page <= 1} onClick={() => setPage(page - 1)}>{text.admin.previous}</button><button type="button" className="tool-secondary-action" disabled={page * 25 >= data.data.total} onClick={() => setPage(page + 1)}>{text.admin.next}</button></div></div>}
  </div>
}
