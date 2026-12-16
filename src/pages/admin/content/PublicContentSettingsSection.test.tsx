// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '../../../test/private-query-render'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../../lib/api-client'
import { PUBLIC_CONTENT_LIMITS, PUBLIC_PRICING_PLAN_IDS, cloneDefaultPublicContentSettings } from '../../../lib/public-content'

const { adminApiJson } = vi.hoisted(() => ({ adminApiJson: vi.fn() }))
vi.mock('../../../lib/admin-api-client', () => ({ adminApiJson }))
import PublicContentSettingsSection from './PublicContentSettingsSection'

const initial = () => ({ ...cloneDefaultPublicContentSettings(), revision: 3, updated_at: null })
const task = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await user.click(within(screen.getByRole('navigation', { name: '选择编辑任务' })).getByRole('button', { name }))
}
const publish = () => screen.getByRole('button', { name: '保存并发布' })
const lastDraft = () => adminApiJson.mock.calls[adminApiJson.mock.calls.length - 1]?.[1]?.json
const find = async (user: ReturnType<typeof userEvent.setup>, query: string, result: RegExp) => {
  await user.clear(screen.getByRole('searchbox'))
  await user.type(screen.getByRole('searchbox'), query)
  await user.click(within(screen.getByRole('search')).getByRole('button', { name: result }))
  await waitFor(() => expect(document.activeElement).toHaveAttribute('data-validation-path'))
}

describe('PublicContentSettingsSection', () => {
  beforeEach(() => {
    adminApiJson.mockReset().mockImplementation(async (_url: string, init?: { method?: string; json?: object }) => ({ settings: { ...initial(), ...init?.json, revision: init?.method === 'PUT' ? 4 : 3, updated_at: init?.method === 'PUT' ? '2026-07-22T00:00:00.000Z' : null } }))
  })
  afterEach(() => { cleanup(); vi.restoreAllMocks() })

  it('edits one plan price and image, keeps other products intact, and confirms the published revision', async () => {
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    await screen.findByLabelText('选择要编辑的方案或商品')
    expect(screen.getAllByLabelText(/原价（含单位和有效期）/)).toHaveLength(1)
    await user.selectOptions(screen.getByLabelText('选择要编辑的方案或商品'), 'single_account_lifetime')
    await user.clear(screen.getByLabelText(/原价（含单位和有效期）/))
    await user.type(screen.getByLabelText(/原价（含单位和有效期）/), '99 元 / 长期')
    await user.clear(screen.getByLabelText(/折扣（折）/))
    await user.type(screen.getByLabelText(/折扣（折）/), '4')
    await user.type(screen.getByLabelText('购买链接'), ' https://example.com/lifetime ')
    await user.type(screen.getByLabelText('图片地址'), ' https://example.com/lifetime.png ')
    expect(screen.getByText('39.6 元 / 长期')).toBeInTheDocument()
    await task(user, '核对修改')
    const review = screen.getByRole('region', { name: '本次待发布内容' })
    expect(within(review).getAllByText('39.6 元 / 长期').length).toBeGreaterThan(0)
    expect(within(review).getByRole('img', { name: '待发布' })).toHaveAttribute('src', 'https://example.com/lifetime.png')
    await user.click(publish())
    await screen.findByText(/已发布版本 4：方案价格与商品/)
    expect(lastDraft()).toEqual(expect.objectContaining({ expected_revision: 3, pricing: expect.objectContaining({ plans: expect.objectContaining({
      single_account_lifetime: expect.objectContaining({ original_price: '99 元 / 长期', display_price: '39.6 元 / 长期', discount_fold: 4, purchase_url: 'https://example.com/lifetime', share_image_url: 'https://example.com/lifetime.png' }),
      single_account_monthly: initial().pricing.plans.single_account_monthly,
    }) }) }))
    expect(screen.getByText('暂无未发布修改。')).toBeInTheDocument()
  })

  it('publishes all task drafts together and retains custom identity, order and display switches', async () => {
    const settings = initial()
    settings.pricing.comparison_rows.reverse()
    const attendance = settings.pricing.comparison_rows.find((row) => row.availability === 'skland_attendance')!
    attendance.id = 'custom-attendance'
    const untouched = structuredClone(settings)
    adminApiJson.mockResolvedValueOnce({ settings })
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    await screen.findByLabelText('选择要编辑的方案或商品')
    await task(user, '签到赠送')
    await user.click(screen.getByRole('checkbox', { name: '显示森空岛自动签到赠送权益' }))
    await user.clear(screen.getByLabelText(/卡片短说明/))
    await user.type(screen.getByLabelText(/卡片短说明/), '授权后每天代签到')
    await task(user, '权益对比')
    await user.click(screen.getByRole('button', { name: /^森空岛自动签到/, pressed: true }))
    await user.clear(screen.getByLabelText(/权益名称/, { selector: 'input' }))
    await user.type(screen.getByLabelText(/权益名称/, { selector: 'input' }), '每日签到权益')
    await task(user, '签到赠送')
    expect(screen.getByLabelText(/卡片短说明/)).toHaveValue('授权后每天代签到')
    expect(screen.getByRole('checkbox', { name: '显示森空岛自动签到赠送权益' })).not.toBeChecked()
    await user.click(publish())
    await waitFor(() => expect(lastDraft()?.pricing).toBeDefined())
    expect(lastDraft().pricing.presentation.attendance_gift).toEqual(expect.objectContaining({ enabled: false, card_description: '授权后每天代签到' }))
    expect(lastDraft().pricing.comparison_rows.map((row: { id: string }) => row.id)).toEqual(untouched.pricing.comparison_rows.map((row) => row.id))
    expect(lastDraft().pricing.comparison_rows.find((row: { id: string }) => row.id === 'custom-attendance')).toEqual({ ...attendance, feature: '每日签到权益' })
    expect(lastDraft().thanks).toEqual(untouched.thanks)
  })

  it('finds an FAQ by existing answer, focuses it and preserves selection across tasks', async () => {
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    await screen.findByRole('searchbox')
    const item = initial().faq.items.find((entry) => entry.id === 'game-password')!
    await find(user, item.answer.slice(0, 15), /答案/)
    await waitFor(() => expect(screen.getByLabelText(/答案/)).toHaveFocus())
    await user.click(within(screen.getByRole('list', { name: 'FAQ 条目' })).getAllByRole('button', { pressed: false })[0])
    expect(screen.getByRole('textbox', { name: /^问题/ })).toHaveValue(initial().faq.items[0].question)
    await find(user, item.answer.slice(0, 15), /答案/)
    const answer = screen.getByLabelText(/答案/)
    await user.clear(answer)
    await user.type(answer, '请在授权页面扫码，不需要游戏密码。')
    await task(user, 'QQ群')
    await task(user, '常见问题')
    expect(screen.getByLabelText(/答案/)).toHaveValue('请在授权页面扫码，不需要游戏密码。')
    await user.click(publish())
    await waitFor(() => expect(lastDraft()?.faq.items.find((entry: { id: string }) => entry.id === item.id).answer).toBe('请在授权页面扫码，不需要游戏密码。'))
  })

  it('locates a hidden plan field by its name and the same field again after manual plan selection', async () => {
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    await screen.findByRole('searchbox')
    await find(user, '终身 账号范围', /终身.*账号范围/)
    await waitFor(() => expect(screen.getByLabelText(/账号范围/)).toHaveFocus())
    expect(screen.getByLabelText(/账号范围/).closest('details')).toHaveAttribute('open')
    await user.selectOptions(screen.getByLabelText('选择要编辑的方案或商品'), 'single_account_monthly')
    await find(user, '终身 账号范围', /终身.*账号范围/)
    await waitFor(() => expect(screen.getByLabelText('选择要编辑的方案或商品')).toHaveValue('single_account_lifetime'))
    await waitFor(() => expect(screen.getByLabelText(/账号范围/)).toHaveFocus())
  })

  it('keeps a multi-task draft on failure and retries the same document with the same revision', async () => {
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    await screen.findByRole('searchbox')
    await task(user, 'QQ群')
    await user.clear(screen.getByLabelText(/群名称/))
    await user.type(screen.getByLabelText(/群名称/), '本地草稿')
    await task(user, '签到赠送')
    await user.clear(screen.getByLabelText(/赠送标签/))
    await user.type(screen.getByLabelText(/赠送标签/), '附赠服务')
    adminApiJson.mockRejectedValueOnce(new Error('服务暂时不可用'))
    await user.click(publish())
    expect(await screen.findByRole('alert')).toHaveTextContent('服务暂时不可用')
    const failed = lastDraft()
    await task(user, 'QQ群')
    expect(screen.getByLabelText(/群名称/)).toHaveValue('本地草稿')
    await user.click(publish())
    await screen.findByText(/已发布版本 4：/)
    expect(lastDraft()).toEqual(failed)
    expect(lastDraft().expected_revision).toBe(3)
  })

  it('prevents overwriting after a revision conflict and protects reload of the complete draft', async () => {
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    await screen.findByRole('searchbox')
    await task(user, 'QQ群')
    await user.clear(screen.getByLabelText(/群名称/))
    await user.type(screen.getByLabelText(/群名称/), '本地客服群')
    adminApiJson.mockRejectedValueOnce(new ApiError('conflict', 409, { code: 'settings_conflict' }, '/api/admin/public-content'))
    await user.click(publish())
    expect(await screen.findByRole('alert')).toHaveTextContent('线上公开内容已被其他管理员更新')
    expect(publish()).toBeDisabled()
    await user.type(screen.getByLabelText(/群名称/), '修改')
    expect(publish()).toBeDisabled()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    await user.click(screen.getByRole('button', { name: '重新加载线上配置' }))
    expect(confirm).toHaveBeenCalledOnce()
    expect(screen.getByLabelText(/群名称/)).toHaveValue('本地客服群修改')
    confirm.mockReturnValue(true)
    await user.click(screen.getByRole('button', { name: '重新加载线上配置' }))
    await waitFor(() => expect(screen.getByLabelText(/群名称/)).toHaveValue(initial().qq_group.name))
  })

  it('disables editors while publication settles', async () => {
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    await screen.findByLabelText('购买链接')
    const field = screen.getByLabelText('购买链接')
    await user.type(field, 'https://example.com/monthly')
    let resolve!: (value: unknown) => void
    adminApiJson.mockReturnValueOnce(new Promise((done) => { resolve = done }))
    await user.click(publish())
    expect(field).toBeDisabled()
    const draft = lastDraft()
    resolve({ settings: { ...initial(), ...draft, revision: 4 } })
    await waitFor(() => expect(field).toBeEnabled())
    expect(field).toHaveValue('https://example.com/monthly')
  })

  it('publishes each product independently and allows a link to be cleared', async () => {
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    const select = await screen.findByLabelText('选择要编辑的方案或商品')
    for (const id of PUBLIC_PRICING_PLAN_IDS.filter((id) => id !== 'free_preview')) {
      await user.selectOptions(select, id)
      await user.type(screen.getByLabelText('购买链接'), ` https://example.com/${id} `)
    }
    await user.selectOptions(select, 'free_preview')
    expect(screen.queryByLabelText('购买链接')).not.toBeInTheDocument()
    await user.selectOptions(select, 'lifetime_upgrade')
    await user.clear(screen.getByLabelText(/升级手续费/))
    await user.type(screen.getByLabelText(/升级手续费/), '5 元')
    await user.type(screen.getByLabelText('升级商品链接'), 'https://example.com/upgrade')
    await user.click(publish())
    await screen.findByText(/已发布版本 4：/)
    expect(lastDraft().pricing.lifetime_upgrade).toEqual(expect.objectContaining({ service_fee: '5 元', purchase_url: 'https://example.com/upgrade' }))
    for (const id of PUBLIC_PRICING_PLAN_IDS.filter((id) => id !== 'free_preview')) expect(lastDraft().pricing.plans[id].purchase_url).toBe(`https://example.com/${id}`)
    await user.selectOptions(screen.getByLabelText('选择要编辑的方案或商品'), 'single_account_monthly')
    await user.clear(screen.getByLabelText('购买链接'))
    await user.click(publish())
    await waitFor(() => expect(lastDraft().pricing.plans.single_account_monthly.purchase_url).toBe(''))
    expect(lastDraft().expected_revision).toBe(4)
  })

  it('blocks publication during image upload even after changing task, then publishes the uploaded URL', async () => {
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    await screen.findByLabelText('购买链接')
    let resolveUpload!: (value: unknown) => void
    const url = `/api/site/public-content-image?id=${'a'.repeat(64)}`
    adminApiJson.mockImplementation(async (path: string, init?: { json?: object }) => path === '/api/admin/public-content-image' ? new Promise((resolve) => { resolveUpload = resolve }) : { settings: { ...initial(), ...init?.json, revision: 4 } })
    await user.upload(screen.getByLabelText('闲鱼分享图 · 上传图片'), new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], 'share.png', { type: 'image/png' }))
    await task(user, '常见问题')
    expect(screen.getByRole('button', { name: '正在上传…' })).toBeDisabled()
    resolveUpload({ url })
    await task(user, '方案价格与商品')
    await waitFor(() => expect(screen.getByLabelText('图片地址')).toHaveValue(url))
    await user.click(publish())
    await waitFor(() => expect(lastDraft().pricing.plans.single_account_monthly.share_image_url).toBe(url))
  })

  it.each([
    ['cdk_purchase.share_image_url', 'http://example.com/image.png'],
    ['pricing.plans.single_account_lifetime.purchase_url', 'http://example.com/buy'],
    ['thanks.sections.0.entries.2.avatar_url', 'http://example.com/avatar.png'],
  ])('opens and focuses a hidden invalid field: %s', async (path, value) => {
    const settings = initial()
    let parent: Record<string, unknown> = settings
    const keys = path.split('.')
    for (const key of keys.slice(0, -1)) parent = parent[key] as Record<string, unknown>
    parent[keys[keys.length - 1]] = value
    adminApiJson.mockResolvedValueOnce({ settings })
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    await screen.findByRole('searchbox')
    await user.click(publish())
    const invalid = await screen.findByDisplayValue(value)
    await waitFor(() => expect(invalid).toHaveFocus())
    expect(invalid).toHaveAttribute('aria-invalid', 'true')
    expect(invalid).toHaveAttribute('data-validation-path', path)
    expect(adminApiJson).toHaveBeenCalledTimes(1)
  })

  it('locates an invalid template inside another copy group and list item', async () => {
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    await screen.findByRole('searchbox')
    await find(user, '封存数量', /封存数量/)
    const field = screen.getByLabelText(/封存数量/)
    await user.clear(field)
    await user.paste('保留 {unknown} 份结果')
    await task(user, '常见问题')
    await user.click(publish())
    await waitFor(() => expect(field).toHaveFocus())
    expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(adminApiJson).toHaveBeenCalledTimes(1)
  })

  it('reorders selected FAQ items and retains the edited item', async () => {
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    await screen.findByRole('searchbox')
    await task(user, '常见问题')
    const list = screen.getByRole('list', { name: 'FAQ 条目' })
    await user.click(within(list).getAllByRole('button', { pressed: false })[0])
    await user.clear(screen.getByRole('textbox', { name: /^问题/ }))
    await user.type(screen.getByRole('textbox', { name: /^问题/ }), '更新后的第二个问题')
    await user.click(screen.getByRole('button', { name: '上移' }))
    await user.click(publish())
    await waitFor(() => expect(lastDraft()?.faq.items[0].question).toBe('更新后的第二个问题'))
  })

  it('publishes delivery presets with reordered steps and preserves custom copy and upgrade instructions', async () => {
    const settings = initial()
    const purchase = settings.pricing.presentation.purchase
    purchase.steps.unshift({ title: '核对订单', description: '保留这条自定义提示' })
    settings.cdk_purchase.instructions = '请保留订单号。'
    adminApiJson.mockResolvedValueOnce({ settings })
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    await screen.findByRole('searchbox')
    await task(user, '购买说明与规则')
    const manual = screen.getByRole('radio', { name: /^人工发货/ })
    expect(manual).toBeChecked()
    await user.click(screen.getByRole('radio', { name: /^自动发货/ }))
    expect(lastDraft()).toBeUndefined()
    await user.click(publish())
    await screen.findByText(/已发布版本 4/)
    const draft = lastDraft()
    const automatic = draft.pricing.presentation.purchase
    expect(automatic.delivery_title).toBe('自动发货')
    expect(automatic.delivery_help).toContain('自动发送兑换码')
    expect(automatic.steps[2].description).toContain('自动发送兑换码')
    expect(automatic.steps[0]).toEqual(purchase.steps[0])
    expect(automatic.upgrade_steps).toEqual(purchase.upgrade_steps)
    expect(draft.cdk_purchase).toEqual(settings.cdk_purchase)
    await user.click(manual)
    await user.click(publish())
    await waitFor(() => expect(lastDraft()?.pricing.presentation.purchase).toEqual(purchase))
  })

  it('keeps custom delivery text when the administrator cancels a preset change', async () => {
    const settings = initial()
    settings.pricing.presentation.purchase.delivery_help = '自定义的发送时间'
    adminApiJson.mockResolvedValueOnce({ settings })
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    await screen.findByRole('searchbox')
    await task(user, '购买说明与规则')
    await user.click(screen.getByRole('radio', { name: /^自动发货/ }))
    expect(confirm).toHaveBeenCalledOnce()
    expect(screen.getByLabelText(/^发货说明/)).toHaveValue('自定义的发送时间')
    expect(screen.getByRole('radio', { name: /^自动发货/ })).not.toBeChecked()
  })

  it('preserves common purchase settings when editing a product', async () => {
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    await screen.findByRole('searchbox')
    await task(user, '购买说明与规则')
    await user.type(screen.getByLabelText('购买补充说明'), ' 请在订单中领取 CDK。 ')
    await find(user, '闲鱼购买链接', /闲鱼购买链接/)
    await user.clear(screen.getByLabelText('闲鱼购买链接'))
    await user.type(screen.getByLabelText('闲鱼购买链接'), ' https://example.com/general ')
    await user.click(publish())
    await waitFor(() => expect(lastDraft()?.cdk_purchase).toEqual({ ...initial().cdk_purchase, instructions: '请在订单中领取 CDK。', xianyu_url: 'https://example.com/general' }))
  })

  it('maps duplicate identifiers to the collection and selects the offending item', async () => {
    const settings = initial()
    settings.faq.items[1].id = settings.faq.items[0].id
    adminApiJson.mockResolvedValueOnce({ settings })
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    await screen.findByRole('searchbox')
    await user.click(publish())
    expect(await screen.findByText('条目标识重复，请删除重复条目后重新添加。', { selector: 'p' })).toBeInTheDocument()
    await waitFor(() => expect(screen.getByDisplayValue(settings.faq.items[1].question)).toHaveAttribute('data-validation-path', 'faq.items.1.question'))
  })

  it.each([
    ['常见问题', '新增 FAQ', 'faqItems'], ['购买说明与规则', '新增说明', 'pricingDisclosures'],
    ['权益对比', '新增对比行', 'pricingComparisonRows'], ['致谢', '新增分组', 'thanksSections'], ['致谢', '新增条目', 'thanksEntries'],
  ] as const)('retains the collection limit for %s / %s', async (name, button, collection) => {
    const settings = initial()
    const limit = PUBLIC_CONTENT_LIMITS[collection]
    if (collection === 'faqItems') settings.faq.items = Array.from({ length: limit }, (_, i) => ({ ...settings.faq.items[0], id: `faq-${i}` }))
    if (collection === 'pricingDisclosures') settings.pricing.disclosures = Array.from({ length: limit }, (_, i) => `说明 ${i}`)
    if (collection === 'pricingComparisonRows') settings.pricing.comparison_rows = Array.from({ length: limit }, (_, i) => ({ ...settings.pricing.comparison_rows[0], id: `row-${i}` }))
    if (collection === 'thanksSections') settings.thanks.sections = Array.from({ length: limit }, (_, i) => ({ ...settings.thanks.sections[0], id: `section-${i}` }))
    if (collection === 'thanksEntries') settings.thanks.sections[0].entries = Array.from({ length: limit }, (_, i) => ({ ...settings.thanks.sections[0].entries[0], id: `entry-${i}` }))
    adminApiJson.mockResolvedValueOnce({ settings })
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    await screen.findByRole('searchbox')
    await task(user, name)
    expect(screen.getByRole('button', { name: button })).toBeDisabled()
    expect(screen.getByText(`已达到最多 ${limit} 项的上限。`)).toBeInTheDocument()
  })

  it('locates shared purchase and profile attendance copy in their owning tasks', async () => {
    const user = userEvent.setup()
    render(<PublicContentSettingsSection />)
    await screen.findByRole('searchbox')
    await find(user, '签到权益说明', /签到权益说明/)
    expect(document.activeElement).toHaveAttribute('data-validation-path', 'pricing.presentation.account.attendance_entitlement')
    await user.clear(screen.getByLabelText(/签到权益说明/))
    await user.type(screen.getByLabelText(/签到权益说明/), '维护卡赠送签到服务。')
    await find(user, '购买流程', /方案卡片与权益说明 \/ 购买流程/)
    expect(document.activeElement).toHaveAttribute('data-validation-path', 'pricing.presentation.cards.purchase_flow')
    await user.clear(screen.getByLabelText(/购买流程/))
    await user.type(screen.getByLabelText(/购买流程/), '下单后领取兑换码。')
    await user.click(publish())
    await waitFor(() => expect(lastDraft()?.pricing.presentation.account.attendance_entitlement).toBe('维护卡赠送签到服务。'))
    expect(lastDraft().pricing.presentation.cards.purchase_flow).toBe('下单后领取兑换码。')
  })

  it('does not expose publication when loading fails', async () => {
    adminApiJson.mockRejectedValueOnce(new Error('数据库不可用'))
    render(<PublicContentSettingsSection />)
    expect(await screen.findByRole('alert')).toHaveTextContent('数据库不可用')
    expect(screen.queryByRole('button', { name: '保存并发布' })).not.toBeInTheDocument()
  })
})
