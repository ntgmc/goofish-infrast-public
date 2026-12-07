import { contentEditorCopy as text } from '../../../copy/zh-CN/public-content-editor'
import { pricingEditorCopy } from '../../../copy/zh-CN/pricing-content'
import type { PublicContentSettingsV1 } from '../../../lib/public-content'

export type ContentTask = keyof typeof text.tasks
export const CONTENT_TASKS = Object.keys(text.tasks) as ContentTask[]
export type ContentField = { path: string; label: string; task: ContentTask; location: string; value: unknown }
export type ContentChange = ContentField & { before: unknown; after: unknown }

type ContentNode = Record<string, unknown>

export function taskForPath(path: string): ContentTask {
  if (path.startsWith('pricing.plans.') || path.startsWith('pricing.lifetime_upgrade') || path.startsWith('pricing.presentation.upgrade') || path.startsWith('pricing.presentation.purchase_labels')) return 'plans'
  if (path.startsWith('pricing.presentation.attendance_gift') || path.startsWith('pricing.presentation.account.attendance_')) return 'gift'
  if (path.startsWith('pricing.comparison')) return 'comparison'
  if (path.startsWith('pricing.presentation.cards.purchase_') || path.startsWith('cdk_purchase') || path.startsWith('pricing.disclosures') || path.startsWith('pricing.policy_heading') || path.startsWith('pricing.presentation.purchase.') || path.startsWith('pricing.presentation.redemption')) return 'purchase'
  if (path.startsWith('pricing')) return 'presentation'
  if (path.startsWith('faq')) return 'faq'
  if (path.startsWith('thanks')) return 'thanks'
  return 'qq'
}

export function contentField(path: string, settings: PublicContentSettingsV1): Omit<ContentField, 'value'> {
  const keys = path.split('.')
  const key = keys[keys.length - 1]
  const task = taskForPath(path)
  let label: string = text.fields[key as keyof typeof text.fields] ?? key
  const context: string[] = []
  if (keys[0] === 'pricing' && keys[1] === 'presentation') {
    context.push(pricingEditorCopy.groups[keys[2] as keyof typeof pricingEditorCopy.groups])
    for (const part of keys.slice(3)) context.push(/^\d+$/.test(part) ? pricingEditorCopy.item(Number(part)) : pricingEditorCopy.fields[part as keyof typeof pricingEditorCopy.fields] ?? part)
    label = context.pop() ?? label
  } else if (keys[1] === 'plans') {
    context.push(settings.pricing.plans[keys[2] as keyof typeof settings.pricing.plans].label)
    label = text.plan_fields[key as keyof typeof text.plan_fields] ?? label
  } else if (keys[1] === 'lifetime_upgrade') context.push(text.upgrade_option)
  else if (keys[0] === 'faq' && keys[1] === 'items' && keys[2]) context.push(settings.faq.items[Number(keys[2])]?.question || pricingEditorCopy.item(Number(keys[2])))
  else if (keys[1] === 'comparison_rows' && keys[2]) {
    context.push(settings.pricing.comparison_rows[Number(keys[2])]?.feature || pricingEditorCopy.item(Number(keys[2])))
    if (key in settings.pricing.plans) label = settings.pricing.plans[key as keyof typeof settings.pricing.plans].label
  } else if (keys[0] === 'thanks' && keys[1] === 'sections' && keys[2]) {
    const section = settings.thanks.sections[Number(keys[2])]
    context.push(section?.heading || pricingEditorCopy.item(Number(keys[2])))
    if (keys[3] === 'entries' && keys[4]) context.push(section?.entries[Number(keys[4])]?.name || pricingEditorCopy.item(Number(keys[4])))
  } else if (/^\d+$/.test(key)) label = `${text.fields[keys[keys.length - 2] as keyof typeof text.fields] ?? text.list_select} ${Number(key) + 1}`
  return { path, task, label: [...context, label].filter(Boolean).join(' / '), location: text.locations[task] }
}

export function contentFieldHelp(path: string): string | undefined {
  const key = path.split('.').pop()!
  if (path.startsWith('pricing.plans.free_preview.') && ['badge', 'audience'].includes(key)) return text.field_help.free_legacy
  if (path.startsWith('pricing.plans.') || path.startsWith('pricing.lifetime_upgrade') || path.startsWith('cdk_purchase.')) return text.field_help[key as keyof typeof text.field_help]
  if (path.startsWith('pricing.presentation.attendance_gift.')) return text.field_help[key as keyof typeof text.field_help]
  return undefined
}

export function contentFields(settings: PublicContentSettingsV1): ContentField[] {
  const fields: ContentField[] = []
  const walk = (value: unknown, path: string) => {
    if (value !== null && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        if (['id', 'availability', 'display_price'].includes(key) || path === 'pricing.plans.free_preview' && ['purchase_url', 'share_image_url'].includes(key)) continue
        walk(child, path ? `${path}.${key}` : key)
      }
    } else fields.push({ ...contentField(path, settings), value })
  }
  for (const key of ['pricing', 'cdk_purchase', 'faq', 'qq_group', 'thanks'] as const) walk(settings[key], key)
  return fields
}

export function contentChanges(before: PublicContentSettingsV1, after: PublicContentSettingsV1): ContentChange[] {
  const changes: ContentChange[] = []
  const add = (path: string, previous: unknown, next: unknown, label?: string) => changes.push({ ...contentField(path, next === undefined ? before : after), ...(label ? { label } : {}), value: next, before: previous, after: next })
  const walk = (previous: unknown, next: unknown, path: string) => {
    if (Object.is(previous, next)) return
    if (Array.isArray(previous) && Array.isArray(next)) {
      const identified = [...previous, ...next].every((item) => item && typeof item === 'object' && typeof item.id === 'string')
      if (identified) {
        const oldIds = previous.map((item) => item.id)
        const newIds = next.map((item) => item.id)
        if (JSON.stringify(oldIds) !== JSON.stringify(newIds)) add(path, previous, next, `${contentField(path, after).label} / ${text.order}`)
        next.forEach((item, index) => {
          const old = previous.find((candidate) => candidate.id === item.id)
          if (old) walk(old, item, `${path}.${index}`)
        })
        return
      }
    }
    if (previous && next && typeof previous === 'object' && typeof next === 'object' && !Array.isArray(previous) && !Array.isArray(next)) {
      for (const key of new Set([...Object.keys(previous), ...Object.keys(next)])) walk((previous as ContentNode)[key], (next as ContentNode)[key], `${path}.${key}`)
    } else if (JSON.stringify(previous) !== JSON.stringify(next) || typeof previous === 'number' && !Number.isFinite(previous)) add(path, previous, next)
  }
  for (const key of ['pricing', 'cdk_purchase', 'faq', 'qq_group', 'thanks'] as const) walk(before[key], after[key], key)
  return changes
}

export function contentValue(value: unknown, path = ''): string {
  if (path.endsWith('.action')) return value === 'qq_group' ? text.feedback_action : text.no_action
  if (value === undefined || value === null || value === '') return text.empty
  if (typeof value === 'boolean') return value ? text.on : text.off
  if (typeof value === 'object') return Object.entries(value).filter(([key]) => !['id', 'availability'].includes(key)).map(([key, child]) => `${Array.isArray(value) ? `${Number(key) + 1}. ` : ''}${contentValue(child, `${path}.${key}`)}`).join('\n')
  return String(value)
}

export function selectionAfterDelete(ids: string[], deletedIndex: number): string | null {
  if (ids.length <= 1) return null
  return ids[Math.min(deletedIndex + 1, ids.length - 1)]
    ?? ids[Math.max(0, deletedIndex - 1)]
    ?? null
}

export function masterSelectionIds(items: Array<{ id: string }>): string[] {
  const totals = new Map<string, number>()
  const occurrences = new Map<string, number>()
  for (const item of items) totals.set(item.id, (totals.get(item.id) ?? 0) + 1)
  return items.map((item) => {
    if (totals.get(item.id) === 1) return item.id
    const occurrence = occurrences.get(item.id) ?? 0
    occurrences.set(item.id, occurrence + 1)
    return `${item.id}::duplicate-${occurrence}`
  })
}

export function publishedContentUrl(task: ContentTask, path = ''): string {
  if (task === 'faq') return '/faq'
  if (task === 'thanks') return '/thanks'
  if (task === 'qq') return '/support'
  if (path.startsWith('pricing.plans.') && path.split('.')[2] !== 'free_preview') return `/v2?section=purchase&offer=${path.split('.')[2]}`
  if (path.startsWith('pricing.lifetime_upgrade')) return '/v2?section=purchase&offer=lifetime_upgrade'
  if (task === 'purchase') return '/v2?section=purchase'
  return '/pricing'
}
