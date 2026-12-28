import { useContext, useEffect, useState } from 'react'
import { AdminQueryScope } from '../../../lib/private-query-scope'
import { SectionLoader } from '../../../components/SessionLoader'
import {
  behaviorRiskCasePageSchema,
  type BehaviorRiskCaseDto,
  type BehaviorRiskCasePageDto,
  type BehaviorRiskHealthDto,
} from '../../../lib/behavior-risk-contracts'
import { ApiError } from '../../../lib/api-client'
import { adminApiJson as apiJson } from '../../../lib/admin-api-client'
import { useAdminPanelQuery } from '../../../lib/admin-panel-query'
import { AdminToast } from '../shared/AdminToast'

type RiskStatus = BehaviorRiskCaseDto['status'] | 'all'
type MemberAction = 'none' | 'freeze_account' | 'freeze_profile'
type ActionSelection = { action: MemberAction; profileId: string }

const EMPTY_HEALTH: BehaviorRiskHealthDto = {
  status: 'unknown',
  last_collection_at: null,
  last_collection_status: null,
  last_evaluation_at: null,
  last_evaluation_status: null,
  last_failure_at: null,
  last_failure_stage: null,
  backlog_count: 0,
  events_processed: 0,
  duration_ms: 0,
  purged_events: 0,
}

function emptyPage(): BehaviorRiskCasePageDto {
  return {
    cases: [],
    pagination: { page: 1, page_size: 25, total: 0, total_pages: 0 },
    health: EMPTY_HEALTH,
    capabilities: [],
  }
}

export default function BehaviorRiskPanel({ active = true, search = '' }: { active?: boolean; search?: string }) {
  const [selectedCaseId, setSelectedCaseId] = useState('')
  const [status, setStatus] = useState<RiskStatus>('pending')
  const [page, setPage] = useState(1)
  const [busyCase, setBusyCase] = useState<string | null>(null)
  const [writeError, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [rootPasswords, setRootPasswords] = useState<Record<string, string>>({})
  const [selections, setSelections] = useState<Record<string, ActionSelection>>({})
  const query = useAdminPanelQuery<BehaviorRiskCasePageDto>('behavior-risk', `/api/admin/behavior-risk?status=${status}&page=${page}&page_size=25&purge=1`, active, { parse: behaviorRiskCasePageSchema.parse })
  const data = query.error ? emptyPage() : query.data ?? emptyPage()
  const loading = query.isFetching
  const error = writeError ?? query.error?.message
  useEffect(() => {
    if (new URLSearchParams(search).get('status') === 'pending') { setStatus('pending'); setPage(1); setSelectedCaseId('') }
  }, [search])

  const load = async () => { setError(null); return query.refetch({ cancelRefetch: false }) }
  useEffect(() => {
    if (!query.data || query.error) return
    cleanupCaseFormState(query.data.cases.map((riskCase) => riskCase.id), setNotes, setRootPasswords, setSelections)
    if (query.data.pagination.page !== page) setPage(query.data.pagination.page)
  }, [query.data, query.error, page])

  const review = async (riskCase: BehaviorRiskCaseDto, outcome: 'dismiss' | 'restrict') => {
    const note = notes[riskCase.id]?.trim() ?? ''
    if (!note) {
      setError('请先填写非空复核说明。')
      return
    }
    const members = riskCase.members.flatMap((member) => {
      const selection = selections[selectionKey(riskCase.id, member.user_id)]
      if (!selection || selection.action === 'none') return []
      return [{
        user_id: member.user_id,
        action: selection.action,
        ...(selection.action === 'freeze_profile' && { profile_id: selection.profileId }),
      }]
    })
    if (outcome === 'restrict' && members.length === 0) {
      setError('请至少为一个成员选择“冻结账号”或“冻结档案”。')
      return
    }
    const rootPassword = rootPasswords[riskCase.id] ?? ''
    if (outcome === 'restrict' && !rootPassword) {
      setError('执行限制操作前必须填写 Root 口令进行二次认证。')
      return
    }
    const prompt = outcome === 'dismiss'
      ? '确认将该复核单标记为误报并关闭？'
      : `确认执行 ${members.length} 项限制操作？账号冻结会立即清除该账号的全部登录会话。`
    const targets = outcome === 'restrict' ? members.map(member => member.profile_id
      ? `冻结档案 ${member.profile_id}（用户 ${member.user_id}）` : `冻结账号 ${member.user_id}`) : []
    if (!window.confirm([`复核单 ${riskCase.id}`, ...targets, prompt].join('\n'))) return
    setBusyCase(riskCase.id)
    setError(null)
    setNotice(null)
    try {
      await apiJson('/api/admin/behavior-risk', {
        method: 'POST',
        json: {
          case_id: riskCase.id,
          outcome,
          note,
          members: outcome === 'dismiss' ? [] : members,
          ...(outcome === 'restrict' ? { root_password: rootPassword } : {}),
        },
        fallbackMessage: '提交行为风控复核失败。',
      })
      const result = await load()
      setNotice(`复核单 ${riskCase.id} ${outcome === 'dismiss' ? '已按误报关闭。' : '限制操作已执行并写入长期审计。'}`)
      if (result.isError) setError('复核已提交，列表刷新失败。请重试查询核对结果。')
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) {
        const result = await load()
        if (result.isError) setError('该复核单已由其他管理员处理，刷新失败，请重新查询。')
        else setNotice('该复核单已由其他管理员处理，列表已自动刷新。')
      } else {
        setError((caught as Error).message)
      }
    } finally {
      setRootPasswords(current => ({ ...current, [riskCase.id]: '' }))
      setBusyCase(null)
    }
  }

  const canReview = useContext(AdminQueryScope).capabilities.includes('risk_review') && data.capabilities?.includes('risk_review') === true
  const controlsDisabled = loading || Boolean(error) || busyCase !== null

  return (<>
    {loading && <SectionLoader label="正在加载行为复核单…" />}
    <section className="tool-panel">
      <div className="tool-panel-header flex flex-wrap items-center justify-between gap-3 p-4">
        <div>
          <h2 className="text-base font-semibold text-ink-primary">全站行为风控复核</h2>
          <p className="mt-1 text-sm text-ink-muted">按关联账号查看去身份化证据、规则说明和不可修改的复核记录。系统自动建单，限制用户前需人工复核。</p>
        </div>
        <label className="flex items-center gap-2 text-sm text-ink-secondary">
          状态
          <select
            className="tool-field min-h-10 w-32"
            value={status} disabled={busyCase !== null}
            onChange={(event) => { setStatus(event.currentTarget.value as RiskStatus); setPage(1) }}
          >
            <option value="pending">待复核</option>
            <option value="dismissed">已排除</option>
            <option value="actioned">已处置</option>
            <option value="all">全部</option>
          </select>
        </label>
      </div>

      <HealthCard health={data.health} loading={loading} />
      {error && (
        <div className="space-y-2 px-4 pt-4">
          <div className="tool-alert tool-alert--error" role="alert">{error}</div>
          <button type="button" className="tool-secondary-action min-h-9 px-3" onClick={() => void load()}>重试当前筛选</button>
        </div>
      )}
      {notice && <AdminToast message={notice} onDismiss={() => setNotice(null)} />}

      <div className="admin-selection p-4" aria-busy={loading}>
        <aside className="admin-selection-index" aria-label="选择复核单">{data.cases.map((riskCase) => <button key={riskCase.id} type="button"
          disabled={busyCase !== null} aria-pressed={riskCase.id === (data.cases.find((item) => item.id === selectedCaseId)?.id ?? data.cases[0]?.id)} onClick={() => setSelectedCaseId(riskCase.id)}>
          <strong>风险 {riskCase.score} · {statusLabel(riskCase.status)}</strong><small>{riskCase.members.length} 个关联账号 · {riskCase.id.slice(0, 12)}</small>
        </button>)}</aside><div className="min-w-0">
        {loading && <div className="p-4 text-sm text-ink-muted" role="status">正在加载行为复核单…</div>}
        {!loading && !error && data.cases.length === 0 && <div className="p-8 text-center text-sm text-ink-muted">当前筛选下暂无行为风控复核单。</div>}
        {!loading && !error && data.cases.filter((riskCase) => riskCase.id === (data.cases.find((item) => item.id === selectedCaseId)?.id ?? data.cases[0]?.id)).map((riskCase) => (
          <article key={riskCase.id} className="space-y-4 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`tool-status ${riskStatusClass(riskCase)}`}>风险 {riskCase.score}</span>
                  <span className="font-mono text-xs text-ink-muted">{riskCase.id.slice(0, 12)}…</span>
                  <span className={`tool-status ${caseStatusClass(riskCase.status)}`}>{statusLabel(riskCase.status)}</span>
                </div>
                <p className="mt-2 text-xs text-ink-muted">
                  证据时间 {formatDate(riskCase.first_seen_at)} 至 {formatDate(riskCase.last_seen_at)} · 模型 {riskCase.model_version} · 到期 {formatDate(riskCase.expires_at)}
                </p>
              </div>
              <div className="text-xs text-ink-muted">{riskCase.members.length} 个关联账号 · {riskCase.categories.map(categoryLabel).join(' / ')}</div>
            </div>

            <div className="grid gap-3 lg:grid-cols-2">
              {riskCase.rules.map((rule) => (
                <div key={rule.code} className="tool-inset p-3">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-sm font-semibold text-ink-primary">{rule.explanation}</span>
                    <span className="shrink-0 text-sm font-semibold text-warning">+{rule.score}</span>
                  </div>
                  <p className="mt-1 text-xs text-ink-muted">{categoryLabel(rule.category)} · {rule.code}</p>
                  <p className="mt-2 break-all font-mono text-xs leading-5 text-ink-muted">{formatEvidence(rule.evidence)}</p>
                </div>
              ))}
            </div>

            <div className="space-y-3">
              {riskCase.members.map((member) => {
                const key = selectionKey(riskCase.id, member.user_id)
                const selection = selections[key] ?? { action: 'none' as const, profileId: member.profiles[0]?.profile_id ?? '' }
                return (
                  <div key={member.user_id} role="group" aria-label={`成员 ${member.account_email ?? member.user_id}`} className="tool-inset grid gap-3 p-3 xl:grid-cols-[1fr_210px_210px] xl:items-center">
                    <div className="min-w-0">
                      <div className="break-all text-sm font-medium text-ink-primary">{member.account_email ?? '账号已删除'}</div>
                      <div className="mt-1 break-all font-mono text-xs text-ink-muted">用户 ID：{member.user_id}</div>
                      <div className="mt-1 text-xs leading-5 text-ink-muted">
                        事件 {Object.entries(member.counts).map(([name, count]) => `${behaviorRiskEventLabel(name)}=${count}`).join(' · ') || '无'}<br />
                        设备 {member.browser_prefixes.join(', ') || '—'} · 网络 {member.network_prefixes.join(', ') || '—'} · UID {member.uid_prefixes.join(', ') || '—'} · 输出 {member.output_prefixes.join(', ') || '—'} · 干员指纹 {member.operator_fingerprint_prefixes?.join(', ') || '—'}
                      </div>
                    </div>
                    <label className="grid min-w-0 gap-2 text-sm">
                      <span>处置方式</span>
                      <select
                        className="tool-field min-h-10"
                        value={selection.action}
                        disabled={controlsDisabled || !canReview || riskCase.status !== 'pending'}
                        onChange={(event) => {
                          const action = event.currentTarget.value as MemberAction
                          setSelections((current) => ({ ...current, [key]: { ...selection, action } }))
                        }}
                      >
                        <option value="none">不处置此成员</option>
                        <option value="freeze_account">冻结整个账号</option>
                        <option value="freeze_profile" disabled={member.profiles.length === 0}>冻结指定档案</option>
                      </select>
                    </label>
                    <label className="grid min-w-0 gap-2 text-sm">
                      <span>指定档案</span>
                      <select
                        className="tool-field min-h-10"
                        value={selection.profileId}
                        disabled={controlsDisabled || !canReview || riskCase.status !== 'pending' || selection.action !== 'freeze_profile'}
                        onChange={(event) => {
                          const profileId = event.currentTarget.value
                          setSelections((current) => ({ ...current, [key]: { ...selection, profileId } }))
                        }}
                      >
                        {member.profiles.length === 0 && <option value="">无可选档案</option>}
                        {member.profiles.map((profile) => <option key={profile.profile_id} value={profile.profile_id}>{profile.profile_label} · {profile.profile_id} · {profile.kind} · {profile.status}</option>)}
                      </select>
                    </label>
                  </div>
                )
              })}
            </div>

            {riskCase.status === 'pending' && canReview ? (
              <div className="grid gap-3 lg:grid-cols-2">
                <label className="block">
                  <span className="mb-2 block text-sm font-medium text-ink-secondary">复核说明（必填，将写入审计）</span>
                  <textarea
                    className="tool-field min-h-24 w-full resize-y"
                    maxLength={1000}
                    disabled={controlsDisabled}
                    value={notes[riskCase.id] ?? ''}
                    onChange={(event) => {
                      const value = event.currentTarget.value
                      setNotes((current) => ({ ...current, [riskCase.id]: value }))
                    }}
                    placeholder="记录核验依据、沟通情况或处置原因。"
                  />
                </label>
                <div className="space-y-3">
                  <label className="block">
                    <span className="mb-2 block text-sm font-medium text-ink-secondary">Root 口令（执行限制时二次认证）</span>
                    <input
                      type="password"
                      className="tool-field min-h-10 w-full"
                      maxLength={128}
                      autoComplete="off"
                      disabled={controlsDisabled}
                      value={rootPasswords[riskCase.id] ?? ''}
                      onChange={(event) => {
                        const value = event.currentTarget.value
                        setRootPasswords((current) => ({ ...current, [riskCase.id]: value }))
                      }}
                    />
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className="tool-secondary-action min-h-10 px-4" disabled={controlsDisabled} onClick={() => void review(riskCase, 'dismiss')}>标记误报</button>
                    <button type="button" className="tool-primary-action min-h-10 px-4" disabled={controlsDisabled} onClick={() => void review(riskCase, 'restrict')}>{busyCase === riskCase.id ? '提交中…' : '执行所选限制'}</button>
                  </div>
                </div>
              </div>
            ) : riskCase.status === 'pending' ? (
              <p className="text-xs text-ink-muted">当前账号可查看记录。复核和限制操作需要风险复核权限（risk_review）。</p>
            ) : (
              <p className="text-xs text-ink-muted">复核：{riskCase.reviewed_by ?? '未知管理员'} · {formatDate(riskCase.reviewed_at)}</p>
            )}

            {riskCase.audits.length > 0 && (
              <details className="tool-inset p-3">
                <summary className="cursor-pointer text-sm font-semibold text-ink-primary">长期复核审计（{riskCase.audits.length}）</summary>
                <div className="mt-3 space-y-3">
                  {riskCase.audits.map((audit) => (
                    <div key={audit.id} className="border-t border-surface-3 pt-3 text-xs leading-5 text-ink-muted first:border-0 first:pt-0">
                      <p>{audit.admin_username} · {audit.outcome === 'dismiss' ? '排除' : '限制'} · {formatDate(audit.created_at)}</p>
                      <p className="mt-1 text-ink-secondary">说明：{audit.note}</p>
                      <p className="mt-1 break-all font-mono">动作：{formatJson(audit.actions)} · 快照：{formatJson(audit.case_snapshot)}</p>
                      <p className="mt-1 break-all font-mono">完整性哈希：{audit.integrity_hash ?? '未记录'}</p>
                    </div>
                  ))}
                </div>
              </details>
            )}
          </article>
        ))}
      </div></div>

      <div className="flex items-center justify-between gap-3 border-t border-surface-3 p-4 text-sm text-ink-muted">
        <span>共 {data.pagination.total} 单 · {data.pagination.total_pages === 0 ? '暂无分页' : `第 ${data.pagination.page}/${data.pagination.total_pages} 页`}</span>
        <div className="flex gap-2">
          <button type="button" className="tool-secondary-action min-h-9 px-3" disabled={loading || page <= 1} onClick={() => setPage((current) => Math.max(1, current - 1))}>上一页</button>
          <button type="button" className="tool-secondary-action min-h-9 px-3" disabled={loading || data.pagination.total_pages === 0 || page >= data.pagination.total_pages} onClick={() => setPage((current) => current + 1)}>下一页</button>
        </div>
      </div>
    </section>
  </>)
}

function behaviorRiskEventLabel(eventType: string): string {
  if (eventType === 'skland_uid_mismatch') return '森空岛 UID 不匹配'
  if (eventType === 'operator_data_anomaly') return '干员数据异常'
  return eventType
}

function HealthCard({ health, loading }: { health: BehaviorRiskHealthDto; loading: boolean }) {
  if (loading) return null
  const degraded = health.status !== 'ok'
  return (
    <div className={`mx-4 mt-4 tool-alert ${degraded ? 'tool-alert--warning' : 'tool-alert--success'}`} role="status">
      <div className="font-medium">采集与评估健康：{health.status === 'ok' ? '正常' : health.status === 'degraded' ? '降级' : '尚无运行记录'}</div>
      <div className="mt-1 text-xs">
        最近采集 {formatDate(health.last_collection_at)} · 采集状态 {health.last_collection_status ?? 'unknown'} · 最近评估 {formatDate(health.last_evaluation_at)} · 评估状态 {health.last_evaluation_status ?? 'unknown'} · 本次事件 {health.events_processed} · 待评估 {health.backlog_count} · 耗时 {health.duration_ms}ms
        {health.last_failure_at && ` · 最近失败 ${formatDate(health.last_failure_at)}（${health.last_failure_stage ?? 'unknown'}）`}
      </div>
      <div className="mt-1 text-xs">{health.last_purge_at
        ? `最近成功清理 ${formatDate(health.last_purge_at)} · 本批 ${health.purged_events} 条事件 · 历史单批最高 ${health.peak_purged_events ?? '—'} 条`
        : '暂无成功清理记录'}</div>
    </div>
  )
}

function cleanupCaseFormState(
  caseIds: string[],
  setNotes: React.Dispatch<React.SetStateAction<Record<string, string>>>,
  setRootPasswords: React.Dispatch<React.SetStateAction<Record<string, string>>>,
  setSelections: React.Dispatch<React.SetStateAction<Record<string, ActionSelection>>>,
): void {
  const allowed = new Set(caseIds)
  setNotes((current) => Object.fromEntries(Object.entries(current).filter(([caseId]) => allowed.has(caseId))))
  setRootPasswords((current) => Object.fromEntries(Object.entries(current).filter(([caseId]) => allowed.has(caseId))))
  setSelections((current) => Object.fromEntries(Object.entries(current).filter(([key]) => allowed.has(key.split(':', 1)[0]!))))
}

function selectionKey(caseId: string, userId: string): string {
  return `${caseId}:${userId}`
}

function formatDate(value: string | null): string {
  if (!value) return '—'
  const time = Date.parse(value)
  return Number.isFinite(time) ? new Date(time).toLocaleString('zh-CN', { hour12: false }) : value
}

function statusLabel(status: BehaviorRiskCaseDto['status']): string {
  return status === 'pending' ? '待人工复核' : status === 'dismissed' ? '已排除' : '已人工处置'
}

function caseStatusClass(status: BehaviorRiskCaseDto['status']): string {
  return status === 'pending' ? 'tool-status--warning' : status === 'actioned' ? 'tool-status--success' : 'tool-status--current'
}

function riskStatusClass(riskCase: BehaviorRiskCaseDto): string {
  if (riskCase.status !== 'pending') return 'tool-status--current'
  if (riskCase.score >= 80) return 'tool-status--error'
  return riskCase.score >= 50 ? 'tool-status--warning' : 'tool-status--current'
}

function categoryLabel(category: string): string {
  const labels: Record<string, string> = {
    environment: '关联环境',
    service_path: '服务路径',
    identity: '身份关联',
    operator_data: '干员数据',
    dormancy: '导出后沉默',
  }
  return labels[category] ?? category
}

function formatEvidence(evidence: Record<string, unknown>): string {
  return Object.entries(evidence).map(([key, value]) => `${key}=${formatJson(value)}`).join(' · ')
}

function formatJson(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return String(value)
  try {
    return JSON.stringify(value)
  } catch {
    return '[无法序列化]'
  }
}
