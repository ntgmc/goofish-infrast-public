// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '../../../test/private-query-render'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../../lib/api-client'
import { PUBLIC_CONTENT_LIMITS, PUBLIC_PRICING_PLAN_IDS, cloneDefaultPublicContentSettings } from '../../../lib/public-content'

const { adminApiJson } = vi.hoisted(() => ({ adminApiJson: vi.fn() }))
vi.mock('../../../lib/admin-api-client', () => ({ adminApiJson }))

import PublicContentSettingsSection from './PublicContentSettingsSection'

describe('PublicContentSettingsSection', () => {
  it('publishes editable card copy and the attendance comparison through the existing draft', async () => {
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    await screen.findByRole('heading', { name: '公开内容管理' })
    await user.click(screen.getByRole('tab', { name: '价格与权益' }))
    await user.click(screen.getByText('森空岛自动签到赠送权益', { selector: 'summary' }))
    const gift = within(screen.getByRole('group', { name: '森空岛自动签到赠送权益' }))
    const card = gift.getByLabelText(/卡片短说明/)
    await user.click(gift.getByRole('checkbox', { name: '显示森空岛自动签到赠送权益' }))
    await user.clear(gift.getByLabelText(/赠送标签/))
    await user.type(gift.getByLabelText(/赠送标签/), '附赠服务')
    await user.clear(card)
    await user.type(card, '授权后每天代签到')
    const plan = within(screen.getByRole('group', { name: cloneDefaultPublicContentSettings().pricing.plans.single_account_monthly.label }))
    await user.clear(plan.getByLabelText(/适用人群/))
    await user.type(plan.getByLabelText(/适用人群/), '想先试用一个月的玩家')
    await user.click(screen.getByRole('button', { name: /^森空岛自动签到/, pressed: false }))
    const comparison = screen.getByLabelText(/权益名称/, { selector: 'input' })
    await user.clear(comparison)
    await user.type(comparison, '每日签到权益')
    adminApiJson.mockImplementation(async (_url: string, init: { json: Record<string, unknown> }) => ({ settings: { ...cloneDefaultPublicContentSettings(), ...init.json, revision: 4 } }))
    await user.click(screen.getByRole('button', { name: '保存并发布' }))
    await waitFor(() => expect(adminApiJson).toHaveBeenLastCalledWith('/api/admin/public-content', expect.objectContaining({
      method: 'PUT', json: expect.objectContaining({ expected_revision: 3, pricing: expect.objectContaining({
        presentation: expect.objectContaining({ attendance_gift: expect.objectContaining({ enabled: false, label: '附赠服务', card_description: '授权后每天代签到' }) }),
        plans: expect.objectContaining({ single_account_monthly: expect.objectContaining({ audience: '想先试用一个月的玩家' }) }),
        comparison_rows: expect.arrayContaining([expect.objectContaining({ feature: '每日签到权益', availability: 'skland_attendance' })]),
      }) }),
    })))
    expect(card).toHaveValue('授权后每天代签到')
  })

  it('opens a collapsed copy section and focuses its invalid template when saving', async () => {
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    await screen.findByRole('heading', { name: '公开内容管理' })
    await user.click(screen.getByRole('tab', { name: '价格与权益' }))
    const summary = screen.getByText('方案卡片与权益说明', { selector: 'summary' })
    await user.click(summary)
    const field = screen.getByLabelText(/封存数量/)
    await user.clear(field)
    await user.click(field)
    await user.paste('保留 {unknown} 份结果')
    await user.click(summary)
    await user.click(screen.getByRole('button', { name: '保存并发布' }))
    await waitFor(() => expect(field).toHaveFocus())
    expect(field.closest('details')).toHaveAttribute('open')
    expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(adminApiJson).toHaveBeenCalledTimes(1)
  })

  it('disables all content editors until publication settles', async () => {
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    const field = await screen.findByLabelText(/群名称/)
    await user.clear(field)
    await user.type(field, 'Submitted title')
    let resolve!: (value: unknown) => void
    adminApiJson.mockReturnValueOnce(new Promise((done) => { resolve = done }))
    await user.click(screen.getByRole('button', { name: '保存并发布' }))
    expect(field).toBeDisabled()
    await user.type(field, 'Unsent title')
    expect(field).toHaveValue('Submitted title')
    resolve({ settings: { ...cloneDefaultPublicContentSettings(), qq_group: { ...cloneDefaultPublicContentSettings().qq_group, name: 'Submitted title' }, revision: 4 } })
    await waitFor(() => expect(field).toBeEnabled())
    expect(field).toHaveValue('Submitted title')
  })
  it('publishes the manual lifetime upgrade listing and service fee', async () => {
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    await screen.findByRole('heading', { name: '公开内容管理' })
    await user.click(screen.getByRole('tab', { name: '价格与权益' }))
    await user.clear(screen.getByLabelText(/升级手续费/))
    await user.type(screen.getByLabelText(/升级手续费/), '5 元')
    const purchaseUrl = screen.getByLabelText('升级商品链接')
    expect(purchaseUrl).not.toBeRequired()
    await user.click(purchaseUrl)
    await user.paste(' https://example.com/lifetime-upgrade ')
    adminApiJson.mockImplementation(async (_url: string, init: { json: Record<string, unknown> }) => ({
      settings: { ...cloneDefaultPublicContentSettings(), ...init.json, revision: 4 },
    }))

    await user.click(screen.getByRole('button', { name: '保存并发布' }))
    await waitFor(() => expect(adminApiJson).toHaveBeenLastCalledWith('/api/admin/public-content', expect.objectContaining({
      method: 'PUT',
      json: expect.objectContaining({
        expected_revision: 3,
        pricing: expect.objectContaining({
          lifetime_upgrade: expect.objectContaining({ purchase_url: 'https://example.com/lifetime-upgrade', service_fee: '5 元' }),
        }),
      }),
    })))
    expect(screen.getByLabelText('升级商品链接')).toHaveValue('https://example.com/lifetime-upgrade')
    expect(screen.getByLabelText(/升级手续费/)).toHaveValue('5 元')
  })

  it('publishes independent plan purchase URLs and allows clearing a link', async () => {
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    await screen.findByRole('heading', { name: '公开内容管理' })
    await user.click(screen.getByRole('tab', { name: '价格与权益' }))
    const inputs = screen.getAllByLabelText('购买链接')
    const ids = PUBLIC_PRICING_PLAN_IDS.filter((id) => id !== 'free_preview')
    expect(inputs).toHaveLength(4)
    expect(within(screen.getByRole('group', { name: '免费预览' })).queryByLabelText('购买链接')).not.toBeInTheDocument()
    for (const [index, input] of inputs.entries()) {
      expect(input).not.toBeRequired()
      await user.click(input)
      await user.paste(` https://example.com/${ids[index]} `)
    }
    expect(screen.queryByRole('group', { name: '购买二维码' })).not.toBeInTheDocument()
    adminApiJson.mockImplementation(async (_url: string, init: { json: Record<string, unknown> }) => ({
      settings: { ...cloneDefaultPublicContentSettings(), ...init.json, revision: 4 },
    }))
    await user.click(screen.getByRole('button', { name: '保存并发布' }))
    await waitFor(() => expect(adminApiJson).toHaveBeenLastCalledWith('/api/admin/public-content', expect.objectContaining({
      method: 'PUT',
      json: expect.objectContaining({
        pricing: expect.objectContaining({
          plans: expect.objectContaining(Object.fromEntries(ids.map((id) => [id, expect.objectContaining({ purchase_url: `https://example.com/${id}` })]))),
        }),
      }),
    })))
    await waitFor(() => expect(screen.getByRole('button', { name: '保存并发布' })).toBeEnabled())
    expect(screen.getAllByLabelText('购买链接')[0]).toHaveValue('https://example.com/single_account_monthly')
    await user.clear(screen.getAllByLabelText('购买链接')[0])
    await user.click(screen.getByRole('button', { name: '保存并发布' }))
    await waitFor(() => expect(adminApiJson).toHaveBeenLastCalledWith('/api/admin/public-content', expect.objectContaining({
      method: 'PUT',
      json: expect.objectContaining({
        pricing: expect.objectContaining({
          plans: expect.objectContaining({
            single_account_monthly: expect.objectContaining({ purchase_url: '' }),
            single_account_lifetime: expect.objectContaining({ purchase_url: 'https://example.com/single_account_lifetime' }),
          }),
        }),
      }),
    })))
  })

  it('focuses the invalid purchase link in the corresponding plan', async () => {
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    await screen.findByRole('heading', { name: '公开内容管理' })
    await user.click(screen.getByRole('tab', { name: '价格与权益' }))
    const link = within(screen.getByRole('group', { name: '单账号终身卡 CDK' })).getByLabelText('购买链接')
    await user.click(link)
    await user.paste('http://example.com/buy')
    await user.click(screen.getByRole('button', { name: '保存并发布' }))
    expect(link).toHaveAttribute('aria-invalid', 'true')
    expect(link).toHaveFocus()
    expect(adminApiJson).toHaveBeenCalledTimes(1)
  })

  beforeEach(() => {
    adminApiJson.mockReset().mockImplementation(async (_url: string, init?: { method?: string }) => ({
      settings: { ...cloneDefaultPublicContentSettings(), revision: init?.method === 'PUT' ? 4 : 3, updated_at: init?.method === 'PUT' ? '2026-07-22T00:00:00.000Z' : null },
    }))
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('edits and reorders FAQ items before publishing the complete document', async () => {
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    await screen.findByRole('heading', { name: '公开内容管理' })
    await user.click(screen.getByRole('tab', { name: '常见问题' }))

    const panel = screen.getByRole('tabpanel')
    const list = within(panel).getByRole('list', { name: 'FAQ 条目' })
    const itemButtons = within(list).getAllByRole('button', { pressed: false })
    expect(itemButtons.length).toBeGreaterThan(1)
    expect(within(panel).getAllByRole('textbox', { name: /^问题（必填）$/ })).toHaveLength(1)

    await user.click(itemButtons[0])
    const selectedQuestion = within(panel).getByRole('textbox', { name: /^问题（必填）$/ })
    const originalQuestion = (selectedQuestion as HTMLInputElement).value
    await user.clear(selectedQuestion)
    await user.type(selectedQuestion, '更新后的第二个问题')
    await user.click(within(panel).getByRole('button', { name: '上移' }))
    await user.click(screen.getByRole('button', { name: '保存并发布' }))

    await waitFor(() => expect(adminApiJson).toHaveBeenLastCalledWith('/api/admin/public-content', expect.objectContaining({
      method: 'PUT',
      json: expect.objectContaining({
        expected_revision: 3,
        faq: expect.objectContaining({
          items: expect.arrayContaining([expect.objectContaining({ question: '更新后的第二个问题' })]),
        }),
      }),
    })))
    const savedDocument = adminApiJson.mock.calls[adminApiJson.mock.calls.length - 1]?.[1]?.json
    expect(savedDocument.faq.items[0].question).toBe('更新后的第二个问题')
    expect(savedDocument.faq.items[1].question).not.toBe(originalQuestion)
    expect(screen.getByText('公开内容已保存并发布。')).toBeInTheDocument()
  })

  it('does not expose a save action when loading fails', async () => {
    adminApiJson.mockRejectedValueOnce(new Error('数据库不可用'))
    render(<PublicContentSettingsSection />)
    expect(await screen.findByRole('alert')).toHaveTextContent('数据库不可用')
    expect(screen.queryByRole('button', { name: '保存并发布' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '重新加载' })).toBeInTheDocument()
  })

  it('publishes trimmed Xianyu media and instructions from the CDK purchase tab', async () => {
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    await screen.findByRole('heading', { name: '公开内容管理' })
    await user.click(screen.getByRole('tab', { name: 'CDK 购买' }))

    const xianyuUrl = screen.getByLabelText('闲鱼购买链接')
    expect(xianyuUrl).not.toBeRequired()
    await user.clear(xianyuUrl)
    await user.type(xianyuUrl, '  https://example.com/xianyu-listing  ')
    await user.type(within(screen.getByRole('group', { name: '闲鱼分享图' })).getByLabelText('图片地址'), ' https://example.com/share.png ')
    await user.type(screen.getByLabelText('购买补充说明'), ' 请在订单中领取 CDK。 ')
    await user.click(screen.getByRole('button', { name: '保存并发布' }))

    await waitFor(() => expect(adminApiJson).toHaveBeenLastCalledWith('/api/admin/public-content', expect.objectContaining({
      method: 'PUT',
      json: expect.objectContaining({
        expected_revision: 3,
        cdk_purchase: { xianyu_url: 'https://example.com/xianyu-listing', share_image_url: 'https://example.com/share.png', instructions: '请在订单中领取 CDK。' },
      }),
    })))
  })

  it('uploads a share image, blocks publication while uploading, and publishes the resulting URL', async () => {
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    await screen.findByRole('heading', { name: '公开内容管理' })
    await user.click(screen.getByRole('tab', { name: 'CDK 购买' }))
    let resolveUpload!: (value: unknown) => void
    const url = `/api/site/public-content-image?id=${'a'.repeat(64)}`
    adminApiJson.mockImplementation(async (path: string, init?: { method?: string; json?: Record<string, unknown> }) => {
      if (path === '/api/admin/public-content-image') return new Promise((resolve) => { resolveUpload = resolve })
      return { settings: { ...cloneDefaultPublicContentSettings(), ...init?.json, revision: 4 } }
    })
    await user.upload(screen.getByLabelText('闲鱼分享图 · 上传图片'), new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], 'share.png', { type: 'image/png' }))
    await waitFor(() => expect(adminApiJson).toHaveBeenLastCalledWith('/api/admin/public-content-image', expect.objectContaining({ method: 'POST', json: { type: 'image/png', base64: 'iVBORw0KGgo=' } })))
    expect(screen.getByRole('button', { name: '正在上传…' })).toBeDisabled()
    resolveUpload({ url })
    const share = within(screen.getByRole('group', { name: '闲鱼分享图' }))
    await waitFor(() => expect(share.getByLabelText('图片地址')).toHaveValue(url))
    expect(share.getByRole('img')).toHaveAttribute('src', url)
    await user.click(screen.getByRole('button', { name: '保存并发布' }))
    await waitFor(() => expect(adminApiJson).toHaveBeenLastCalledWith('/api/admin/public-content', expect.objectContaining({ json: expect.objectContaining({ cdk_purchase: expect.objectContaining({ share_image_url: url }) }) })))
  })

  it('allows the Xianyu purchase URL to be cleared', async () => {
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    await screen.findByRole('heading', { name: '公开内容管理' })
    await user.click(screen.getByRole('tab', { name: 'CDK 购买' }))
    await user.clear(screen.getByLabelText('闲鱼购买链接'))
    await user.click(screen.getByRole('button', { name: '保存并发布' }))

    await waitFor(() => expect(adminApiJson).toHaveBeenLastCalledWith('/api/admin/public-content', expect.objectContaining({
      method: 'PUT',
      json: expect.objectContaining({ cdk_purchase: expect.objectContaining({ xianyu_url: '' }) }),
    })))
  })

  it('edits a plan original price and discount and recalculates the public sale price', async () => {
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    await screen.findByRole('heading', { name: '公开内容管理' })
    await user.click(screen.getByRole('tab', { name: '价格与权益' }))

    const panel = screen.getByRole('tabpanel')
    const lifetime = within(panel).getByRole('group', { name: '单账号终身卡 CDK' })
    const originalPrice = within(lifetime).getByLabelText(/原价（含单位和有效期）/)
    const discountFold = within(lifetime).getByLabelText(/折扣（折）/)
    await user.clear(originalPrice)
    await user.type(originalPrice, '99 元 / 长期')
    await user.clear(discountFold)
    await user.type(discountFold, '4')

    expect(within(lifetime).getByText('39.6 元 / 长期')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '保存并发布' }))

    await waitFor(() => expect(adminApiJson).toHaveBeenLastCalledWith('/api/admin/public-content', expect.objectContaining({
      method: 'PUT',
      json: expect.objectContaining({
        pricing: expect.objectContaining({
          plans: expect.objectContaining({
            single_account_lifetime: expect.objectContaining({
              original_price: '99 元 / 长期',
              discount_fold: 4,
              display_price: '39.6 元 / 长期',
            }),
          }),
        }),
      }),
    })))
  })

  it.each(['xianyu_url', 'share_image_url'] as const)('switches to the CDK purchase tab and focuses an invalid %s', async (field) => {
    const settings = { ...cloneDefaultPublicContentSettings(), revision: 3 }
    settings.cdk_purchase[field] = 'http://example.com/xianyu-listing'
    adminApiJson.mockReset().mockResolvedValue({ settings })
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    await screen.findByRole('heading', { name: '公开内容管理' })
    await user.click(screen.getByRole('button', { name: '保存并发布' }))

    await waitFor(() => expect(screen.getByRole('tab', { name: 'CDK 购买' })).toHaveAttribute('aria-selected', 'true'))
    const invalidUrl = await screen.findByDisplayValue('http://example.com/xianyu-listing')
    await waitFor(() => expect(invalidUrl).toHaveFocus())
    expect(invalidUrl).toHaveAttribute('aria-invalid', 'true')
    expect(adminApiJson).toHaveBeenCalledTimes(1)
  })

  it('edits the selected developer GitHub avatar before publishing', async () => {
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    await screen.findByRole('heading', { name: '公开内容管理' })
    await user.click(screen.getByRole('tab', { name: '致谢' }))

    const panel = screen.getByRole('tabpanel')
    const sections = within(panel).getByRole('list', { name: '致谢分组' })
    await user.click(within(sections).getByRole('button', { name: /开发者/, pressed: false }))

    expect(within(panel).getByLabelText('说明')).not.toBeRequired()
    const avatarInput = within(panel).getByLabelText(/头像地址/)
    await user.clear(avatarInput)
    await user.type(avatarInput, 'https://github.com/ntgmc.png')
    await user.click(screen.getByRole('button', { name: '保存并发布' }))

    await waitFor(() => expect(adminApiJson).toHaveBeenLastCalledWith('/api/admin/public-content', expect.objectContaining({
      method: 'PUT',
      json: expect.objectContaining({
        expected_revision: 3,
        thanks: expect.objectContaining({
          sections: expect.arrayContaining([
            expect.objectContaining({
              id: 'developers',
              entries: expect.arrayContaining([
                expect.objectContaining({ id: 'ntgmc', avatar_url: 'https://github.com/ntgmc.png' }),
              ]),
            }),
          ]),
        }),
      }),
    })))
  })

  it('maps validation errors to fields and focuses the first invalid input', async () => {
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    const name = await screen.findByLabelText(/群名称/)
    await user.clear(name)
    await user.click(screen.getByRole('button', { name: '保存并发布' }))
    expect(name).toHaveAttribute('aria-invalid', 'true')
    expect(name).toHaveFocus()
    expect(adminApiJson).toHaveBeenCalledTimes(1)
    await user.type(name, '恢复后的群名称')
    expect(name).toHaveAttribute('aria-invalid', 'false')
    expect(name).not.toHaveAttribute('aria-describedby')
  })

  it('marks a non-HTTPS QQ join URL invalid and focuses it', async () => {
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    const joinUrl = await screen.findByLabelText(/HTTPS 入群链接/)
    await user.clear(joinUrl)
    await user.type(joinUrl, 'http://example.com/join')
    await user.click(screen.getByRole('button', { name: '保存并发布' }))
    expect(joinUrl).toHaveAttribute('aria-invalid', 'true')
    expect(joinUrl).toHaveFocus()
    expect(adminApiJson).toHaveBeenCalledTimes(1)
  })

  it('keeps the draft and exposes online reload after a revision conflict', async () => {
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    const name = await screen.findByLabelText(/群名称/)
    await user.clear(name)
    await user.type(name, '本地客服群')
    adminApiJson.mockRejectedValueOnce(new ApiError('conflict', 409, { code: 'settings_conflict' }, '/api/admin/public-content'))
    await user.click(screen.getByRole('button', { name: '保存并发布' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('线上公开内容已被其他管理员更新')
    expect(name).toHaveValue('本地客服群')
    const reload = screen.getByRole('button', { name: '重新加载线上配置' })
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    await user.click(reload)
    expect(confirm).toHaveBeenCalledOnce()
    expect(adminApiJson).toHaveBeenCalledTimes(2)
    expect(name).toHaveValue('本地客服群')

    confirm.mockReturnValue(true)
    await user.click(reload)
    await waitFor(() => expect(adminApiJson).toHaveBeenCalledTimes(3))
  })

  it('switches to a hidden nested field and focuses an invalid URL', async () => {
    const settings = { ...cloneDefaultPublicContentSettings(), revision: 3 }
    settings.thanks.sections[0].entries[2].avatar_url = 'http://example.com/avatar.png'
    adminApiJson.mockReset().mockResolvedValue({ settings })
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    await screen.findByRole('heading', { name: '公开内容管理' })
    await user.click(screen.getByRole('button', { name: '保存并发布' }))
    await waitFor(() => expect(screen.getByRole('tab', { name: '致谢' })).toHaveAttribute('aria-selected', 'true'))
    const invalidAvatar = await screen.findByDisplayValue('http://example.com/avatar.png')
    await waitFor(() => expect(invalidAvatar).toHaveFocus())
    expect(invalidAvatar).toHaveAttribute('data-validation-path', 'thanks.sections.0.entries.2.avatar_url')
    expect(invalidAvatar).toHaveAttribute('aria-invalid', 'true')
  })

  it('disables adding FAQ items at the shared schema limit', async () => {
    const settings = { ...cloneDefaultPublicContentSettings(), revision: 3 }
    const template = settings.faq.items[0]
    settings.faq.items = Array.from({ length: PUBLIC_CONTENT_LIMITS.faqItems }, (_value, index) => ({
      ...template,
      id: `faq-${index}`,
      question: `问题 ${index}`,
    }))
    adminApiJson.mockReset().mockResolvedValue({ settings })
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    await screen.findByRole('heading', { name: '公开内容管理' })
    await user.click(screen.getByRole('tab', { name: '常见问题' }))
    expect(screen.getByRole('button', { name: '新增 FAQ' })).toBeDisabled()
    expect(screen.getByText(`已达到最多 ${PUBLIC_CONTENT_LIMITS.faqItems} 项的上限。`)).toBeInTheDocument()
  })

  it.each([
    { label: 'pricing disclosures', tab: '价格与权益', button: '新增说明', collection: 'pricingDisclosures', limit: PUBLIC_CONTENT_LIMITS.pricingDisclosures },
    { label: 'pricing comparison rows', tab: '价格与权益', button: '新增对比行', collection: 'pricingComparisonRows', limit: PUBLIC_CONTENT_LIMITS.pricingComparisonRows },
    { label: 'thanks sections', tab: '致谢', button: '新增分组', collection: 'thanksSections', limit: PUBLIC_CONTENT_LIMITS.thanksSections },
    { label: 'thanks entries', tab: '致谢', button: '新增条目', collection: 'thanksEntries', limit: PUBLIC_CONTENT_LIMITS.thanksEntries },
  ] as const)('disables adding $label at the shared schema limit', async ({ tab, button, collection, limit }) => {
    const settings = { ...cloneDefaultPublicContentSettings(), revision: 3 }
    if (collection === 'pricingDisclosures') {
      settings.pricing.disclosures = Array.from({ length: limit }, (_value, index) => `说明 ${index}`)
    } else if (collection === 'pricingComparisonRows') {
      const template = settings.pricing.comparison_rows[0]
      settings.pricing.comparison_rows = Array.from({ length: limit }, (_value, index) => ({
        ...template,
        id: `comparison-${index}`,
        feature: `能力 ${index}`,
      }))
    } else if (collection === 'thanksSections') {
      const template = settings.thanks.sections[0]
      settings.thanks.sections = Array.from({ length: limit }, (_value, index) => ({
        ...template,
        id: `section-${index}`,
        heading: `分组 ${index}`,
      }))
    } else {
      const section = settings.thanks.sections[0]
      const template = section.entries[0] ?? { id: 'entry-template', name: '贡献者', description: '', url: '', avatar_url: '' }
      section.entries = Array.from({ length: limit }, (_value, index) => ({
        ...template,
        id: `entry-${index}`,
        name: `贡献者 ${index}`,
      }))
    }
    adminApiJson.mockReset().mockResolvedValue({ settings })
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    await screen.findByRole('heading', { name: '公开内容管理' })
    await user.click(screen.getByRole('tab', { name: tab }))
    expect(screen.getByRole('button', { name: button })).toBeDisabled()
    expect(screen.getByText(`已达到最多 ${limit} 项的上限。`)).toBeInTheDocument()
  })

  it('maps duplicate business identifiers to the collection error', async () => {
    const settings = { ...cloneDefaultPublicContentSettings(), revision: 3 }
    settings.faq.items = [settings.faq.items[0], {
      ...settings.faq.items[1],
      id: settings.faq.items[0].id,
      question: '重复项问题',
    }]
    adminApiJson.mockReset().mockResolvedValue({ settings })
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    await screen.findByRole('heading', { name: '公开内容管理' })
    await user.click(screen.getByRole('tab', { name: '常见问题' }))
    await user.click(screen.getByRole('button', { name: '保存并发布' }))
    expect(await screen.findByText('条目标识重复，请删除重复条目后重新添加。')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByDisplayValue('重复项问题')).toHaveAttribute('data-validation-path', 'faq.items.1.question'))
  })
})
