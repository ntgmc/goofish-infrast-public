import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useAdminDraftQuery } from '../../../lib/admin-draft-query'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../../../components/ui/dialog'
import { adminApiJson } from '../../../lib/admin-api-client'
import { filterSearch } from '../../../lib/search'
import { itemIconPath } from '../../../lib/inventory-contracts'
import type {
  AdminInvitationSettingsResponse,
  AdminInvitationStats,
  InvitationRewardCatalogItem,
  InvitationGiftPackSummary,
  InvitationRewardRecipient,
  InvitationRewardRule,
  InvitationSettings,
} from '../../../lib/types'
import { AdminToast } from '../shared/AdminToast'
import { SectionLoader } from '../../../components/SessionLoader'
import InvitationSettlements from './InvitationSettlements'
import { AdminTabs } from '../shared/AdminTabs'

const DEFAULT_SETTINGS: InvitationSettings = {
  version: 2,
  revision: 0,
  enabled: true,
  activation_rule: 'first_active_profile',
  daily_inviter_reward_limit: 10,
  rewards: [{
    recipient: 'inviter',
    item_code: 'priority_compute_coupon',
    quantity: 1,
    expiry: { mode: 'never' },
    gift_pack_version_id: null,
  }],
  updated_at: null,
}

export default function InvitationSettingsSection({ active = true }: { active?: boolean }) {
  const [showFailures, setShowFailures] = useState(false)
  const [view, setView] = useState<'rules' | 'stats'>('rules')
  const [settings, setSettings] = useState<InvitationSettings>(DEFAULT_SETTINGS)
  const [savedSettings, setSavedSettings] = useState<InvitationSettings>(DEFAULT_SETTINGS)
  const [catalog, setCatalog] = useState<InvitationRewardCatalogItem[]>([])
  const [configuredGiftPackVersions, setConfiguredGiftPackVersions] = useState<InvitationGiftPackSummary[]>([])
  const [stats, setStats] = useState<AdminInvitationStats | null>(null)
  const [addingFor, setAddingFor] = useState<InvitationRewardRecipient | null>(null)
  const [saving, setSaving] = useState(false)
  const [writeError, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const itemPickerTriggerRef = useRef<HTMLButtonElement | null>(null)

  const apply = useCallback((data: AdminInvitationSettingsResponse) => {
    const next = data.settings ?? DEFAULT_SETTINGS
    setSettings(next); setSavedSettings(next); setCatalog(data.catalog ?? [])
    setConfiguredGiftPackVersions(data.configured_gift_pack_versions ?? []); setStats(data.stats)
  }, [])
  const query = useAdminDraftQuery('invitation-settings', '/api/admin/invitation-settings', apply)
  const loading = query.isFetching
  const error = writeError ?? query.error?.message
  const load = () => { setError(null); return query.load() }
  useEffect(() => { if (!active) setAddingFor(null) }, [active])

  const dirty = useMemo(() => JSON.stringify(settings) !== JSON.stringify(savedSettings), [savedSettings, settings])
  const catalogByCode = useMemo(() => new Map(catalog.map((item) => [item.item_code, item])), [catalog])
  const giftPackVersionById = useMemo(() => new Map(configuredGiftPackVersions.map((version) => [version.id, version])), [configuredGiftPackVersions])

  const updateReward = (recipient: InvitationRewardRecipient, itemCode: string, update: Partial<InvitationRewardRule>) => {
    setSettings((current) => ({
      ...current,
      rewards: current.rewards.map((reward) => reward.recipient === recipient && reward.item_code === itemCode
        ? { ...reward, ...update }
        : reward),
    }))
  }

  const removeReward = (recipient: InvitationRewardRecipient, itemCode: string) => {
    setSettings((current) => ({
      ...current,
      rewards: current.rewards.filter((reward) => reward.recipient !== recipient || reward.item_code !== itemCode),
    }))
  }

  const addReward = (recipient: InvitationRewardRecipient, item: InvitationRewardCatalogItem) => {
    setSettings((current) => ({
      ...current,
      rewards: [...current.rewards, {
        recipient,
        item_code: item.item_code,
        quantity: 1,
        expiry: item.item_code === 'limited_profile_voucher' ? { mode: 'relative_days', days: 30 } : { mode: 'never' },
        gift_pack_version_id: item.latest_gift_pack_version?.id ?? null,
      }],
    }))
    setAddingFor(null)
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      const data = await adminApiJson<{ settings?: InvitationSettings }>('/api/admin/invitation-settings', {
        method: 'PUT',
        json: {
          enabled: settings.enabled,
          daily_inviter_reward_limit: settings.daily_inviter_reward_limit,
          rewards: settings.rewards,
          expected_revision: settings.revision,
        },
        fallbackMessage: '保存邀请设置失败',
      })
      const next = data.settings ?? settings
      setSettings(next)
      setSavedSettings(next)
      await query.write({ ...query.data!, settings: next })
      setNotice('邀请设置已保存；新配置将用于之后完成激活的邀请。')
    } catch (caught) {
      setError((caught as Error).message)
    } finally {
      setSaving(false)
    }
  }

  if (loading) return <SectionLoader label="正在载入邀请设置…" />

  const invalidRewards = settings.rewards.filter((reward) => catalogByCode.get(reward.item_code)?.selectable !== true)
  const cannotSave = saving || !dirty || invalidRewards.length > 0 || (settings.enabled && settings.rewards.length === 0)

  return (
    <><form onSubmit={submit} className="admin-settings space-y-5" noValidate>
      <AdminTabs label="邀请管理任务" items={[{ id: 'rules', label: '奖励规则' }, { id: 'stats', label: '邀请统计' }]} value={view} onChange={(next) => { setView(next); setAddingFor(null) }} />
      {view === 'stats' && !stats && <p className="tool-panel p-5 text-sm text-ink-muted">邀请统计暂不可用，请重新载入。</p>}
      {error && <div className="tool-alert tool-alert--error" role="alert">{error}</div>}
      {notice && <AdminToast message={notice} onDismiss={() => setNotice(null)} />}

      {stats && (
        <section hidden={view !== 'stats'} role="tabpanel" className="tool-panel p-5 sm:p-6" aria-labelledby="admin-invitation-stats-title">
          <h2 id="admin-invitation-stats-title" className="text-lg font-semibold text-ink-primary">邀请统计</h2>
          <p className="mt-2 text-sm leading-6 text-ink-secondary">今日数据按上海时间计算。至少一方收到奖励即计为已发奖，同一次邀请只计一次。补发计入原激活日。</p>
          <dl className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {[
              ['累计邀请注册', stats.registered, '通过用户邀请码完成注册的用户数'],
              ['累计激活', stats.activated, `绑定森空岛并启用档案；激活率 ${stats.registered > 0 ? (stats.activated / stats.registered * 100).toFixed(1) : '0.0'}%`],
              ['累计已发奖', stats.rewarded_invitations, '邀请人或新用户已收到奖励的邀请数'],
              ['待发奖', stats.pending_rewards, '已激活，等待奖励发放'],
              ['发奖重试中', stats.retrying_rewards, '系统会自动重试，无需重新邀请'],
              ['发奖失败', stats.failed_rewards, '自动重试已停止，需要管理员处理'],
              ['今日邀请注册', stats.today_registered, '今天通过用户邀请码完成注册'],
              ['今日激活', stats.today_activated, '今天完成激活，含之前注册的用户'],
              ['今日激活且已发奖', stats.today_rewarded, '今天激活且至少一方已获奖的邀请数'],
            ].map(([label, value, description]) => (
              <div key={label} className="tool-inset p-4">
                <dt className="text-sm text-ink-secondary">{label}</dt>
                <dd className="mt-2 text-2xl font-semibold tabular-nums text-ink-primary">{value}</dd>
                <dd className="mt-2 text-xs leading-5 text-ink-muted">{description}</dd>
              </div>
            ))}
          </dl>
          <button type="button" className="tool-secondary-action mt-4" aria-expanded={showFailures} onClick={() => setShowFailures(!showFailures)}>{showFailures ? '收起发奖记录' : '查看失败和重试记录'}</button>
          <p className="mt-4 text-xs text-ink-muted">统计更新时间：{new Date(stats.as_of).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}；点击下方“重新载入”刷新。</p>
        </section>
      )}

      <section hidden={view !== 'rules'} role="tabpanel" className="tool-panel p-5 sm:p-6" aria-labelledby="admin-invitation-title">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <p className="tool-eyebrow">拉新活动</p>
            <h2 id="admin-invitation-title" className="mt-2 text-lg font-semibold text-ink-primary">邀请注册奖励</h2>
            <p className="mt-2 max-w-3xl text-sm leading-6 text-ink-secondary">按好友激活当天的上海日期计算邀请人奖励上限。每次获奖邀请只占一个名额，跨日补发仍计入原激活日。</p>
          </div>
          <label className="tool-inset flex min-h-11 items-center gap-3 px-4 text-sm font-semibold text-ink-secondary">
            <input type="checkbox" checked={settings.enabled} onChange={(event) => { const enabled = event.currentTarget.checked; setSettings((current) => ({ ...current, enabled })) }} className="h-4 w-4 accent-brand-600" />
            启用邀请活动
          </label>
        </div>

        <label className="mt-6 block max-w-sm" htmlFor="daily-inviter-limit">
          <span className="mb-2 block text-sm font-medium text-ink-secondary">每日获奖邀请人数上限</span>
          <input id="daily-inviter-limit" type="number" min={1} max={1000} value={settings.daily_inviter_reward_limit} onChange={(event) => { const limit = Number(event.currentTarget.value); setSettings((current) => ({ ...current, daily_inviter_reward_limit: limit })) }} className="tool-field" />
          <span className="mt-1.5 block text-xs text-ink-muted">按 Asia/Shanghai 自然日统计；每位成功激活的新用户只占一个名额，与奖励道具数量无关。</span>
        </label>

        <div className="mt-6 grid gap-5 xl:grid-cols-2">
          {(['inviter', 'invitee'] as InvitationRewardRecipient[]).map((recipient) => (
            <RewardGroup
              key={recipient}
              recipient={recipient}
              rewards={settings.rewards.filter((reward) => reward.recipient === recipient)}
              catalogByCode={catalogByCode}
              giftPackVersionById={giftPackVersionById}
              onAdd={(trigger) => {
                itemPickerTriggerRef.current = trigger
                setAddingFor(recipient)
              }}
              onUpdate={updateReward}
              onRemove={removeReward}
            />
          ))}
        </div>

        {settings.enabled && settings.rewards.length === 0 && <div className="tool-alert tool-alert--warning mt-5" role="alert">启用活动前，至少要为邀请人或新用户配置一项奖励。</div>}
        {invalidRewards.length > 0 && <div className="tool-alert tool-alert--error mt-5" role="alert">配置中存在已停发或不可用的道具，请先移除后再保存。</div>}

        <div className="tool-inset mt-5 p-4 text-sm leading-6 text-ink-secondary">
          <p><span className="font-semibold text-ink-primary">邀请人：</span>{rewardSummary(settings.rewards.filter((reward) => reward.recipient === 'inviter'), catalogByCode)}</p>
          <p><span className="font-semibold text-ink-primary">新用户：</span>{rewardSummary(settings.rewards.filter((reward) => reward.recipient === 'invitee'), catalogByCode)}</p>
          <p className="mt-2 text-xs text-ink-muted">可添加礼包、随机宝箱或自选宝箱；在“道具与礼包”中创建并发布后即可选择。保存时使用最新已发布版本，已经激活的邀请继续使用原奖励配置。</p>
        </div>

      </section>
        {dirty && <div className="admin-change-list" role="status">
          <strong>{settings.enabled ? `保存后，每位邀请人每天激活的邀请中最多有 ${settings.daily_inviter_reward_limit} 次可获奖` : '保存后停止邀请奖励活动'}</strong>
          <p>邀请人奖励 {settings.rewards.filter(reward => reward.recipient === 'inviter').length} 项 · 新用户奖励 {settings.rewards.filter(reward => reward.recipient === 'invitee').length} 项。已激活的邀请沿用原配置。</p>
        </div>}
        <div className="admin-savebar">
          <button type="submit" disabled={cannotSave} className="tool-primary-action disabled:cursor-not-allowed disabled:opacity-50">{saving ? '保存中...' : dirty ? '保存邀请设置' : '已保存'}</button>
          <button type="button" disabled={saving} onClick={() => { if (!dirty || window.confirm('重新载入将丢弃当前未保存的邀请设置，是否继续？')) void load() }} className="tool-secondary-action">重新载入</button>
          <span className="text-xs text-ink-muted" aria-live="polite">{dirty ? '有未保存修改' : `最近更新：${settings.updated_at ? new Date(settings.updated_at).toLocaleString('zh-CN') : '使用默认配置'}`}</span>
        </div>

      <ItemPickerDialog
        recipient={addingFor}
        catalog={catalog}
        selectedCodes={new Set(settings.rewards.filter((reward) => reward.recipient === addingFor).map((reward) => reward.item_code))}
        returnFocusTarget={itemPickerTriggerRef.current}
        onClose={() => setAddingFor(null)}
        onSelect={(item) => addingFor && addReward(addingFor, item)}
      />
    </form>
    {active && view === 'stats' && showFailures && <InvitationSettlements />}</>
  )
}

function RewardGroup({ recipient, rewards, catalogByCode, giftPackVersionById, onAdd, onUpdate, onRemove }: {
  recipient: InvitationRewardRecipient
  rewards: InvitationRewardRule[]
  catalogByCode: Map<string, InvitationRewardCatalogItem>
  giftPackVersionById: Map<string, InvitationGiftPackSummary>
  onAdd: (trigger: HTMLButtonElement) => void
  onUpdate: (recipient: InvitationRewardRecipient, itemCode: string, update: Partial<InvitationRewardRule>) => void
  onRemove: (recipient: InvitationRewardRecipient, itemCode: string) => void
}) {
  const title = recipient === 'inviter' ? '邀请人奖励' : '新用户奖励'
  return (
    <fieldset className="tool-inset min-w-0 p-4">
      <legend className="px-1 text-sm font-semibold text-ink-primary">{title}</legend>
      {rewards.length === 0 ? (
        <p className="mt-2 rounded-lg border border-dashed border-surface-3 p-5 text-center text-sm text-ink-muted">暂未配置奖励</p>
      ) : (
        <div className="mt-2 space-y-3">
          {rewards.map((reward) => {
            const item = catalogByCode.get(reward.item_code)
            const configuredVersion = reward.gift_pack_version_id ? giftPackVersionById.get(reward.gift_pack_version_id) : null
            const packVersion = configuredVersion ?? item?.latest_gift_pack_version
            return (
              <article key={reward.item_code} className="rounded-xl border border-surface-3 bg-surface-1 p-4">
                <div className="flex items-start gap-3">
                  <img src={itemIconPath(item?.icon_key ?? 'placeholder')} alt="" width={56} height={56} className="h-14 w-14 shrink-0 object-contain" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div><h3 className="font-semibold text-ink-primary">{item?.name ?? reward.item_code}</h3><p className="mt-0.5 text-xs text-ink-muted">{kindLabel(item?.kind)} · {reward.item_code}</p></div>
                    </div>
                    {!item?.selectable && <p className="mt-2 text-xs font-medium text-danger-500">{item?.unavailable_reason ?? '道具当前不可用。'}</p>}
                    {(configuredVersion ?? item?.latest_gift_pack_version) && <p className="mt-2 text-xs text-ink-secondary">礼包版本 v{(configuredVersion ?? item!.latest_gift_pack_version)!.version} · {packContents((configuredVersion ?? item!.latest_gift_pack_version)!.contents)}</p>}
                    {packVersion?.opening_rule && packVersion.opening_rule.mode !== 'all' && <p className="mt-2 text-xs text-ink-secondary">每个宝箱{packVersion.opening_rule.mode === 'random' ? '随机获得' : '自行选择'} {packVersion.opening_rule.count} 项奖励，{packVersion.opening_rule.allow_duplicates ? '可重复领取同一种' : '每种只领取一次'}</p>}
                  </div>
                </div>
                <div className="admin-settings-fields mt-4">
                  <label><span className="mb-1.5 block text-xs font-medium text-ink-secondary">数量</span><input className="tool-field" type="number" min={1} max={10000} value={reward.quantity} onChange={(event) => onUpdate(recipient, reward.item_code, { quantity: Number(event.currentTarget.value) })} /></label>
                  <label><span className="mb-1.5 block text-xs font-medium text-ink-secondary">有效期</span><select className="tool-field" value={reward.expiry.mode} onChange={(event) => onUpdate(recipient, reward.item_code, { expiry: event.currentTarget.value === 'never' ? { mode: 'never' } : { mode: 'relative_days', days: 30 } })}><option value="never" disabled={reward.item_code === 'limited_profile_voucher'}>永久有效</option><option value="relative_days">领取后 N 天</option></select></label>
                  {reward.expiry.mode === 'relative_days' && <label><span className="mb-1.5 block text-xs font-medium text-ink-secondary">天数</span><input className="tool-field" type="number" min={1} max={3650} value={reward.expiry.days} onChange={(event) => onUpdate(recipient, reward.item_code, { expiry: { mode: 'relative_days', days: Number(event.currentTarget.value) } })} /></label>}
                </div>
                <div className="admin-danger-actions">
                  <button type="button" onClick={() => onRemove(recipient, reward.item_code)} className="tool-danger-action px-3 text-xs" aria-label={`移除${item?.name ?? reward.item_code}`}>移除</button>
                </div>
              </article>
            )
          })}
        </div>
      )}
      <button type="button" disabled={rewards.length >= 16} onClick={(event) => onAdd(event.currentTarget)} className="tool-secondary-action mt-4 w-full disabled:cursor-not-allowed disabled:opacity-50">{rewards.length >= 16 ? '已达到 16 项上限' : '添加道具'}</button>
    </fieldset>
  )
}

function ItemPickerDialog({ recipient, catalog, selectedCodes, returnFocusTarget, onClose, onSelect }: {
  recipient: InvitationRewardRecipient | null
  catalog: InvitationRewardCatalogItem[]
  selectedCodes: Set<string>
  returnFocusTarget: HTMLButtonElement | null
  onClose: () => void
  onSelect: (item: InvitationRewardCatalogItem) => void
}) {
  const [search, setSearch] = useState('')
  const filtered = filterSearch(catalog, search, (item) => `${item.name} ${item.item_code}`)
  return (
    <Dialog open={recipient !== null} onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent
        className="block max-w-2xl"
        onCloseAutoFocus={(event) => {
          if (!returnFocusTarget?.isConnected) return
          event.preventDefault()
          returnFocusTarget.focus()
        }}
      >
        <DialogTitle className="text-ink-primary">添加{recipient === 'inviter' ? '邀请人' : '新用户'}奖励</DialogTitle>
        <DialogDescription className="mt-1">选择一个当前允许发放的道具；已添加的道具不能重复选择。</DialogDescription>
        <label htmlFor="invitation-item-search" className="sr-only">搜索道具</label>
        <input id="invitation-item-search" autoFocus className="tool-field mt-4 w-full" value={search} onChange={(event) => setSearch(event.currentTarget.value)} placeholder="搜索道具名称或代码" />
        <div className="mt-4 grid gap-2 sm:grid-cols-2">
          {filtered.map((item) => {
            const disabled = selectedCodes.has(item.item_code) || !item.selectable
            return <button key={item.item_code} type="button" disabled={disabled} onClick={() => onSelect(item)} className="tool-inset flex items-center gap-3 p-3 text-left transition hover:border-brand-400 disabled:cursor-not-allowed disabled:opacity-45">
              <img src={itemIconPath(item.icon_key)} alt="" width={48} height={48} className="h-12 w-12 shrink-0 object-contain" />
              <span className="min-w-0"><strong className="block truncate text-sm text-ink-primary">{item.name}</strong><span className="block truncate text-xs text-ink-muted">{kindLabel(item.kind)}{selectedCodes.has(item.item_code) ? ' · 已添加' : item.unavailable_reason ? ` · ${item.unavailable_reason}` : ''}</span></span>
            </button>
          })}
        </div>
        {filtered.length === 0 && <p className="tool-inset mt-4 p-6 text-center text-sm text-ink-muted">没有匹配的道具</p>}
        <div className="mt-5 flex justify-end"><DialogClose className="tool-secondary-action">关闭</DialogClose></div>
      </DialogContent>
    </Dialog>
  )
}

function rewardSummary(rewards: InvitationRewardRule[], catalog: Map<string, InvitationRewardCatalogItem>): string {
  if (rewards.length === 0) return '未配置'
  return rewards.map((reward) => `${catalog.get(reward.item_code)?.name ?? reward.item_code} ×${reward.quantity}（${reward.expiry.mode === 'never' ? '永久' : `${reward.expiry.days} 天`}）`).join('、')
}

function kindLabel(kind: InvitationRewardCatalogItem['kind'] | undefined): string {
  if (kind === 'capacity_upgrade') return '档案扩容'
  if (kind === 'gift_pack') return '礼包'
  return '消耗券'
}

function packContents(contents: InvitationGiftContents): string {
  return contents.length > 0 ? contents.map((item) => `${item.name} ×${item.quantity}`).join('、') : '内容将在开启后发放'
}

type InvitationGiftContents = NonNullable<InvitationRewardCatalogItem['latest_gift_pack_version']>['contents']
