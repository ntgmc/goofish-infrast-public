import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { ExpandIcon as ChevronDown } from '../../../components/icons'
import { Link } from 'react-router'
import { adminPath } from '../../../lib/app-routes'
import SklandIcon from '../../../components/SklandIcon'
import type { AdminBalanceTransaction, BalancePage } from '../../../lib/balance-contracts'
import { formatPoints, normalizePointsAmount } from '../../../lib/balance-contracts'
import { type AppUserSummary, type AdminProfileSummary, type AdminUserDetail, type AdminProfileOperatorData, permissionLabels, appUserStatusLabels, type AdminCapability } from '../contracts'
import { AdminTabs } from '../shared/AdminTabs'
import { AdminDetailDialog } from '../shared/AdminDetailDialog'
import { DetailItem, StatusPill, UserStatusPill, SmallButton, formatDate, getAdminProfileAccessLabel, formatAdminProfileAccess, formatOperatorValue, getAppUserStatusLabel } from '../shared/helpers'
import { useAdminDraftQuery } from '../../../lib/admin-draft-query'
import { adminApiJson } from '../../../lib/admin-api-client'
import { WorkspaceExportDialog } from './WorkspaceExportDialog'
import { METERED_BILLING_AVAILABLE } from '../../../lib/site-features'
import { useSiteFeatures } from '../../../lib/site-feature-context'
import { copy } from '../../../copy'

export interface UserDetailPanelProps {
  inline?: boolean;
  initialProfileId?: string;
  active?: boolean;
  capabilities?: AdminCapability[];
  detail: AdminUserDetail;
  busyAction: string | null;
  operatorDataByProfileId: Record<string, AdminProfileOperatorData>;
  expandedOperatorProfileId: string | null;
  balance: BalancePage<AdminBalanceTransaction> | null;
  balanceLoading: boolean;
  onClose: () => void;
  onUpdateProfile: (profile: AdminProfileSummary) => Promise<void>;
  onSetProfileStatus: (profile: AdminProfileSummary) => Promise<void>;
  onSetProfilePermission: (profile: AdminProfileSummary) => Promise<void>;
  onUpgradePreviewProfile: (profile: AdminProfileSummary) => Promise<void>;
  onClearSklandBinding: (profile: AdminProfileSummary) => Promise<void>;
  onClearWorkspace: (profile: AdminProfileSummary) => Promise<void>;
  onViewOperators: (profile: AdminProfileSummary) => Promise<void>;
  onDownloadOperators: (profile: AdminProfileSummary) => Promise<void>;
  onDownloadWorkspaces: (profileIds: string[]) => Promise<boolean>;
  onLoadProfilePage: (page: number) => Promise<void>;
  onAdjustBalance: (operation: 'credit' | 'debit' | 'reverse_credit', amount: string, reason: string, idempotencyKey: string, rootPassword: string, originalTransactionId?: string) => Promise<boolean>;
  onLoadMoreBalance: () => Promise<void>;
  onFreezeUser: (user: AppUserSummary) => Promise<void>;
  onUnfreezeUser: (user: AppUserSummary) => Promise<void>;
  onDeleteUser: (user: AppUserSummary) => Promise<void>;
}

export function UserDetailDialog(props: UserDetailPanelProps) {
  const { features } = useSiteFeatures()
  if (props.inline) return <UserDetailPanel key={props.detail.user.id} {...props} />
  return (
    <AdminDetailDialog labelledBy="admin-user-detail-title" onClose={props.onClose} preventOutsideDismiss={features.ai_credits}>
      <UserDetailPanel {...props} />
    </AdminDetailDialog>
  )
}

function UserDetailPanel({
  active = true,
  initialProfileId,
  capabilities = [],
  detail,
  busyAction,
  operatorDataByProfileId,
  expandedOperatorProfileId,
  balance,
  balanceLoading,
  onClose,
  onUpdateProfile,
  onSetProfileStatus,
  onSetProfilePermission,
  onUpgradePreviewProfile,
  onClearSklandBinding,
  onClearWorkspace,
  onViewOperators,
  onDownloadOperators,
  inline,
  onDownloadWorkspaces,
  onLoadProfilePage,
  onAdjustBalance,
  onLoadMoreBalance,
  onFreezeUser,
  onUnfreezeUser,
  onDeleteUser,
}: UserDetailPanelProps) {
  const { features } = useSiteFeatures()
  const [workspaceExportOpen, setWorkspaceExportOpen] = useState(false)
  const [view, setView] = useState('profiles')
  const [profileId, setProfileId] = useState(initialProfileId ?? detail.profiles[0]?.id ?? '')
  const selectedProfile = detail.profiles.find((profile) => profile.id === profileId) ?? detail.profiles[0]
  useEffect(() => { if (initialProfileId) setProfileId(initialProfileId) }, [initialProfileId])
  const canManage = capabilities.includes('user_manage')
  useEffect(() => { if (!active) setWorkspaceExportOpen(false) }, [active])
  const user = detail.user
  return (
    <section className="tool-panel overflow-hidden">
      <div className="tool-panel-header flex flex-col gap-3 p-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="admin-user-detail-title" className="break-all text-lg font-semibold text-ink-primary">{user.email}</h2>
            <UserStatusPill status={user.status} emailVerifiedAt={user.email_verified_at} />
            <span className="tool-status tool-status--current">{formatAdminProfileAccess(user.profile_access)}</span>
          </div>
          <p className="mt-2 break-all text-sm text-ink-muted">用户 ID：{user.id}</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Link className="tool-secondary-action" to={`${adminPath('feedback')}?${new URLSearchParams({ user_id: user.id })}`}>相关反馈</Link>
          {capabilities.includes('optimization_view') && <Link className="tool-secondary-action" to={`${adminPath('queue')}?${new URLSearchParams({ query: user.email })}`}>相关任务</Link>}
          {capabilities.includes('sensitive_data_view') && <Link className="tool-secondary-action" to={`${adminPath('audit')}?${new URLSearchParams({ target_type: 'user', target_id: user.id })}`}>账号审计</Link>}
          <SmallButton onClick={() => setWorkspaceExportOpen(true)}>导出工作区</SmallButton>
          {canManage && user.status === 'active' && <SmallButton onClick={() => void onFreezeUser(user)} loading={busyAction === `app-user:freeze_account:${user.id}`}>冻结用户</SmallButton>}
          {canManage && user.status === 'frozen' && <SmallButton onClick={() => void onUnfreezeUser(user)} loading={busyAction === `app-user:unfreeze_account:${user.id}`} tone="success">解冻用户</SmallButton>}
          {capabilities.includes('user_delete') && <SmallButton onClick={() => void onDeleteUser(user)} loading={busyAction === `app-user:delete_account:${user.id}`} tone="danger">删除用户</SmallButton>}
          {!inline && <SmallButton onClick={onClose} autoFocus>关闭</SmallButton>}
        </div>
      </div>

      <div className="p-4">
        <dl className="grid gap-3 text-sm sm:grid-cols-2 xl:grid-cols-5">
          <DetailItem label="档案数量" value={String(detail.profile_pagination?.total ?? detail.profiles.length)} />
          <DetailItem label="CDK 订单标识" value={user.cdk_order_hash || '-'} />
          <DetailItem label="创建时间" value={formatDate(user.created_at)} />
          <DetailItem label="最近上线" value={user.last_seen_at ? formatDate(user.last_seen_at) : '暂无记录'} />
          <DetailItem label="更新时间" value={formatDate(user.updated_at)} />
        </dl>

        {detail.profile_pagination?.truncated && (
          <div className="tool-alert tool-alert--warning mt-5" role="status">
            当前展示第 {detail.profile_pagination.page} / {detail.profile_pagination.total_pages} 页，共 {detail.profile_pagination.total} 个档案；每页最多 {detail.profile_pagination.page_size} 个。
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={detail.profile_pagination.page <= 1}
                onClick={() => void onLoadProfilePage(detail.profile_pagination!.page - 1)}
                className="tool-secondary-action"
              >上一页</button>
              <button
                type="button"
                disabled={detail.profile_pagination.page >= detail.profile_pagination.total_pages}
                onClick={() => void onLoadProfilePage(detail.profile_pagination!.page + 1)}
                className="tool-secondary-action"
              >{busyAction === `user-profile-page:${user.id}` ? '加载中…' : '下一页'}</button>
            </div>
          </div>
        )}

        <div className="mt-5"><AdminTabs label="用户详情任务" value={view} onChange={setView} items={[
          { id: 'profiles', label: '账号档案' }, { id: 'declarations', label: '使用声明' },
          ...(features.ai_credits ? [{ id: 'balance', label: '积分记录' }] : []),
        ]} /></div>
        {features.ai_credits && <div hidden={view !== 'balance'}><UserBalanceCard
          userId={user.id}
          balance={balance}
          loading={balanceLoading}
          busy={busyAction === `user-balance:${user.id}`}
          onAdjust={onAdjustBalance}
          onLoadMore={onLoadMoreBalance}
        /></div>}

        <div hidden={view !== 'declarations'}><PersonalUseDeclarations declarations={detail.personal_use_declarations} /></div>

        <div hidden={view !== 'profiles'} className="mt-5 admin-selection">
          <aside className="admin-selection-index" aria-label="选择账号档案">{detail.profiles.map((profile) => <button key={profile.id} type="button" aria-pressed={selectedProfile?.id === profile.id} onClick={() => setProfileId(profile.id)}>
            <strong>{profile.display_name || '账号档案'}</strong><small>{getAdminProfileAccessLabel(profile)} · {getAppUserStatusLabel(profile.status)}</small><small>{profile.id}</small>
          </button>)}</aside><div className="min-w-0">
          {selectedProfile && <div className="admin-actions">
            <span className="text-sm text-ink-secondary">当前档案 · {selectedProfile.display_name || selectedProfile.id}</span>
            <div className="flex flex-wrap gap-3 text-sm text-brand-600">
              {capabilities.includes('optimization_view') && <Link to={`${adminPath('queue')}?${new URLSearchParams({ query: selectedProfile.id })}`}>档案任务 →</Link>}
              {capabilities.includes('sensitive_data_view') && <Link to={`${adminPath('audit')}?${new URLSearchParams({ target_type: 'profile', target_id: selectedProfile.id })}`}>档案审计 →</Link>}
            </div>
          </div>}
          {detail.profiles.length === 0 ? (
            <div className="tool-inset border-dashed px-4 py-8 text-center text-sm text-ink-muted">该用户暂无档案。</div>
          ) : selectedProfile && [selectedProfile].map((profile) => (
            <ProfileDetailCard
              key={profile.id}
              profile={profile}
              canManage={canManage}
              busyAction={busyAction}
              operatorData={operatorDataByProfileId[profile.id] ?? null}
              operatorsExpanded={expandedOperatorProfileId === profile.id}
              onUpdateProfile={onUpdateProfile}
              onSetProfileStatus={onSetProfileStatus}
              onSetProfilePermission={onSetProfilePermission}
              onUpgradePreviewProfile={onUpgradePreviewProfile}
              onClearSklandBinding={onClearSklandBinding}
              onClearWorkspace={onClearWorkspace}
              onViewOperators={onViewOperators}
              onDownloadOperators={onDownloadOperators}
            />
          ))}
        </div></div>
      </div>
      {workspaceExportOpen && active && (
        <WorkspaceExportDialog
          key={user.id}
          detail={detail}
          busy={busyAction === `user-workspaces-export:${user.id}`}
          pageLoading={busyAction === `user-profile-page:${user.id}` || busyAction === `user-detail:${user.id}`}
          onClose={() => setWorkspaceExportOpen(false)}
          onDownload={onDownloadWorkspaces}
          onLoadProfilePage={onLoadProfilePage}
        />
      )}
    </section>
  )
}

function UserBalanceCard({
  userId,
  balance,
  loading,
  busy,
  onAdjust,
  onLoadMore,
}: {
  userId: string;
  balance: BalancePage<AdminBalanceTransaction> | null;
  loading: boolean;
  busy: boolean;
  onAdjust: UserDetailPanelProps['onAdjustBalance'];
  onLoadMore: UserDetailPanelProps['onLoadMoreBalance'];
}) {
  const [operation, setOperation] = useState<'credit' | 'debit' | 'reverse_credit'>('credit')
  const [originalTransactionId, setOriginalTransactionId] = useState('')
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')
  const [rootPassword, setRootPassword] = useState('')
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID())
  const [validationError, setValidationError] = useState<string | null>(null)

  const resetRequestIdentity = () => setIdempotencyKey(crypto.randomUUID())
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const normalizedAmount = normalizePointsAmount(amount)
    const normalizedReason = reason.trim()
    if (!normalizedAmount) {
      setValidationError(copy.admin.balance_amount_invalid)
      return
    }
    if (!normalizedReason || normalizedReason.length > 500) {
      setValidationError('调整原因必填，长度不能超过 500 个字符。')
      return
    }
    if (operation === 'reverse_credit' && !originalTransactionId.trim()) {
      setValidationError('撤销积分发放时，必须填写原发放交易 ID。')
      return
    }
    if (!rootPassword) {
      setValidationError('Root 口令必填。')
      return
    }
    setValidationError(null)
    const succeeded = await onAdjust(operation, normalizedAmount, normalizedReason, idempotencyKey, rootPassword, originalTransactionId.trim() || undefined)
    if (!succeeded) return
    setAmount('')
    setReason('')
    setRootPassword('')
    resetRequestIdentity()
  }

  return (
    <details className="tool-inset group mt-5 overflow-hidden" aria-labelledby="admin-user-balance-title">
      <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 transition-colors duration-150 hover:bg-surface-2/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500/55 [&::-webkit-details-marker]:hidden">
        <h3 id="admin-user-balance-title" className="text-sm font-semibold text-ink-primary">积分余额</h3>
        <span className="flex items-center gap-2">
          <span className="tool-status">{balance?.transactions.length ?? 0} 条已加载流水</span>
          <ChevronDown aria-hidden="true" className="h-4 w-4 text-ink-secondary transition-transform duration-150 group-open:rotate-180 motion-reduce:transition-none" />
        </span>
      </summary>
      <div className="border-t border-surface-3 p-4">
        <div>
          <p className="text-3xl font-semibold tabular-nums text-ink-primary">{formatPoints(balance?.balance.available ?? '0.00')}</p>
          <p className="mt-1 text-xs text-ink-muted">可用 {formatPoints(balance?.balance.available ?? '0.00')} · 使用中暂扣 {formatPoints(balance?.balance.reserved ?? '0.00')} · 待补扣 {formatPoints(balance?.balance.debt ?? '0.00')}</p>
          <p className="mt-1 text-xs text-ink-muted">累计获得 {formatPoints(balance?.balance.lifetime_credited ?? '0.00')} · 已撤销发放 {formatPoints(balance?.balance.qualification_reversed ?? '0.00')}</p>
        </div>

        <form onSubmit={submit} className="mt-4 grid gap-3 lg:grid-cols-[140px_180px_1fr_180px_auto]" noValidate>
          <label>
            <span className="mb-1.5 block text-xs font-medium text-ink-muted">操作</span>
            <select
              value={operation}
              onChange={(event) => { setOperation(event.currentTarget.value as 'credit' | 'debit' | 'reverse_credit'); resetRequestIdentity() }}
              className="tool-field"
            >
              <option value="credit">增加积分</option>
              <option value="debit">扣减积分</option>
              <option value="reverse_credit">撤销积分发放</option>
            </select>
          </label>
          <label>
            <span className="mb-1.5 block text-xs font-medium text-ink-muted">Root 口令（高风险操作二次认证）</span>
            <input type="password" value={rootPassword} onChange={(event) => { setRootPassword(event.currentTarget.value); resetRequestIdentity() }} maxLength={128} autoComplete="off" className="tool-field" />
          </label>
          {operation === 'reverse_credit' && <label className="lg:col-span-2">
            <span className="mb-1.5 block text-xs font-medium text-ink-muted">原正向交易 ID</span>
            <input value={originalTransactionId} onChange={(event) => { setOriginalTransactionId(event.currentTarget.value); resetRequestIdentity() }} className="tool-field font-mono" />
          </label>}
          <label>
            <span className="mb-1.5 block text-xs font-medium text-ink-muted">金额</span>
            <input
              value={amount}
              onChange={(event) => { setAmount(event.currentTarget.value); resetRequestIdentity() }}
              inputMode="decimal"
              placeholder="例如 12.30"
              className="tool-field"
            />
          </label>
          <label>
            <span className="mb-1.5 block text-xs font-medium text-ink-muted">内部原因（必填）</span>
            <input
              value={reason}
              onChange={(event) => { setReason(event.currentTarget.value); resetRequestIdentity() }}
              maxLength={500}
              placeholder="仅管理员审计可见"
              className="tool-field"
            />
          </label>
          <button type="submit" disabled={busy} className={operation === 'credit' ? 'tool-primary-action self-end' : 'tool-danger-action self-end'}>
            {busy ? '处理中…' : operation === 'credit' ? '增加' : operation === 'debit' ? '扣减' : '冲正'}
          </button>
        </form>
        {validationError && <p className="mt-2 text-sm text-error" role="alert">{validationError}</p>}

        <div className="mt-5 overflow-x-auto">
          <table className="min-w-full text-left text-xs text-ink-secondary">
            <thead className="border-b border-surface-3 text-ink-muted">
              <tr>
                <th className="px-2 py-2 font-medium">类型</th>
                <th className="px-2 py-2 font-medium">变动</th>
                <th className="px-2 py-2 font-medium">余额</th>
                <th className="px-2 py-2 font-medium">管理员 / 原因</th>
                <th className="px-2 py-2 font-medium">引用</th>
                <th className="px-2 py-2 font-medium">时间</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-surface-3">
              {(balance?.transactions ?? []).map((transaction) => (
                <tr key={transaction.id}>
                  <td className="px-2 py-2">{transaction.service ? copy.balance.services[transaction.service] : adminBalanceKindLabel(transaction.kind)}</td>
                  <td className={`px-2 py-2 font-mono font-medium ${transaction.amount.startsWith('-') ? 'text-error' : 'text-success'}`}>{transaction.amount.startsWith('-') ? formatPoints(transaction.amount) : `+${formatPoints(transaction.amount)}`}</td>
                  <td className="px-2 py-2 font-mono">{formatPoints(transaction.balance_after)}</td>
                  <td className="max-w-72 px-2 py-2"><div>{transaction.admin_username ?? '-'}{transaction.approved_by ? ` / ${transaction.approved_by} 审批` : ''}</div><div className="truncate text-ink-muted" title={transaction.reason ?? undefined}>{transaction.reason ?? '-'}</div></td>
                  <td className="max-w-52 px-2 py-2 font-mono text-ink-muted"><div>{transaction.reference_type}</div><div className="truncate" title={transaction.reference_id}>{transaction.reference_id}</div></td>
                  <td className="whitespace-nowrap px-2 py-2">{formatDate(transaction.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!balance?.transactions.length && <p className="py-6 text-center text-sm text-ink-muted">暂无积分流水。</p>}
        </div>
        {balance?.next_cursor && (
          <button type="button" onClick={() => void onLoadMore()} disabled={loading} className="tool-secondary-action mt-3 text-sm">
            {loading ? '加载中…' : '加载更多'}
          </button>
        )}
        {METERED_BILLING_AVAILABLE && <CommercialAdminControls
          userId={userId}
          eligible={balance?.balance.commercial.eligible === true}
        />}
      </div>
    </details>
  )
}

export function CommercialAdminControls({ userId, eligible }: { userId: string; eligible: boolean }) {
  if (!eligible) return null
  return <EffectiveCommercialAdminControls key={userId} userId={userId} />
}

function EffectiveCommercialAdminControls({ userId }: { userId: string }) {
  type Limits = {
    active: number
    total: number
    active_limit: number
    total_limit: number
    suspended: boolean
    suspension_reason: string | null
    revision: number
    as_of: string
    inflight_jobs: number
    inflight_reserved: string
  }
  const [activeLimit, setActiveLimit] = useState('')
  const [totalLimit, setTotalLimit] = useState('')
  const [reason, setReason] = useState('')
  const [rootPassword, setRootPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [writeError, setError] = useState<string | null>(null)
  const requestIdentity = useRef<{ signature: string; key: string } | null>(null)
  const resetRequestIdentity = () => { requestIdentity.current = null }
  const apply = useCallback((data: { limits: Limits }) => {
    setActiveLimit(String(data.limits.active_limit)); setTotalLimit(String(data.limits.total_limit))
    setReason(''); setRootPassword(''); requestIdentity.current = null
  }, [])
  const query = useAdminDraftQuery('commercial', `/api/admin/commercial?user_id=${encodeURIComponent(userId)}`, apply)
  const limits = query.data?.limits
  const loading = query.isFetching
  const error = writeError ?? query.error?.message
  const load = () => { setError(null); return query.load() }
  const save = async (suspended = limits?.suspended ?? false) => {
    if (!limits) return
    const active = Number(activeLimit)
    const total = Number(totalLimit)
    const normalizedReason = reason.trim()
    if (!Number.isInteger(active) || !Number.isInteger(total) || active < 1 || total < active) {
      setError('商用档案上限必须为正整数，且总量不得小于活跃量。')
      return
    }
    if (normalizedReason.length < 2) {
      setError('变更原因至少需要 2 个字符，并会写入不可变审计。')
      return
    }
    if (!rootPassword) {
      setError('Root 口令必填。')
      return
    }
    if (suspended && !limits.suspended && limits.inflight_jobs > 0
      && !window.confirm(`当前仍有 ${limits.inflight_jobs} 个计算中任务、暂扣 ${formatPoints(limits.inflight_reserved)} 积分。暂停仅阻止新任务，计算中任务仍会继续并按结果结算。确认继续？`)) return
    const signature = JSON.stringify({ active, total, suspended, normalizedReason, revision: limits.revision })
    const request = requestIdentity.current?.signature === signature
      ? requestIdentity.current
      : { signature, key: crypto.randomUUID() }
    requestIdentity.current = request
    setBusy(true); setError(null)
    try {
      const data = await adminApiJson<{ limits: Limits }>('/api/admin/commercial', {
        method: 'POST', json: {
          user_id: userId,
          active_profile_limit: active,
          total_profile_limit: total,
          suspended,
          reason: normalizedReason,
          expected_revision: limits.revision,
          idempotency_key: request.key,
          root_password: rootPassword,
        },
      })
      await query.write(data)
      setActiveLimit(String(data.limits.active_limit))
      setTotalLimit(String(data.limits.total_limit))
      setReason('')
      setRootPassword('')
      resetRequestIdentity()
    } catch (caught) { setError((caught as Error).message) }
    finally { setBusy(false) }
  }
  return <div className="mt-5 border-t border-surface-3 pt-4">
    <h4 className="text-sm font-semibold text-ink-primary">商用账户控制</h4>
    {loading && <p className="mt-2 text-sm text-ink-muted" role="status">{copy.admin.commercial_loading}</p>}
    {limits && <>
      <p className="mt-1 text-xs text-ink-muted">档案用量：活跃 {limits.active} / {limits.active_limit}，总量 {limits.total} / {limits.total_limit}；状态：{limits.suspended ? '已暂停' : '正常'}；revision {limits.revision}</p>
      <p className="mt-1 text-xs text-ink-muted">计算中任务 {limits.inflight_jobs} 个 · 暂扣 {formatPoints(limits.inflight_reserved)} 积分。暂停只阻止新任务，计算中任务仍会继续并结算。</p>
    </>}
    <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4"><input aria-label="商用活跃档案上限" disabled={!limits || loading || busy} value={activeLimit} onChange={(event) => { setActiveLimit(event.currentTarget.value); resetRequestIdentity() }} className="tool-field" inputMode="numeric" /><input aria-label="商用档案总量上限" disabled={!limits || loading || busy} value={totalLimit} onChange={(event) => { setTotalLimit(event.currentTarget.value); resetRequestIdentity() }} className="tool-field" inputMode="numeric" /><input aria-label="商用变更原因" disabled={!limits || loading || busy} value={reason} onChange={(event) => { setReason(event.currentTarget.value); resetRequestIdentity() }} className="tool-field" placeholder="必填，将写入审计" /><input aria-label="商用 Root 口令" type="password" disabled={!limits || loading || busy} value={rootPassword} onChange={(event) => { setRootPassword(event.currentTarget.value); resetRequestIdentity() }} className="tool-field" autoComplete="off" placeholder="高风险操作二次认证" /></div>
    <div className="mt-3 flex flex-wrap gap-2"><button type="button" disabled={!limits || loading || busy} onClick={() => void save()} className="tool-secondary-action">保存限额</button><button type="button" disabled={!limits || loading || busy} onClick={() => void save(!limits?.suspended)} className={limits?.suspended ? 'tool-primary-action' : 'tool-danger-action'}>{limits?.suspended ? '恢复商用' : '暂停商用'}</button>{!limits && !loading && <button type="button" onClick={() => void load()} className="tool-secondary-action">重新加载</button>}</div>
    {error && <p className="mt-2 text-sm text-error" role="alert">{error}</p>}
  </div>
}

function adminBalanceKindLabel(kind: AdminBalanceTransaction['kind']): string {
  if (kind === 'cdk_credit') return '积分 CDK'
  if (kind === 'admin_debit') return '管理员扣减'
  if (kind === 'schedule_debit') return copy.balance.schedule_debit
  if (kind === 'ai_debit') return copy.balance.ai_debit
  if (kind === 'admin_credit_reversal') return '撤销发放'
  if (kind === 'debt_repayment') return '补扣积分'
  return '管理员发放'
}

function PersonalUseDeclarations({ declarations }: { declarations: AdminUserDetail['personal_use_declarations'] }) {
  return (
    <details className="tool-inset group mt-5 overflow-hidden" aria-labelledby="personal-use-declarations-title">
      <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 transition-colors duration-150 hover:bg-surface-2/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500/55 [&::-webkit-details-marker]:hidden">
        <h3 id="personal-use-declarations-title" className="text-sm font-semibold text-ink-primary">个人使用声明确认</h3>
        <span className="flex items-center gap-2">
          <span className="tool-status">{declarations.length} 条记录</span>
          <ChevronDown aria-hidden="true" className="h-4 w-4 text-ink-secondary transition-transform duration-150 group-open:rotate-180 motion-reduce:transition-none" />
        </span>
      </summary>
      <div className="border-t border-surface-3 p-4">
        {declarations.length === 0 ? (
          <p className="text-sm text-ink-muted">暂无个人使用声明确认记录。</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-xs text-ink-secondary">
              <thead className="border-b border-surface-3 text-ink-muted">
                <tr>
                  <th className="px-2 py-2 font-medium">版本</th>
                  <th className="px-2 py-2 font-medium">触发操作</th>
                  <th className="px-2 py-2 font-medium">档案</th>
                  <th className="px-2 py-2 font-medium">IP</th>
                  <th className="px-2 py-2 font-medium">确认时间</th>
                  <th className="px-2 py-2 font-medium">保留至</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-3">
                {declarations.map((declaration) => (
                  <tr key={`${declaration.declaration_id}-${declaration.accepted_at}`}>
                    <td className="px-2 py-2 font-mono">{declaration.declaration_version}</td>
                    <td className="px-2 py-2">{personalUseActionLabel(declaration.action)}</td>
                    <td className="max-w-40 truncate px-2 py-2 font-mono" title={declaration.profile_id ?? undefined}>{declaration.profile_id ?? '-'}</td>
                    <td className="px-2 py-2 font-mono">{declaration.client_ip}</td>
                    <td className="px-2 py-2 whitespace-nowrap">{formatDate(declaration.accepted_at)}</td>
                    <td className="px-2 py-2 whitespace-nowrap">{formatDate(declaration.retain_until)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </details>
  )
}

const PERSONAL_USE_ACTION_LABELS: Record<string, string> = {
  free_preview_claim: '领取免费权益',
  metered_personal_create: '创建/转换个人按次档案',
  generated_result_export: '导出生成结果',
  optimization_generate: '生成排班结果',
}

function personalUseActionLabel(action: string): string {
  return PERSONAL_USE_ACTION_LABELS[action] ?? '历史操作'
}

function ProfileDetailCard({
  profile,
  canManage,
  busyAction,
  operatorData,
  operatorsExpanded,
  onUpdateProfile,
  onSetProfileStatus,
  onSetProfilePermission,
  onUpgradePreviewProfile,
  onClearSklandBinding,
  onClearWorkspace,
  onViewOperators,
  onDownloadOperators,
}: {
  profile: AdminProfileSummary;
  canManage: boolean;
  busyAction: string | null;
  operatorData: AdminProfileOperatorData | null;
  operatorsExpanded: boolean;
  onUpdateProfile: (profile: AdminProfileSummary) => Promise<void>;
  onSetProfileStatus: (profile: AdminProfileSummary) => Promise<void>;
  onSetProfilePermission: (profile: AdminProfileSummary) => Promise<void>;
  onUpgradePreviewProfile: (profile: AdminProfileSummary) => Promise<void>;
  onClearSklandBinding: (profile: AdminProfileSummary) => Promise<void>;
  onClearWorkspace: (profile: AdminProfileSummary) => Promise<void>;
  onViewOperators: (profile: AdminProfileSummary) => Promise<void>;
  onDownloadOperators: (profile: AdminProfileSummary) => Promise<void>;
}) {
  const sklandSummary = profile.skland_binding
    ? `${profile.skland_binding.nickname || '-'} / ${profile.skland_binding.uid} / ${profile.skland_binding.channel_name || '-'}`
    : profile.skland_pending_binding
      ? `待确认：${profile.skland_pending_binding.nickname || '-'} / ${profile.skland_pending_binding.uid}`
      : '-'
  const riskCount = profile.skland_risk?.uid_mismatch_count ?? 0
  const riskReason = formatSklandRiskReason(profile.skland_risk)
  return (
    <article className="tool-inset p-4">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-base font-semibold text-ink-primary">{profile.display_name || '账号档案'}</h3>
            <UserStatusPill status={profile.status} />
            <span className="tool-status tool-status--current">{getAdminProfileAccessLabel(profile)}</span>
          </div>
          <p className="mt-2 break-all text-xs text-ink-muted">档案 ID：{profile.id}</p>
          {profile.note && <p className="mt-2 text-sm text-ink-secondary">{profile.note}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          {canManage && <><SmallButton onClick={() => void onUpdateProfile(profile)} loading={busyAction === `profile:update_profile:${profile.id}`}>改名称</SmallButton>
          <SmallButton onClick={() => void onSetProfileStatus(profile)} loading={busyAction === `profile:set_profile_status:${profile.id}`}>改状态</SmallButton>
          <SmallButton onClick={() => void onSetProfilePermission(profile)} loading={busyAction === `profile:set_profile_permission:${profile.id}`}>改权限</SmallButton>
          {profile.kind === 'free_preview' && <SmallButton onClick={() => void onUpgradePreviewProfile(profile)} loading={busyAction === `profile:upgrade_preview_profile:${profile.id}`} tone="success">免 CDK 升级</SmallButton>}</>}
          <SmallButton onClick={() => void onViewOperators(profile)} loading={busyAction === `profile-operators:${profile.id}`}>{operatorsExpanded ? '收起干员' : '查看干员'}</SmallButton>
          <SmallButton onClick={() => void onDownloadOperators(profile)} loading={busyAction === `profile-operators-download:${profile.id}`}>下载 JSON</SmallButton>
          {canManage && <><SmallButton onClick={() => void onClearSklandBinding(profile)} loading={busyAction === `profile:clear_profile_skland_binding:${profile.id}`} tone="danger"><SklandIcon />清绑定</SmallButton>
          <SmallButton onClick={() => void onClearWorkspace(profile)} loading={busyAction === `profile:clear_profile_workspace:${profile.id}`} tone="danger">清工作区</SmallButton></>}
        </div>
      </div>

      <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2 xl:grid-cols-3">
        <DetailItem label="档案类型" value={profile.kind} />
        <DetailItem label="CDK 订单标识" value={profile.cdk_order_hash || profile.cdk?.license_order_hash || '-'} />
        <DetailItem label={<><SklandIcon className="mr-2" />森空岛绑定</>} value={sklandSummary} />
        <DetailItem label="绑定时间" value={formatDate(profile.skland_binding?.bound_at ?? null)} />
        <DetailItem label="最近导入" value={formatDate(profile.skland_binding?.last_imported_at ?? null)} />
        <DetailItem label="风险计数" value={String(riskCount)} />
        <DetailItem label="风险计数原因" value={riskReason} />
        <DetailItem label="工作区存在" value={profile.workspace.exists ? '是' : '否'} />
        <DetailItem label="工作区干员" value={String(profile.workspace.operator_count)} />
        <DetailItem label="拥有干员" value={String(profile.operator_count)} />
        <DetailItem label="配置摘要" value={copy.domain.presetLabel(profile.workspace.config_desc || '-')} />
        <DetailItem label="最近结果" value={profile.workspace.has_last_result ? (profile.workspace.last_result_title || '有结果') : '无结果'} />
        {profile.workspace.has_last_result && <DetailItem label="结果来源" value={profile.workspace.last_result_source === 'manual' ? '手动排班' : '优化器排班'} />}
        <DetailItem label="结果更新时间" value={formatDate(profile.workspace.updated_at)} />
      </dl>

      {profile.cdk && (
        <div className="tool-inset mt-4 p-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono font-medium text-ink-primary">{profile.cdk.cdk_id}</span>
            <StatusPill status={profile.cdk.status} />
            <span className="text-ink-secondary">{permissionLabels[profile.cdk.permission]}</span>
          </div>
          <div className="mt-2 grid gap-2 text-xs text-ink-muted sm:grid-cols-3">
            <span>备注：{profile.cdk.order_note || '-'}</span>
            <span>风险：{profile.cdk.risk_event_count}</span>
          </div>
        </div>
      )}
      {operatorsExpanded && operatorData && <ProfileOperatorsPanel data={operatorData} />}
    </article>
  )
}

function formatSklandRiskReason(risk: AdminProfileSummary['skland_risk']): string {
  if (!risk || risk.uid_mismatch_count <= 0) return '-'
  const latest = [
    risk.last_mismatch_nickname ? `最近账号：${risk.last_mismatch_nickname}` : null,
    risk.last_mismatch_uid ? `UID：${risk.last_mismatch_uid}` : null,
    risk.last_mismatch_at ? `时间：${formatDate(risk.last_mismatch_at)}` : null,
  ].filter((value): value is string => Boolean(value))
  return [`森空岛 UID 与当前绑定不一致（累计 ${risk.uid_mismatch_count} 次）`, ...latest].join(' · ')
}

function ProfileOperatorsPanel({ data }: { data: AdminProfileOperatorData }) {
  const operators = data.operators
  const sklandSummary = data.profile.skland_binding
    ? `${data.profile.skland_binding.nickname || '-'} / ${data.profile.skland_binding.uid} / ${data.profile.skland_binding.channel_name || '-'}`
    : '-'
  return (
    <div className="mt-4 border-t border-surface-3 pt-4">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <h4 className="flex items-center gap-2 text-sm font-semibold text-ink-primary"><SklandIcon />森空岛干员数据</h4>
          <p className="mt-1 text-xs text-ink-muted">生成时间：{formatDate(data.generated_at)}</p>
        </div>
        <div className="grid gap-2 text-xs text-ink-secondary sm:grid-cols-3 lg:min-w-[420px]">
          <span className="tool-status">总记录 {data.total_operator_records}</span>
          <span className="tool-status tool-status--success">拥有 {data.owned_operator_count}</span>
          <span className="tool-status">更新 {formatDate(data.profile.workspace_updated_at)}</span>
        </div>
      </div>
      <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2 xl:grid-cols-3">
        <DetailItem label="档案" value={data.profile.display_name || data.profile.id} />
        <DetailItem label="档案状态" value={appUserStatusLabels[data.profile.status]} />
        <DetailItem label={<><SklandIcon className="mr-2" />森空岛绑定</>} value={sklandSummary} />
      </dl>
      <div className="tool-inset mt-3 overflow-x-auto">
        <table className="min-w-full text-left text-sm">
          <thead className="bg-surface-2 text-xs uppercase tracking-wide text-ink-muted">
            <tr>
              <th className="px-3 py-2">干员</th>
              <th className="px-3 py-2">ID</th>
              <th className="px-3 py-2">拥有</th>
              <th className="px-3 py-2">精英化</th>
              <th className="px-3 py-2">等级</th>
              <th className="px-3 py-2">稀有度</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-surface-3">
            {operators.length === 0 ? (
              <tr><td colSpan={6} className="px-3 py-8 text-center text-ink-muted">该档案暂无干员数据。</td></tr>
            ) : operators.map((operator, index) => (
              <tr key={`${operator.id}-${index}`} className="hover:bg-surface-2/50">
                <td className="px-3 py-2 font-medium text-ink-primary">{operator.name || '-'}</td>
                <td className="px-3 py-2 font-mono text-xs text-ink-muted">{operator.id || '-'}</td>
                <td className="px-3 py-2 text-ink-secondary">{operator.own === false ? '否' : '是'}</td>
                <td className="px-3 py-2 text-ink-secondary">{formatOperatorValue(operator.elite)}</td>
                <td className="px-3 py-2 text-ink-secondary">{formatOperatorValue(operator.level)}</td>
                <td className="px-3 py-2 text-ink-secondary">{formatOperatorValue(operator.rarity)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
