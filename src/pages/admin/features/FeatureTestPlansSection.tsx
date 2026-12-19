import { useCallback, useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router'
import { copy } from '../../../copy'
import { SectionLoader } from '../../../components/SessionLoader'
import { adminApiJson } from '../../../lib/admin-api-client'
import { useAdminDraftQuery } from '../../../lib/admin-draft-query'
import { ApiError } from '../../../lib/api-client'
import { buildFeatureRollouts, featureTestPlansSchema, getFeatureTestPlans } from '../../../lib/feature-test-plans'
import { SITE_FEATURE_QUERY_KEY } from '../../../lib/site-feature-context'
import { computeEffectiveSiteFeatures, METERED_BILLING_AVAILABLE, MODEL_FEATURES, ROLLOUT_FEATURE_KEYS, type AdminSiteFeatureSettingsV1, type FeatureTestPlan } from '../../../lib/site-features'
import { AdminToast } from '../shared/AdminToast'
import TestPlanUsersField, { type TestAccount } from './TestPlanUsersField'
import { FEATURE_GROUPS } from './feature-groups'
import './test-plans.css'

type Response = { settings: AdminSiteFeatureSettingsV1; accounts: TestAccount[] }
const statuses = { active: '测试中', paused: '已暂停', released: '已全量开放' }
const endpoint = '/api/admin/feature-test-plans'

export default function FeatureTestPlansSection() {
  const client = useQueryClient()
  const [settings, setSettings] = useState<AdminSiteFeatureSettingsV1 | null>(null)
  const [plans, setPlans] = useState<FeatureTestPlan[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [addedAccounts, setAddedAccounts] = useState<TestAccount[]>([])
  const [featureSearch, setFeatureSearch] = useState('')
  const [reason, setReason] = useState('')
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const apply = useCallback((data: Response) => {
    const next = getFeatureTestPlans(data.settings)
    setSettings(data.settings); setPlans(next)
    setSelectedId((id) => next.some((plan) => plan.id === id) ? id : next[0]?.id ?? null)
    setAddedAccounts([]); setDirty(false); setConflict(false); setReason(''); setError(null)
  }, [])
  const query = useAdminDraftQuery<Response>('feature-test-plans', endpoint, apply)
  useEffect(() => {
    if (!dirty) return
    const protect = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', protect)
    return () => window.removeEventListener('beforeunload', protect)
  }, [dirty])
  const selected = plans.find((plan) => plan.id === selectedId)
  const original = new Map((settings ? getFeatureTestPlans(settings) : []).map(plan => [plan.id, plan]))
  const changed = dirty ? plans.filter(plan => JSON.stringify(plan) !== JSON.stringify(original.get(plan.id))) : []
  const removed = dirty ? [...original.values()].filter(plan => !plans.some(next => next.id === plan.id)) : []
  const rollouts = buildFeatureRollouts(plans)
  const released = settings ? ROLLOUT_FEATURE_KEYS.filter((feature) => settings.rollouts?.[feature]?.mode === 'selected' && rollouts[feature]?.mode !== 'selected') : []
  const globalFeatures = settings && computeEffectiveSiteFeatures({ ...settings, rollouts: undefined })
  const closedFeatures = selected?.status === 'active' ? selected.features.filter((feature) => !settings?.features[feature]) : []
  const accounts = [...(query.data?.accounts ?? []), ...addedAccounts]
  const edit = (next: FeatureTestPlan[]) => { setPlans(next); setDirty(true); setNotice(null); if (!conflict) setError(null) }
  const update = (patch: Partial<FeatureTestPlan>) => edit(plans.map((plan) => plan.id === selectedId ? { ...plan, ...patch } : plan))
  const select = (id: string) => { setSelectedId(id); setFeatureSearch('') }
  const create = () => {
    const id = crypto.randomUUID()
    edit([...plans, { id, name: '', status: 'active', features: [], user_ids: [] }]); select(id)
    requestAnimationFrame(() => document.getElementById('test-plan-name')?.focus())
  }
  const save = async (enableSelected = false) => {
    const parsed = featureTestPlansSchema.safeParse(plans)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      const invalidPlan = plans[Number(issue.path[0])]
      if (invalidPlan) select(invalidPlan.id)
      setError(issue.message)
      requestAnimationFrame(() => document.getElementById(issue.path.includes('name') ? 'test-plan-name' : 'test-plan-features')?.focus())
      return
    }
    if (reason.trim().length < 2) { setError('请填写至少两个字的修改原因。'); document.getElementById('test-plan-reason')?.focus(); return }
    if (!settings || saving || conflict) return
    if (released.length && !window.confirm(`保存后，以下功能将向全部账号开放：${released.map((feature) => copy.features.feature_labels[feature]).join('、')}。仍需满足功能开关和原有权益。确认保存？`)) return
    if (enableSelected && !window.confirm(`将开启以下功能并保存全部测试计划：${closedFeatures.map((feature) => copy.features.feature_labels[feature]).join('、')}。这些功能仅向各自测试计划中的测试用户开放，上级功能、档案权益和 AI 积分要求仍生效。确认开启并保存？`)) return
    setSaving(true); setError(null); setNotice(null)
    try {
      const data = await adminApiJson<Response>(endpoint, { method: 'PUT', json: { test_plans: parsed.data, ...(enableSelected && { enable_features: closedFeatures }), expected_revision: settings.revision, reason: reason.trim() }, fallbackMessage: '测试计划保存失败，请重试。' })
      await query.write(data); apply(data)
      void client.invalidateQueries({ queryKey: SITE_FEATURE_QUERY_KEY })
      setNotice(enableSelected ? '测试计划已保存，所选功能已开启。' : '测试计划已保存。')
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) setConflict(true)
      setError(cause instanceof Error ? cause.message : '测试计划保存失败，请重试。')
      requestAnimationFrame(() => document.getElementById('test-plan-error')?.focus())
    } finally { setSaving(false) }
  }
  const reload = () => {
    if (dirty && !window.confirm('重新加载会丢弃全部未保存的测试计划修改，是否继续？')) return
    void query.load()
  }
  if (!settings && query.isFetching) return <SectionLoader label="正在加载测试计划…" />
  if (!settings) return <section className="tool-panel p-5"><p className="tool-alert tool-alert--error" role="alert">{query.error?.message ?? '测试计划加载失败。'}</p>
    <button type="button" className="tool-secondary-action mt-4" onClick={() => void query.load()}>重新加载</button></section>
  const blocked = selected?.status === 'active' ? selected.features.map((feature) => ({ feature, count: selected.user_ids.filter((id) => {
    const available = computeEffectiveSiteFeatures({ ...settings, rollouts }, id)
    return !available[feature] || MODEL_FEATURES.includes(feature as typeof MODEL_FEATURES[number]) && !available.ai_credits
  }).length })).filter((entry) => entry.count > 0) : []
  return <div className="admin-test-plans">
    <div className="admin-test-toolbar"><p className="text-sm leading-6 text-ink-secondary">同一功能的测试用户按计划合并。功能开放状态、档案权益和 AI 积分仍按原规则生效。</p>
      <button type="button" className="tool-primary-action" disabled={saving || plans.length >= 100} onClick={create}>创建测试计划</button></div>
    {notice && <AdminToast message={notice} onDismiss={() => setNotice(null)} />}
    {plans.length === 0 ? <div className="tool-panel p-6"><h2 className="font-semibold">还没有测试计划</h2><p className="mt-2 text-sm text-ink-secondary">创建计划后，选择要测试的功能，再搜索并添加测试用户。</p></div> : <div className="admin-test-layout">
      <nav className="admin-test-index" aria-label="测试计划列表">{plans.map((plan) => <button type="button" key={plan.id} aria-current={selectedId === plan.id ? 'true' : undefined}
        className="admin-test-index-item" onClick={() => select(plan.id)} disabled={saving}><strong>{plan.name || '未命名测试计划'}</strong>
        <span>{statuses[plan.status]} · {plan.user_ids.length} 位用户 · {plan.features.length} 项功能</span></button>)}</nav>
      {selected && <section className="tool-panel admin-test-editor" aria-label="测试计划编辑">
        <div className="admin-test-basics"><label className="grid min-w-0 gap-2 text-sm" htmlFor="test-plan-name"><span>计划名称（必填）</span>
          <input id="test-plan-name" name="name" className="tool-field" maxLength={80} required disabled={saving} value={selected.name} onChange={(event) => update({ name: event.currentTarget.value })} /></label>
          <label className="grid gap-2 text-sm" htmlFor="test-plan-status"><span>计划状态</span><select id="test-plan-status" name="status" className="tool-field" disabled={saving} value={selected.status}
            onChange={(event) => update({ status: event.currentTarget.value as FeatureTestPlan['status'] })}>{Object.entries(statuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label></div>
        <p className="text-sm leading-6 text-ink-secondary">{selected.status === 'active' ? '测试中：所选功能仅向测试用户开放，其他计划中的测试用户也可使用。' : selected.status === 'paused' ? '已暂停：保留用户和功能；本计划暂停授予测试资格，所选功能继续保持内测限制。' : '已全量开放：本计划保留记录；若同一功能还有其他测试中或暂停的计划，仍按那些计划限制。'}</p>
        <TestPlanUsersField key={selected.id} members={selected.user_ids} accounts={accounts} disabled={saving} onAdd={(account) => {
          setAddedAccounts((current) => [...current.filter((item) => item.id !== account.id), account]); update({ user_ids: [...selected.user_ids, account.id] })
        }} onRemove={(id) => update({ user_ids: selected.user_ids.filter((member) => member !== id) })} />
        <section aria-labelledby="test-plan-features" className="admin-test-features"><h3 id="test-plan-features" tabIndex={-1} className="font-semibold">测试功能（{selected.features.length}）</h3>
          <p className="text-sm text-ink-secondary">勾选功能可设置测试范围；功能关闭时，还需开启后才能测试。<Link to="/admin/features" className="underline">前往功能开关</Link>管理全站开放或暂停状态。</p>
          <label className="grid gap-2 text-sm" htmlFor="test-feature-search"><span>筛选功能</span><input id="test-feature-search" name="feature_search" type="search" className="tool-field" value={featureSearch} onChange={(event) => setFeatureSearch(event.currentTarget.value)} /></label>
          {FEATURE_GROUPS.map((group) => {
            const features = group.features.filter((feature) => ROLLOUT_FEATURE_KEYS.includes(feature as never) && (feature !== 'metered_billing' || METERED_BILLING_AVAILABLE)
              && `${copy.features.feature_labels[feature]} ${group.label}`.includes(featureSearch.trim()))
            const chosen = group.features.filter((feature) => selected.features.includes(feature))
            return features.length > 0 && <details key={group.label} className="admin-test-feature-group" open={featureSearch.trim() ? true : undefined}>
              <summary><strong>{group.label}</strong><span>{chosen.length ? chosen.map((feature) => copy.features.feature_labels[feature]).join('、') : '未选择'}</span></summary>
              <fieldset><legend className="sr-only">{group.label}</legend><div className="admin-test-feature-options">{features.map((feature) => <label key={feature}>
              <input type="checkbox" name={`test-feature-${feature}`} checked={selected.features.includes(feature)} disabled={saving} className="h-4 w-4 accent-brand-600"
                onChange={(event) => update({ features: event.currentTarget.checked ? [...selected.features, feature] : selected.features.filter((key) => key !== feature) })} />
              <span>{copy.features.feature_labels[feature]}{!settings.features[feature] ? <small className="block text-ink-secondary">功能尚未开启</small> : !globalFeatures?.[feature] && <small className="block text-ink-secondary">上级功能尚未开启</small>}</span></label>)}</div></fieldset></details>
          })}
          {featureSearch && !ROLLOUT_FEATURE_KEYS.some((feature) => copy.features.feature_labels[feature].includes(featureSearch.trim()) || FEATURE_GROUPS.some((group) => group.features.includes(feature) && group.label.includes(featureSearch.trim()))) && <p role="status" className="text-sm text-ink-secondary">没有匹配功能，请更换关键词。</p>}
          {closedFeatures.length > 0 && <div className="tool-notice"><p>以下所选功能尚未开启：{closedFeatures.map((feature) => copy.features.feature_labels[feature]).join('、')}。</p>
            <p>填写修改原因后，可同时开启这些功能并保存测试名单。</p>
            <button type="button" className="tool-secondary-action mt-3" disabled={saving || conflict} onClick={() => void save(true)}>开启所选功能并保存</button></div>}
          {blocked.length > 0 && <div className="tool-notice" role="status"><p>以下测试用户仍受功能开放、上级内测范围或 AI 积分入口限制：</p><ul>{blocked.map(({ feature, count }) => <li key={feature}>{copy.features.feature_labels[feature]}：{count} 位用户暂不可用</li>)}</ul></div>}
        </section>
        <div className="admin-test-remove"><p className="text-sm text-ink-secondary">移除计划后，未被其他计划限制的功能将在保存后全量开放。</p>
          <button type="button" className="tool-secondary-action text-error" disabled={saving} onClick={() => { edit(plans.filter((plan) => plan.id !== selectedId)); select(plans.find((plan) => plan.id !== selectedId)?.id ?? '') }}>移除当前计划</button></div>
      </section>}
    </div>}
    {(changed.length > 0 || removed.length > 0) && <section className="admin-change-list" aria-label="全部计划修改">
      <strong>保存时将同时更新以下计划</strong><ul>
        {changed.map(plan => {
          const before = original.get(plan.id)
          return <li key={plan.id}><span>{plan.name || '未命名测试计划'}</span>
            <span>{before ? statuses[before.status] : '新建'} → {statuses[plan.status]} · {before?.user_ids.length ?? 0} → {plan.user_ids.length} 位用户 · {before?.features.length ?? 0} → {plan.features.length} 项功能</span></li>
        })}
        {removed.map(plan => <li key={plan.id} className="text-error">移除计划「{plan.name}」</li>)}
      </ul>
    </section>}
    {released.length > 0 && <p className="tool-notice" role="status">保存后将全量开放：{released.map((feature) => copy.features.feature_labels[feature]).join('、')}。</p>}
    {(error || query.error || conflict) && <p id="test-plan-error" tabIndex={-1} className="tool-alert tool-alert--error" role="alert">{conflict ? '功能配置或测试计划已更新。草稿已保留，请重新加载后再编辑和保存。' : error ?? query.error?.message}</p>}
    <label className="grid max-w-2xl gap-2 text-sm" htmlFor="test-plan-reason"><span>修改原因（必填）</span><input id="test-plan-reason" name="reason" className="tool-field" minLength={2} maxLength={500} required disabled={saving} value={reason} onChange={(event) => setReason(event.currentTarget.value)} /></label>
    <div className="admin-savebar"><span className="text-sm text-ink-secondary">{dirty ? '有未保存的修改，保存范围包含全部测试计划' : '已与线上配置同步'}</span>
      <button type="button" className="tool-primary-action" disabled={saving || conflict || !dirty} onClick={() => void save()}>{saving ? '正在保存…' : '保存全部测试计划'}</button>
      <button type="button" className="tool-secondary-action" disabled={saving || query.isFetching} onClick={reload}>重新加载</button></div>
  </div>
}
