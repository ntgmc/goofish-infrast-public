import { useState } from 'react'
import { Link } from 'react-router'
import { attendanceCopy as text } from '../../copy/zh-CN/attendance'
import { useAdminPanelQuery } from '../../lib/admin-panel-query'
import { adminApiJson } from '../../lib/admin-api-client'
import type { AttendanceAdminPage, AttendanceDay } from '../../lib/skland-attendance'
import { formatShanghaiDateTime } from '../tool/tool-utils'

function Result({ game, day }: { game: string; day: AttendanceDay | null }) {
  return <div><span className="text-ink-secondary">{game} · </span>{day ? text.states[day.state] : text.pending}
    {day?.error && <p className="text-error">{day.error}</p>}
    {day?.attempted_at && <p className="text-xs text-ink-muted">{formatShanghaiDateTime(day.attempted_at)}</p>}
  </div>
}

export default function SklandAttendanceSection({ canViewUser }: { canViewUser: boolean }) {
  const [search, setSearch] = useState('')
  const [input, setInput] = useState('')
  const [page, setPage] = useState(1)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const data = useAdminPanelQuery<AttendanceAdminPage>('skland-attendance', `/api/admin/skland-attendance?page=${page}&search=${encodeURIComponent(search)}`, true, { refetchInterval: 15_000 })
  const summary = data.data?.summary
  const retry = async (row: AttendanceAdminPage['rows'][number], reason: string) => {
    if (busy || !reason.trim()) return
    setBusy(true); setError(null); setNotice(null)
    const target = `${row.email} · UID ${row.uid}`
    try {
      await adminApiJson('/api/admin/skland-attendance', { method: 'POST', json: { action: 'retry', user_id: row.user_id, uid: row.uid, reason: reason.trim() }, fallbackMessage: text.updateError })
      setNotice(`${target} · ${text.admin.retried}`)
      const refreshed = await data.refetch()
      if (refreshed.isError) setNotice(`${target} 已提交重试。列表刷新失败，请先刷新核对，避免重复提交。`)
    } catch (cause) { setError(`${target} · ${cause instanceof Error ? cause.message : text.updateError}`) }
    finally { setBusy(false) }
  }
  return <div className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3"><p className="text-sm text-ink-secondary">{summary?.latest ? `${text.admin.latest} · ${formatShanghaiDateTime(summary.latest)}（北京时间）` : text.admin.description}</p><Link className="tool-secondary-action" to="/admin/features">{text.admin.service}</Link></div>
    {summary && <dl className="admin-metrics admin-attendance-totals">{([['completed', text.admin.completed], ['failed', text.admin.failed], ['pending', text.admin.pending]] as const).map(([key, label]) => <div key={key} className="p-3"><dt className="text-xs text-ink-secondary">{label}</dt><dd className={`mt-1 text-xl font-semibold ${key === 'failed' && summary.failed ? 'text-error' : ''}`}>{summary[key]}</dd></div>)}</dl>}
    <section className="tool-panel p-4">
      <form className="flex flex-wrap items-end gap-3" onSubmit={event => { event.preventDefault(); setPage(1); setSearch(input.trim()); if (page === 1 && input.trim() === search) void data.refetch() }}>
        <label className="min-w-0 flex-[1_1_16rem]"><span className="mb-2 block text-sm">{text.admin.search}</span><input type="search" className="tool-field w-full" maxLength={320} value={input} onChange={event => setInput(event.target.value)} /></label>
        <button type="submit" disabled={busy} className="tool-primary-action">{text.admin.find}</button><button type="button" className="tool-secondary-action" disabled={busy || data.isFetching} onClick={() => void data.refetch()}>{text.refresh}</button>
      </form>
      {data.isLoading && <p className="mt-4 text-sm" role="status">正在加载签到记录…</p>}
      {(error || data.error) && <p className="tool-alert tool-alert--error mt-4" role="alert">{error ?? text.loadError}</p>}
      {notice && <p className="tool-alert mt-4" role="status">{notice}</p>}
      <div className="mt-4 divide-y divide-surface-3">{data.data?.rows.map(row => {
        const eligible = row.enabled && [row.day, ...(row.endfield_enabled ? [row.endfield_day] : [])].some(day => day && ['failed', 'retrying', 'unknown'].includes(day.state))
        return <article key={`${row.user_id}:${row.uid}`} className="admin-attendance-row">
          <div><h2 className="font-semibold">{canViewUser ? <Link className="text-brand-600 hover:underline" to={`/admin/users?${new URLSearchParams({ user_id: row.user_id, ...(row.profile_id && { profile_id: row.profile_id }) })}`}>{row.email}</Link> : row.email}</h2>
            <p className="text-xs text-ink-muted">{row.user_id} · UID {row.uid}</p></div>
          <div><Result game={text.arknights} day={row.day} />{row.endfield_day && <Result game={text.endfield} day={row.endfield_day} />}</div>
          <div><p>{row.enabled ? text.on : text.off}</p>{row.pause_reason && <p className="text-error">{row.pause_reason}</p>}</div>
          {eligible && <details><summary className="cursor-pointer text-brand-600">{text.admin.retry}</summary>
            <form className="mt-2 grid gap-2" onSubmit={event => { event.preventDefault(); void retry(row, String(new FormData(event.currentTarget).get('reason') ?? '')) }}>
              <label>{text.admin.reason}<input name="reason" className="tool-field mt-1 w-full" required pattern=".*\S.*" maxLength={280} disabled={busy} /></label>
              <p className="text-xs text-ink-secondary">{text.admin.retryHelp}</p><button className="tool-secondary-action" disabled={busy || data.isError}>确认重试 UID {row.uid}</button>
            </form></details>}
        </article>
      })}{data.data && !data.data.rows.length && <p className="py-6 text-sm text-ink-secondary">{text.admin.empty}</p>}</div>
      {data.data && <div className="flex flex-wrap items-center justify-between gap-3 border-t border-surface-3 pt-3"><p className="text-sm text-ink-secondary">{data.data.total} {text.admin.count} · 第 {page} 页</p><div className="flex gap-2"><button type="button" className="tool-secondary-action" disabled={busy || page <= 1} onClick={() => setPage(page - 1)}>{text.admin.previous}</button><button type="button" className="tool-secondary-action" disabled={busy || page * 25 >= data.data.total} onClick={() => setPage(page + 1)}>{text.admin.next}</button></div></div>}
    </section>
  </div>
}
