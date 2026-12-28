import { useCallback, useState, type FormEvent } from 'react'
import { useAdminDraftQuery } from '../../../lib/admin-draft-query'
import { adminApiJson } from '../../../lib/admin-api-client'
import type { BrevoEmailStats, RegistrationSettings } from '../../../lib/types'
import { copy } from '../../../copy/index'
import { SectionLoader } from '../../../components/SessionLoader'
import AdminRegistrationInvitationsPanel from './AdminRegistrationInvitationsPanel'
import { AdminToast } from '../shared/AdminToast'
import { AdminTabs } from '../shared/AdminTabs'

const purposes = {
  email_verification: copy.admin.registration_brevo_verification,
  admin_invite_verification: copy.admin.registration_brevo_admin_invite_verification,
  password_reset: copy.admin.registration_brevo_reset,
  account_deletion_cancellation: copy.admin.registration_brevo_cancel,
  account_deletion_receipt: copy.admin.registration_brevo_receipt,
}

type RegistrationSettingsResponse = {
  settings: RegistrationSettings
  email_stats: BrevoEmailStats
}

export default function RegistrationSettingsSection() {
  const [view, setView] = useState<'policy' | 'mail' | 'invites'>('policy')
  const [invitesVisited, setInvitesVisited] = useState(false)
  const [settings, setSettings] = useState<RegistrationSettings | null>(null)
  const [saved, setSaved] = useState<RegistrationSettings | null>(null)
  const [emailStats, setEmailStats] = useState<BrevoEmailStats | null>(null)
  const [saving, setSaving] = useState(false)
  const [writeError, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const apply = useCallback((data: RegistrationSettingsResponse) => {
    if (!data.settings || !data.email_stats) throw new Error(copy.admin.registration_load_failed)
    setSaved(data.settings); setSettings(data.settings); setEmailStats(data.email_stats)
  }, [])
  const query = useAdminDraftQuery('registration', '/api/admin/registration-settings', apply)
  const loading = query.isFetching
  const error = writeError ?? query.error?.message
  const load = () => { setError(null); return query.load() }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!settings || !emailStats || loading || saving) return
    if (!validReserve(settings.admin_invite_email_reserve) || !validReserve(settings.password_reset_email_reserve)) {
      setError(null)
      return
    }
    if (settings.admin_invite_email_reserve + settings.password_reset_email_reserve > emailStats.daily_limit) {
      setError(null)
      return
    }
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      const data = await adminApiJson<RegistrationSettingsResponse>('/api/admin/registration-settings', {
        method: 'PUT',
        json: {
          expected_updated_at: settings.updated_at,
          email_verification_required: settings.email_verification_required,
          invite_code_required: settings.invite_code_required,
          bot_registration_enabled: settings.bot_registration_enabled,
          email_provider_priority: settings.email_provider_priority,
          brevo_quota_action: settings.brevo_quota_action,
          admin_invite_email_reserve: settings.admin_invite_email_reserve,
          password_reset_email_reserve: settings.password_reset_email_reserve,
        },
        fallbackMessage: copy.admin.registration_save_failed,
      })
      if (!data.settings || !data.email_stats) throw new Error(copy.admin.registration_save_failed)
      await query.write(data)
      apply(data)
      setNotice(copy.admin.registration_saved)
    } catch (caught) {
      setError((caught as Error).message)
    } finally {
      setSaving(false)
    }
  }

  if (loading && (!settings || !emailStats)) {
    return <SectionLoader label={copy.admin.registration_loading} />
  }

  if (!settings || !emailStats) {
    return (
      <section className="tool-panel p-6" aria-live="polite">
        {error && <div className="tool-alert tool-alert--error" role="alert">{error}</div>}
        <button type="button" onClick={() => void load()} className="tool-secondary-action mt-4">
          {copy.admin.registration_reload}
        </button>
      </section>
    )
  }

  const dirty = JSON.stringify(settings) !== JSON.stringify(saved)
  const standardCapacity = Math.max(0, emailStats.today.remaining_count - settings.admin_invite_email_reserve - settings.password_reset_email_reserve)
  const adminInviteCapacity = Math.max(0, emailStats.today.remaining_count - settings.password_reset_email_reserve)
  const passwordResetCapacity = emailStats.today.remaining_count
  const singleProvider = settings.email_provider_priority.length === 1
  const reservesInRange = validReserve(settings.admin_invite_email_reserve) && validReserve(settings.password_reset_email_reserve)
  const reserveTotalValid = settings.admin_invite_email_reserve + settings.password_reset_email_reserve <= emailStats.daily_limit

  return (
    <div className="admin-settings space-y-5"><AdminTabs label="注册管理任务" items={[{ id: 'policy', label: '注册策略' }, { id: 'mail', label: '邮件容量' }, { id: 'invites', label: '注册邀请' }]} value={view}
      onChange={(next) => { setView(next); if (next === 'invites') setInvitesVisited(true) }} />
    <form onSubmit={submit} className="space-y-5" noValidate>
      {error && <div className="tool-alert tool-alert--error" role="alert">{error}</div>}
      {notice && <AdminToast message={notice} onDismiss={() => setNotice(null)} />}
      {view === 'mail' && emailStats.deliveries && <section className="tool-panel p-5 sm:p-6">
        <h2 className="text-lg font-semibold text-ink-primary">今日投递情况（UTC）</h2>
        <p className="mt-2 text-sm text-ink-secondary">按已保存设置显示。已受理表示服务商接受了请求，实际收件以邮箱为准。结果不明时不会换服务商重发。</p>
        <div className="mt-4 grid gap-3 lg:grid-cols-2">
          {emailStats.deliveries.map(row => {
            const reserve = row.purpose === 'password_reset' ? 0 : (saved?.password_reset_email_reserve ?? 0)
              + (row.purpose === 'admin_invite_verification' ? 0 : saved?.admin_invite_email_reserve ?? 0)
            const status = !saved?.email_provider_priority.includes(row.provider) ? '已停用' : !row.configured ? '未配置'
              : row.provider === 'brevo' && emailStats.today.remaining_count <= reserve ? '额度不足' : '已配置'
            return <div className="tool-inset p-3 text-sm" key={`${row.provider}-${row.purpose}`}>
              <strong>{row.provider === 'brevo' ? 'Brevo' : 'Amazon SES'} · {purposes[row.purpose]}</strong> · {status}
              <p className="mt-1 text-ink-secondary">已受理 {row.sent} · 失败 {row.failed} · 结果不明 {row.uncertain} · 处理中 {row.reserved}</p>
            </div>
          })}
        </div>
      </section>}
      <section hidden={view !== 'mail'} role="tabpanel" className="tool-panel p-5 sm:p-6" aria-labelledby="admin-brevo-stats-title">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <p className="tool-eyebrow">{copy.admin.registration_brevo_eyebrow}</p>
            <h2 id="admin-brevo-stats-title" className="mt-2 text-lg font-semibold text-ink-primary">{copy.admin.registration_brevo_title}</h2>
            <p className="mt-2 text-sm leading-6 text-ink-secondary">{copy.admin.registration_brevo_description}</p>
          </div>
          <div className="tool-inset min-w-48 p-4 text-right">
            <p className="text-2xl font-semibold text-ink-primary">
              {emailStats.today.sent_count} / {emailStats.daily_limit}
            </p>
            <p className="mt-1 text-xs text-ink-muted">
              {copy.admin.registration_brevo_used}{emailStats.today.quota_used_count}
              {' · '}{copy.admin.registration_brevo_remaining}{emailStats.today.remaining_count}
            </p>
            <p className={`mt-2 text-sm font-semibold ${emailStats.today.limit_reached ? 'text-error' : 'text-success'}`}>
              {emailStats.today.limit_reached ? copy.admin.registration_brevo_reached : copy.admin.registration_brevo_available}
            </p>
          </div>
        </div>
        <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label={copy.admin.registration_brevo_official_title}>
          <div className="tool-inset p-4">
            <p className="text-xs text-ink-muted">{copy.admin.registration_brevo_official_remaining}</p>
            <p className="mt-1 text-lg font-semibold text-ink-primary">
              {emailStats.official_quota.reported_remaining_count ?? copy.admin.registration_brevo_unknown}
            </p>
          </div>
          <div className="tool-inset p-4">
            <p className="text-xs text-ink-muted">{copy.admin.registration_brevo_official_used}</p>
            <p className="mt-1 text-lg font-semibold text-ink-primary">
              {emailStats.official_quota.reported_used_count ?? copy.admin.registration_brevo_unknown}
            </p>
          </div>
          <div className="tool-inset p-4">
            <p className="text-xs text-ink-muted">{copy.admin.registration_brevo_local_used}</p>
            <p className="mt-1 text-lg font-semibold text-ink-primary">{emailStats.today.local_quota_used_count}</p>
          </div>
          <div className="tool-inset p-4">
            <p className="text-xs text-ink-muted">{copy.admin.registration_brevo_external_offset}</p>
            <p className="mt-1 text-lg font-semibold text-ink-primary">{emailStats.official_quota.external_used_offset}</p>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-ink-muted">
          <span>{copy.admin.registration_brevo_sync_status}{officialQuotaStatusLabel(emailStats.official_quota.status)}</span>
          <span>
            {copy.admin.registration_brevo_synced_at}
            {emailStats.official_quota.synced_at
              ? new Date(emailStats.official_quota.synced_at).toLocaleString('zh-CN')
              : copy.admin.registration_brevo_never_synced}
          </span>
        </div>
        <div className="mt-5 grid gap-3 sm:grid-cols-3" aria-label={copy.admin.registration_reserve_title}>
          <CapacityCard label={copy.admin.registration_capacity_standard} value={standardCapacity} />
          <CapacityCard label={copy.admin.registration_capacity_admin_invite} value={adminInviteCapacity} />
          <CapacityCard label={copy.admin.registration_capacity_password_reset} value={passwordResetCapacity} />
        </div>
        <div className="mt-5 overflow-x-auto">
          <table className="w-full min-w-[840px] text-left text-sm">
            <thead className="text-xs uppercase tracking-wide text-ink-muted">
              <tr>
                <th className="px-3 py-2">{copy.admin.registration_brevo_date}</th>
                <th className="px-3 py-2">{copy.admin.registration_brevo_sent}</th>
                <th className="px-3 py-2">{copy.admin.registration_brevo_verification}</th>
                <th className="px-3 py-2">{copy.admin.registration_brevo_admin_invite_verification}</th>
                <th className="px-3 py-2">{copy.admin.registration_brevo_reset}</th>
                <th className="px-3 py-2">{copy.admin.registration_brevo_cancel}</th>
                <th className="px-3 py-2">{copy.admin.registration_brevo_receipt}</th>
                <th className="px-3 py-2">{copy.admin.registration_brevo_failed}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line-subtle">
              {emailStats.days.map((day) => (
                <tr key={day.date}>
                  <td className="px-3 py-3 font-mono text-ink-secondary">{day.date}</td>
                  <td className="px-3 py-3 font-semibold text-ink-primary">{day.sent_count}</td>
                  <td className="px-3 py-3 text-ink-secondary">{day.by_purpose.email_verification}</td>
                  <td className="px-3 py-3 text-ink-secondary">{day.by_purpose.admin_invite_verification}</td>
                  <td className="px-3 py-3 text-ink-secondary">{day.by_purpose.password_reset}</td>
                  <td className="px-3 py-3 text-ink-secondary">{day.by_purpose.account_deletion_cancellation}</td>
                  <td className="px-3 py-3 text-ink-secondary">{day.by_purpose.account_deletion_receipt}</td>
                  <td className="px-3 py-3 text-ink-secondary">{day.failed_count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-4 text-xs text-ink-muted">
          {copy.admin.registration_brevo_timezone}{emailStats.timezone}
          {emailStats.today.reserved_count + emailStats.today.uncertain_count > 0
            ? ` · ${copy.admin.registration_brevo_pending}${emailStats.today.reserved_count + emailStats.today.uncertain_count}`
            : ''}
        </p>
      </section>
      <section hidden={view !== 'policy'} role="tabpanel" className="tool-panel p-5 sm:p-6" aria-labelledby="admin-registration-title">
        <div className="admin-actions text-sm">
          <span>Brevo 今日剩余 <strong>{emailStats.today.remaining_count}</strong> 封 · 扣除预留后普通注册可用 <strong>{standardCapacity}</strong> 封</span>
          <button type="button" className="tool-secondary-action" onClick={() => setView('mail')}>核对邮件容量</button>
        </div>
        <div className="admin-registration-heading">
          <div>
            <p className="tool-eyebrow">{copy.admin.registration_eyebrow}</p>
            <h2 id="admin-registration-title" className="mt-2 text-lg font-semibold text-ink-primary">{copy.admin.registration_title}</h2>
            <p className="mt-2 max-w-3xl text-sm leading-6 text-ink-secondary">{copy.admin.registration_description}</p>
          </div>
          <div className="admin-registration-switches">
            <label className="tool-inset flex min-h-11 cursor-pointer items-center gap-3 px-4 text-sm font-semibold text-ink-secondary">
              <input
                type="checkbox"
                checked={settings.email_verification_required}
                onChange={(event) => {
                  const emailVerificationRequired = event.currentTarget.checked
                  setSettings((current) => current
                    ? { ...current, email_verification_required: emailVerificationRequired }
                    : current)
                }}
                className="h-4 w-4 accent-brand-600"
              />
              {copy.admin.registration_toggle}
            </label>
            <label className="tool-inset flex min-h-11 cursor-pointer items-center gap-3 px-4 text-sm font-semibold text-ink-secondary">
              <input
                type="checkbox"
                checked={settings.invite_code_required}
                onChange={(event) => {
                  const inviteCodeRequired = event.currentTarget.checked
                  setSettings((current) => current ? { ...current, invite_code_required: inviteCodeRequired } : current)
                }}
                className="h-4 w-4 accent-brand-600"
              />
              {copy.admin.registration_invite_toggle}
            </label>
            <label className="tool-inset flex min-h-11 cursor-pointer items-center gap-3 px-4 text-sm font-semibold text-ink-secondary">
              <input
                type="checkbox"
                checked={settings.bot_registration_enabled}
                onChange={(event) => {
                  const enabled = event.currentTarget.checked
                  setSettings((current) => current ? { ...current, bot_registration_enabled: enabled } : current)
                }}
                className="h-4 w-4 accent-brand-600"
              />
              {copy.admin.registration_bot_toggle}
            </label>
          </div>
        </div>
        <div className="tool-inset mt-5 p-4 text-sm leading-6 text-ink-secondary">
          <p>{copy.admin.registration_enabled_help}</p>
          <p className="mt-2">{copy.admin.registration_disabled_help}</p>
          <p className="mt-2">{copy.admin.registration_invite_help}</p>
          <p className="mt-2">{copy.admin.registration_bot_help}</p>
        </div>
        <fieldset className="mt-5 space-y-3">
          <legend className="text-sm font-semibold text-ink-primary">{copy.admin.registration_provider_priority_title}</legend>
          <p className="text-sm leading-6 text-ink-secondary">{copy.admin.registration_provider_priority_help}</p>
          <label className="tool-inset flex cursor-pointer gap-3 p-4 text-sm text-ink-secondary">
            <input
              type="radio"
              name="email-provider-priority"
              value="brevo-first"
              checked={!singleProvider && settings.email_provider_priority[0] === 'brevo'}
              onChange={() => setSettings((current) => current
                ? { ...current, email_provider_priority: ['brevo', 'ses'] }
                : current)}
              className="mt-1 h-4 w-4 accent-brand-600"
            />
            <span><strong className="block text-ink-primary">{copy.admin.registration_provider_brevo_first}</strong>{copy.admin.registration_provider_brevo_first_help}</span>
          </label>
          <label className="tool-inset flex cursor-pointer gap-3 p-4 text-sm text-ink-secondary">
            <input
              type="radio"
              name="email-provider-priority"
              value="ses-first"
              checked={!singleProvider && settings.email_provider_priority[0] === 'ses'}
              onChange={() => setSettings((current) => current
                ? { ...current, email_provider_priority: ['ses', 'brevo'] }
                : current)}
              className="mt-1 h-4 w-4 accent-brand-600"
            />
            <span><strong className="block text-ink-primary">{copy.admin.registration_provider_ses_first}</strong>{copy.admin.registration_provider_ses_first_help}</span>
          </label>
          {(['brevo', 'ses'] as const).map(provider => <label key={provider} className="tool-inset flex cursor-pointer gap-3 p-4 text-sm text-ink-secondary">
            <input type="radio" name="email-provider-priority" value={provider} className="h-4 w-4 accent-brand-600"
              checked={singleProvider && settings.email_provider_priority[0] === provider}
              onChange={() => setSettings({ ...settings, email_provider_priority: [provider] })} />
            {provider === 'brevo' ? '仅用 Brevo，停用 Amazon SES' : '仅用 Amazon SES，停用 Brevo'}
          </label>)}
          <p className="text-sm text-ink-secondary">停用后，新邮件只使用保留的服务。缺少对应模板时无法发送。选择双服务顺序并保存即可恢复。</p>
        </fieldset>
        <fieldset className="mt-5">
          <legend className="text-sm font-semibold text-ink-primary">{copy.admin.registration_reserve_title}</legend>
          <p id="registration-reserve-help" className="mt-2 text-sm leading-6 text-ink-secondary">{copy.admin.registration_reserve_help}</p>
          <div className="admin-settings-fields mt-4">
            <ReserveInput
              id="admin-invite-email-reserve"
              label={copy.admin.registration_admin_invite_reserve}
              value={settings.admin_invite_email_reserve}
              describedBy="registration-reserve-help registration-reserve-error"
              invalid={!validReserve(settings.admin_invite_email_reserve)}
              onChange={(value) => setSettings((current) => current
                ? { ...current, admin_invite_email_reserve: value }
                : current)}
            />
            <ReserveInput
              id="password-reset-email-reserve"
              label={copy.admin.registration_password_reset_reserve}
              value={settings.password_reset_email_reserve}
              describedBy="registration-reserve-help registration-reserve-error"
              invalid={!validReserve(settings.password_reset_email_reserve)}
              onChange={(value) => setSettings((current) => current
                ? { ...current, password_reset_email_reserve: value }
                : current)}
            />
          </div>
          <p className={`mt-3 text-sm ${!reservesInRange || !reserveTotalValid ? 'text-error' : 'text-ink-muted'}`} role="status" aria-live="polite">
            已保留 {settings.admin_invite_email_reserve + settings.password_reset_email_reserve} / {emailStats.daily_limit} 封
          </p>
          {(!reservesInRange || !reserveTotalValid) && (
            <p id="registration-reserve-error" className="mt-2 text-sm text-error" role="alert">
              {!reservesInRange ? copy.admin.registration_reserve_range_error : copy.admin.registration_reserve_total_error}
            </p>
          )}
        </fieldset>
        <fieldset className="mt-5 space-y-3">
          <legend className="text-sm font-semibold text-ink-primary">{copy.admin.registration_quota_action_title}</legend>
          <label className="tool-inset flex cursor-pointer gap-3 p-4 text-sm text-ink-secondary">
            <input
              type="radio"
              name="brevo-quota-action"
              value="pause_registration"
              checked={settings.brevo_quota_action === 'pause_registration'}
              onChange={() => setSettings((current) => current
                ? { ...current, brevo_quota_action: 'pause_registration' }
                : current)}
              className="mt-1 h-4 w-4 accent-brand-600"
            />
            <span><strong className="block text-ink-primary">{copy.admin.registration_quota_pause}</strong>{copy.admin.registration_quota_pause_help}</span>
          </label>
          <label className="tool-inset flex cursor-pointer gap-3 p-4 text-sm text-ink-secondary">
            <input
              type="radio"
              name="brevo-quota-action"
              value="allow_unverified_registration"
              checked={settings.brevo_quota_action === 'allow_unverified_registration'}
              onChange={() => setSettings((current) => current
                ? { ...current, brevo_quota_action: 'allow_unverified_registration' }
                : current)}
              className="mt-1 h-4 w-4 accent-brand-600"
            />
            <span><strong className="block text-ink-primary">{copy.admin.registration_quota_allow}</strong>{copy.admin.registration_quota_allow_help}</span>
          </label>
        </fieldset>
        {settings.brevo_quota_action === 'allow_unverified_registration' && (
          <div className="tool-alert tool-alert--error mt-4" role="note">{copy.admin.registration_quota_warning}</div>
        )}
        <div className="admin-savebar mt-5">
          <button type="submit" disabled={saving || loading} className="tool-primary-action">{saving ? copy.admin.registration_saving : copy.admin.registration_save}</button>
          <button type="button" disabled={saving || loading} onClick={() => { if (!dirty || window.confirm('重新载入会丢弃未保存的注册策略，是否继续？')) void load() }} className="tool-secondary-action">{copy.admin.registration_reload}</button>
          {dirty && <span className="text-sm font-medium" role="status">待保存 · {settings.invite_code_required ? '仅邀请注册' : '无需邀请'} · {settings.email_verification_required ? '验证邮箱' : '免邮箱验证'} · Bot 注册{settings.bot_registration_enabled ? '开启' : '关闭'}</span>}
          <span className="text-xs text-ink-muted">
            {copy.admin.registration_updated}{settings.updated_at ? new Date(settings.updated_at).toLocaleString('zh-CN') : copy.admin.registration_default}
          </span>
        </div>
      </section>
    </form>
    <div hidden={view !== 'invites'} role="tabpanel" aria-label="注册邀请">{invitesVisited && <AdminRegistrationInvitationsPanel active={view === 'invites'} />}</div>
    </div>
  )
}

function CapacityCard({ label, value }: { label: string; value: number }) {
  return (
    <div className="tool-inset p-4">
      <p className="text-xs text-ink-muted">{label}</p>
      <p className="mt-1 text-lg font-semibold text-ink-primary">{value}</p>
    </div>
  )
}

function ReserveInput({ id, label, value, describedBy, invalid, onChange }: {
  id: string
  label: string
  value: number
  describedBy: string
  invalid: boolean
  onChange: (value: number) => void
}) {
  return (
    <label htmlFor={id} className="block">
      <span className="mb-2 block text-sm font-medium text-ink-secondary">{label}</span>
      <input
        id={id}
        type="number"
        min={0}
        max={300}
        step={1}
        value={value}
        aria-invalid={invalid}
        aria-describedby={describedBy}
        onChange={(event) => onChange(Number(event.currentTarget.value))}
        className="tool-field"
      />
    </label>
  )
}

function validReserve(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= 300
}

function officialQuotaStatusLabel(status: BrevoEmailStats['official_quota']['status']): string {
  if (status === 'fresh') return copy.admin.registration_brevo_sync_fresh
  if (status === 'stale') return copy.admin.registration_brevo_sync_stale
  return copy.admin.registration_brevo_sync_unavailable
}
