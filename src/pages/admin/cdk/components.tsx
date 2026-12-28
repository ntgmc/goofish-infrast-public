import { useState } from 'react'
import { Link } from 'react-router'
import { adminPath } from '../../../lib/app-routes'
import { type GeneratedPermission, type StatusFilter, type CdkTypeFilter, type PermissionFilter, type BinaryFilter, type CdkTableFilters, type AdminCdkRecord, type AdminCdkDetail, type RiskControlSettings, type RiskControlSettingsPatch, type PaginationMeta, permissionLabels, statusLabels, cdkProductPermissions } from '../contracts'
import { AdminDetailDialog } from '../shared/AdminDetailDialog'
import { DetailItem, StatusPill, SmallButton, formatDate, getNextProductPermission, formatNullableNumber, formatRiskDetail } from '../shared/helpers'
import { AnimatedValue, RevealItem } from '../../../components/MotionPrimitives'
import { PaginationControls } from '../shared/PaginationControls'
import { requestAdminOperationReason } from '../../../lib/admin-operation-reason'
import { revocationEffect, type BulkCdkAction } from './bulk-actions'
import { copy } from '../../../copy'
import { formatPoints } from '../../../lib/balance-contracts'

export function CdkTable({ records, selected, filters, search, pagination, loading, failed, busyAction, onSearchChange, onPageChange, onPageSizeChange, onFilterChange, onSelect, onBulk, onPatch, onOpenDetail, onDelete }: {
  records: AdminCdkRecord[];
  selected: string[];
  filters: CdkTableFilters;
  search: string;
  pagination: PaginationMeta;
  loading: boolean;
  failed?: boolean;
  busyAction: string | null;
  onFilterChange: (patch: Partial<CdkTableFilters>) => void;
  onSearchChange: (value: string) => void;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  onSelect: (hashes: string[]) => void;
  onBulk: (action: BulkCdkAction, permission?: GeneratedPermission, note?: string) => Promise<void>;
  onPatch: (record: AdminCdkRecord, action: string, nextPermission?: GeneratedPermission, extraBody?: Record<string, unknown>) => Promise<void>;
  onOpenDetail: (record: AdminCdkRecord) => Promise<void>;
  onDelete: (record: AdminCdkRecord) => Promise<void>;
}) {
  const [bulkPermission, setBulkPermission] = useState<GeneratedPermission>('ultimate')
  const [bulkNote, setBulkNote] = useState('')
  const busy = loading || Boolean(busyAction)
  const selectedRecords = records.filter((record) => selected.includes(record.code_hash))
  const allSelected = records.length > 0 && records.every((record) => selected.includes(record.code_hash))
  const advancedCount = Number(filters.risk !== 'all') + Number(filters.generated !== 'all')
  return (
    <section className="tool-panel">
      <div className="tool-panel-header flex flex-col gap-3 p-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap gap-2" role="group" aria-label="CDK 状态筛选">
          {(['all', 'unused', 'used', 'frozen', 'revoked'] as StatusFilter[]).map((item) => (
            <button
              key={item}
              type="button"
              disabled={Boolean(busyAction)}
              aria-pressed={filters.status === item}
              onClick={() => onFilterChange({ status: item })}
              className={`tool-secondary-action min-h-10 px-3 text-sm ${filters.status === item ? 'tool-option-selected' : ''}`}
            >
              {item === 'all' ? '全部' : statusLabels[item]}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm text-ink-secondary">{loading ? '正在更新 CDK 列表…' : failed ? '列表更新失败' : `共 ${pagination.total.toLocaleString('zh-CN')} 个 CDK`}</span>
          <button type="button" className="tool-secondary-action text-sm" disabled={Boolean(busyAction)} onClick={() => {
            onSearchChange('')
            onFilterChange({ status: 'all', cdk_type: 'all', permission: 'all', risk: 'all', generated: 'all' })
          }}>重置筛选</button>
        </div>
      </div>
      <div hidden={!selectedRecords.length} className="admin-batch-actions flex flex-wrap items-end gap-2 border-b border-surface-3 p-4">
        <span className="w-full text-sm text-ink-secondary">当前页已选 {selectedRecords.length} 个 CDK</span>
        <label><span className="mb-1.5 block text-xs font-medium text-ink-muted">批量升级到</span>
          <select className="tool-field" value={bulkPermission} disabled={busy} onChange={(event) => setBulkPermission(event.currentTarget.value as GeneratedPermission)}>
            {cdkProductPermissions.map((permission) => <option key={permission} value={permission}>{permissionLabels[permission]}</option>)}
          </select>
        </label>
        <button type="button" className="tool-secondary-action text-sm" disabled={busy || !selectedRecords.length} onClick={() => void onBulk('upgrade', bulkPermission)}>批量升级</button>
        <button type="button" className="tool-secondary-action text-sm" disabled={busy || !selectedRecords.some((record) => record.status === 'frozen' && record.cdk_type === 'profile')} onClick={() => void onBulk('unfreeze')}>批量解冻</button>
        <button type="button" className="tool-danger-action text-sm" disabled={busy || !selectedRecords.some((record) => record.status === 'used' || record.status === 'frozen')} onClick={() => void onBulk('revoke')}>批量撤销</button>
        <button type="button" className="tool-danger-action text-sm" disabled={busy || !selectedRecords.some((record) => record.status === 'unused')} onClick={() => void onBulk('delete')}>批量删除未使用</button>
        <label><span className="mb-1.5 block text-xs font-medium text-ink-muted">批量订单备注</span>
          <input className="tool-field" value={bulkNote} maxLength={500} disabled={busy} placeholder="留空可清除备注" onChange={(event) => setBulkNote(event.currentTarget.value)} />
        </label>
        <button type="button" className="tool-secondary-action text-sm" disabled={busy || !selectedRecords.length} onClick={() => void onBulk('update_note', undefined, bulkNote)}>批量改备注</button>
        <button type="button" className="tool-secondary-action text-sm" disabled={busy || !selected.length} onClick={() => onSelect([])}>取消选择</button>
      </div>
      <fieldset disabled={Boolean(busyAction)} className="admin-record-filters border-b border-surface-3 p-4">
        <div className="admin-record-search">
          <label htmlFor="admin-cdk-search" className="mb-1.5 block text-xs font-medium text-ink-muted">搜索</label>
          <div className="flex gap-2">
            <input id="admin-cdk-search" type="search" value={search} onChange={(event) => onSearchChange(event.currentTarget.value)} placeholder="搜索 CDK 标识、订单标识或备注" className="tool-field" />
            {search && <button type="button" onClick={() => onSearchChange('')} className="tool-secondary-action shrink-0 px-3 text-sm">清空</button>}
          </div>
        </div>
        <label className="block">
          <span className="mb-1.5 block text-xs font-medium text-ink-muted">CDK 类型</span>
          <select value={filters.cdk_type} onChange={(event) => onFilterChange({ cdk_type: event.currentTarget.value as CdkTypeFilter })} className="tool-field">
            <option value="all">全部类型</option>
            <option value="profile">档案兑换</option>
            <option value="balance">{copy.balance.cdk_type}</option>
            <option value="item">道具</option>
          </select>
        </label>
        <label className="block">
          <span className="mb-1.5 block text-xs font-medium text-ink-muted">权限</span>
          <select value={filters.permission} onChange={(event) => onFilterChange({ permission: event.currentTarget.value as PermissionFilter })} className="tool-field">
            <option value="all">全部权限</option>
            {cdkProductPermissions.map((item) => <option key={item} value={item}>{permissionLabels[item]}</option>)}
          </select>
        </label>
        <details className="admin-advanced-filters"><summary>高级筛选{advancedCount > 0 && <span className="admin-filter-count">{advancedCount} 项已启用</span>}</summary><div className="mt-3 grid gap-3 sm:grid-cols-2">
          <BinaryFilterSelect label="风险事件" value={filters.risk} onChange={(value) => onFilterChange({ risk: value })} />
          <BinaryFilterSelect label="生成过排班" value={filters.generated} onChange={(value) => onFilterChange({ generated: value })} />
        </div></details>
      </fieldset>
        <div className="admin-records-region" aria-busy={loading}>
          {loading && records.length > 0 && <div className="border-b border-surface-3 px-4 py-2 text-sm text-ink-muted" role="status">正在更新 CDK 列表…</div>}
          <table className="admin-records-table admin-cdk-table w-full text-left text-sm" aria-label="CDK 记录" role="table">
            <thead className="bg-surface-2 text-xs text-ink-muted" role="rowgroup">
              <tr role="row">
                <th scope="col" className="w-12 px-4 py-3"><label className="admin-record-check"><input className="h-4 w-4 accent-brand-500" type="checkbox" disabled={busy || !records.length} ref={input => { if (input) input.indeterminate = !allSelected && selectedRecords.length > 0 }} aria-label="选择当前页全部 CDK" checked={allSelected} onChange={(event) => onSelect(event.currentTarget.checked ? records.map((record) => record.code_hash) : [])} /><span>全选本页</span></label></th>
                <th className="w-36 px-4 py-3">CDK</th>
                <th className="w-32 px-4 py-3">状态</th>
                <th className="w-56 px-4 py-3">使用与风险</th>
                <th className="w-44 px-4 py-3">时间</th>
                <th className="w-48 px-4 py-3">备注</th>
                <th className="w-44 px-4 py-3">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-surface-3" role="rowgroup">
            {records.length === 0 ? (
              <tr><td colSpan={7} className="px-4 py-10 text-center text-ink-muted">{loading ? '正在查找 CDK…' : failed ? 'CDK 列表加载失败，请刷新重试。' : search ? '没有匹配的 CDK，请调整搜索条件。' : '当前筛选没有记录。'}</td></tr>
            ) : records.map((record) => {
              const nextPermission = record.cdk_type === 'profile' ? getNextProductPermission(record.permission) : null
              return (
                <tr key={record.code_hash} role="row" aria-selected={selected.includes(record.code_hash)} className="hover:bg-surface-2/50">
                    <td role="cell" className="admin-record-select px-4 py-4 align-top"><label className="admin-record-check"><input className="h-4 w-4 accent-brand-500" type="checkbox" disabled={busy} aria-label={`选择 CDK ${record.cdk_id}`} checked={selected.includes(record.code_hash)} onChange={(event) => onSelect(event.currentTarget.checked ? [...selected, record.code_hash] : selected.filter((hash) => hash !== record.code_hash))} /></label></td>
                    <td role="cell" className="admin-record-identity px-4 py-4 align-top font-mono text-ink-primary">{record.cdk_id}</td>
                    <td role="cell" className="px-4 py-4 align-top"><StatusPill status={record.status} /><div className="mt-1 text-xs text-ink-muted">{record.cdk_type === 'balance' ? copy.balance.cdk_value(formatPoints(record.amount!)) : record.cdk_type === 'item' ? itemCdkLabel(record) : profileCdkLabel(record)}</div></td>
                    <td role="cell" data-label="数据" className="px-4 py-4 align-top text-ink-secondary">
                      <div>{record.operator_count ?? '-'} 干员 / 生成 {record.schedule_generate_count ?? '—'}</div>
                      <div className="mt-1 text-xs text-ink-muted">风险 {record.risk_event_count ?? '—'}</div>
                    </td>
                    <td role="cell" className="admin-record-wide px-4 py-4 align-top text-xs text-ink-secondary"><div>创建 {formatDate(record.created_at)}</div><div className="mt-1">使用 {formatDate(record.used_at)}</div></td>
                    <td role="cell" data-label="备注" className="admin-record-wide px-4 py-4 align-top text-ink-secondary"><div>{record.order_note || '-'}</div></td>
                    <td role="cell" className="admin-record-actions px-4 py-4 align-top">
                      <div className="flex min-w-0 flex-wrap gap-2">
                      <SmallButton onClick={() => void onOpenDetail(record)} loading={busy}>详情</SmallButton>
                      {nextPermission && record.status !== 'frozen' && record.status !== 'revoked' && <SmallButton onClick={() => onPatch(record, 'upgrade', nextPermission)} loading={busy}>升级</SmallButton>}
                      {record.status === 'frozen' && <SmallButton onClick={() => onPatch(record, 'unfreeze')} loading={busy} tone="success">解冻</SmallButton>}
                      {(record.status === 'used' || record.status === 'frozen') && <SmallButton onClick={() => onPatch(record, 'revoke')} loading={busy} tone="danger">撤销</SmallButton>}
                      {record.status === 'unused' && <SmallButton onClick={() => onDelete(record)} loading={busy} tone="danger">删除</SmallButton>}
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {(!failed || records.length > 0) && <PaginationControls pagination={pagination} loading={busy} onPageChange={onPageChange} onPageSizeChange={onPageSizeChange} />}
    </section>
  )
}

function BinaryFilterSelect({ label, value, onChange }: { label: string; value: BinaryFilter; onChange: (value: BinaryFilter) => void }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-xs font-medium text-ink-muted">{label}</span>
      <select value={value} onChange={(event) => onChange(event.currentTarget.value as BinaryFilter)} className="tool-field">
        <option value="all">全部</option>
        <option value="yes">是</option>
        <option value="no">否</option>
      </select>
    </label>
  )
}

interface CdkDetailPanelProps {
  canViewUser?: boolean;
  canManage?: boolean;
  detail: AdminCdkDetail;
  busyAction: string | null;
  onClose: () => void;
  onPatch: (record: AdminCdkRecord, action: string, nextPermission?: GeneratedPermission, extraBody?: Record<string, unknown>) => Promise<void>;
  onUpdateNote: (record: AdminCdkDetail) => Promise<void>;
  onSetPermission: (record: AdminCdkDetail) => Promise<void>;
}

export function CdkDetailDialog(props: CdkDetailPanelProps) {
  return (
    <AdminDetailDialog labelledBy="admin-cdk-detail-title" onClose={props.onClose}
      preventOutsideDismiss={props.canManage !== false && (props.detail.status === 'used' || props.detail.status === 'frozen') && Boolean(props.detail.operator_baseline_options?.length)}>
      <CdkDetailPanel {...props} />
    </AdminDetailDialog>
  )
}

function CdkDetailPanel({
  canManage = true,
  canViewUser,
  detail,
  busyAction,
  onClose,
  onPatch,
  onUpdateNote,
  onSetPermission,
}: CdkDetailPanelProps) {
  const nextPermission = detail.cdk_type === 'profile' ? getNextProductPermission(detail.permission) : null
  const baselineOptions = detail.operator_baseline_options ?? []
  const [baselineSource, setBaselineSource] = useState<'latest' | 'workspace' | 'next_import'>(
    baselineOptions.find((option) => option.available)?.source ?? 'next_import',
  )
  const selectedBaseline = baselineOptions.find((option) => option.source === baselineSource)
  const setOperatorBaseline = async () => {
    if (!selectedBaseline?.available) return
    const reason = await requestAdminOperationReason({
      title: '确认更新干员基线',
      description: `CDK ${detail.cdk_id} 将使用“${formatOperatorBaselineOption(selectedBaseline)}”作为新基线。选择具体快照会同时更新初始和最近基线；清空基线则等待下次有效导入自动重建。`,
      confirmLabel: '应用新基线',
    })
    if (!reason) return
    await onPatch(detail, 'set_operator_baseline', undefined, {
      baseline_source: baselineSource,
      reason,
    })
  }
  return (
    <section className="tool-panel overflow-hidden">
      <div className="tool-panel-header flex flex-col gap-3 p-4 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="admin-cdk-detail-title" className="font-mono text-base font-semibold text-ink-primary">{detail.cdk_id}</h2>
            <StatusPill status={detail.status} />
            <span className="tool-status tool-status--current">{detail.cdk_type === 'balance' ? copy.balance.cdk_value(formatPoints(detail.amount!)) : detail.cdk_type === 'item' ? itemCdkLabel(detail) : profileCdkLabel(detail)}</span>
          </div>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-ink-secondary">订单备注：{detail.order_note || '-'}</p>
          {(detail.status === 'used' || detail.status === 'frozen') && <p className="mt-2 text-sm leading-6 text-ink-secondary">撤码不会自动退款。{revocationEffect(detail)}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          {canManage && <><SmallButton onClick={() => void onUpdateNote(detail)} loading={busyAction === `update_note:${detail.code_hash}`}>改备注</SmallButton>
          {detail.cdk_type === 'profile' && detail.status !== 'revoked' && <SmallButton onClick={() => void onSetPermission(detail)} loading={busyAction === `set_permission:${detail.code_hash}`}>改授权</SmallButton>}
          {nextPermission && detail.status !== 'frozen' && detail.status !== 'revoked' && <SmallButton onClick={() => void onPatch(detail, 'upgrade', nextPermission)} loading={busyAction === `upgrade:${detail.code_hash}`}>升级</SmallButton>}
          {detail.status === 'frozen' && <SmallButton onClick={() => void onPatch(detail, 'unfreeze')} loading={busyAction === `unfreeze:${detail.code_hash}`} tone="success">解冻</SmallButton>}
          {(detail.status === 'used' || detail.status === 'frozen') && <SmallButton onClick={() => void onPatch(detail, 'revoke')} loading={busyAction === `revoke:${detail.code_hash}`} tone="danger">撤销</SmallButton>}
          </>}<SmallButton onClick={onClose} autoFocus>关闭</SmallButton>
        </div>
      </div>

      <div className="grid gap-5 p-4 xl:grid-cols-[1fr_1fr]">
        <section className="tool-inset p-4">
          <h3 className="text-sm font-semibold text-ink-primary">授权摘要</h3>
          <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
            <DetailItem label="订单标识" value={detail.license_order_hash || '-'} />
            <DetailItem label="工作区干员" value={formatNullableNumber(detail.operator_count)} />
            <DetailItem label="当前基线干员" value={formatNullableNumber(detail.baseline_operator_count)} />
            <DetailItem label="最近干员数" value={formatNullableNumber(detail.latest_operator_count)} />
            <DetailItem label="排班生成" value={formatNullableNumber(detail.schedule_generate_count)} />
            <DetailItem label="配置摘要" value={copy.domain.presetLabel(detail.config_desc || '-')} />
            <DetailItem label="创建时间" value={formatDate(detail.created_at)} />
            <DetailItem label="使用时间" value={formatDate(detail.used_at)} />
            <DetailItem label="冻结时间" value={formatDate(detail.frozen_at ?? null)} />
            <DetailItem label="撤销时间" value={formatDate(detail.revoked_at)} />
          </dl>
          {canManage && (detail.status === 'used' || detail.status === 'frozen') && baselineOptions.length > 0 && (
            <div className="tool-inset mt-4 p-3">
              <label className="block">
                <span className="mb-1.5 block text-xs font-medium text-ink-muted">新干员基线</span>
                <select
                  aria-label="新干员基线"
                  className="tool-field"
                  value={baselineSource}
                  onChange={(event) => setBaselineSource(event.currentTarget.value as typeof baselineSource)}
                >
                  {baselineOptions.map((option) => (
                    <option key={option.source} value={option.source} disabled={!option.available}>
                      {formatOperatorBaselineOption(option)}
                    </option>
                  ))}
                </select>
              </label>
              <p className="mt-2 text-xs leading-5 text-ink-muted">
                选择快照后，会同时更新初始和最近基线；选择等待下次导入，会清空旧基线。人工应用后，冻结的授权也会恢复。
              </p>
              <div className="mt-3">
                <SmallButton
                  onClick={setOperatorBaseline}
                  loading={busyAction === `set_operator_baseline:${detail.code_hash}`}
                  tone="success"
                >应用新基线</SmallButton>
              </div>
            </div>
          )}
        </section>

        <section className="tool-inset p-4">
          <h3 className="text-sm font-semibold text-ink-primary">账号关联</h3>
          {detail.linked_account && (
            <p className="tool-inset mt-4 break-all px-3 py-2 text-xs text-ink-secondary">
              关联用户：{detail.linked_account.account_id} / 档案 {detail.linked_account.profile_id}
              {canViewUser && <Link className="ml-3 text-brand-600 underline" to={`${adminPath('users')}?${new URLSearchParams({ user_id: detail.linked_account.account_id, profile_id: detail.linked_account.profile_id })}`}>查看关联档案</Link>}
            </p>
          )}
        </section>

        <section className="tool-inset p-4">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-sm font-semibold text-ink-primary">风控事件</h3>
            <span className="text-xs text-ink-muted">{detail.risk_events?.length ?? 0} 条</span>
          </div>
          <div className="mt-4 space-y-3">
            {(detail.risk_events ?? []).length === 0 ? (
              <p className="text-sm text-ink-muted">暂无风控事件。</p>
            ) : (detail.risk_events ?? []).slice().reverse().slice(0, 8).map((event, index) => (
              <article key={`${event.at}-${index}`} className="tool-inset px-3 py-2 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-ink-primary">{event.type}</span>
                  <span className="text-xs text-ink-muted">{formatDate(event.at)}</span>
                </div>
                <p className="mt-1 text-ink-secondary">{event.reason}</p>
                {event.detail && <p className="mt-1 break-all text-xs text-ink-muted">{formatRiskDetail(event.detail)}</p>}
              </article>
            ))}
          </div>
        </section>

      </div>
    </section>
  )
}

function formatOperatorBaselineOption(option: NonNullable<AdminCdkDetail['operator_baseline_options']>[number]): string {
  const count = option.owned_count === null ? '' : `（拥有 ${option.owned_count}）`
  const updatedAt = option.updated_at ? ` · ${formatDate(option.updated_at)}` : ''
  const unavailable = option.available ? '' : '（不可用）'
  if (option.source === 'latest') return `最近提交快照${count}${unavailable}`
  if (option.source === 'workspace') return `当前档案工作区${count}${updatedAt}${unavailable}`
  return '清空并等待下次有效导入'
}

export function RiskSettingsPanel({
  settings,
  saving,
  onChange,
}: {
  settings: RiskControlSettings;
  saving: boolean;
  onChange: (patch: RiskControlSettingsPatch, reason: string, rootPassword: string) => Promise<boolean>;
}) {
  const [reason, setReason] = useState('')
  const [rootPassword, setRootPassword] = useState('')
  const normalizedReason = reason.trim()
  return (
    <section className="tool-panel">
      <div className="tool-panel-header flex flex-wrap items-center justify-between gap-3 p-4">
        <div>
          <h2 className="text-base font-semibold text-ink-primary">风控开关</h2>
          <p className="mt-1 text-sm text-ink-muted">设置档案是否检测干员数据异常。异常提交会被暂时拦截并计入全站行为评分，授权会保留，冻结需另行复核。</p>
          {!settings.can_configure && <p className="mt-1 text-xs text-ink-muted">当前账号仅有查看权限；修改开关需要 risk_config 能力。</p>}
        </div>
        <span className="text-xs text-ink-muted" role="status" aria-live="polite">{saving ? '保存中...' : `版本 ${settings.revision} · 更新 ${formatDate(settings.updated_at)}`}</span>
      </div>
      <div className="grid gap-3 p-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <label>
            <span className="mb-1.5 block text-xs font-medium text-ink-muted">变更原因（写入不可变审计）</span>
            <input value={reason} onChange={(event) => setReason(event.currentTarget.value)} maxLength={500} disabled={saving || !settings.can_configure} className="tool-field" placeholder="至少 2 个字符" />
          </label>
          <label>
            <span className="mb-1.5 block text-xs font-medium text-ink-muted">Root 口令（关闭风控时必填）</span>
            <input type="password" value={rootPassword} onChange={(event) => setRootPassword(event.currentTarget.value)} maxLength={128} disabled={saving || !settings.can_configure} className="tool-field" autoComplete="off" />
          </label>
        </div>
        <RiskToggle
          label="干员数据风控"
          description="校验干员消失、练度回退和拥有数异常下降；重复且不同的异常快照会进入人工复核。"
          checked={settings.operator_data_risk_enabled}
          disabled={!settings.can_configure || saving || normalizedReason.length < 2 || (settings.operator_data_risk_enabled && !rootPassword)}
          onChange={async (checked) => {
            const saved = await onChange({ operator_data_risk_enabled: checked }, normalizedReason, rootPassword)
            if (saved) {
              setReason('')
              setRootPassword('')
            }
          }}
        />
      </div>
    </section>
  )
}

function RiskToggle({
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => Promise<void>;
}) {
  return (
    <label className={`tool-inset flex min-h-28 items-start justify-between gap-4 p-4 transition-colors duration-150 focus-within:ring-2 focus-within:ring-brand-500/30 focus-within:ring-offset-2 focus-within:ring-offset-surface-1 ${checked ? 'border-brand-500/50 bg-brand-500/10' : ''} ${disabled ? 'opacity-70' : 'cursor-pointer hover:border-brand-400/60'}`}>
      <span className="min-w-0">
        <span className="block text-sm font-semibold text-ink-primary">{label}</span>
        <span className="mt-2 block text-sm leading-6 text-ink-secondary">{description}</span>
        <span className={`tool-status mt-3 ${checked ? 'tool-status--success' : ''}`}>{checked ? '已启用' : '已关闭'}</span>
      </span>
      <span className={`relative mt-0.5 inline-flex h-6 w-11 shrink-0 rounded-full p-0.5 transition-colors duration-150 ${checked ? 'bg-brand-600' : 'bg-surface-4'}`}>
        <input
          type="checkbox"
          className="sr-only"
          checked={checked}
          disabled={disabled}
          onChange={(event) => void onChange(event.currentTarget.checked)}
        />
        <span className={`h-5 w-5 rounded-full bg-white shadow-sm transition-transform duration-150 ${checked ? 'translate-x-5' : 'translate-x-0'}`} />
      </span>
    </label>
  )
}

export function RiskTable({ records, pagination, loading, busyAction, canManage = false, onPageChange, onPageSizeChange, onPatch, onOpenDetail }: { records: AdminCdkRecord[]; pagination: PaginationMeta; loading: boolean; busyAction: string | null; canManage?: boolean; onPageChange: (page: number) => void; onPageSizeChange: (pageSize: number) => void; onPatch: (record: AdminCdkRecord, action: string) => Promise<void>; onOpenDetail: (record: AdminCdkRecord) => Promise<void> }) {
  return (
    <section className="tool-panel">
      <div className="tool-panel-header p-4">
        <h2 className="text-base font-semibold text-ink-primary">风险记录</h2>
      </div>
      <div className="divide-y divide-surface-3" aria-busy={loading}>
        {loading && <div className="p-3 text-sm text-ink-muted" role="status">正在加载…</div>}
        {records.length === 0 ? <div className="p-8 text-center text-sm text-ink-muted">暂无风险记录。</div> : records.map((record) => (
          <div key={record.code_hash} className="grid gap-3 p-4 lg:grid-cols-[180px_1fr_auto] lg:items-center">
            <div><div className="font-mono text-sm text-ink-primary">{record.cdk_id}</div><StatusPill status={record.status} /></div>
            <div className="text-sm text-ink-secondary">
              <div>{record.freeze_reason || record.latest_risk_event?.reason || '记录了风控事件'}</div>
              <div className="mt-1 text-xs text-ink-muted">风险 {record.risk_event_count ?? '—'} / 冻结 {formatDate(record.frozen_at ?? null)}</div>
            </div>
            <div className="flex flex-wrap gap-2">
              <SmallButton onClick={() => void onOpenDetail(record)} loading={busyAction === `cdk-detail:${record.code_hash}`}>详情</SmallButton>
              {canManage && record.status === 'frozen' && <SmallButton onClick={() => onPatch(record, 'unfreeze')} loading={busyAction === `unfreeze:${record.code_hash}`} tone="success">解冻</SmallButton>}
            </div>
          </div>
        ))}
      </div>
      <PaginationControls pagination={pagination} loading={loading} onPageChange={onPageChange} onPageSizeChange={onPageSizeChange} />
    </section>
  )
}

export function Metric({ label, value, tone = 'default' }: { label: string; value: number | string; tone?: 'default' | 'warning' }) {
return <RevealItem className={`tool-inset p-4 ${tone === 'warning' ? 'border-warning/30 bg-warning/10' : ''}`}>
<div className="text-2xl font-semibold tabular-nums text-ink-primary"><AnimatedValue value={String(value)} /></div>
<div className="mt-1 text-sm text-ink-muted">{label}</div>
</RevealItem>
}

function itemCdkLabel(record: AdminCdkRecord): string {
  const name = record.item_name ?? '未命名道具记录'
  if (!record.item_expires_at) return name
  if (record.status === 'unused' && Date.now() >= Date.parse(record.item_expires_at)) return `${name} · 兑换期限已过`
  return `${name} · ${formatDate(record.item_expires_at)} 到期`
}

function profileCdkLabel(record: AdminCdkRecord): string {
  const permission = permissionLabels[record.permission!] ?? record.permission ?? '档案'
  if (record.profile_duration === null) return `${permission} · 有效期待核实`
  if (record.profile_duration === 'month') return `${permission} · 月卡`
  if (record.profile_duration === 'half_year') return `${permission} · 90 天版本维护卡`
  if (record.profile_duration === 'year') return `${permission} · 年卡`
  if (record.profile_expires_at) return `${permission} · ${formatDate(record.profile_expires_at)} 到期`
  return `${permission} · 终身卡`
}
