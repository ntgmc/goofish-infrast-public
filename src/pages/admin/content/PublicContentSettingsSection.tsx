import { createContext, useCallback, useContext, useEffect, useState, type FormEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useAdminDraftQuery } from '../../../lib/admin-draft-query'
import { copy } from '../../../copy/index'
import { SectionLoader } from '../../../components/SessionLoader'
import { ApiError } from '../../../lib/api-client'
import { adminApiJson } from '../../../lib/admin-api-client'
import {
  PUBLIC_CONTENT_LIMITS,
  ATTENDANCE_COMPARISON_ID,
  PUBLIC_PRICING_PLAN_IDS,
  formatPricingDiscountedPrice,
  publicContentDraftSchema,
  type AdminPublicContentSettingsV1,
  type PublicContentDraftV1,
  type PublicContentSettingsV1,
} from '../../../lib/public-content'
import { SortableMasterDetailList } from '../shared/SortableMasterDetailList'
import { AdminToast } from '../shared/AdminToast'
import { contentEditorCopy as editorText } from '../../../copy/zh-CN/public-content-editor'
import { pricingEditorCopy } from '../../../copy/zh-CN/pricing-content'
import { contentChanges, contentField, contentFieldHelp, masterSelectionIds, selectionAfterDelete, publishedContentUrl, taskForPath, type ContentTask } from './public-content-editor'
import PublicContentWorkspace from './PublicContentWorkspace'
import PurchaseImageField from './PurchaseImageField'
import DeliveryPresets from './DeliveryPresets'
import PricingPresentationEditor from './PricingPresentationEditor'

type EditSettings = (updater: (draft: AdminPublicContentSettingsV1) => void) => void
type FieldErrors = Record<string, string>

const ValidationContext = createContext<{
  fieldErrors: FieldErrors
  focusPath: string | null
  uploading: boolean
  clearFieldError: (path: string) => void
  onUploadingChange: (uploading: boolean) => void
}>({ fieldErrors: {}, focusPath: null, uploading: false, clearFieldError: () => undefined, onUploadingChange: () => undefined })

export default function PublicContentSettingsSection() {
  const client = useQueryClient()
  const [settings, setSettings] = useState<AdminPublicContentSettingsV1 | null>(null)
  const [published, setPublished] = useState<AdminPublicContentSettingsV1 | null>(null)
  const [activeTask, setActiveTask] = useState<ContentTask>('plans')
  const [visited, setVisited] = useState<ContentTask[]>(['plans'])
  const [review, setReview] = useState(false)
  const [saving, setSaving] = useState(false)
  const [uploads, setUploads] = useState(0)
  const onUploadingChange = (uploading: boolean) => setUploads((count) => count + (uploading ? 1 : -1))
  const [conflict, setConflict] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [focusPath, setFocusPath] = useState<string | null>(null)
  const [writeError, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const apply = useCallback((data: { settings?: AdminPublicContentSettingsV1 }) => {
    if (!data.settings) throw new Error(copy.publicContent.admin_load_failed)
    setSettings(data.settings); setPublished(data.settings); setConflict(false); setFieldErrors({}); setFocusPath(null)
  }, [])
  const query = useAdminDraftQuery('public-content', '/api/admin/public-content', apply)
  const loading = query.isFetching
  const error = writeError ?? query.error?.message
  const load = () => { setError(null); setNotice(null); return query.load() }
  const edit: EditSettings = (updater) => {
    setSettings((current) => {
      if (!current) return current
      const next = structuredClone(current)
      updater(next)
      return next
    })
    setNotice(null)
  }

  const changes = settings && published ? contentChanges(published, settings) : []
  const dirty = changes.length > 0
  const changedTasks = [...new Set(changes.map((change) => editorText.tasks[change.task]))].join('、')
  const openTask = (task: ContentTask) => {
    setActiveTask(task)
    setVisited((current) => current.includes(task) ? current : [...current, task])
    setReview(false)
    setFocusPath(null)
  }
  const locate = (path: string) => {
    openTask(taskForPath(path))
    window.setTimeout(() => setFocusPath(path), 0)
    focusValidationTarget(path.replace(/\.display_price$/, '.original_price'))
  }

  useEffect(() => {
    if (!dirty) return
    const protectDraft = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', protectDraft)
    return () => window.removeEventListener('beforeunload', protectDraft)
  }, [dirty])

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!settings || uploads > 0 || saving || conflict) return
    setError(null)
    setNotice(null)
    const parsed = publicContentDraftSchema.safeParse(toDraft(settings))
    if (!parsed.success) {
      const nextErrors = issuesToFieldErrors(parsed.error.issues)
      const firstIssuePath = parsed.error.issues[0]?.path.map(String) ?? []
      const firstPath = firstIssuePath.join('.')
      const firstTarget = issueTargetPath(firstIssuePath)
      setFieldErrors(nextErrors)
      locate(firstPath)
      focusValidationTarget(firstTarget)
      return
    }
    setFieldErrors({})
    setFocusPath(null)
    setSaving(true)
    try {
      const data = await adminApiJson<{ settings?: AdminPublicContentSettingsV1 }>('/api/admin/public-content', {
        method: 'PUT',
        json: { ...parsed.data, expected_revision: settings.revision },
        fallbackMessage: copy.publicContent.admin_save_failed,
      })
      if (!data.settings) throw new Error(copy.publicContent.admin_save_failed)
      await query.write(data)
      void client.invalidateQueries({ queryKey: ['public', 'content'], exact: true })
      setSettings(data.settings)
      setPublished(data.settings)
      setConflict(false)
      setNotice(editorText.published(data.settings.revision, changedTasks || copy.publicContent.admin_nav))
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) {
        setConflict(true)
        setError(copy.publicContent.admin_conflict)
      } else {
        setError((caught as Error).message || copy.publicContent.validation_invalid)
      }
    } finally {
      setSaving(false)
    }
  }

  if (loading) return <SectionLoader label={copy.publicContent.admin_loading} />

  if (!settings) {
    return (
      <section className="tool-panel p-5 sm:p-6">
        {error && <div className="tool-alert tool-alert--error" role="alert">{error}</div>}
        <button type="button" onClick={() => void load()} className="tool-secondary-action mt-4">{copy.publicContent.admin_reload}</button>
      </section>
    )
  }

  const clearFieldError = (path: string) => {
    setFieldErrors((current) => {
      if (!current[path]) return current
      const next = { ...current }
      delete next[path]
      return next
    })
  }

  const reload = () => {
    if (dirty && !window.confirm(copy.publicContent.admin_discard_confirm)) return
    void load()
  }

  return (
    <ValidationContext.Provider value={{ fieldErrors, focusPath, uploading: uploads > 0, clearFieldError, onUploadingChange }}>
    <form noValidate onSubmit={save} className="admin-settings public-content-settings space-y-5">
      <section className={error || notice ? 'admin-settings-heading' : 'sr-only'}>
        <h2 className="sr-only">{copy.publicContent.admin_title}</h2>
        <p className="sr-only">{copy.publicContent.admin_description}</p>
        {error && <div className="tool-alert tool-alert--error mt-4" role="alert">{error}</div>}
        {notice && <AdminToast message={notice} onDismiss={() => setNotice(null)} />}
      </section>

      {Object.keys(fieldErrors).length > 0 && <div className="tool-alert tool-alert--error"><p>{editorText.validation_summary}</p><ul>{Object.entries(fieldErrors).map(([path, message]) => <li key={path}><button type="button" className="min-h-11 text-left underline" onClick={() => locate(path)}>{contentField(path, settings).label}：{message}</button></li>)}</ul></div>}
      <PublicContentWorkspace settings={settings} activeTask={activeTask} onTask={openTask} onLocate={locate} changes={changes} review={review} onReview={setReview} disabled={saving}>
        <fieldset disabled={saving} className="min-w-0">
          <legend className="sr-only">{copy.publicContent.admin_title}</legend>
          {visited.map((task) => <div key={task} hidden={activeTask !== task} className="space-y-5" role="region" aria-label={editorText.tasks[task]}>
            {task === 'qq' && <QqEditor settings={settings} edit={edit} />}
            {task === 'purchase' && <><PurchaseEditor settings={settings} edit={edit} /><PricingEditor settings={settings} edit={edit} mode="purchase" /></>}
            {task === 'faq' && <FaqEditor settings={settings} edit={edit} />}
            {(task === 'plans' || task === 'comparison') && <PricingEditor settings={settings} edit={edit} mode={task} />}
            {task === 'gift' && <GiftEditor settings={settings} edit={edit} />}
            {task === 'presentation' && <PricingPageEditor settings={settings} edit={edit} />}
            {task === 'thanks' && <ThanksEditor settings={settings} edit={edit} />}
          </div>)}
        </fieldset>
      </PublicContentWorkspace>

      <div className="admin-savebar"><div className="public-content-publish-summary"><p className="text-sm font-medium">{dirty ? editorText.change_count(changes.length) : editorText.synced}</p><p className="mt-1 text-xs leading-5 text-ink-muted">{dirty ? editorText.publish_scope(changedTasks) : editorText.all_drafts}</p></div>
        <button type="button" onClick={() => setReview(true)} className="tool-secondary-action">{editorText.review}</button>
        <button type="submit" disabled={saving || uploads > 0 || conflict} className="tool-primary-action">
          {uploads > 0 ? copy.publicContent.admin_image_uploading : saving ? copy.publicContent.admin_saving : copy.publicContent.admin_save}
        </button>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-ink-muted">
        {settings.updated_at && <span>{copy.publicContent.admin_updated_at}{new Date(settings.updated_at).toLocaleString('zh-CN')}</span>}
        <button type="button" onClick={reload} disabled={saving || uploads > 0} className="tool-secondary-action">
          {conflict ? copy.publicContent.admin_reload_online : copy.publicContent.admin_reload}
        </button>
      </div>
    </form>
    </ValidationContext.Provider>
  )
}

function QqEditor({ settings, edit }: { settings: PublicContentSettingsV1; edit: EditSettings }) {
  return (
    <EditorPanel title={copy.publicContent.admin_tab_qq} description={copy.publicContent.admin_qq_description}>
      <div className="admin-settings-fields">
        <TextField path="qq_group.name" id="public-content-qq-name" label={copy.publicContent.admin_qq_name} value={settings.qq_group.name} maxLength={80} onChange={(value) => edit((next) => { next.qq_group.name = value })} />
        <TextField path="qq_group.number" id="public-content-qq-number" label={copy.publicContent.admin_qq_number} value={settings.qq_group.number} maxLength={12} inputMode="numeric" onChange={(value) => edit((next) => { next.qq_group.number = value })} />
        <TextField path="qq_group.link_label" id="public-content-qq-label" label={copy.publicContent.admin_qq_link_label} value={settings.qq_group.link_label} maxLength={80} onChange={(value) => edit((next) => { next.qq_group.link_label = value })} />
        <TextField path="qq_group.join_url" id="public-content-qq-url" label={copy.publicContent.admin_qq_url} value={settings.qq_group.join_url} maxLength={2048} type="url" onChange={(value) => edit((next) => { next.qq_group.join_url = value })} />
      </div>
    </EditorPanel>
  )
}

function PurchaseEditor({ settings, edit }: { settings: PublicContentSettingsV1; edit: EditSettings }) {
  const { clearFieldError } = useContext(ValidationContext)
  return <>
    <EditorPanel title={editorText.delivery_presets} description={editorText.delivery_scope}>
      <DeliveryPresets value={settings.pricing.presentation.purchase} onChange={(update) => {
        clearFieldError('pricing.presentation.purchase.delivery_title')
        clearFieldError('pricing.presentation.purchase.delivery_help')
        edit((next) => update(next.pricing.presentation.purchase))
      }} />
    </EditorPanel>
    <EditorPanel title={editorText.purchase_primary} description={copy.publicContent.admin_purchase_instructions_help}>
      <div className="space-y-5">
        <TextareaField path="cdk_purchase.instructions" id="purchase-instructions" label={copy.publicContent.admin_purchase_instructions} value={settings.cdk_purchase.instructions} maxLength={2000} required={false} onChange={(value) => edit((next) => { next.cdk_purchase.instructions = value })} />
        <details><summary className="public-content-disclosure">{editorText.purchase_flow_copy}</summary><div className="mt-4 space-y-4">{(['purchase_flow', 'purchase_terms', 'purchase_unavailable'] as const).map((key) => <TextareaField key={key} path={`pricing.presentation.cards.${key}`} id={`pricing-purchase-${key}`} label={pricingEditorCopy.fields[key]} value={settings.pricing.presentation.cards[key]} maxLength={4000} onChange={(value) => edit((next) => { next.pricing.presentation.cards[key] = value })} />)}</div></details>
        <details><summary className="public-content-disclosure">{editorText.general_product}</summary><div className="mt-4">
        <TextField
          path="cdk_purchase.xianyu_url"
          id="public-content-xianyu-url"
          label={copy.publicContent.admin_xianyu_url}
          value={settings.cdk_purchase.xianyu_url}
          maxLength={2048}
          type="url"
          required={false}
          onChange={(value) => edit((next) => { next.cdk_purchase.xianyu_url = value })}
        />
        <PurchaseMediaFields prefix="cdk_purchase" media={settings.cdk_purchase} onChange={(field, value) => edit((next) => { next.cdk_purchase[field] = value })} />
        </div></details>
      </div>
    </EditorPanel>
  </>
}

function PurchaseMediaFields({ prefix, media, onChange }: {
  prefix: string
  media: { share_image_url: string }
  onChange: (field: 'share_image_url', value: string) => void
}) {
  const { onUploadingChange } = useContext(ValidationContext)
  return <div className="my-4 space-y-3">
    <PurchaseImageField label={copy.publicContent.admin_share_image_url} value={media.share_image_url} onChange={(value) => onChange('share_image_url', value)} onUploadingChange={onUploadingChange}>
      <TextField path={`${prefix}.share_image_url`} id={`${prefix}-share_image_url`} label={copy.publicContent.admin_image_url} value={media.share_image_url} maxLength={2048} required={false} onChange={(value) => onChange('share_image_url', value)} />
    </PurchaseImageField>
    <p className="text-sm leading-6 text-ink-secondary">{copy.publicContent.admin_purchase_media_help}</p>
    <p className="text-sm leading-6 text-ink-secondary">{copy.publicContent.admin_image_url_help}</p>
  </div>
}

function FaqEditor({ settings, edit }: { settings: PublicContentSettingsV1; edit: EditSettings }) {
  const { focusPath } = useContext(ValidationContext)
  const itemSelectionIds = masterSelectionIds(settings.faq.items)
  const [selectedId, setSelectedId] = useSelectedId(itemSelectionIds)
  const selectedIndex = itemSelectionIds.indexOf(selectedId ?? '')
  const selected = selectedIndex >= 0 ? settings.faq.items[selectedIndex] : null

  useEffect(() => {
    const index = validationArrayIndex(focusPath, 'faq.items')
    if (index !== null && itemSelectionIds[index]) setSelectedId(itemSelectionIds[index])
  }, [focusPath])

  const addItem = () => {
    const id = newId('faq')
    edit((next) => { next.faq.items.push({ id, question: '', answer: '', action: 'none' }) })
    setSelectedId(id)
  }

  const deleteSelected = () => {
    if (selectedIndex < 0) return
    const nextSelected = selectionAfterDelete(itemSelectionIds, selectedIndex)
    edit((next) => { next.faq.items.splice(selectedIndex, 1) })
    setSelectedId(nextSelected)
  }

  return (
    <>
      <details className="tool-panel p-4"><summary className="public-content-disclosure">{editorText.page_details}</summary><div className="mt-4">
        <PageFields prefix="faq" page={settings.faq} edit={(field, value) => edit((next) => { next.faq[field] = value })} />
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <TextField path="faq.cta_heading" id="faq-cta-heading" label={copy.publicContent.admin_faq_cta_heading} value={settings.faq.cta_heading} maxLength={120} onChange={(value) => edit((next) => { next.faq.cta_heading = value })} />
          <TextareaField path="faq.cta_body" id="faq-cta-body" label={copy.publicContent.admin_faq_cta_body} value={settings.faq.cta_body} maxLength={1000} onChange={(value) => edit((next) => { next.faq.cta_body = value })} />
        </div>
      </div></details>
      <EditorPanel title={copy.publicContent.admin_faq_items} description={copy.publicContent.admin_list_order_help} action={<CollectionAddAction path="faq.items" count={settings.faq.items.length} limit={PUBLIC_CONTENT_LIMITS.faqItems} label={copy.publicContent.admin_add_faq} onAdd={addItem} />}>
        <SortableMasterDetailList
          items={settings.faq.items.map((item, index) => ({ id: itemSelectionIds[index], title: item.question, description: item.answer }))}
          selectedId={selectedId}
          onSelect={setSelectedId}
          onReorder={(from, to) => edit((next) => { next.faq.items = moveItem(next.faq.items, from, to) })}
          ariaLabel={copy.publicContent.admin_faq_items}
          detail={selected ? (
            <div className="tool-inset p-5">
              <ListActions index={selectedIndex} length={settings.faq.items.length} onMove={(target) => edit((next) => { next.faq.items = moveItem(next.faq.items, selectedIndex, target) })} onDelete={deleteSelected} />
              <div className="mt-4 grid gap-4">
                <TextField path={`faq.items.${selectedIndex}.question`} id={`faq-question-${selected.id}`} label={copy.publicContent.admin_question} value={selected.question} maxLength={160} onChange={(value) => edit((next) => { next.faq.items[selectedIndex].question = value })} />
                <TextareaField path={`faq.items.${selectedIndex}.answer`} id={`faq-answer-${selected.id}`} label={copy.publicContent.admin_answer} value={selected.answer} maxLength={4000} onChange={(value) => edit((next) => { next.faq.items[selectedIndex].answer = value })} />
                <label className="flex min-h-11 items-center gap-3 text-sm font-medium text-ink-secondary">
                  <input type="checkbox" checked={selected.action === 'qq_group'} onChange={(event) => edit((next) => { next.faq.items[selectedIndex].action = event.currentTarget.checked ? 'qq_group' : 'none' })} className="h-4 w-4 accent-brand-600" />
                  {copy.publicContent.admin_show_qq_action}
                </label>
              </div>
            </div>
          ) : <EmptyDetail />}
        />
      </EditorPanel>
    </>
  )
}

function PricingEditor({ settings, edit, mode }: { settings: PublicContentSettingsV1; edit: EditSettings; mode: 'plans' | 'comparison' | 'purchase' }) {
  const { focusPath, uploading } = useContext(ValidationContext)
  const [selectedPlan, setSelectedPlan] = useState<string>('single_account_monthly')
  useEffect(() => {
    if (focusPath?.startsWith('pricing.plans.')) setSelectedPlan(focusPath.split('.')[2])
    if (focusPath?.startsWith('pricing.presentation.purchase_labels.')) setSelectedPlan(focusPath.split('.')[3])
    if (focusPath?.startsWith('pricing.lifetime_upgrade') || focusPath?.startsWith('pricing.presentation.upgrade')) setSelectedPlan('lifetime_upgrade')
  }, [focusPath])
  const disclosureIds = settings.pricing.disclosures.map((_item, index) => `disclosure-${index}`)
  const [selectedDisclosureId, setSelectedDisclosureId] = useSelectedId(disclosureIds)
  const selectedDisclosureIndex = disclosureIds.indexOf(selectedDisclosureId ?? '')
  const selectedDisclosure = selectedDisclosureIndex >= 0 ? settings.pricing.disclosures[selectedDisclosureIndex] : null
  const comparisonSelectionIds = masterSelectionIds(settings.pricing.comparison_rows)
  const [selectedComparisonId, setSelectedComparisonId] = useSelectedId(comparisonSelectionIds)
  const selectedComparisonIndex = comparisonSelectionIds.indexOf(selectedComparisonId ?? '')
  const selectedComparison = selectedComparisonIndex >= 0 ? settings.pricing.comparison_rows[selectedComparisonIndex] : null

  useEffect(() => {
    const disclosureIndex = validationArrayIndex(focusPath, 'pricing.disclosures')
    if (disclosureIndex !== null && settings.pricing.disclosures[disclosureIndex] !== undefined) {
      setSelectedDisclosureId(`disclosure-${disclosureIndex}`)
    }
    const comparisonIndex = validationArrayIndex(focusPath, 'pricing.comparison_rows')
    if (comparisonIndex !== null && comparisonSelectionIds[comparisonIndex]) {
      setSelectedComparisonId(comparisonSelectionIds[comparisonIndex])
    }
  }, [focusPath])

  const addDisclosure = () => {
    const index = settings.pricing.disclosures.length
    edit((next) => { next.pricing.disclosures.push('') })
    setSelectedDisclosureId(`disclosure-${index}`)
  }

  const deleteDisclosure = () => {
    if (selectedDisclosureIndex < 0) return
    const remainingLength = settings.pricing.disclosures.length - 1
    const nextIndex = Math.min(selectedDisclosureIndex, remainingLength - 1)
    edit((next) => { next.pricing.disclosures.splice(selectedDisclosureIndex, 1) })
    setSelectedDisclosureId(nextIndex >= 0 ? `disclosure-${nextIndex}` : null)
  }

  const addComparison = () => {
    const id = newId('comparison')
    edit((next) => {
      next.pricing.comparison_rows.push({
        id,
        feature: '',
        ...Object.fromEntries(PUBLIC_PRICING_PLAN_IDS.map((planId) => [planId, ''])),
      } as typeof next.pricing.comparison_rows[number])
    })
    setSelectedComparisonId(id)
  }

  const deleteComparison = () => {
    if (selectedComparisonIndex < 0) return
    const nextSelected = selectionAfterDelete(comparisonSelectionIds, selectedComparisonIndex)
    edit((next) => { next.pricing.comparison_rows.splice(selectedComparisonIndex, 1) })
    setSelectedComparisonId(nextSelected)
  }

  return (
    <>
      {mode === 'plans' && <>
      <div className="tool-panel p-4"><label htmlFor="public-content-plan" className="mb-2 block text-sm font-medium">{editorText.plan_select}</label><select id="public-content-plan" className="tool-field" disabled={uploading} value={selectedPlan} onChange={(event) => setSelectedPlan(event.currentTarget.value)}>{PUBLIC_PRICING_PLAN_IDS.map((id) => <option key={id} value={id}>{settings.pricing.plans[id].label}</option>)}<option value="lifetime_upgrade">{editorText.upgrade_option}</option></select><p className="mt-3 text-sm leading-6 text-ink-secondary">{editorText.price_help}</p>{selectedPlan !== 'free_preview' && <a href={publishedContentUrl('plans', selectedPlan === 'lifetime_upgrade' ? 'pricing.lifetime_upgrade' : `pricing.plans.${selectedPlan}`)} target="_blank" rel="noopener noreferrer" className="tool-secondary-action mt-3">{editorText.online_purchase}</a>}</div>
      {selectedPlan !== 'lifetime_upgrade' && <EditorPanel title={copy.publicContent.admin_pricing_plans}>
        <div>
          {PUBLIC_PRICING_PLAN_IDS.filter((id) => id === selectedPlan).map((planId) => {
            const plan = settings.pricing.plans[planId]
            return (
              <fieldset key={planId} className="tool-inset p-4">
                <legend className="px-2 text-base font-semibold text-ink-primary">{plan.label}</legend>
                <div className="grid gap-4">
                    <TextField
                      path={`pricing.plans.${planId}.original_price`}
                      id={`${planId}-original-price`}
                      label={copy.publicContent.admin_plan_original_price}
                      value={plan.original_price}
                      maxLength={40}
                      onChange={(value) => edit((next) => {
                        const target = next.pricing.plans[planId]
                        target.original_price = value
                        target.display_price = formatPricingDiscountedPrice(value, target.discount_fold)
                      })}
                    />
                  <div className="grid gap-4 sm:grid-cols-2">
                    <TextField
                      path={`pricing.plans.${planId}.discount_fold`}
                      id={`${planId}-discount-fold`}
                      label={copy.publicContent.admin_plan_discount_fold}
                      value={String(plan.discount_fold)}
                      maxLength={2}
                      type="number"
                      inputMode="numeric"
                      onChange={(value) => edit((next) => {
                        const target = next.pricing.plans[planId]
                        const parsed = value.trim() === '' ? Number.NaN : Number(value)
                        target.discount_fold = parsed
                        target.display_price = formatPricingDiscountedPrice(target.original_price, parsed)
                      })}
                    />
                    <div className="flex items-end">
                      <p className="w-full rounded-md border border-surface-3 bg-surface-1 px-3 py-2.5 text-sm leading-6 text-ink-secondary">
                        <span className="font-medium text-ink-primary">{copy.publicContent.admin_plan_effective_price}</span>
                        <span className="ml-2 tabular-nums text-brand-400">{plan.display_price}</span>
                      </p>
                    </div>
                  </div>
                  {planId !== 'free_preview' && <>
                    <TextField path={`pricing.plans.${planId}.purchase_url`} id={`${planId}-purchase-url`} label={copy.publicContent.admin_plan_purchase_url} value={plan.purchase_url} maxLength={2048} type="url" required={false} onChange={(value) => edit((next) => { next.pricing.plans[planId].purchase_url = value })} />
                    <PurchaseMediaFields prefix={`pricing.plans.${planId}`} media={plan} onChange={(field, value) => edit((next) => { next.pricing.plans[planId][field] = value })} />
                  </>}
                  <details><summary className="public-content-disclosure">{editorText.plan_details}</summary><div className="mt-4 space-y-4">
                  <TextField path={`pricing.plans.${planId}.label`} id={`${planId}-label`} label={copy.publicContent.admin_plan_label} value={plan.label} maxLength={80} onChange={(value) => edit((next) => { next.pricing.plans[planId].label = value })} />
                  <TextField path={`pricing.plans.${planId}.badge`} id={`${planId}-badge`} label={copy.publicContent.admin_plan_badge} value={plan.badge} maxLength={40} onChange={(value) => edit((next) => { next.pricing.plans[planId].badge = value })} />
                  <TextareaField path={`pricing.plans.${planId}.audience`} id={`${planId}-audience`} label={copy.publicContent.admin_plan_audience} value={plan.audience} maxLength={500} onChange={(value) => edit((next) => { next.pricing.plans[planId].audience = value })} />
                  <TextareaField path={`pricing.plans.${planId}.summary`} id={`${planId}-summary`} label={copy.publicContent.admin_plan_summary} value={plan.summary} maxLength={1000} onChange={(value) => edit((next) => { next.pricing.plans[planId].summary = value })} />
                  <TextareaField path={`pricing.plans.${planId}.account_scope`} id={`${planId}-scope`} label={copy.publicContent.admin_plan_scope} value={plan.account_scope} maxLength={500} onChange={(value) => edit((next) => { next.pricing.plans[planId].account_scope = value })} />
                  {planId !== 'free_preview' && <TextField path={`pricing.presentation.purchase_labels.${planId}`} id={`${planId}-purchase-label`} label={editorText.plan_button} value={settings.pricing.presentation.purchase_labels[planId]} maxLength={4000} onChange={(value) => edit((next) => { next.pricing.presentation.purchase_labels[planId] = value })} />}
                  </div></details>
                </div>
              </fieldset>
            )
          })}
        </div>
      </EditorPanel>}
      {selectedPlan === 'lifetime_upgrade' && <><EditorPanel title={copy.publicContent.admin_lifetime_upgrade} description={copy.publicContent.admin_lifetime_upgrade_description}>
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField path="pricing.lifetime_upgrade.service_fee" id="lifetime-upgrade-service-fee" label={copy.publicContent.admin_lifetime_upgrade_service_fee} value={settings.pricing.lifetime_upgrade.service_fee} maxLength={40} onChange={(value) => edit((next) => { next.pricing.lifetime_upgrade.service_fee = value })} />
          <TextField path="pricing.lifetime_upgrade.purchase_url" id="lifetime-upgrade-purchase-url" label={copy.publicContent.admin_lifetime_upgrade_purchase_url} value={settings.pricing.lifetime_upgrade.purchase_url} maxLength={2048} type="url" required={false} onChange={(value) => edit((next) => { next.pricing.lifetime_upgrade.purchase_url = value })} />
        </div>
        <PurchaseMediaFields prefix="pricing.lifetime_upgrade" media={settings.pricing.lifetime_upgrade} onChange={(field, value) => edit((next) => { next.pricing.lifetime_upgrade[field] = value })} />
      </EditorPanel><PricingCopyEditor settings={settings} edit={edit} groups={['upgrade']} /></>}
      </>}
      {mode === 'purchase' && <>
      <PricingCopyEditor settings={settings} edit={edit} groups={['purchase', 'redemption']} />
      <EditorPanel title={copy.publicContent.admin_disclosures} description={copy.publicContent.admin_list_order_help} action={<CollectionAddAction path="pricing.disclosures" count={settings.pricing.disclosures.length} limit={PUBLIC_CONTENT_LIMITS.pricingDisclosures} label={copy.publicContent.admin_add_disclosure} onAdd={addDisclosure} />}>
        <TextField path="pricing.policy_heading" id="pricing-policy-heading" label={copy.publicContent.admin_policy_heading} value={settings.pricing.policy_heading} maxLength={120} onChange={(value) => edit((next) => { next.pricing.policy_heading = value })} />
        <div className="mt-4">
          <SortableMasterDetailList
            items={settings.pricing.disclosures.map((item, index) => ({ id: `disclosure-${index}`, title: item }))}
            selectedId={selectedDisclosureId}
            onSelect={setSelectedDisclosureId}
            onReorder={(from, to) => {
              edit((next) => { next.pricing.disclosures = moveItem(next.pricing.disclosures, from, to) })
              setSelectedDisclosureId(`disclosure-${to}`)
            }}
            ariaLabel={copy.publicContent.admin_disclosures}
            detail={selectedDisclosure !== null ? (
              <div className="tool-inset p-5">
                <ListActions
                  index={selectedDisclosureIndex}
                  length={settings.pricing.disclosures.length}
                  onMove={(target) => {
                    edit((next) => { next.pricing.disclosures = moveItem(next.pricing.disclosures, selectedDisclosureIndex, target) })
                    setSelectedDisclosureId(`disclosure-${target}`)
                  }}
                  onDelete={deleteDisclosure}
                />
                <div className="mt-4">
                  <TextareaField path={`pricing.disclosures.${selectedDisclosureIndex}`} id={`pricing-disclosure-${selectedDisclosureIndex}`} label={`${copy.publicContent.admin_disclosures} ${selectedDisclosureIndex + 1}`} value={selectedDisclosure} maxLength={500} onChange={(value) => edit((next) => { next.pricing.disclosures[selectedDisclosureIndex] = value })} />
                </div>
              </div>
            ) : <EmptyDetail />}
          />
        </div>
      </EditorPanel>
      </>}
      {mode === 'comparison' && <EditorPanel title={copy.publicContent.admin_comparison_rows} description={copy.publicContent.admin_list_order_help} action={<CollectionAddAction path="pricing.comparison_rows" count={settings.pricing.comparison_rows.length} limit={PUBLIC_CONTENT_LIMITS.pricingComparisonRows} label={copy.publicContent.admin_add_comparison} onAdd={addComparison} />}>
        <TextField path="pricing.comparison_heading" id="pricing-comparison-heading" label={copy.publicContent.admin_comparison_heading} value={settings.pricing.comparison_heading} maxLength={120} onChange={(value) => edit((next) => { next.pricing.comparison_heading = value })} />
        <div className="mt-4">
          <SortableMasterDetailList
            items={settings.pricing.comparison_rows.map((row, index) => ({ id: comparisonSelectionIds[index], title: row.feature, description: PUBLIC_PRICING_PLAN_IDS.map((planId) => row[planId] ?? '').filter(Boolean).join(' / ') }))}
            selectedId={selectedComparisonId}
            onSelect={setSelectedComparisonId}
            onReorder={(from, to) => edit((next) => { next.pricing.comparison_rows = moveItem(next.pricing.comparison_rows, from, to) })}
            ariaLabel={copy.publicContent.admin_comparison_rows}
            detail={selectedComparison ? (
              <div className="tool-inset p-5">
                <ListActions index={selectedComparisonIndex} length={settings.pricing.comparison_rows.length} onMove={(target) => edit((next) => { next.pricing.comparison_rows = moveItem(next.pricing.comparison_rows, selectedComparisonIndex, target) })} onDelete={deleteComparison} />
                {(selectedComparison.availability === 'skland_attendance' || selectedComparison.id === ATTENDANCE_COMPARISON_ID) && <p className="mt-4 text-sm leading-6 text-ink-secondary">{editorText.comparison_gift_help}</p>}
                <div className="mt-4 grid gap-4">
                  <TextField path={`pricing.comparison_rows.${selectedComparisonIndex}.feature`} id={`comparison-feature-${selectedComparison.id}`} label={copy.publicContent.admin_feature_name} value={selectedComparison.feature} maxLength={120} onChange={(value) => edit((next) => { next.pricing.comparison_rows[selectedComparisonIndex].feature = value })} />
                  <div className="grid gap-4 lg:grid-cols-2">
                    {PUBLIC_PRICING_PLAN_IDS.map((planId) => {
                      const plan = settings.pricing.plans[planId]
                      return <TextareaField
                        key={planId}
                        path={`pricing.comparison_rows.${selectedComparisonIndex}.${planId}`}
                        id={`comparison-${planId}-${selectedComparison.id}`}
                        label={plan.label}
                        value={selectedComparison[planId] ?? ''}
                        maxLength={1000}
                        onChange={(value) => edit((next) => { next.pricing.comparison_rows[selectedComparisonIndex][planId] = value })}
                      />
                    })}
                  </div>
                </div>
              </div>
            ) : <EmptyDetail />}
          />
        </div>
      </EditorPanel>}
    </>
  )
}

function GiftEditor({ settings, edit }: { settings: PublicContentSettingsV1; edit: EditSettings }) {
  return <>
    <PricingCopyEditor settings={settings} edit={edit} groups={['attendance_gift']} />
    <details className="tool-panel p-4">
      <summary className="public-content-disclosure">{editorText.gift_profile_copy}</summary>
      <div className="mt-4 space-y-4">
        {Object.entries(settings.pricing.presentation.account).filter(([key]) => key.startsWith('attendance_')).map(([key, value]) => <TextareaField
          key={key} path={`pricing.presentation.account.${key}`} id={`pricing-attendance-${key}`}
          label={pricingEditorCopy.fields[key as keyof typeof pricingEditorCopy.fields]} value={value} maxLength={4000}
          onChange={(value) => edit((next) => { next.pricing.presentation.account[key as keyof typeof next.pricing.presentation.account] = value })}
        />)}
      </div>
    </details>
  </>
}

function PricingPageEditor({ settings, edit }: { settings: PublicContentSettingsV1; edit: EditSettings }) {
  return <>
    <details className="tool-panel p-4">
      <summary className="public-content-disclosure">{editorText.page_details}</summary>
      <div className="mt-4"><PageFields prefix="pricing" page={settings.pricing} edit={(field, value) => edit((next) => { next.pricing[field] = value })} /></div>
    </details>
    <PricingCopyEditor settings={settings} edit={edit} groups={['choice', 'cards', 'evidence', 'story', 'account']} />
    <details className="tool-panel p-4">
      <summary className="public-content-disclosure">{copy.publicContent.admin_support_heading}</summary>
      <div className="mt-4 space-y-4">
        <TextField path="pricing.support_heading" id="pricing-support-heading" label={copy.publicContent.admin_support_heading} value={settings.pricing.support_heading} maxLength={120} onChange={(value) => edit((next) => { next.pricing.support_heading = value })} />
        <TextareaField path="pricing.support_body" id="pricing-support-body" label={copy.publicContent.admin_support_body} value={settings.pricing.support_body} maxLength={1000} onChange={(value) => edit((next) => { next.pricing.support_body = value })} />
      </div>
    </details>
  </>
}

function PricingCopyEditor({ settings, edit, groups }: { settings: PublicContentSettingsV1; edit: EditSettings; groups: Array<keyof PublicContentSettingsV1['pricing']['presentation']> }) {
  const { focusPath } = useContext(ValidationContext)
  return <PricingPresentationEditor value={settings.pricing.presentation} groups={groups} focusPath={focusPath} onChange={(update) => edit((next) => update(next.pricing.presentation))} renderField={(field) => <TextareaField {...field} id={field.path.replace(/\./g, '-')} maxLength={4000} />} />
}

function ThanksEditor({ settings, edit }: { settings: PublicContentSettingsV1; edit: EditSettings }) {
  const { focusPath } = useContext(ValidationContext)
  const sectionSelectionIds = masterSelectionIds(settings.thanks.sections)
  const [selectedSectionId, setSelectedSectionId] = useSelectedId(sectionSelectionIds)
  const selectedSectionIndex = sectionSelectionIds.indexOf(selectedSectionId ?? '')
  const selectedSection = selectedSectionIndex >= 0 ? settings.thanks.sections[selectedSectionIndex] : null

  useEffect(() => {
    const index = validationArrayIndex(focusPath, 'thanks.sections')
    if (index !== null && sectionSelectionIds[index]) setSelectedSectionId(sectionSelectionIds[index])
  }, [focusPath])

  const addSection = () => {
    const id = newId('section')
    edit((next) => { next.thanks.sections.push({ id, heading: '', intro: '', entries: [] }) })
    setSelectedSectionId(id)
  }

  const deleteSection = () => {
    if (selectedSectionIndex < 0) return
    const nextSelected = selectionAfterDelete(sectionSelectionIds, selectedSectionIndex)
    edit((next) => { next.thanks.sections.splice(selectedSectionIndex, 1) })
    setSelectedSectionId(nextSelected)
  }

  return (
    <>
      <EditorPanel title={copy.publicContent.admin_tab_thanks}>
        <PageFields prefix="thanks" page={settings.thanks} edit={(field, value) => edit((next) => { next.thanks[field] = value })} />
      </EditorPanel>
      <EditorPanel title={copy.publicContent.admin_thanks_sections} description={copy.publicContent.admin_list_order_help} action={<CollectionAddAction path="thanks.sections" count={settings.thanks.sections.length} limit={PUBLIC_CONTENT_LIMITS.thanksSections} label={copy.publicContent.admin_add_section} onAdd={addSection} />}>
        <SortableMasterDetailList
          items={settings.thanks.sections.map((section, index) => ({ id: sectionSelectionIds[index], title: section.heading, description: section.intro, meta: `${section.entries.length} ${copy.publicContent.admin_entries}` }))}
          selectedId={selectedSectionId}
          onSelect={setSelectedSectionId}
          onReorder={(from, to) => edit((next) => { next.thanks.sections = moveItem(next.thanks.sections, from, to) })}
          ariaLabel={copy.publicContent.admin_thanks_sections}
          detail={selectedSection ? (
            <ThanksSectionDetail
              key={selectedSectionId}
              section={selectedSection}
              sectionIndex={selectedSectionIndex}
              sectionCount={settings.thanks.sections.length}
              edit={edit}
              onMoveSection={(target) => edit((next) => { next.thanks.sections = moveItem(next.thanks.sections, selectedSectionIndex, target) })}
              onDeleteSection={deleteSection}
            />
          ) : <EmptyDetail />}
        />
      </EditorPanel>
    </>
  )
}

function ThanksSectionDetail({ section, sectionIndex, sectionCount, edit, onMoveSection, onDeleteSection }: {
  section: PublicContentSettingsV1['thanks']['sections'][number]
  sectionIndex: number
  sectionCount: number
  edit: EditSettings
  onMoveSection: (target: number) => void
  onDeleteSection: () => void
}) {
  const { focusPath } = useContext(ValidationContext)
  const entrySelectionIds = masterSelectionIds(section.entries)
  const [selectedEntryId, setSelectedEntryId] = useSelectedId(entrySelectionIds)
  const selectedEntryIndex = entrySelectionIds.indexOf(selectedEntryId ?? '')
  const selectedEntry = selectedEntryIndex >= 0 ? section.entries[selectedEntryIndex] : null

  useEffect(() => {
    const index = validationArrayIndex(focusPath, `thanks.sections.${sectionIndex}.entries`)
    if (index !== null && entrySelectionIds[index]) setSelectedEntryId(entrySelectionIds[index])
  }, [focusPath, sectionIndex])

  const addEntry = () => {
    const id = newId('entry')
    edit((next) => { next.thanks.sections[sectionIndex].entries.push({ id, name: '', description: '', url: '', avatar_url: '' }) })
    setSelectedEntryId(id)
  }

  const deleteEntry = () => {
    if (selectedEntryIndex < 0) return
    const nextSelected = selectionAfterDelete(entrySelectionIds, selectedEntryIndex)
    edit((next) => { next.thanks.sections[sectionIndex].entries.splice(selectedEntryIndex, 1) })
    setSelectedEntryId(nextSelected)
  }

  return (
    <div className="tool-inset p-5">
      <ListActions index={sectionIndex} length={sectionCount} onMove={onMoveSection} onDelete={onDeleteSection} />
      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <TextField path={`thanks.sections.${sectionIndex}.heading`} id={`thanks-heading-${section.id}`} label={copy.publicContent.admin_section_heading} value={section.heading} maxLength={120} onChange={(value) => edit((next) => { next.thanks.sections[sectionIndex].heading = value })} />
        <TextareaField path={`thanks.sections.${sectionIndex}.intro`} id={`thanks-intro-${section.id}`} label={copy.publicContent.admin_section_intro} value={section.intro} maxLength={1000} onChange={(value) => edit((next) => { next.thanks.sections[sectionIndex].intro = value })} />
      </div>
      <div className="mt-6 flex items-center justify-between gap-3 border-t border-surface-3 pt-5">
        <h3 className="text-sm font-semibold text-ink-primary">{copy.publicContent.admin_entries}</h3>
        <CollectionAddAction path={`thanks.sections.${sectionIndex}.entries`} count={section.entries.length} limit={PUBLIC_CONTENT_LIMITS.thanksEntries} label={copy.publicContent.admin_add_entry} onAdd={addEntry} compact />
      </div>
      <div className="mt-3">
        <SortableMasterDetailList
          items={section.entries.map((entry, index) => ({ id: entrySelectionIds[index], title: entry.name, description: entry.description }))}
          selectedId={selectedEntryId}
          onSelect={setSelectedEntryId}
          onReorder={(from, to) => edit((next) => { next.thanks.sections[sectionIndex].entries = moveItem(next.thanks.sections[sectionIndex].entries, from, to) })}
          ariaLabel={copy.publicContent.admin_entries}
          detail={selectedEntry ? (
            <div className="rounded-xl border border-surface-3 p-4">
              <ListActions index={selectedEntryIndex} length={section.entries.length} onMove={(target) => edit((next) => { next.thanks.sections[sectionIndex].entries = moveItem(next.thanks.sections[sectionIndex].entries, selectedEntryIndex, target) })} onDelete={deleteEntry} />
              <div className="mt-4 grid gap-4 md:grid-cols-2">
                <TextField path={`thanks.sections.${sectionIndex}.entries.${selectedEntryIndex}.name`} id={`thanks-name-${selectedEntry.id}`} label={copy.publicContent.admin_entry_name} value={selectedEntry.name} maxLength={120} onChange={(value) => edit((next) => { next.thanks.sections[sectionIndex].entries[selectedEntryIndex].name = value })} />
                <TextField path={`thanks.sections.${sectionIndex}.entries.${selectedEntryIndex}.url`} id={`thanks-url-${selectedEntry.id}`} label={copy.publicContent.admin_entry_url} value={selectedEntry.url} maxLength={2048} type="url" required={false} onChange={(value) => edit((next) => { next.thanks.sections[sectionIndex].entries[selectedEntryIndex].url = value })} />
                <TextField path={`thanks.sections.${sectionIndex}.entries.${selectedEntryIndex}.avatar_url`} id={`thanks-avatar-url-${selectedEntry.id}`} label={copy.publicContent.admin_entry_avatar_url} value={selectedEntry.avatar_url} maxLength={2048} type="url" required={false} onChange={(value) => edit((next) => { next.thanks.sections[sectionIndex].entries[selectedEntryIndex].avatar_url = value })} />
                <div className="md:col-span-2">
                  <TextareaField path={`thanks.sections.${sectionIndex}.entries.${selectedEntryIndex}.description`} id={`thanks-description-${selectedEntry.id}`} label={copy.publicContent.admin_entry_description} value={selectedEntry.description} maxLength={1000} required={false} onChange={(value) => edit((next) => { next.thanks.sections[sectionIndex].entries[selectedEntryIndex].description = value })} />
                </div>
              </div>
            </div>
          ) : <EmptyDetail />}
        />
      </div>
    </div>
  )
}

function PageFields({ prefix, page, edit }: {
  prefix: string
  page: { eyebrow: string; title: string; intro: string }
  edit: (field: 'eyebrow' | 'title' | 'intro', value: string) => void
}) {
  return (
    <div className="admin-settings-fields">
      <TextField path={`${prefix}.eyebrow`} id={`${prefix}-eyebrow`} label={copy.publicContent.admin_page_eyebrow} value={page.eyebrow} maxLength={80} onChange={(value) => edit('eyebrow', value)} />
      <TextField path={`${prefix}.title`} id={`${prefix}-title`} label={copy.publicContent.admin_page_title} value={page.title} maxLength={80} onChange={(value) => edit('title', value)} />
      <div className="admin-settings-wide-field">
        <TextareaField path={`${prefix}.intro`} id={`${prefix}-intro`} label={copy.publicContent.admin_page_intro} value={page.intro} maxLength={1000} onChange={(value) => edit('intro', value)} />
      </div>
    </div>
  )
}

function EditorPanel({ title, description, action, children }: { title: string; description?: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="tool-panel p-5 sm:p-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-base font-semibold text-ink-primary">{title}</h2>
          {description && <p className="mt-1 max-w-3xl text-sm leading-6 text-ink-secondary">{description}</p>}
        </div>
        {action}
      </div>
      <div className="mt-5">{children}</div>
    </section>
  )
}

function TextField({ path, id, label, value, maxLength, onChange, type = 'text', inputMode, required = true }: {
  path: string; id: string; label: string; value: string; maxLength: number; onChange: (value: string) => void; type?: string; inputMode?: React.HTMLAttributes<HTMLInputElement>['inputMode']; required?: boolean
}) {
  const { fieldErrors, clearFieldError } = useContext(ValidationContext)
  const error = fieldErrors[path]
  const errorId = `${id}-error`
  const help = contentFieldHelp(path)
  return (
    <div>
      <label htmlFor={id} className="mb-2 block text-sm font-medium text-ink-secondary">{label}{required && <RequiredMark />}</label>
      <input id={id} data-validation-path={path} value={value} type={type} inputMode={inputMode} maxLength={maxLength} required={required} aria-invalid={Boolean(error)} aria-describedby={[help && `${id}-help`, error && errorId].filter(Boolean).join(' ') || undefined} onChange={(event) => { clearFieldError(path); onChange(event.currentTarget.value) }} className="tool-field" />
      {help && <p id={`${id}-help`} className="mt-1 text-sm text-ink-muted">{help}</p>}
      {error && <p id={errorId} className="mt-1.5 text-sm text-error" role="alert">{error}</p>}
    </div>
  )
}

function TextareaField({ path, id, label, value, maxLength, required = true, help, onChange }: { path: string; id: string; label: string; value: string; maxLength: number; required?: boolean; help?: string; onChange: (value: string) => void }) {
  const { fieldErrors, clearFieldError } = useContext(ValidationContext)
  const error = fieldErrors[path]
  const errorId = `${id}-error`
  const description = [contentFieldHelp(path), help].filter(Boolean).join(' ')
  return (
    <div>
      <label htmlFor={id} className="mb-2 block text-sm font-medium text-ink-secondary">{label}{required && <RequiredMark />}</label>
      <textarea id={id} data-validation-path={path} value={value} maxLength={maxLength} required={required} rows={4} aria-invalid={Boolean(error)} aria-describedby={[description && `${id}-help`, error && errorId].filter(Boolean).join(' ') || undefined} onChange={(event) => { clearFieldError(path); onChange(event.currentTarget.value) }} className="tool-field min-h-28 resize-y" />
      {description && <p id={`${id}-help`} className="mt-1 text-sm text-ink-muted">{description}</p>}
      {error && <p id={errorId} className="mt-1.5 text-sm text-error" role="alert">{error}</p>}
    </div>
  )
}

function CollectionAddAction({ path, count, limit, label, onAdd, compact = false }: {
  path: string
  count: number
  limit: number
  label: string
  onAdd: () => void
  compact?: boolean
}) {
  const { fieldErrors, clearFieldError } = useContext(ValidationContext)
  const reachedLimit = count >= limit
  const error = fieldErrors[path]
  const description = error ?? (reachedLimit ? copy.publicContent.admin_limit_reached(limit) : null)
  const descriptionId = `${path.replace(/\./g, '-')}-collection-error`
  return (
    <div className="text-right">
      <button
        type="button"
        data-validation-path={path}
        disabled={reachedLimit}
        aria-invalid={Boolean(error)}
        aria-describedby={description ? descriptionId : undefined}
        className={`tool-secondary-action ${compact ? 'px-3 text-sm' : ''}`}
        onClick={() => {
          clearFieldError(path)
          onAdd()
        }}
      >
        {label}
      </button>
      {description && <p id={descriptionId} className="mt-1 text-xs text-error" role={error ? 'alert' : undefined}>{description}</p>}
    </div>
  )
}

function RequiredMark() {
  return <><span className="ml-1 text-error" aria-hidden="true">*</span><span className="sr-only">（{copy.publicContent.admin_required}）</span></>
}

function ListActions({ index, length, onMove, onDelete }: { index: number; length: number; onMove: (target: number) => void; onDelete: () => void }) {
  return (
    <div className="admin-list-actions">
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" disabled={index === 0} onClick={() => onMove(index - 1)} className="tool-secondary-action px-3 text-sm">{copy.publicContent.admin_move_up}</button>
        <button type="button" disabled={index === length - 1} onClick={() => onMove(index + 1)} className="tool-secondary-action px-3 text-sm">{copy.publicContent.admin_move_down}</button>
      </div>
      <div className="admin-danger-actions">
        <button type="button" onClick={onDelete} className="tool-danger-action px-3 text-sm">{copy.publicContent.admin_delete}</button>
      </div>
    </div>
  )
}

function EmptyDetail() {
  return <div className="tool-inset border-dashed p-6 text-sm text-ink-muted">{copy.publicContent.admin_select_item}</div>
}

function issuesToFieldErrors(issues: ReadonlyArray<{ path: PropertyKey[]; message: string; code: string }>): FieldErrors {
  const errors: FieldErrors = {}
  for (const issue of issues) {
    const path = issue.path.map(String)
    const target = issueTargetPath(path)
    if (!errors[target]) {
      errors[target] = issue.code === 'custom' && path[path.length - 1] === 'id'
        ? copy.publicContent.admin_duplicate_id
        : issue.message
    }
  }
  return errors
}

function issueTargetPath(path: string[]): string {
  if (path[path.length - 1] !== 'id') return path.join('.') || 'public-content-form'
  let itemIndex = -1
  for (let index = path.length - 1; index >= 0; index -= 1) {
    if (/^\d+$/.test(path[index])) {
      itemIndex = index
      break
    }
  }
  return itemIndex >= 0 ? path.slice(0, itemIndex).join('.') : path.join('.')
}

function validationArrayIndex(path: string | null, prefix: string): number | null {
  if (!path?.startsWith(`${prefix}.`)) return null
  const value = path.slice(prefix.length + 1).split('.')[0]
  return /^\d+$/.test(value) ? Number(value) : null
}

function focusValidationTarget(path: string): void {
  let attempts = 0
  const focus = () => {
    const target = Array.from(document.querySelectorAll<HTMLElement>('[data-validation-path]'))
      .find((element) => element.dataset.validationPath === path)
    if (target) {
      for (let parent = target.parentElement; parent; parent = parent.parentElement) {
        if (parent instanceof HTMLDetailsElement) parent.open = true
      }
      if (target.closest('[hidden]')) {
        attempts += 1
        if (attempts < 8) window.setTimeout(focus, 16)
        return
      }
      target.focus()
      target.scrollIntoView?.({ block: 'center', behavior: 'instant' })
      return
    }
    attempts += 1
    if (attempts < 8) window.setTimeout(focus, 16)
  }
  window.setTimeout(focus, 0)
}

function useSelectedId(ids: string[]): [string | null, (id: string | null) => void] {
  const [selectedId, setSelectedId] = useState<string | null>(() => ids[0] ?? null)
  useEffect(() => {
    if (selectedId && ids.includes(selectedId)) return
    setSelectedId(ids[0] ?? null)
  }, [ids, selectedId])
  return [selectedId, setSelectedId]
}

function moveItem<T>(items: T[], from: number, to: number): T[] {
  if (to < 0 || to >= items.length || from === to) return items
  const next = [...items]
  const [item] = next.splice(from, 1)
  next.splice(to, 0, item)
  return next
}

function newId(prefix: string): string {
  const uuid = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`
  return `${prefix}-${uuid}`
}

function toDraft(settings: PublicContentSettingsV1): PublicContentDraftV1 {
  return {
    cdk_purchase: settings.cdk_purchase,
    qq_group: settings.qq_group,
    faq: settings.faq,
    pricing: settings.pricing,
    thanks: settings.thanks,
  }
}
