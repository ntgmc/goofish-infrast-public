import { useState } from 'react'
import { adminApiJson } from '../../../lib/admin-api-client'
import { useAdminPanelQuery } from '../../../lib/admin-panel-query'

interface Settlement {
  id: string
  status: 'registered' | 'activated' | 'processing' | 'failed' | 'dead_letter' | 'settled'
  attempt_count: number
  updated_at: string
  reason: string | null
  replayable: boolean
  granted: boolean | null
}

const endpoint = '/api/admin/invitation-settlements'

export default function InvitationSettlements() {
  const [anchors, setAnchors] = useState<string[]>([])
  const [lookup, setLookup] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const params = new URLSearchParams()
  if (lookup) params.set('id', lookup)
  if (anchors.length) params.set('after', anchors[anchors.length - 1])
  const query = useAdminPanelQuery<{ settlements: Settlement[]; next_cursor: string | null }>(
    'invitation-settlements', `${endpoint}?${params}`, true, { staleTime: 0 },
  )
  const next = query.data?.next_cursor
  const locked = busy || query.isFetching
  const replay = async (id: string, form: HTMLFormElement) => {
    const fields = new FormData(form)
    setBusy(true)
    setMessage('')
    setError('')
    try {
      await adminApiJson(endpoint, { method: 'POST', json: {
        action: 'replay', invitation_id: id, reason: String(fields.get('reason')).trim(), root_password: fields.get('password'),
      } })
      setMessage(`已受理 ${id}，请刷新记录核对发奖结果。`)
      if (lookup === id) await query.refetch()
      setAnchors([])
      setLookup(id)
    } catch (caught) {
      setError((caught as Error).message)
    } finally {
      form.reset()
      setBusy(false)
    }
  }

  return <section className="tool-panel space-y-3 p-5" aria-label="邀请发奖记录">
    <h3 className="font-semibold">邀请发奖记录</h3>
    <form className="flex flex-wrap gap-2" key={lookup} onSubmit={event => {
      event.preventDefault()
      setLookup(String(new FormData(event.currentTarget).get('id')).trim())
      setAnchors([])
      setMessage('')
      setError('')
    }}>
      <input className="tool-field min-w-0 sm:flex-1" aria-label="邀请记录 ID" name="id" placeholder="邀请记录 ID" maxLength={128} defaultValue={lookup} />
      <button className="tool-secondary-action" disabled={locked}>查询</button>
      <button type="button" className="tool-secondary-action" disabled={locked} onClick={() => { setLookup(''); setAnchors([]); setMessage(''); setError('') }}>全部失败记录</button>
      <button type="button" className="tool-secondary-action" disabled={locked} onClick={() => void query.refetch()}>刷新记录</button>
    </form>
    {message && <p role="status" className="break-all">{message}</p>}
    {(error || query.error) && <p role="alert">{error || query.error?.message}</p>}
    {query.data?.settlements.length === 0 && <p>暂无匹配记录。</p>}
    {query.data?.settlements.map(row => <article key={row.id} className="tool-inset space-y-2 break-words p-3 text-sm">
      <strong>{row.status === 'settled' ? row.granted ? '已发奖' : '已结算，未发奖' : ({ registered: '待激活', activated: '等待发奖', processing: '正在发奖', failed: '等待自动重试', dead_letter: '自动重试已停止' })[row.status]}</strong>
      <p className="break-all">{row.id}</p>
      <p>已尝试 {row.attempt_count} 次 · 更新于 {new Date(row.updated_at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}</p>
      {row.reason && <p>{row.reason}</p>}
      {row.replayable && <details><summary className="cursor-pointer">重新申请发奖</summary>
        <form className="mt-2 grid gap-2" onSubmit={event => { event.preventDefault(); void replay(row.id, event.currentTarget) }}>
          <label>处理原因<input className="tool-field" name="reason" required minLength={2} maxLength={500} /></label>
          <label>Root 密码<input className="tool-field" name="password" type="password" required autoComplete="off" maxLength={128} /></label>
          <button className="tool-primary-action" disabled={locked || query.isError}>确认重试这条记录</button>
        </form>
      </details>}
    </article>)}
    {!lookup && <div className="flex gap-2">
      <button type="button" className="tool-secondary-action" disabled={locked || !anchors.length} onClick={() => setAnchors(anchors.slice(0, -1))}>上一页</button>
      <button type="button" className="tool-secondary-action" disabled={locked || !next} onClick={() => next && setAnchors([...anchors, next])}>下一页</button>
    </div>}
  </section>
}
