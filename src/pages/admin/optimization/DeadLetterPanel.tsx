import { ExpandIcon as ChevronDown, CollapsedIcon as ChevronRight, RefreshIcon as RefreshCw } from '../../../components/icons'
import { useContext, useEffect, useState } from 'react'
import { useQueries } from '@tanstack/react-query'
import { useAdminPanelQuery } from '../../../lib/admin-panel-query'
import { AdminQueryScope, usePrivateQueryScope } from '../../../lib/private-query-scope'
import { adminApiBlob as apiBlob, adminApiJson as apiJson } from '../../../lib/admin-api-client'
import type { AdminOptimizationDeadLetter, AdminOptimizationDeadLetterDetail } from '../contracts'
import { requestAdminOperationReason } from '../../../lib/admin-operation-reason'
import { SectionLoader } from '../../../components/SessionLoader'

export default function DeadLetterPanel({ active = true, pendingOnly = false }: { active?: boolean; pendingOnly?: boolean }) {
  const [expandedRecordId, setExpandedRecordId] = useState<string | null>(null)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [downloadingId, setDownloadingId] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [writeError, setError] = useState<string | null>(null)
  const owner = usePrivateQueryScope('admin', active)
  const [oldest, setOldest] = useState(false)
  const [lookup, setLookup] = useState('')
  const [anchors, setAnchors] = useState<string[]>([])
  const params = new URLSearchParams({ limit: '50' })
  if (pendingOnly) params.set('status', 'pending_review')
  if (oldest) params.set('order', 'oldest')
  if (lookup) params.set('id', lookup)
  if (anchors.length) params.set('after', anchors[anchors.length - 1])
  const query = useAdminPanelQuery<{ dead_letters?: AdminOptimizationDeadLetter[]; next_cursor?: string }>(
    'dead-letters', `/api/admin/optimization?${params}`, active,
    { refetchInterval: anchors.length ? undefined : 15_000, staleTime: 0, refetchOnWindowFocus: 'always' },
  )
  const { capabilities } = useContext(AdminQueryScope)
  const canManage = capabilities.includes('optimization_manage')
  const canInspect = capabilities.includes('sensitive_data_view')
  const records = query.data?.dead_letters ?? []
  useEffect(() => {
    if (query.data && expandedRecordId && !query.data.dead_letters?.some((record) => record.id === expandedRecordId && !record.details_cleared_at)) setExpandedRecordId(null)
  }, [query.data, expandedRecordId])
  const loading = query.isFetching
  const loaded = Boolean(query.data || query.error) || !owner.enabled
  const error = writeError ?? query.error?.message
  const load = async (success?: string) => {
    setError(null)
    const result = await query.refetch({ cancelRefetch: false })
    if (success && result.isError) setError(`${success} 刷新失败，请刷新死信列表核对结果，无需再次提交。`)
    else if (success) setNotice(success)
  }
  const detailQueries = useQueries({ queries: records.map((record) => ({
    queryKey: [...owner.key, 'dead-letter-detail', record.id, record.details_cleared_at],
    enabled: owner.enabled && !record.details_cleared_at && expandedRecordId === record.id, gcTime: 0,
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const response = await apiJson<{ dead_letter?: AdminOptimizationDeadLetterDetail }>(`/api/admin/optimization?view=dead_letter&id=${encodeURIComponent(record.id)}`, { signal, fallbackMessage: '加载死信完整数据失败' })
      if (!response.dead_letter) throw new Error('接口未返回死信完整数据。')
      return response.dead_letter
    },
  })) })
  const loadDetail = (id: string) => owner.enabled ? detailQueries[records.findIndex((record) => record.id === id)]?.refetch({ cancelRefetch: false }) : undefined
  const toggleDetail = (id: string) => {
    if (expandedRecordId === id) {
      setExpandedRecordId(null)
      return
    }
    setExpandedRecordId(id)
  }
  const onAction = async (id: string, action: 'replay' | 'discard') => {
    const reason = await requestAdminOperationReason({
      title: action === 'replay' ? '确认重放死信任务' : '确认丢弃死信任务',
      description: action === 'replay'
        ? `确认免费重放死信 ${id}？不扣用户额度，不补发权益。使用积分或道具的任务不能重放，请先核对原交易或退券记录。请输入重放原因。`
        : `死信 ${id} 将被标记为丢弃且不能再次处理。请输入丢弃原因。`,
      confirmLabel: action === 'replay' ? '确认重放' : '确认丢弃',
    })
    if (!reason) return
    setBusyAction(`dead-letter:${id}`)
    setNotice(null)
    try {
      const response = await apiJson<{ replayed_job_id?: string }>('/api/admin/optimization', { method: 'POST', json: { action, id, reason }, fallbackMessage: action === 'replay' ? '重放失败' : '丢弃失败' })
      await load(action === 'replay' ? `已受理重放，请在任务队列核对结果。任务 ID ${response.replayed_job_id}` : `死信 ${id} 已丢弃。`)
    } catch (caught) {
      setError((caught as Error).message)
    } finally {
      setBusyAction(null)
    }
  }
  const discardAll = async () => {
    if (pendingCount === 0) return
    const reason = await requestAdminOperationReason({
      title: '确认丢弃全部待处理死信',
      description: `将丢弃全站所有待处理死信，包括本页 ${pendingCount} 条和未显示的记录。丢弃后无法重放。请填写批量丢弃原因。`,
      confirmLabel: '确认全部丢弃',
    })
    if (!reason) return
    setBusyAction('dead-letter:all')
    setNotice(null)
    setError(null)
    try {
      const response = await apiJson<{ discarded_count?: number }>('/api/admin/optimization', {
        method: 'POST',
        json: { action: 'discard_all', reason },
        fallbackMessage: '批量丢弃死信失败',
      })
      await load(response.discarded_count == null ? '已执行批量丢弃，未返回数量。' : `已丢弃 ${response.discarded_count} 条待处理死信。`)
    } catch (caught) {
      setError((caught as Error).message)
    } finally {
      setBusyAction(null)
    }
  }
  const downloadPayload = async (id: string) => {
    setDownloadingId(id)
    setError(null)
    try {
      const blob = await apiBlob(getDeadLetterPayloadDownloadUrl(id), { fallbackMessage: '下载完整任务载荷失败' })
      if (blob.type && !blob.type.toLowerCase().startsWith('application/json')) {
        throw new Error('下载响应不是 JSON，已取消保存。')
      }
      downloadBlob(blob, `optimization-dead-letter-${safeFileSegment(id)}.json`)
    } catch (caught) {
      setError((caught as Error).message)
    } finally {
      setDownloadingId(null)
    }
  }
  const pendingCount = records.filter((record) => record.status === 'pending_review').length
  if (!loaded) return <SectionLoader label="正在加载优化死信…" />

  return (
    <section className="tool-panel p-5" aria-labelledby="optimization-dlq-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="optimization-dlq-title" className="text-base font-semibold text-ink-primary">异步优化死信队列</h2>
          <p className="mt-1 text-sm text-ink-muted">每页最多 50 条。{canManage && '管理员重放不扣用户额度。全部丢弃会影响全站待处理记录。'}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {query.data && <span className={`tool-status ${pendingCount > 0 ? 'tool-status--warning' : 'tool-status--current'}`}>本页待处理 {pendingCount}</span>}
          <button type="button" className="tool-secondary-action gap-2" onClick={() => void load()} disabled={loading || busyAction !== null}>
            <RefreshCw aria-hidden="true" className={`h-4 w-4 ${loading ? 'animate-spin motion-reduce:animate-none' : ''}`} />
            {loading ? '加载中…' : '刷新死信'}
          </button>
          {canManage && pendingCount > 0 && <button type="button" className="tool-danger-action" onClick={() => void discardAll()} disabled={loading || query.isError || busyAction !== null}>全部丢弃</button>}
        </div>
      </div>
      {error && <div className="tool-alert tool-alert--error mt-4" role="alert">{error}</div>}
      <form className="mt-4 flex flex-wrap items-center gap-2" onSubmit={event => {
        event.preventDefault()
        setLookup(String(new FormData(event.currentTarget).get('lookup') ?? '').trim())
        setAnchors([])
      }}>
        <input name="lookup" aria-label="死信或原任务 ID" className="tool-field w-full min-w-0 sm:flex-1" maxLength={128} placeholder="死信或原任务 ID" defaultValue={lookup} />
        <button className="tool-secondary-action" disabled={!!busyAction}>查询</button>
        <button type="button" className="tool-secondary-action" disabled={!!busyAction} onClick={() => { setOldest(!oldest); setAnchors([]) }}>{oldest ? '改为最新优先' : '改为最早优先'}</button>
        <span>{pendingOnly ? '待处理 · ' : ''}第 {anchors.length + 1} 页</span>
        <button type="button" className="tool-secondary-action" disabled={!anchors.length || !!busyAction} onClick={() => setAnchors(anchors.slice(0, -1))}>上一页</button>
        <button type="button" className="tool-secondary-action" disabled={!query.data?.next_cursor || query.isError || loading || !!busyAction} onClick={() => setAnchors([...anchors, query.data!.next_cursor!])}>下一页</button>
      </form>
      {notice && <div className="tool-alert tool-alert--success mt-4" role="status">{notice}</div>}
      {query.data && (records.length === 0 ? <p className="mt-4 text-sm text-ink-muted">暂无死信任务。</p> : (
        <div className="mt-4 space-y-3">
          {records.map((record, index) => {
            const busy = busyAction === `dead-letter:${record.id}`
            const expanded = !record.details_cleared_at && expandedRecordId === record.id
            const loadingDetail = detailQueries[index].isFetching
            const detail = detailQueries[index].data
            const detailError = detailQueries[index].error?.message
            const detailPanelId = `dead-letter-detail-${record.id}`
            const isReadOnlyLegacySuggestion = record.source === 'optimize_suggestions'
            return (
              <article key={record.id} className="tool-inset p-4">
                <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                  <div className="min-w-0 space-y-1 text-sm">
                    <p className="font-semibold text-ink-primary">{record.public_error_code} · {{ pending_review: '待处理', replayed: '已重放', discarded: '已丢弃', resolved: '已解决' }[record.status]}</p>
                    <p className="break-all text-ink-secondary">任务 {record.job_id} · 档案 {record.profile_id ?? '无'} · {record.source}</p>
                    <p className="text-ink-muted">失败类型 {record.failure_kind} · 尝试 {record.attempt_count} 次 · 重放 {record.replay_count} 次</p>
                    {record.resolved_by && <p className="text-ink-muted">处置人 {record.resolved_by} · 原因：{record.resolution_reason ?? '未记录'}</p>}
                    <p className="break-words text-danger">{record.internal_error_message}</p>
                    <details className="text-xs text-ink-muted"><summary className="cursor-pointer">安全诊断摘要</summary><pre className="mt-2 overflow-auto whitespace-pre-wrap break-all">{JSON.stringify(record.diagnostic_json, null, 2)}</pre></details>
                    {record.details_cleared_at && <p className="text-ink-muted">原始请求与结果明细已清理，仍可查看处置记录。</p>}
                    {canInspect && !record.details_cleared_at && <div className="mt-2 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void downloadPayload(record.id)}
                        disabled={downloadingId === record.id}
                        className="tool-secondary-action inline-flex min-h-11 items-center px-3 text-sm"
                      >
                        {downloadingId === record.id ? '正在下载...' : '下载完整任务载荷 JSON'}
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleDetail(record.id)}
                        aria-expanded={expanded}
                        aria-controls={detailPanelId}
                        disabled={loadingDetail}
                        className="flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm font-semibold text-brand-500 hover:bg-surface-2 disabled:cursor-wait disabled:opacity-60"
                      >
                        {expanded ? <ChevronDown aria-hidden="true" className="h-4 w-4" /> : <ChevronRight aria-hidden="true" className="h-4 w-4" />}
                        {loadingDetail ? '正在加载申请配置和干员数据...' : expanded ? '收起申请配置和干员数据' : '查看申请配置和干员数据'}
                      </button>
                    </div>}
                  </div>
                  {canManage && record.status === 'pending_review' && <fieldset disabled={busyAction !== null || query.isError} className="flex shrink-0 items-center gap-2">
                    {isReadOnlyLegacySuggestion
                      ? <span className="text-xs text-ink-muted">历史优化建议任务仅供审计，不可重放</span>
                      : <button type="button" disabled={busy} onClick={() => onAction(record.id, 'replay')} className="tool-primary-action">{busy ? '处理中...' : '重放'}</button>}
                    <button type="button" disabled={busy} onClick={() => onAction(record.id, 'discard')} className="tool-danger-action">丢弃</button>
                  </fieldset>}
                </div>
                {expanded && (
                  <div id={detailPanelId} className="mt-4 border-t border-surface-3 pt-4" aria-busy={loadingDetail}>
                    {loadingDetail && <p className="text-sm text-ink-muted">正在读取原任务载荷...</p>}
                    {detailError && (
                      <div className="tool-alert tool-alert--error flex flex-wrap items-center justify-between gap-3" role="alert">
                        <span>{detailError}</span>
                        <button type="button" onClick={() => void loadDetail(record.id)} className="tool-secondary-action">重试</button>
                      </div>
                    )}
                    {detail && <DeadLetterPayloadDetails detail={detail} />}
                  </div>
                )}
              </article>
            )
          })}
        </div>
      ))}
    </section>
  )
}

function DeadLetterPayloadDetails({ detail }: { detail: AdminOptimizationDeadLetterDetail }) {
  const payload = asRecord(detail.payload_json)
  const effectiveConfig = payload?.effectiveConfig
  const operators = Array.isArray(payload?.operators) ? payload.operators : null
  const jobKind = typeof payload?.kind === 'string' ? payload.kind : 'schedule'
  const submittedAt = typeof payload?.submittedAt === 'number' && Number.isFinite(payload.submittedAt)
    ? new Date(payload.submittedAt).toLocaleString('zh-CN', { hour12: false })
    : '未知'

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-sm font-semibold text-ink-primary">申请配置和干员数据</h3>
        <p className="mt-1 text-xs text-ink-muted">以下内容来自原任务的持久化载荷；如需完整任务数据，请使用上方 JSON 下载。</p>
      </div>
      <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
        <PayloadSummary label="载荷版本" value={typeof payload?.version === 'number' ? String(payload.version) : '未知'} />
        <PayloadSummary label="任务类型" value={jobKind} />
        <PayloadSummary label="提交时间" value={submittedAt} />
        <PayloadSummary label="干员数量" value={operators ? String(operators.length) : '未提供'} />
      </dl>
      {effectiveConfig === undefined ? (
        <p className="tool-alert tool-alert--warning text-sm">该历史任务载荷未包含申请基建配置。</p>
      ) : (
        <JsonDataBlock title="申请的基建配置" value={effectiveConfig} />
      )}
      {operators === null ? (
        <p className="tool-alert tool-alert--warning text-sm">该历史任务载荷未包含干员数据。</p>
      ) : (
        <CollapsibleJsonData title={`干员数据（${operators.length}）`} value={operators} />
      )}
    </div>
  )
}

function PayloadSummary({ label, value }: { label: string; value: string }) {
  return (
    <div className="tool-inset px-3 py-2">
      <dt className="text-xs text-ink-muted">{label}</dt>
      <dd className="mt-1 break-all font-mono text-xs font-semibold text-ink-primary">{value}</dd>
    </div>
  )
}

function JsonDataBlock({ title, value }: { title: string; value: unknown }) {
  return (
    <section className="tool-inset overflow-hidden" aria-label={title}>
      <h4 className="border-b border-surface-3 px-3 py-2 text-sm font-semibold text-ink-primary">{title}</h4>
      <pre className="max-h-[32rem] overflow-auto whitespace-pre-wrap break-all p-3 font-mono text-xs leading-relaxed text-ink-secondary">{formatJson(value)}</pre>
    </section>
  )
}

function CollapsibleJsonData({ title, value }: { title: string; value: unknown }) {
  return (
    <details className="tool-inset overflow-hidden">
      <summary className="flex min-h-11 cursor-pointer items-center px-3 py-2 text-sm font-semibold text-ink-primary">{title}</summary>
      <pre className="max-h-[32rem] overflow-auto whitespace-pre-wrap break-all border-t border-surface-3 p-3 font-mono text-xs leading-relaxed text-ink-secondary">{formatJson(value)}</pre>
    </details>
  )
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function formatJson(value: unknown): string {
  return JSON.stringify(value, null, 2) ?? String(value)
}

function getDeadLetterPayloadDownloadUrl(id: string): string {
  return `/api/admin/optimization?view=dead_letter_download&id=${encodeURIComponent(id)}`
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}

function safeFileSegment(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'unknown'
}
