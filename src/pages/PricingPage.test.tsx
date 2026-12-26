// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SITE_FEATURES } from '../lib/site-features'
import { copy } from '../copy'
import PricingPage from './PricingPage'
import { cloneDefaultPublicContentSettings, PUBLIC_PRICING_PLAN_IDS, ATTENDANCE_COMPARISON_ID } from '../lib/public-content'
import * as publicContentContext from '../lib/public-content-context'

const featureState = vi.hoisted(() => ({ status: 'ready', meteredBilling: true, attendance: true, official: true, bilibili: false }))
vi.mock('../lib/site-feature-context', () => ({
  useSiteFeatures: () => ({ status: featureState.status, features: { ...DEFAULT_SITE_FEATURES, metered_billing: featureState.meteredBilling, skland_attendance: featureState.attendance, skland_attendance_official: featureState.official, skland_attendance_bilibili: featureState.bilibili }, updatedAt: null, retry: vi.fn() }),
}))
let content = cloneDefaultPublicContentSettings()
beforeEach(() => {
  content = cloneDefaultPublicContentSettings()
  const ready = () => ({ content, status: 'ready' as const, isFallback: false, refresh: async () => undefined })
  vi.spyOn(publicContentContext, 'usePublicContent').mockImplementation(ready)
  vi.spyOn(publicContentContext, 'usePurchaseContent').mockImplementation(ready)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); featureState.status = 'ready'; featureState.meteredBilling = true; featureState.attendance = true; featureState.official = true; featureState.bilibili = false })

const text = copy.public

describe('public V2 pricing', () => {
  it('renders configured card descriptions, story and purchase copy and respects renamed attendance visibility', () => {
    const p = content.pricing.presentation
    p.choice.intro = '自定义引导'
    p.cards.features = ['自定义共同权益']
    p.attendance_gift.name = '自定义每日签到'
    p.attendance_gift.label = '限时赠送'
    p.attendance_gift.rules = '自定义赠送规则'
    p.cards.archive_gift = '保留 {count} 份结果'
    p.story.config.body = '自定义配置介绍'
    p.purchase.description = '自定义购买说明'
    p.purchase.order_help = '自定义下单提醒'
    p.purchase_labels.single_account_monthly = '购买月度方案'
    const plan = content.pricing.plans.single_account_monthly
    plan.audience = '自定义适用人群'
    plan.summary = '自定义方案说明'
    plan.purchase_url = 'https://example.com/buy'
    const attendance = content.pricing.comparison_rows.find((row) => row.id === ATTENDANCE_COMPARISON_ID)!
    attendance.feature = '自定义签到名称'
    attendance.single_account_monthly = '自定义月度签到说明'
    const page = render(<MemoryRouter><PricingPage /></MemoryRouter>)
    expect(screen.getByRole('heading', { name: '自定义引导' })).toBeInTheDocument()
    const shared = within(screen.getByRole('region', { name: p.choice.shared_benefits }))
    expect(shared.getByText('自定义共同权益')).toBeInTheDocument()
    expect(shared.getByText('自定义每日签到')).toBeInTheDocument()
    expect(screen.getByText('自定义适用人群')).toBeInTheDocument()
    expect(screen.getByText('自定义方案说明')).toBeInTheDocument()
    expect(screen.getAllByText('保留 1 份结果')).toHaveLength(3)
    expect(screen.getByText('自定义配置介绍')).toBeInTheDocument()
    expect(screen.getByRole('rowheader', { name: '限时赠送 自定义签到名称' })).toBeInTheDocument()
    expect(screen.getByText('自定义月度签到说明')).toBeInTheDocument()
    expect(screen.queryByRole('rowheader', { name: '森空岛自动签到' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '购买月度方案' }))
    const purchase = within(screen.getByRole('dialog'))
    expect(purchase.getByText(plan.account_scope)).toBeVisible()
    expect(purchase.getByText(p.purchase.delivery_help, { exact: false })).toBeVisible()
    expect(purchase.getByText(p.attendance_gift.purchase_notice)).not.toBeVisible()
    fireEvent.click(purchase.getByText(p.purchase.flow_title))
    expect(purchase.getByText('自定义购买说明')).toBeVisible()
    expect(purchase.getByText('自定义下单提醒')).toBeVisible()
    expect(purchase.getByText(p.attendance_gift.purchase_notice)).toBeVisible()
    expect(purchase.getByRole('textbox', { name: p.purchase.link })).toHaveValue(plan.purchase_url)
    fireEvent.click(screen.getByRole('button', { name: p.account.close }))
    featureState.attendance = false
    page.rerender(<MemoryRouter><PricingPage /></MemoryRouter>)
    expect(screen.getByRole('rowheader', { name: '限时赠送 自定义签到名称' })).toBeInTheDocument()
    expect(screen.queryByText('自定义月度签到说明')).not.toBeInTheDocument()
    expect(screen.getAllByText(p.attendance_gift.unavailable_notice).length).toBeGreaterThan(0)
    p.attendance_gift.enabled = false
    page.rerender(<MemoryRouter><PricingPage /></MemoryRouter>)
    expect(screen.queryByRole('rowheader', { name: '限时赠送 自定义签到名称' })).not.toBeInTheDocument()
    expect(screen.queryByText('自定义每日签到')).not.toBeInTheDocument()
    expect(screen.queryByText('自定义赠送规则')).not.toBeInTheDocument()
    expect(screen.queryByText('限时赠送')).not.toBeInTheDocument()
    expect(content.pricing.comparison_rows).toContain(attendance)
    p.attendance_gift.enabled = true
    featureState.attendance = true
    content.pricing.comparison_rows = content.pricing.comparison_rows.filter((row) => row !== attendance)
    page.rerender(<MemoryRouter><PricingPage /></MemoryRouter>)
    expect(screen.queryByRole('rowheader', { name: '限时赠送 自定义签到名称' })).not.toBeInTheDocument()
    expect(screen.queryByRole('rowheader', { name: '森空岛自动签到' })).not.toBeInTheDocument()
  })

  it.each([
    ['ready', true, true, false, false],
    ['ready', true, false, true, false],
    ['ready', true, false, false, true],
    ['ready', false, true, true, true],
    ['loading', false, false, false, false],
    ['error', false, false, false, false],
  ] as const)('keeps gift visible with accurate availability: %s, service %s, official %s, bilibili %s', (status, attendance, official, bilibili, closed) => {
    Object.assign(featureState, { status, attendance, official, bilibili })
    render(<MemoryRouter><PricingPage /></MemoryRouter>)
    const gift = content.pricing.presentation.attendance_gift
    expect(screen.getByRole('rowheader', { name: `${gift.label} ${gift.name}` })).toBeInTheDocument()
    expect(screen.getAllByText(gift.label)).toHaveLength(2)
    const note = screen.getAllByText(closed ? gift.unavailable_notice : gift.notice)
    expect(note).toHaveLength(closed ? 3 : 2)
    expect(note.every((element) => element.tagName === 'SMALL' || element.tagName === 'TD')).toBe(true)
    expect(screen.getByText(gift.rules).tagName).toBe('SMALL')
    expect(screen.getByText('免费手动签到')).toBeInTheDocument()
    expect(screen.queryByText(closed ? gift.notice : gift.unavailable_notice)).not.toBeInTheDocument()
  })

  it('filters identical benefits without removing the configured differences', () => {
    render(<MemoryRouter><PricingPage /></MemoryRouter>)
    const filter = screen.getByRole('checkbox', { name: copy.v2.onlyDifferences })
    fireEvent.click(filter)
    expect(screen.queryByRole('rowheader', { name: '基建预设' })).not.toBeInTheDocument()
    expect(screen.getByRole('rowheader', { name: text.pricing_cards.archive_comparison })).toBeInTheDocument()
    fireEvent.click(filter)
    expect(screen.getByRole('rowheader', { name: '基建预设' })).toBeInTheDocument()
  })

  it('opens the configured upgrade listing and disables purchases when cleared', () => {
    content.pricing.lifetime_upgrade = { ...content.pricing.lifetime_upgrade, purchase_url: 'https://example.com/lifetime-upgrade', service_fee: '5 元' }
    const page = render(<MemoryRouter><PricingPage /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: text.pricing_upgrade_purchase }))
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.getByRole('link', { name: text.purchase.open })).toHaveAttribute('href', 'https://example.com/lifetime-upgrade')
    expect(dialog.getByRole('link', { name: text.purchase.open })).toHaveAttribute('rel', 'noopener noreferrer')
    expect(dialog.getByText(/另收 5 元手续费/)).toBeInTheDocument()
    expect(dialog.getByRole('link', { name: text.pricing_upgrade_contact })).toHaveAttribute('href', '/v2?section=support')
    fireEvent.click(screen.getByRole('button', { name: copy.v2.close }))
    content.pricing.lifetime_upgrade.purchase_url = ''
    page.rerender(<MemoryRouter><PricingPage /></MemoryRouter>)
    expect(screen.getByRole('button', { name: text.pricing_upgrade_unavailable })).toBeDisabled()
  })

  it('keeps archive gifts and unavailable purchase states visible', () => {
    render(<MemoryRouter><PricingPage /></MemoryRouter>)
    expect(screen.getAllByRole('button', { name: text.pricing_purchase_unavailable })).toHaveLength(4)
    expect(screen.getAllByText(text.pricing_cards.archive_gift(1)).length).toBeGreaterThanOrEqual(3)
    expect(screen.getAllByText(text.pricing_cards.archive_gift(3)).length).toBeGreaterThanOrEqual(1)
  })

  it('opens each configured plan with purchase terms and V2 redemption', () => {
    const ids = PUBLIC_PRICING_PLAN_IDS.filter((id) => id !== 'free_preview')
    ids.forEach((id) => { content.pricing.plans[id].purchase_url = `https://example.com/${id}` })
    render(<MemoryRouter><PricingPage /></MemoryRouter>)
    for (const id of ids) {
      const button = screen.getByRole('button', { name: text.pricing_purchase_labels[id] })
      expect(button).toHaveAccessibleDescription(expect.stringContaining(content.pricing.plans[id].account_scope))
      fireEvent.click(button)
      const dialog = within(screen.getByRole('dialog'))
      const link = dialog.getByRole('link', { name: text.purchase.open })
      expect(link).toHaveAttribute('href', `https://example.com/${id}`)
      expect(link).toHaveAttribute('target', '_blank')
      expect(link).toHaveAttribute('rel', 'noopener noreferrer')
      expect(dialog.getByRole('link', { name: text.purchase.redeem_action })).toHaveAttribute('href', '/v2?section=add-account&mode=cdk')
      fireEvent.click(screen.getByRole('button', { name: copy.v2.close }))
    }
  })

  it.each(['loading', 'error', 'ready'])('keeps retired metered billing closed while %s', (status) => {
    featureState.status = status
    render(<MemoryRouter><PricingPage /></MemoryRouter>)
    expect(screen.queryByText(/积分|商用版|按次排班|按次计费/)).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: text.pricing_choice.intro })).toBeInTheDocument()
  })
})
