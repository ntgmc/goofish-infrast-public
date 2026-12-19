import { useState } from 'react'
import { adminCopy } from '../../../copy/zh-CN/admin'
import { useAdminPanelQuery } from '../../../lib/admin-panel-query'
import { adminApiJson } from '../../../lib/admin-api-client'
import type { InboxCampaign, InboxDelivery } from '../../../lib/inbox-contracts'
import { InboxMarkdown, formatInboxTime } from '../../../components/InboxMessage'

const statuses: Record<string, string> = { scheduled: '等待发送', sending: '发送中', completed: '已完成', failed: '有发送失败', cancelled: '已取消', pending: '等待发送', sent: '已发送', skipped: '已跳过' }
export default function MessageRecords({ campaigns, total, page, onPage, loading, stale, onChanged }: { campaigns: InboxCampaign[]; total: number; page: number; onPage: (page: number) => void; loading: boolean; stale: boolean; onChanged: (message: string) => Promise<void> }) {
  const [selected, setSelected] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmCancel, setConfirmCancel] = useState<string | null>(null)
  async function action(campaign: InboxCampaign, kind: 'cancel' | 'retry') {
    if (busy || stale) return
    setBusy(true); setError(null)
    try {
      await adminApiJson('/api/admin/messages', { method: 'POST', json: { action: kind, id: campaign.id }, fallbackMessage: '任务操作失败，请重试。' })
      setConfirmCancel(null)
      if (selected === campaign.id) setSelected(null)
      await onChanged(`「${campaign.content.title}」${kind === 'cancel' ? '已停止未发送部分' : '已提交失败部分重试'}。`)
    }
    catch (cause) { setError(cause instanceof Error ? cause.message : '操作失败。') } finally { setBusy(false) }
  }
  return <div className="message-records">{error && <p className="tool-alert tool-alert--error" role="alert">{error}</p>}
    {loading && <p role="status">正在加载发送记录…</p>}{!loading && !campaigns.length && <p className="tool-empty">暂无发送任务。确认发送后可在这里查看进度。</p>}
    {campaigns.map((campaign) => <section className="message-campaign" key={campaign.id}><div className="message-campaign-heading"><div><p>{campaign.actor === '[automatic]' ? '自动权益通知 · ' : campaign.test ? '测试消息 · ' : ''}{statuses[campaign.status] ?? campaign.status} · {formatInboxTime(campaign.scheduled_at)}（北京时间）</p><h2>{campaign.content.title}</h2></div><button className="tool-secondary-action" type="button" aria-expanded={selected === campaign.id} onClick={() => setSelected(selected === campaign.id ? null : campaign.id)}>{selected === campaign.id ? '收起明细' : '收件人明细'}</button></div>
      <dl className="message-statistics"><div><dt>收件人</dt><dd>{campaign.recipients}</dd></div><div><dt>消息封数</dt><dd>{campaign.total}</dd></div><div><dt>发送成功</dt><dd>{campaign.sent}</dd></div><div><dt>失败</dt><dd>{campaign.failed}</dd></div><div><dt>跳过</dt><dd>{campaign.skipped}</dd></div><div><dt>取消</dt><dd>{campaign.cancelled}</dd></div></dl>
      {campaign.test ? <p className="message-record-note">测试消息不计入正式阅读、点击和转化统计。</p> : <dl className="message-statistics"><div><dt>已读人数／已读率</dt><dd>{campaign.read} · {rate(campaign.read, campaign.reached)}</dd></div><div><dt>{adminCopy.message_button_clicks}</dt><dd>{campaign.clicked} · {rate(campaign.clicked, campaign.reached)}</dd></div><div><dt>续期人数</dt><dd>{campaign.renewed}</dd></div><div><dt>升级人数</dt><dd>{campaign.upgraded}</dd></div>{campaign.content.ctas.map((cta, index) => <div key={index}><dt>{cta.label}点击人数</dt><dd>{campaign.clicks.find((click) => click.index === index)?.users ?? 0}</dd></div>)}</dl>}
      <div className="message-record-actions">{['scheduled', 'sending'].includes(campaign.status) && <button className="tool-secondary-action" type="button" disabled={busy || stale} onClick={() => setConfirmCancel(campaign.id)}>停止未发送部分</button>}{campaign.failed > 0 && campaign.status !== 'cancelled' && <button className="tool-secondary-action" type="button" disabled={busy || stale} onClick={() => void action(campaign, 'retry')}>重试失败部分</button>}</div>
      {confirmCancel === campaign.id && ['scheduled', 'sending'].includes(campaign.status) && <div className="message-cancel-confirm" role="group" aria-label="停止发送确认"><p>停止后，尚未发送的消息会取消，已发送的消息继续保留。</p><div className="message-record-actions"><button className="tool-primary-action" type="button" disabled={busy || stale} onClick={() => void action(campaign, 'cancel')}>确认停止</button><button className="tool-secondary-action" type="button" disabled={busy} onClick={() => setConfirmCancel(null)}>继续发送</button></div></div>}
      {selected === campaign.id && <DeliveryRecords id={campaign.id} />}
    </section>)}
    <div className="message-pagination"><button className="tool-secondary-action" type="button" disabled={page <= 1 || loading || busy} onClick={() => onPage(page - 1)}>上一页</button><span>第 {page} 页 · 共 {total} 个任务</span><button className="tool-secondary-action" type="button" disabled={page * 20 >= total || loading || busy} onClick={() => onPage(page + 1)}>下一页</button></div>
  </div>
}
function DeliveryRecords({ id }: { id: string }) {
  const [page, setPage] = useState(1)
  const detail = useAdminPanelQuery<{ deliveries: InboxDelivery[]; total: number }>('message-deliveries', `/api/admin/messages?id=${encodeURIComponent(id)}&page=${page}`, true, { refetchInterval: 10000 })
  return <div className="message-deliveries">{detail.error && <p role="alert">明细加载失败。<button className="tool-secondary-action" type="button" onClick={() => void detail.refetch()}>重试</button></p>}{detail.isLoading && <p role="status">正在加载收件人…</p>}{detail.data?.deliveries.map((delivery) => <details key={delivery.id}><summary><span>{delivery.email}{delivery.facts ? ` · ${delivery.facts.profile}` : ''}</span><span>{statuses[delivery.status] ?? delivery.status}{delivery.status === 'sent' ? delivery.read_at ? ' · 已读' : ' · 未读' : ''}</span></summary><div className="message-delivery-body"><p>用户 ID：{delivery.user_id}</p>{delivery.error && <p>{delivery.error}</p>}<h3>{delivery.content.title}</h3><InboxMarkdown>{delivery.content.body}</InboxMarkdown></div></details>)}{detail.data && detail.data.total > 50 && <div className="message-pagination"><button className="tool-secondary-action" type="button" disabled={page === 1} onClick={() => setPage(page - 1)}>上一页</button><span>第 {page} 页 · {detail.data.total} 条</span><button className="tool-secondary-action" type="button" disabled={page * 50 >= detail.data.total} onClick={() => setPage(page + 1)}>下一页</button></div>}</div>
}
function rate(value: number, total: number): string { return total ? `${(value / total * 100).toFixed(1)}%` : '—' }
