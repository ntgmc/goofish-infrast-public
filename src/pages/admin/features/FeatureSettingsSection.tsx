import { useCallback, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { SITE_FEATURE_QUERY_KEY } from '../../../lib/site-feature-context'
import { useAdminDraftQuery } from '../../../lib/admin-draft-query'
import { ApiError } from '../../../lib/api-client'
import { adminApiJson } from '../../../lib/admin-api-client'
import type { AdminSiteFeatureSettingsV1, PausableSiteFeature, SiteFeatureKey } from '../../../lib/site-features'
import { Link } from 'react-router'
import { computeEffectiveSiteFeatures, FEATURE_PAUSE_NOTICE_LIMIT, isPausableSiteFeature, METERED_BILLING_AVAILABLE, normalizeSiteFeatureSettings, PAUSABLE_SITE_FEATURES } from '../../../lib/site-features'
import { copy } from '../../../copy/index'
import { SectionLoader } from '../../../components/SessionLoader'
import { AdminToast } from '../shared/AdminToast'
import SklandIcon from '../../../components/SklandIcon'
import { AdminTabs } from '../shared/AdminTabs'

type FeatureSettingsResponse = {
  settings?: AdminSiteFeatureSettingsV1
}

import { FEATURE_GROUPS as GROUPS } from './feature-groups'
import { filterSearch } from '../../../lib/search'

export default function FeatureSettingsSection() {
  const [groupId, setGroupId] = useState('registration')
  const [saved, setSaved] = useState<AdminSiteFeatureSettingsV1 | null>(null)
  const [search, setSearch] = useState('')
  const [settings, setSettings] = useState<AdminSiteFeatureSettingsV1 | null>(null)
  const [saving, setSaving] = useState(false)
  const [reason, setReason] = useState('')
  const changes = GROUPS.flatMap(group => group.features).filter(key => saved && settings && (
    saved.features[key] !== settings.features[key] || (isPausableSiteFeature(key) && saved.pause_notices?.[key] !== settings.pause_notices?.[key])
  ))
  const dirty = changes.length > 0
  const [conflict, setConflict] = useState(false)
  const [writeError, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [invalidNotice, setInvalidNotice] = useState<PausableSiteFeature | null>(null)
  const effective = settings ? computeEffectiveSiteFeatures({ ...settings, rollouts: undefined }) : null
  const text = copy.features.admin_availability

  const applyResponse = useCallback((data: FeatureSettingsResponse) => {
    if (!data.settings) throw new Error(copy.features.admin_load_failed)
    const nextSettings = { ...normalizeSiteFeatureSettings(data.settings), revision: data.settings.revision }
    setSettings(nextSettings)
    setInvalidNotice(null)
    setSaved(nextSettings)
    setConflict(false)
    setReason('')
  }, [])

  const client = useQueryClient()
  const query = useAdminDraftQuery('features', '/api/admin/feature-settings', applyResponse)
  const loading = query.isFetching
  const error = writeError ?? query.error?.message
  const load = () => { setError(null); return query.load() }

  const toggle = (feature: SiteFeatureKey, checked: boolean, pauseNotice?: string) => {
    setSettings((current) => {
      if (!current) return current
      const next = { ...current, features: { ...current.features, [feature]: checked } }
      if (isPausableSiteFeature(feature) && (pauseNotice !== undefined || next.pause_notices?.[feature] !== undefined)) {
        next.pause_notices = { ...next.pause_notices }
        if (pauseNotice === undefined) delete next.pause_notices[feature]
        else next.pause_notices[feature] = pauseNotice
      }
      return next
    })
    if (feature === invalidNotice && (pauseNotice === undefined || pauseNotice.trim())) setInvalidNotice(null)
    setNotice(null)
  }

  const save = async () => {
    if (!settings || saving || conflict) return
    if (reason.trim().length < 2) {
      setError(copy.features.rollout.reason_required)
      document.getElementById('feature-change-reason')?.focus()
      return
    }
    const empty = PAUSABLE_SITE_FEATURES.find((feature) => settings.pause_notices?.[feature]?.trim() === '')
    if (empty) {
      setSearch('')
      setInvalidNotice(empty)
      setGroupId(GROUPS.find((group) => group.features.includes(empty))!.features[0])
      requestAnimationFrame(() => document.getElementById(`pause-notice-${empty}`)?.focus())
      return
    }
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      const data = await adminApiJson<FeatureSettingsResponse>('/api/admin/feature-settings', {
        method: 'PUT',
        json: { features: settings.features, expected_revision: settings.revision, reason: reason.trim(), ...(settings.pause_notices && { pause_notices: settings.pause_notices }) },
        fallbackMessage: copy.features.admin_save_failed,
      })
      await query.write(data)
      applyResponse(data)
      void client.invalidateQueries({ queryKey: SITE_FEATURE_QUERY_KEY })
      setNotice(copy.features.admin_saved)
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) {
        setConflict(true)
        setError(copy.features.admin_conflict)
      } else {
        setError((caught as Error).message)
      }
    } finally {
      setSaving(false)
    }
  }

  if (loading) return <SectionLoader label={copy.features.admin_loading} />

  const reload = () => {
    if (dirty && !window.confirm(copy.features.admin_discard_confirm)) return
    void load()
  }

  if (!settings || !effective) {
    return (
      <section className="tool-panel p-5 sm:p-6">
        {error && <div className="tool-alert tool-alert--error" role="alert">{error}</div>}
        <button type="button" onClick={() => void load()} className="tool-secondary-action mt-4">{copy.features.admin_reload}</button>
      </section>
    )
  }

  const searching = Boolean(search.trim())
  const groups = GROUPS.map(group => {
    const features = group.features.filter(feature => feature !== 'metered_billing' || METERED_BILLING_AVAILABLE)
    return { ...group, id: group.features[0], features: searching ? filterSearch(features, search, feature => `${group.label} ${copy.features.feature_labels[feature]}`) : features }
  }).filter(group => group.features.length)
  return (
    <div className="admin-settings space-y-5">
      <section className="admin-settings-heading">
        <p className="tool-eyebrow">{copy.features.admin_nav}</p>
        <h2 className="mt-2 text-lg font-semibold text-ink-primary">{copy.features.admin_title}</h2>
        <p className="mt-2 max-w-3xl text-sm leading-6 text-ink-secondary">{copy.features.admin_description}</p>
        <Link className="mt-3 inline-block text-sm underline" to="/admin/test-plans">前往测试计划，选择内测用户和功能</Link>
        {error && <div className="tool-alert tool-alert--error mt-5" role="alert">{error}</div>}
        {notice && <AdminToast message={notice} onDismiss={() => setNotice(null)} />}
      </section>

      <div className="admin-actions"><input type="search" className="admin-feature-search tool-field" aria-label="搜索功能开关" placeholder="搜索所有分组的功能" value={search} onChange={event => setSearch(event.target.value)} />
        {searching && <button className="tool-secondary-action" type="button" onClick={() => setSearch('')}>返回分组</button>}
      </div>
      {!searching && <AdminTabs label="功能配置任务" items={groups.map(({ id, label }) => ({ id, label }))} value={groupId} onChange={setGroupId} />}
      {!groups.length && <p role="status">没有匹配的功能</p>}
      {groups.map((group) => (
        <section key={group.label} hidden={!searching && group.id !== groupId} role={searching ? 'region' : 'tabpanel'} className="tool-panel p-5 sm:p-6" aria-labelledby={`feature-group-${group.id}`}>
          <h3 id={`feature-group-${group.id}`} className="text-base font-semibold text-ink-primary">{group.label}</h3>
          {group.features.some(feature => feature === 'v3_alpha' || feature === 'v3_beta') && <p className="mt-2 text-sm leading-6 text-ink-secondary">{copy.features.admin_version_help}</p>}
          {group.features.some(isPausableSiteFeature) && <p className="mt-2 text-sm leading-6 text-ink-secondary">{text.help}</p>}
          <div className="admin-settings-fields admin-feature-grid mt-4">
            {group.features.map((feature) => {
              const rawEnabled = settings.features[feature]
              const effectiveEnabled = effective[feature]
              const label = copy.features.feature_labels[feature]
              const assistantHelp = feature in copy.features.admin_assistant_help
                ? copy.features.admin_assistant_help[feature as keyof typeof copy.features.admin_assistant_help]
                : null
              if (isPausableSiteFeature(feature)) {
                const pauseNotice = settings.pause_notices?.[feature]
                const mode = rawEnabled ? 'open' : pauseNotice === undefined ? 'hidden' : 'paused'
                const availableIfOpen = rawEnabled ? effectiveEnabled : computeEffectiveSiteFeatures({ ...settings, rollouts: undefined, features: { ...settings.features, [feature]: true } })[feature]
                const fieldId = `pause-notice-${feature}`
                return <div key={feature} className="admin-feature-card" data-mode={mode}>
                  <div className="admin-feature-card-row">
                    <div className="min-w-0">
                      <label htmlFor={`feature-mode-${feature}`} className="block text-sm font-semibold text-ink-primary">{label}</label>
                      {assistantHelp && <p className="mt-1 text-xs leading-5 text-ink-secondary">{assistantHelp}</p>}
                    </div>
                    <select id={`feature-mode-${feature}`} name={feature} className="tool-field" value={mode} disabled={saving}
                      onChange={(event) => {
                        const next = event.currentTarget.value
                        toggle(feature, next === 'open', next === 'paused' ? '' : undefined)
                        if (feature === 'ai_schedule_explanation' && next === 'paused') toggle('schedule_explanation_avatar', true)
                      }}>
                      <option value="open">{text.open}</option>
                      <option value="hidden">{feature === 'ai_schedule_explanation' ? text.generation_off : text.hidden}</option>
                      <option value="paused">{text.paused}</option>
                    </select>
                  </div>
                  {!availableIfOpen && mode !== 'hidden' && <p className="text-xs leading-5 text-ink-secondary">{mode === 'paused' ? text.inherited : copy.features.admin_raw_on_effective_off}</p>}
                  {feature === 'ai_schedule_explanation' && mode === 'paused' && !settings.features.schedule_explanation_avatar && <p className="text-xs leading-5 text-ink-secondary">{text.avatar_hidden}</p>}
                  {mode === 'paused' && <div className="admin-feature-notice">
                    <label htmlFor={fieldId} className="text-xs font-semibold text-ink-primary">{text.notice_label(label)}</label>
                    <textarea id={fieldId} className="tool-field" rows={3} maxLength={FEATURE_PAUSE_NOTICE_LIMIT} required disabled={saving}
                      aria-describedby={invalidNotice === feature ? `${fieldId}-help ${fieldId}-error` : `${fieldId}-help`} aria-invalid={invalidNotice === feature || undefined}
                      value={pauseNotice} placeholder={text.notice_placeholder} onChange={(event) => toggle(feature, false, event.currentTarget.value)} />
                    <div className="admin-feature-notice-help text-xs text-ink-secondary"><span id={`${fieldId}-help`}>{text.notice_help}</span><span aria-hidden="true">{pauseNotice?.length ?? 0}/{FEATURE_PAUSE_NOTICE_LIMIT}</span></div>
                    {invalidNotice === feature && <p id={`${fieldId}-error`} className="text-xs text-error" role="alert">{text.notice_required}</p>}
                  </div>}
                </div>
              }
              return (
                <div key={feature} className="admin-feature-card"><label className="admin-feature-option flex items-start gap-3">
                  <input
                    type="checkbox"
                    name={feature}
                    checked={rawEnabled}
                    disabled={saving}
                    onChange={(event) => toggle(feature, event.currentTarget.checked)}
                    className="mt-1 h-4 w-4 accent-brand-600"
                  />
                  <span className="min-w-0">
                    <strong className="flex items-center gap-2 text-sm text-ink-primary">{feature === 'skland' && <SklandIcon />}{copy.features.feature_labels[feature]}</strong>
                    {assistantHelp && <span className="mt-1 block text-xs leading-5 text-ink-secondary">{assistantHelp}</span>}
                    <span className={`mt-1 block text-xs ${effectiveEnabled ? 'text-success' : 'text-ink-muted'}`}>
                      {effectiveEnabled ? copy.features.admin_effective_on : rawEnabled ? copy.features.admin_raw_on_effective_off : copy.features.admin_effective_off}
                    </span>
                  </span>
                </label>{settings.rollouts?.[feature]?.mode === 'selected' && <span className="text-xs text-ink-secondary">内测范围由测试计划管理</span>}</div>
              )
            })}
          </div>
        </section>
      ))}

      {dirty && saved && <section className="admin-change-list" aria-label="待保存的开关">
        <strong>本次修改涉及 {changes.length} 项功能</strong>
        <ul>{changes.map(key => {
          const describe = (snapshot: AdminSiteFeatureSettingsV1) => snapshot.features[key] ? '开启'
            : isPausableSiteFeature(key) && snapshot.pause_notices?.[key] !== undefined ? `暂停（${snapshot.pause_notices[key]}）` : '关闭'
          return <li key={key}><span>{copy.features.feature_labels[key]}</span><span>{describe(saved)} → {describe(settings)}</span></li>
        })}</ul>
        <p>保存后立即影响站点访问。已设内测的功能仍受测试计划限制。</p>
      </section>}
      <label className="grid max-w-2xl gap-2 text-sm" htmlFor="feature-change-reason"><span>{copy.features.rollout.reason}</span>
        <input id="feature-change-reason" className="tool-field" value={reason} minLength={2} maxLength={500} required disabled={saving} onChange={(event) => setReason(event.currentTarget.value)} />
      </label>
      <div className="admin-savebar"><span className="text-sm text-ink-muted">{conflict ? '版本已变化，请重新加载后再修改' : dirty ? `${changes.length} 项待保存` : '已与线上配置同步'}</span>
        <button type="button" onClick={() => void save()} disabled={saving || conflict} className="tool-primary-action">
          {saving ? copy.features.admin_saving : copy.features.admin_save}
        </button>
        <button type="button" onClick={reload} disabled={saving} className="tool-secondary-action">
          {conflict ? copy.features.admin_reload_online : copy.features.admin_reload}
        </button>
        {settings.updated_at && <span className="self-center text-xs text-ink-muted">{copy.features.admin_updated_at}{new Date(settings.updated_at).toLocaleString('zh-CN')}</span>}
      </div>
    </div>
  )
}
