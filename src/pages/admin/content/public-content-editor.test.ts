import { describe, expect, it } from 'vitest'
import { cloneDefaultPublicContentSettings } from '../../../lib/public-content'
import { contentChanges, contentFields, taskForPath } from './public-content-editor'

describe('public content workspace model', () => {
  it('indexes existing text with concrete object and field names without changing saved content', () => {
    const settings = cloneDefaultPublicContentSettings()
    const original = structuredClone(settings)
    const fields = contentFields(settings)
    expect(fields.find((field) => field.path === 'pricing.plans.single_account_lifetime.account_scope')).toEqual(expect.objectContaining({ task: 'plans', label: `${settings.pricing.plans.single_account_lifetime.label} / 账号范围` }))
    expect(fields.find((field) => field.path === 'faq.items.3.answer')?.label).toContain(settings.faq.items[3].question)
    expect(fields.some((field) => /\.(id|availability)$/.test(field.path))).toBe(false)
    expect(settings).toEqual(original)
  })

  it('compares matching business identifiers through reordering, additions and deletions', () => {
    const before = cloneDefaultPublicContentSettings()
    const after = structuredClone(before)
    const changed = after.faq.items[1]
    changed.answer = '新的答案'
    after.faq.items.reverse()
    after.faq.items.push({ id: 'custom-faq', question: '新问题', answer: '新答案', action: 'none' })
    after.faq.items.splice(1, 1)
    const changes = contentChanges(before, after)
    expect(changes).toHaveLength(2)
    expect(changes[0]).toEqual(expect.objectContaining({ path: 'faq.items', before: before.faq.items, after: after.faq.items }))
    expect(changes[1]).toEqual(expect.objectContaining({ label: `${changed.question} / 答案`, before: before.faq.items[1].answer, after: '新的答案' }))
    expect(contentChanges(before, before)).toEqual([])
  })

  it('routes every published field to its owning task including shared purchase and gift copy', () => {
    expect(taskForPath('pricing.presentation.attendance_gift.enabled')).toBe('gift')
    expect(taskForPath('pricing.presentation.purchase_labels.single_account_annual')).toBe('plans')
    expect(taskForPath('pricing.presentation.upgrade.description')).toBe('plans')
    expect(taskForPath('pricing.presentation.purchase.order_help')).toBe('purchase')
    expect(taskForPath('pricing.comparison_rows.2.single_account_annual')).toBe('comparison')
    expect(taskForPath('pricing.presentation.story.training.title')).toBe('presentation')
  })
})
