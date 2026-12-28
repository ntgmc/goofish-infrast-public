import { describe, expect, it } from 'vitest'
import { copy } from '../copy/index'
import {
  cloneDefaultPublicContentSettings,
  DEFAULT_PUBLIC_CONTENT_DRAFT,
  normalizePublicContentSettings,
  parsePublicContentDraft,
  resolvePublicContentSettings,
  PUBLIC_CONTENT_DEFAULTS_REVISION,
  PUBLIC_PRICING_PLAN_IDS,
  ATTENDANCE_COMPARISON_ID,
} from './public-content'

describe('public content settings', () => {
  it('updates only the previous invitation answer to explain the activation day', () => {
    const stored = { ...cloneDefaultPublicContentSettings(), defaults_revision: 29 }
    const item = stored.faq.items.find(entry => entry.id === 'invitation-rewards')!
    const read = () => resolvePublicContentSettings(stored).content.faq.items.find(entry => entry.id === item.id)!
    item.answer = copy.publicContent.legacy_invitation_answer
    expect(read().answer).toContain('原激活日')
    item.answer = '本期奖励请查阅公告。'
    expect(read()).toEqual(item)
  })

  it('updates only the previous default priority coupon refund answer', () => {
    const stored = { ...cloneDefaultPublicContentSettings(), defaults_revision: 28 }
    const item = stored.faq.items.find(entry => entry.id === 'task-failure')!
    item.answer = copy.publicContent.legacy_task_failure_answer
    item.question = '取消后如何核对？'
    const read = () => resolvePublicContentSettings(stored).content.faq.items.find(entry => entry.id === item.id)!
    expect(read()).toMatchObject({ question: item.question, answer: expect.stringContaining('按原有效期退回') })
    item.answer = '请在背包核对原到期时间。'
    expect(read()).toEqual(item)
  })

  it('updates only the old default submission claim', () => {
    const stored = cloneDefaultPublicContentSettings()
    stored.pricing.presentation.cards.features[0] = '不限次数生成排班，优先处理'
    stored.pricing.presentation.cards.features[1] = '自定义说明'
    const cards = normalizePublicContentSettings({ ...stored, defaults_revision: 27 }).pricing.presentation.cards
    expect(cards.features[0]).toContain('12 个新任务')
    expect(cards.features[1]).toBe('自定义说明')
  })

  it('updates the previous default training FAQ while retaining edited answers', () => {
    const stored = { ...cloneDefaultPublicContentSettings(), defaults_revision: 26 }
    const item = stored.faq.items.find(entry => entry.id === 'training-roi')!
    item.answer = copy.publicContent.legacy_help_faq.find(entry => entry.id === item.id)!.answer
    const read = () => resolvePublicContentSettings(stored).content.faq.items.find(entry => entry.id === item.id)!.answer
    expect(read()).toContain('两种方式的排班可能不同')
    item.answer = '自定义培养说明'
    expect(read()).toBe(item.answer)
  })

  it('upgrades old pricing content without losing edits and adds attendance only once', () => {
    const legacy = JSON.parse(JSON.stringify(cloneDefaultPublicContentSettings()))
    legacy.defaults_revision = 23
    delete legacy.pricing.presentation
    for (const plan of Object.values(legacy.pricing.plans) as Record<string, unknown>[]) delete plan.audience
    legacy.pricing.comparison_rows = legacy.pricing.comparison_rows.filter((row: { id: string }) => row.id !== ATTENDANCE_COMPARISON_ID).reverse()
    legacy.pricing.plans.single_account_monthly.summary = '自定义卡片说明'
    legacy.pricing.plans.single_account_monthly.purchase_url = 'https://example.com/buy'
    const original = structuredClone(legacy)
    const resolved = resolvePublicContentSettings(legacy)
    expect(resolved.isFallback).toBe(false)
    expect(resolved.content.pricing.plans.single_account_monthly.summary).toBe('自定义卡片说明')
    expect(resolved.content.pricing.plans.single_account_monthly.purchase_url).toBe('https://example.com/buy')
    expect(resolved.content.pricing.presentation.attendance_gift.enabled).toBe(true)
    expect(resolved.content.pricing.comparison_rows.slice(0, -1)).toEqual(original.pricing.comparison_rows)
    expect(resolved.content.pricing.comparison_rows[resolved.content.pricing.comparison_rows.length - 1]?.id).toBe(ATTENDANCE_COMPARISON_ID)
    expect(normalizePublicContentSettings(resolved.content)).toEqual(resolved.content)
    expect(legacy).toEqual(original)
    resolved.content.pricing.comparison_rows = resolved.content.pricing.comparison_rows.filter((row) => row.id !== ATTENDANCE_COMPARISON_ID)
    expect(normalizePublicContentSettings(resolved.content).pricing.comparison_rows).toEqual(original.pricing.comparison_rows)
  })

  it('preserves an existing attendance row and its position, custom values and identity', () => {
    const stored = { ...cloneDefaultPublicContentSettings(), defaults_revision: 23 }
    const attendance = stored.pricing.comparison_rows.find((row) => row.id === ATTENDANCE_COMPARISON_ID)!
    delete attendance.availability
    attendance.id = 'custom-attendance'
    attendance.single_account_monthly = '自定义签到说明'
    stored.pricing.comparison_rows = [attendance, ...stored.pricing.comparison_rows.filter((row) => row !== attendance)]
    const migrated = normalizePublicContentSettings(stored)
    expect(migrated.pricing.comparison_rows).toEqual([{ ...attendance, availability: 'skland_attendance' }, ...stored.pricing.comparison_rows.slice(1)])
    migrated.pricing.comparison_rows[0].feature = '我的签到权益'
    expect(normalizePublicContentSettings(migrated).pricing.comparison_rows).toEqual(migrated.pricing.comparison_rows)
  })

  it('migrates gift defaults without overwriting custom copy, hidden state or row order', () => {
    const stored = JSON.parse(JSON.stringify(cloneDefaultPublicContentSettings()))
    stored.defaults_revision = 24
    delete stored.pricing.presentation.attendance_gift
    stored.pricing.presentation.cards.attendance = '自定义卡片签到名称'
    stored.pricing.presentation.account.attendance_entitlement = '有效维护卡包含每日自动签到，开启后为绑定 UID 执行。'
    const row = stored.pricing.comparison_rows.find((item: { id: string }) => item.id === ATTENDANCE_COMPARISON_ID)!
    row.feature = '自定义赠送项目'
    row.single_account_monthly = '授权后每日自动签到'
    row.single_account_annual = '自定义年度签到'
    const original = structuredClone(stored)
    const resolved = resolvePublicContentSettings(stored)
    expect(resolved.isFallback).toBe(false)
    const migrated = resolved.content
    expect(migrated.pricing.presentation.attendance_gift).toMatchObject({ enabled: true, label: '赠送权益', name: '自定义卡片签到名称' })
    expect(migrated.pricing.presentation.cards).not.toHaveProperty('attendance')
    expect(migrated.pricing.comparison_rows.map((item) => item.id)).toEqual(stored.pricing.comparison_rows.map((item: { id: string }) => item.id))
    expect(migrated.pricing.comparison_rows.find((item) => item.id === row.id)).toMatchObject({ feature: '自定义赠送项目', single_account_monthly: '赠送 · 授权后可使用自动签到', single_account_annual: '自定义年度签到' })
    expect(migrated.pricing.presentation.account.attendance_entitlement).toContain('附赠')
    expect(stored).toEqual(original)
    migrated.pricing.presentation.attendance_gift.enabled = false
    migrated.pricing.presentation.attendance_gift.rules = '管理员的赠送规则'
    migrated.pricing.presentation.account.attendance_entitlement = '自定义状态说明'
    expect(normalizePublicContentSettings(migrated)).toEqual(migrated)
    stored.pricing.presentation.cards.attendance = '每日自动签到'
    expect(normalizePublicContentSettings(stored).pricing.presentation.attendance_gift.name).toBe('森空岛自动签到')
  })

  it('refreshes old task copy field by field while preserving custom content and the stored input', () => {
    const stored = { ...cloneDefaultPublicContentSettings(), defaults_revision: 25 }
    const previous = copy.publicContent.legacy_pricing_task_copy
    const presentation = stored.pricing.presentation
    presentation.cards.recommendations = { ...previous.recommendations }
    Object.assign(presentation.story.exports, previous.exports)
    presentation.cards.features.reverse()
    stored.pricing.comparison_rows.reverse()
    stored.pricing.plans.single_account_lifetime.purchase_url = 'https://example.com/custom-purchase'
    const original = structuredClone(stored)
    const migrated = normalizePublicContentSettings(stored)
    expect(migrated.pricing.presentation.cards.recommendations).toEqual(DEFAULT_PUBLIC_CONTENT_DRAFT.pricing.presentation.cards.recommendations)
    expect(migrated.pricing.presentation.story.exports).toEqual(DEFAULT_PUBLIC_CONTENT_DRAFT.pricing.presentation.story.exports)
    expect(migrated).toEqual({ ...original, defaults_revision: PUBLIC_CONTENT_DEFAULTS_REVISION, pricing: { ...original.pricing, presentation: migrated.pricing.presentation } })
    expect(migrated.pricing.presentation.cards.features).toEqual(original.pricing.presentation.cards.features)
    expect(stored).toEqual(original)
    expect(normalizePublicContentSettings(migrated)).toEqual(migrated)

    presentation.cards.recommendations.single_account_lifetime = '管理员自定义标签'
    presentation.story.exports.body = '管理员自定义导出说明'
    const custom = normalizePublicContentSettings(stored).pricing.presentation
    expect(custom.cards.recommendations.single_account_monthly).toBe(DEFAULT_PUBLIC_CONTENT_DRAFT.pricing.presentation.cards.recommendations.single_account_monthly)
    expect(custom.cards.recommendations.single_account_lifetime).toBe('管理员自定义标签')
    expect(custom.story.exports.title).toBe(DEFAULT_PUBLIC_CONTENT_DRAFT.pricing.presentation.story.exports.title)
    expect(custom.story.exports.body).toBe('管理员自定义导出说明')
    stored.defaults_revision = PUBLIC_CONTENT_DEFAULTS_REVISION
    expect(normalizePublicContentSettings(stored)).toEqual(stored)
  })

  it('validates editable presentation and rejects unknown template variables', () => {
    const draft = structuredClone(DEFAULT_PUBLIC_CONTENT_DRAFT)
    draft.pricing.presentation.cards.archive_gift = '保留 {count} 份结果'
    draft.pricing.presentation.story.config.options = ['自定义配置']
    expect(parsePublicContentDraft(draft)).toEqual(draft)
    draft.pricing.presentation.cards.archive_gift = '保留 {unknown} 份结果'
    expect(() => parsePublicContentDraft(draft)).toThrow()
  })

  it('updates saved recompute wording without changing custom fields or the input', () => {
    const stored = { ...cloneDefaultPublicContentSettings(), defaults_revision: 22 }
    for (const planId of PUBLIC_PRICING_PLAN_IDS) {
      if (planId !== 'free_preview') stored.pricing.plans[planId].summary = copy.publicContent.legacy_recompute_summaries[planId]
    }
    const row = stored.pricing.comparison_rows.find((item) => item.feature === copy.publicContent.pricing_comparison_recompute)!
    row.feature = copy.publicContent.legacy_recompute_feature
    row.single_account_monthly = '管理员自定义权益说明'
    stored.pricing.plans.single_account_annual.summary = '管理员自定义方案说明'
    const original = structuredClone(stored)
    const migrated = normalizePublicContentSettings(stored)
    for (const planId of ['single_account_monthly', 'single_account_half_year', 'single_account_lifetime'] as const) {
      expect(migrated.pricing.plans[planId].summary).toBe(DEFAULT_PUBLIC_CONTENT_DRAFT.pricing.plans[planId].summary)
    }
    expect(migrated.pricing.plans.single_account_annual.summary).toBe('管理员自定义方案说明')
    expect(migrated.pricing.comparison_rows.find((item) => item.id === row.id)).toEqual({ ...row, feature: copy.publicContent.pricing_comparison_recompute })
    expect(migrated.defaults_revision).toBe(PUBLIC_CONTENT_DEFAULTS_REVISION)
    expect(stored).toEqual(original)
    expect(normalizePublicContentSettings(migrated)).toEqual(migrated)
    row.feature = '管理员自定义项目'
    expect(normalizePublicContentSettings(stored).pricing.comparison_rows).toEqual(stored.pricing.comparison_rows)
  })

  it('updates the saved default renewal instructions while preserving custom answers and removed FAQs', () => {
    const stored = { ...cloneDefaultPublicContentSettings(), defaults_revision: 21 }
    const expiry = stored.faq.items.find((item) => item.id === 'profile-expiry')!
    expiry.answer = copy.publicContent.legacy_profile_expiry_answer
    expect(normalizePublicContentSettings(stored).faq.items.find((item) => item.id === expiry.id)?.answer)
      .toBe(DEFAULT_PUBLIC_CONTENT_DRAFT.faq.items.find((item) => item.id === expiry.id)!.answer)
    expect(expiry.answer).toBe(copy.publicContent.legacy_profile_expiry_answer)
    expiry.answer = '自定义续期指引'
    expect(normalizePublicContentSettings(stored).faq).toEqual(stored.faq)
    stored.faq.items = stored.faq.items.filter((item) => item.id !== expiry.id)
    expect(normalizePublicContentSettings(stored).faq).toEqual(stored.faq)
  })

  it('updates saved help defaults while preserving order, removed entries, and unrelated settings', () => {
    const stored = { ...cloneDefaultPublicContentSettings(), defaults_revision: 20, updated_at: '2026-11-28T00:00:00.000Z' }
    for (const previous of copy.publicContent.legacy_help_faq) {
      Object.assign(stored.faq.items.find((item) => item.id === previous.id)!, previous)
    }
    stored.faq.items = stored.faq.items.filter((item) => item.id !== 'config-layout').reverse()
    const original = structuredClone(stored)
    const migrated = normalizePublicContentSettings(stored)
    expect(migrated.faq.items).toEqual(original.faq.items.map((item) => DEFAULT_PUBLIC_CONTENT_DRAFT.faq.items.find((entry) => entry.id === item.id)))
    expect(migrated).toEqual({ ...original, defaults_revision: PUBLIC_CONTENT_DEFAULTS_REVISION, faq: migrated.faq })
    expect(stored).toEqual(original)
    expect(normalizePublicContentSettings(migrated)).toEqual(migrated)
  })

  it.each(['question', 'answer', 'action'] as const)('preserves help customizations to %s and content saved at the current revision', (field) => {
    const stored = { ...cloneDefaultPublicContentSettings(), defaults_revision: 20 }
    for (const previous of copy.publicContent.legacy_help_faq) {
      Object.assign(stored.faq.items.find((item) => item.id === previous.id)!, previous, {
        [field]: field === 'action' ? 'qq_group' : '管理员自定义说明',
      })
    }
    expect(normalizePublicContentSettings(stored).faq).toEqual(stored.faq)
    for (const previous of copy.publicContent.legacy_help_faq) {
      Object.assign(stored.faq.items.find((item) => item.id === previous.id)!, previous, { action: 'none' })
    }
    stored.defaults_revision = PUBLIC_CONTENT_DEFAULTS_REVISION
    expect(normalizePublicContentSettings(stored).faq).toEqual(stored.faq)
  })

  it('updates saved result guides while preserving order, removed entries, and unrelated settings', () => {
    const stored = { ...cloneDefaultPublicContentSettings(), defaults_revision: 19, updated_at: '2026-11-26T00:00:00.000Z' }
    for (const previous of copy.publicContent.legacy_result_guide_faq) {
      Object.assign(stored.faq.items.find((item) => item.id === previous.id)!, previous)
    }
    stored.faq.items = stored.faq.items.filter((item) => item.id !== 'requirements').reverse()
    const original = structuredClone(stored)
    const migrated = normalizePublicContentSettings(stored)
    expect(migrated.faq.items).toEqual(original.faq.items.map((item) => DEFAULT_PUBLIC_CONTENT_DRAFT.faq.items.find((entry) => entry.id === item.id)))
    expect(migrated).toEqual({ ...original, defaults_revision: PUBLIC_CONTENT_DEFAULTS_REVISION, faq: migrated.faq })
    expect(stored).toEqual(original)
    expect(normalizePublicContentSettings(migrated)).toEqual(migrated)
  })

  it.each(['question', 'answer', 'action'] as const)('preserves result guide customizations to %s and content saved at the current revision', (field) => {
    const stored = { ...cloneDefaultPublicContentSettings(), defaults_revision: 19 }
    const previous = copy.publicContent.legacy_result_guide_faq.find((item) => item.id === 'use-json')!
    const item = stored.faq.items.find((entry) => entry.id === previous.id)!
    Object.assign(item, previous, { [field]: field === 'action' ? 'qq_group' : '管理员自定义说明' })
    expect(normalizePublicContentSettings(stored).faq).toEqual(stored.faq)
    Object.assign(item, previous, { action: 'none' })
    stored.defaults_revision = PUBLIC_CONTENT_DEFAULTS_REVISION
    expect(normalizePublicContentSettings(stored).faq).toEqual(stored.faq)
  })

  it('simplifies saved account rules while preserving custom content, removed rules, and the stored input', () => {
    const stored = { ...cloneDefaultPublicContentSettings(), defaults_revision: 17, updated_at: '2026-11-16T12:00:00.000Z' }
    stored.pricing.disclosures = [
      copy.publicContent.legacy_pricing_account_rule,
      copy.publicContent.legacy_pricing_prepaid_rule,
      copy.publicContent.lifetime_existing_rights_disclosure,
      copy.publicContent.legacy_pricing_anomaly_rule,
      copy.publicContent.legacy_pricing_review_rule,
      copy.publicContent.pricing_transfer_disclosure,
      copy.publicContent.legacy_pricing_unlimited_rule,
      '管理员自定义规则',
    ]
    const original = structuredClone(stored)
    const migrated = normalizePublicContentSettings(stored)
    expect(migrated.pricing.disclosures).toEqual([...DEFAULT_PUBLIC_CONTENT_DRAFT.pricing.disclosures, '管理员自定义规则'])
    expect(migrated.updated_at).toBe(stored.updated_at)
    expect(migrated.pricing.plans).toEqual(stored.pricing.plans)
    expect(stored).toEqual(original)
    expect(normalizePublicContentSettings(migrated)).toEqual(migrated)

    stored.pricing.disclosures = ['管理员自定义账号限制', copy.publicContent.legacy_pricing_review_rule]
    expect(normalizePublicContentSettings(stored).pricing.disclosures).toEqual(['管理员自定义账号限制', DEFAULT_PUBLIC_CONTENT_DRAFT.pricing.disclosures[2]])
    stored.defaults_revision = PUBLIC_CONTENT_DEFAULTS_REVISION
    expect(normalizePublicContentSettings(stored).pricing.disclosures).toEqual(stored.pricing.disclosures)
  })

  it('updates saved free Skland comparison defaults without replacing custom descriptions or mutating the input', () => {
    const stored = { ...cloneDefaultPublicContentSettings(), defaults_revision: 16 }
    const row = stored.pricing.comparison_rows.find((entry) => entry.feature === copy.publicContent.pricing_comparison_skland)!
    row.free_preview = copy.publicContent.legacy_free_skland_comparison
    row.single_account_annual = '管理员自定义导入说明'
    const original = structuredClone(stored)
    const migrated = normalizePublicContentSettings(stored)
    const updated = migrated.pricing.comparison_rows.find((entry) => entry.id === row.id)!
    expect(updated.free_preview).toBe(row.single_account_monthly)
    expect(updated.single_account_annual).toBe('管理员自定义导入说明')
    expect(stored).toEqual(original)
    expect(normalizePublicContentSettings(migrated)).toEqual(migrated)
    row.free_preview = '管理员自定义免费导入说明'
    expect(normalizePublicContentSettings(stored).pricing.comparison_rows.find((entry) => entry.id === row.id)!.free_preview).toBe(row.free_preview)
  })

  it('updates saved V1 workspace FAQ defaults while preserving order, removed entries, and the stored input', () => {
    const stored = { ...cloneDefaultPublicContentSettings(), defaults_revision: 15, updated_at: '2026-11-05T00:00:00.000Z' }
    stored.faq.items = copy.publicContent.legacy_v1_workspace_faq.map((item) => ({ ...item, action: 'none' as const })).reverse()
    stored.faq.items = stored.faq.items.filter((item) => item.id !== 'requirements')
    const original = structuredClone(stored)

    const migrated = normalizePublicContentSettings(stored)
    expect(migrated.faq.items).toEqual(original.faq.items.map((item) => DEFAULT_PUBLIC_CONTENT_DRAFT.faq.items.find((entry) => entry.id === item.id)))
    expect(migrated.pricing).toEqual(original.pricing)
    expect(migrated.updated_at).toBe(original.updated_at)
    expect(migrated.defaults_revision).toBe(PUBLIC_CONTENT_DEFAULTS_REVISION)
    expect(normalizePublicContentSettings(migrated)).toEqual(migrated)
    expect(stored).toEqual(original)
  })

  it.each(['question', 'answer', 'action'] as const)('preserves FAQ customizations to %s and content saved at the current revision', (field) => {
    const stored = { ...cloneDefaultPublicContentSettings(), defaults_revision: 15 }
    const previous = copy.publicContent.legacy_v1_workspace_faq.find((item) => item.id === 'cdk-account')!
    Object.assign(stored.faq.items.find((item) => item.id === previous.id)!, previous, {
      [field]: field === 'action' ? 'qq_group' : '管理员自定义说明',
    })
    expect(normalizePublicContentSettings(stored).faq).toEqual(stored.faq)

    Object.assign(stored.faq.items.find((item) => item.id === previous.id)!, previous)
    stored.defaults_revision = PUBLIC_CONTENT_DEFAULTS_REVISION
    expect(normalizePublicContentSettings(stored).faq).toEqual(stored.faq)
  })

  it('refreshes saved comparison defaults in place without changing purchase settings or the stored input', () => {
    const stored = { ...cloneDefaultPublicContentSettings(), defaults_revision: 14, updated_at: '2026-11-02T00:00:00.000Z' }
    stored.pricing.comparison_rows = copy.publicContent.legacy_pricing_comparison.map((row, index) => ({ ...row, id: `comparison-${index + 1}` }))
      .filter((row) => row.feature !== copy.publicContent.retired_commercial_comparison).reverse()
    stored.pricing.plans.single_account_monthly.purchase_url = 'https://example.com/custom-monthly'
    stored.pricing.plans.single_account_monthly.original_price = '20 元 / 30 天'
    stored.pricing.plans.single_account_monthly.display_price = '20 元 / 30 天'
    const original = structuredClone(stored)

    const migrated = normalizePublicContentSettings(stored)
    const defaults = DEFAULT_PUBLIC_CONTENT_DRAFT.pricing.comparison_rows
    const archive = defaults.find((row) => row.feature === copy.public.pricing_cards.archive_comparison)!
    const attendance = defaults.find((row) => row.id === ATTENDANCE_COMPARISON_ID)!
    expect(migrated.pricing.comparison_rows).toEqual([...defaults.filter((row) => row !== archive && row !== attendance).reverse(), archive, attendance])
    expect(migrated.pricing.plans).toEqual(original.pricing.plans)
    expect(migrated.updated_at).toBe(original.updated_at)
    expect(normalizePublicContentSettings(migrated)).toEqual(migrated)
    expect(stored).toEqual(original)
  })

  it('preserves custom comparison fields, row IDs, removed rows, and content saved at the current revision', () => {
    const stored = { ...cloneDefaultPublicContentSettings(), defaults_revision: 14 }
    const previous = copy.publicContent.legacy_pricing_comparison.find((row) => row.feature === 'MAA JSON 下载')!
    const download = stored.pricing.comparison_rows.find((row) => row.feature === 'MAA JSON 一键下载')!
    Object.assign(download, previous, { id: 'custom-download-id', single_account_annual: '管理员自定义导出说明' })
    delete download.single_account_monthly
    const manual = stored.pricing.comparison_rows.find((row) => row.feature === '手动排班')!
    manual.feature = '管理员自定义手动排班标题'
    stored.pricing.comparison_rows = stored.pricing.comparison_rows.filter((row) => row.feature !== '基建预设')
    const custom = { ...download, id: 'custom-benefit', feature: '管理员新增权益' }
    stored.pricing.comparison_rows.push(custom)

    const migrated = normalizePublicContentSettings(stored)
    expect(migrated.pricing.comparison_rows.find((row) => row.id === download.id)).toEqual({
      ...DEFAULT_PUBLIC_CONTENT_DRAFT.pricing.comparison_rows.find((row) => row.feature === 'MAA JSON 一键下载'),
      id: download.id,
      single_account_annual: '管理员自定义导出说明',
    })
    expect(migrated.pricing.comparison_rows.find((row) => row.id === manual.id)).toEqual(manual)
    expect(migrated.pricing.comparison_rows).not.toContainEqual(expect.objectContaining({ feature: '基建预设' }))
    expect(migrated.pricing.comparison_rows.find((row) => row.id === custom.id)).toEqual(custom)
    expect(normalizePublicContentSettings({ ...stored, defaults_revision: PUBLIC_CONTENT_DEFAULTS_REVISION }).pricing.comparison_rows).toEqual(stored.pricing.comparison_rows)
  })

  it('moves the archive comparison into saved content without replacing a configured row or its position', () => {
    const defaults = cloneDefaultPublicContentSettings()
    const archive = defaults.pricing.comparison_rows.find((row) => row.feature === copy.public.pricing_cards.archive_comparison)!
    const rows = defaults.pricing.comparison_rows.filter((row) => row.id !== archive.id).reverse()
    const stored = { ...defaults, defaults_revision: 18, pricing: { ...defaults.pricing, comparison_rows: rows } }

    expect(normalizePublicContentSettings(stored).pricing.comparison_rows).toEqual([...rows, archive])

    const configuredArchive = { ...archive, id: 'custom-archive', single_account_annual: '管理员自定义封存说明' }
    stored.pricing.comparison_rows = [configuredArchive, ...rows]
    expect(normalizePublicContentSettings(stored).pricing.comparison_rows).toEqual([configuredArchive, ...rows])

    stored.pricing.comparison_rows = rows
    expect(normalizePublicContentSettings({ ...stored, defaults_revision: PUBLIC_CONTENT_DEFAULTS_REVISION }).pricing.comparison_rows).toEqual(rows)
  })

  it('updates saved default account binding copy without changing prices, links, or the stored input', () => {
    const stored = { ...cloneDefaultPublicContentSettings(), defaults_revision: 13, updated_at: '2026-10-28T00:00:00.000Z' }
    for (const planId of PUBLIC_PRICING_PLAN_IDS) {
      stored.pricing.plans[planId].account_scope = copy.publicContent.legacy_account_binding.scopes[planId]
      stored.pricing.plans[planId].purchase_url = `https://example.com/${planId}`
    }
    const comparison = stored.pricing.comparison_rows.find((row) => row.feature === '更换游戏账号')!
    for (const planId of PUBLIC_PRICING_PLAN_IDS) {
      comparison[planId] = planId === 'free_preview' ? '不支持' : '不支持自行更换；需人工核验'
    }
    stored.faq.items.find((item) => item.id === 'change-bound-account')!.answer = copy.publicContent.legacy_account_binding.faq_answer
    const original = structuredClone(stored)

    const migrated = normalizePublicContentSettings(stored)
    for (const planId of PUBLIC_PRICING_PLAN_IDS) {
      expect(migrated.pricing.plans[planId]).toEqual({
        ...original.pricing.plans[planId],
        account_scope: DEFAULT_PUBLIC_CONTENT_DRAFT.pricing.plans[planId].account_scope,
      })
      expect(migrated.pricing.comparison_rows.find((row) => row.id === comparison.id)?.[planId]).toBe('❌ 绑定森空岛 UID 后不支持自行更换')
    }
    expect(migrated.faq).toEqual(DEFAULT_PUBLIC_CONTENT_DRAFT.faq)
    expect(migrated.updated_at).toBe(original.updated_at)
    expect(normalizePublicContentSettings(migrated)).toEqual(migrated)
    expect(stored).toEqual(original)
  })

  it('preserves custom account binding copy and only applies the default update to older revisions', () => {
    const stored = { ...cloneDefaultPublicContentSettings(), defaults_revision: 13 }
    stored.pricing.plans.single_account_monthly.account_scope = '管理员自定义账号范围'
    const comparison = stored.pricing.comparison_rows.find((row) => row.feature === '更换游戏账号')!
    comparison.single_account_monthly = '不支持自行更换；需人工核验'
    comparison.single_account_annual = '管理员自定义换绑说明'
    stored.faq.items.find((item) => item.id === 'change-bound-account')!.answer = '管理员自定义常见问题'

    const migrated = normalizePublicContentSettings(stored)
    expect(migrated.pricing.plans.single_account_monthly.account_scope).toBe('管理员自定义账号范围')
    expect(migrated.pricing.comparison_rows.find((row) => row.id === comparison.id)).toMatchObject({
      single_account_monthly: '❌ 绑定森空岛 UID 后不支持自行更换',
      single_account_annual: '管理员自定义换绑说明',
    })
    expect(migrated.faq).toEqual(stored.faq)
    expect(migrated.defaults_revision).toBe(PUBLIC_CONTENT_DEFAULTS_REVISION)

    migrated.pricing.comparison_rows.find((row) => row.id === comparison.id)!.single_account_monthly = '不支持自行更换；需人工核验'
    expect(normalizePublicContentSettings(migrated)).toEqual(migrated)
  })

  it('adds manual lifetime upgrade defaults to existing settings without replacing custom content', () => {
    const legacy = cloneDefaultPublicContentSettings()
    delete (legacy.pricing as Partial<typeof legacy.pricing>).lifetime_upgrade
    legacy.qq_group.number = '123456789'

    expect(resolvePublicContentSettings(legacy)).toMatchObject({
      isFallback: false,
      content: {
        qq_group: { number: '123456789' },
        pricing: { lifetime_upgrade: { purchase_url: '', service_fee: '3 元' } },
      },
    })
  })

  it('validates and trims the manual lifetime upgrade listing and fee', () => {
    const draft = structuredClone(DEFAULT_PUBLIC_CONTENT_DRAFT)
    draft.pricing.lifetime_upgrade = { ...draft.pricing.lifetime_upgrade, purchase_url: ' https://example.com/upgrade ', service_fee: ' 3.50 元 ' }
    expect(parsePublicContentDraft(draft).pricing.lifetime_upgrade).toEqual({
      purchase_url: 'https://example.com/upgrade',
      share_image_url: '',
      service_fee: '3.50 元',
    })

    draft.pricing.lifetime_upgrade.purchase_url = 'javascript:alert(1)'
    expect(() => parsePublicContentDraft(draft)).toThrow()
    draft.pricing.lifetime_upgrade.purchase_url = ''
    draft.pricing.lifetime_upgrade.service_fee = '-3 元'
    expect(() => parsePublicContentDraft(draft)).toThrow()
  })

  it('updates legacy preset and manual schedule defaults while preserving custom comparison copy', () => {
    const legacy = cloneDefaultPublicContentSettings()
    const legacyRecord = legacy as unknown as { defaults_revision: number }
    legacyRecord.defaults_revision = 7
    const preset = legacy.pricing.comparison_rows.find((row) => row.feature === '基建预设')!
    for (const planId of PUBLIC_PRICING_PLAN_IDS) preset[planId] = '支持右满252'
    preset.single_account_annual = '管理员自定义预设说明'
    legacy.pricing.comparison_rows = legacy.pricing.comparison_rows.filter((row) => row.feature !== '手动排班').reverse()
    const roi = legacy.pricing.comparison_rows.find((row) => row.feature === '培养建议与回本分析')!
    delete roi.single_account_monthly

    const migrated = normalizePublicContentSettings(legacy)
    expect(migrated.defaults_revision).toBe(PUBLIC_CONTENT_DEFAULTS_REVISION)
    expect(migrated.pricing.comparison_rows.find((row) => row.feature === '基建预设')).toMatchObject({
      id: preset.id,
      free_preview: '✅ 243、333、右满 / 满血 252',
      single_account_annual: '管理员自定义预设说明',
    })
    expect(migrated.pricing.comparison_rows.find((row) => row.feature === '培养建议与回本分析')?.single_account_monthly).toBe('✅ 比较培养收益、材料成本与回本天数')
    expect(migrated.pricing.comparison_rows.filter((row) => row.feature === '手动排班')).toEqual([
      DEFAULT_PUBLIC_CONTENT_DRAFT.pricing.comparison_rows.find((row) => row.feature === '手动排班'),
    ])
    expect(normalizePublicContentSettings(migrated)).toEqual(migrated)
    migrated.pricing.comparison_rows = migrated.pricing.comparison_rows.filter((row) => row.feature !== '手动排班')
    expect(normalizePublicContentSettings(migrated).pricing.comparison_rows).toEqual(migrated.pricing.comparison_rows)
  })

  it('defaults missing purchase URLs to empty without changing legacy prices', () => {
    const legacy = structuredClone(DEFAULT_PUBLIC_CONTENT_DRAFT)
    for (const id of PUBLIC_PRICING_PLAN_IDS) {
      Reflect.deleteProperty(legacy.pricing.plans[id], 'purchase_url')
      Reflect.deleteProperty(legacy.pricing.plans[id], 'share_image_url')
    }
    Reflect.deleteProperty(legacy.cdk_purchase, 'share_image_url')
    Reflect.deleteProperty(legacy.cdk_purchase, 'instructions')
    Reflect.deleteProperty(legacy.pricing.lifetime_upgrade, 'share_image_url')
    const parsed = parsePublicContentDraft(legacy)
    for (const id of PUBLIC_PRICING_PLAN_IDS) {
      expect(parsed.pricing.plans[id]).toMatchObject({ purchase_url: '', share_image_url: '' })
      expect(parsed.pricing.plans[id].display_price).toBe(DEFAULT_PUBLIC_CONTENT_DRAFT.pricing.plans[id].display_price)
    }
    expect(resolvePublicContentSettings({ ...cloneDefaultPublicContentSettings(), ...legacy }).isFallback).toBe(false)
  })

  it('preserves independent trimmed purchase URLs through normalization', () => {
    const draft = structuredClone(DEFAULT_PUBLIC_CONTENT_DRAFT)
    for (const id of PUBLIC_PRICING_PLAN_IDS.slice(1)) {
      draft.pricing.plans[id].purchase_url = `  https://example.com/${id}  `
    }
    const parsed = parsePublicContentDraft(draft)
    const resolved = resolvePublicContentSettings({ ...cloneDefaultPublicContentSettings(), ...parsed })
    expect(resolved.isFallback).toBe(false)
    for (const id of PUBLIC_PRICING_PLAN_IDS.slice(1)) {
      expect(resolved.content.pricing.plans[id].purchase_url).toBe(`https://example.com/${id}`)
    }
  })

  it.each(['http://example.com/buy', 'javascript:alert(1)', 'not-a-url'])('rejects unsafe purchase URL %s', (url) => {
    const draft = structuredClone(DEFAULT_PUBLIC_CONTENT_DRAFT)
    draft.pricing.plans.single_account_monthly.purchase_url = url
    expect(() => parsePublicContentDraft(draft)).toThrow()
  })

  it.each(['http://example.com/qr.png', 'javascript:alert(1)', 'data:image/png;base64,AA', '//example.com/qr.png', '/assets/../api/private', '/assets/qr.png?token=private', '/api/user/feedback?image_id=private', '/api/site/public-content-image?id=bad', `/api/site/public-content-image?id=${'a'.repeat(64)}&extra=1`])('rejects unsafe purchase media %s for every product', (url) => {
    const draft = structuredClone(DEFAULT_PUBLIC_CONTENT_DRAFT)
    for (const target of [draft.cdk_purchase, draft.pricing.plans.single_account_monthly, draft.pricing.lifetime_upgrade]) {
      target.share_image_url = url
      expect(() => parsePublicContentDraft(draft)).toThrow()
      target.share_image_url = ''
    }
  })

  it('discards retired QR uploads in saved settings while preserving every product link and share image', () => {
    const stored = cloneDefaultPublicContentSettings()
    const targets = [stored.cdk_purchase, ...Object.values(stored.pricing.plans), stored.pricing.lifetime_upgrade]
    for (const [index, target] of targets.entries()) {
      Object.assign(target, { qr_code_url: `https://example.com/old-qr-${index}.png`, share_image_url: `https://example.com/share-${index}.png` })
    }
    stored.pricing.plans.single_account_monthly.purchase_url = 'https://example.com/monthly'
    const resolved = resolvePublicContentSettings(stored)
    expect(resolved.isFallback).toBe(false)
    expect(resolved.content.pricing.plans.single_account_monthly.purchase_url).toBe('https://example.com/monthly')
    for (const [index, target] of [resolved.content.cdk_purchase, ...Object.values(resolved.content.pricing.plans), resolved.content.pricing.lifetime_upgrade].entries()) {
      expect(target).not.toHaveProperty('qr_code_url')
      expect(target.share_image_url).toBe(`https://example.com/share-${index}.png`)
    }
    expect(normalizePublicContentSettings(resolved.content)).toEqual(resolved.content)
  })

  it('accepts uploaded share image URLs for every purchase product and preserves them through normalization', () => {
    const stored = cloneDefaultPublicContentSettings()
    const url = `/api/site/public-content-image?id=${'a'.repeat(64)}`
    for (const target of [stored.cdk_purchase, stored.pricing.plans.single_account_monthly, stored.pricing.lifetime_upgrade]) {
      target.share_image_url = url
    }
    const resolved = resolvePublicContentSettings(stored)
    expect(resolved.isFallback).toBe(false)
    expect(resolved.content).toEqual(stored)
  })

  it('provides a valid editable default with the CDK purchase link, QQ group, and forty-eight FAQ items', () => {
    const parsed = parsePublicContentDraft(DEFAULT_PUBLIC_CONTENT_DRAFT)
    expect(parsed.cdk_purchase.xianyu_url).toMatch(/^https:\/\//)
    expect(parsed.qq_group).toMatchObject({ number: '891655477', join_url: expect.stringMatching(/^https:\/\//) })
    expect(parsed.faq.items).toHaveLength(48)
    expect(parsed.faq.items[parsed.faq.items.length - 1]).toMatchObject({ id: 'qq-group', action: 'qq_group' })
    expect(parsed.thanks.sections.map((section) => section.id)).toEqual(['data-community', 'developers', 'helpers'])
    expect(parsed.thanks.sections[1].entries[0]).toMatchObject({
      id: 'ntgmc',
      name: 'ntgmc',
      url: 'https://github.com/ntgmc',
      avatar_url: '/assets/credits/ntgmc.jpg',
    })
    expect(parsed.thanks.sections[2].entries[0]).toEqual({
      id: 'dake',
      name: 'DaKe.',
      description: '',
      url: '',
      avatar_url: '',
    })
    expect(parsed.pricing.plans).toMatchObject({
      single_account_monthly: { original_price: '12.9 元 / 30 天', discount_fold: 10, display_price: '12.9 元 / 30 天' },
      single_account_lifetime: { original_price: '59 元 / 长期', discount_fold: 10, display_price: '59 元 / 长期' },
    })
  })

  it('validates discount fields and migrates the old lifetime display price to the default sale price', () => {
    const invalid = structuredClone(DEFAULT_PUBLIC_CONTENT_DRAFT)
    invalid.pricing.plans.single_account_lifetime.original_price = '129'
    expect(() => parsePublicContentDraft(invalid)).toThrow()
    const invalidFold = structuredClone(DEFAULT_PUBLIC_CONTENT_DRAFT)
    invalidFold.pricing.plans.single_account_lifetime.discount_fold = 0
    expect(() => parsePublicContentDraft(invalidFold)).toThrow()

    const legacy = cloneDefaultPublicContentSettings()
    const legacyRecord = legacy as unknown as { defaults_revision: number }
    legacyRecord.defaults_revision = 6
    legacy.pricing.plans.single_account_lifetime = {
      ...legacy.pricing.plans.single_account_lifetime,
      original_price: '129 元 / 长期',
      discount_fold: 4,
      display_price: '51.6 元 / 长期',
    }
    const migrated = normalizePublicContentSettings(legacy)
    expect(migrated.pricing.plans.single_account_lifetime).toMatchObject({
      original_price: '59 元 / 长期',
      discount_fold: 10,
      display_price: '59 元 / 长期',
    })
  })

  it.each(['configured', 'display-only', 'current'] as const)('upgrades stored 49-yuan lifetime pricing with %s price fields', (mode) => {
    const stored = {
      ...cloneDefaultPublicContentSettings(),
      defaults_revision: 10,
      updated_at: '2026-10-01T00:00:00.000Z',
    }
    stored.pricing.intro = '先了解完整权益与限制，再选择适合自己的版本。公开产品包含免费预览与 49 元单账号终身版。'
    const plan = stored.pricing.plans.single_account_lifetime
    plan.purchase_url = 'https://example.com/lifetime'
    if (mode !== 'current') {
      plan.display_price = '49 元 / 长期'
      if (mode === 'configured') plan.original_price = '49 元 / 长期'
      else {
        Reflect.deleteProperty(plan, 'original_price')
        Reflect.deleteProperty(plan, 'discount_fold')
      }
    }
    stored.pricing.disclosures = [
      '早期已按 49 元购买的终身卡继续保留原有长期权益；当前公开终身卡价格为 59 元。',
      '管理员自定义提醒',
    ]
    const original = structuredClone(stored)

    const migrated = normalizePublicContentSettings(stored)
    expect(migrated.defaults_revision).toBe(PUBLIC_CONTENT_DEFAULTS_REVISION)
    expect(migrated.pricing.intro).toBe(DEFAULT_PUBLIC_CONTENT_DRAFT.pricing.intro)
    expect(migrated.pricing.plans.single_account_lifetime).toMatchObject({
      original_price: '59 元 / 长期',
      display_price: '59 元 / 长期',
      discount_fold: 10,
      purchase_url: 'https://example.com/lifetime',
    })
    expect(migrated.pricing.disclosures).toEqual([DEFAULT_PUBLIC_CONTENT_DRAFT.pricing.disclosures[1], '管理员自定义提醒'])
    expect(migrated.pricing.plans.single_account_monthly).toEqual(original.pricing.plans.single_account_monthly)
    expect(migrated.updated_at).toBe(stored.updated_at)
    expect(migrated.faq).toEqual(stored.faq)
    expect(normalizePublicContentSettings(migrated)).toEqual(migrated)
    expect(stored).toEqual(original)
  })

  it('preserves custom pricing copy and discounts during the lifetime price upgrade', () => {
    const stored = { ...cloneDefaultPublicContentSettings(), defaults_revision: 10 }
    stored.pricing.intro = '管理员自定义介绍'
    stored.pricing.plans.single_account_lifetime.discount_fold = 8
    stored.pricing.plans.single_account_lifetime.display_price = '47.2 元 / 长期'
    expect(normalizePublicContentSettings(stored).pricing).toEqual(stored.pricing)
  })

  it('rejects unsafe links, invalid group numbers, duplicate ids, and unknown fields', () => {
    const unsafePurchase = structuredClone(DEFAULT_PUBLIC_CONTENT_DRAFT)
    unsafePurchase.cdk_purchase.xianyu_url = 'javascript:alert(1)'
    expect(() => parsePublicContentDraft(unsafePurchase)).toThrow()

    const unsafe = structuredClone(DEFAULT_PUBLIC_CONTENT_DRAFT)
    unsafe.qq_group.join_url = 'javascript:alert(1)'
    expect(() => parsePublicContentDraft(unsafe)).toThrow()

    const badNumber = structuredClone(DEFAULT_PUBLIC_CONTENT_DRAFT)
    badNumber.qq_group.number = '1234'
    expect(() => parsePublicContentDraft(badNumber)).toThrow()

    const duplicate = structuredClone(DEFAULT_PUBLIC_CONTENT_DRAFT)
    duplicate.faq.items[1].id = duplicate.faq.items[0].id
    expect(() => parsePublicContentDraft(duplicate)).toThrow()

    const unsafeAvatar = structuredClone(DEFAULT_PUBLIC_CONTENT_DRAFT)
    unsafeAvatar.thanks.sections[1].entries[0].avatar_url = 'data:image/png;base64,unsafe'
    expect(() => parsePublicContentDraft(unsafeAvatar)).toThrow()

    const protocolRelativeAvatar = structuredClone(DEFAULT_PUBLIC_CONTENT_DRAFT)
    protocolRelativeAvatar.thanks.sections[1].entries[0].avatar_url = '//evil.example/avatar.jpg'
    expect(() => parsePublicContentDraft(protocolRelativeAvatar)).toThrow()

    expect(() => parsePublicContentDraft({ ...DEFAULT_PUBLIC_CONTENT_DRAFT, unknown: true })).toThrow()
  })

  it('trims the configured CDK purchase URL, allows an empty value, and enforces the length limit', () => {
    const configured = structuredClone(DEFAULT_PUBLIC_CONTENT_DRAFT)
    configured.cdk_purchase.xianyu_url = '  https://example.com/xianyu-listing  '
    expect(parsePublicContentDraft(configured).cdk_purchase.xianyu_url).toBe('https://example.com/xianyu-listing')

    configured.cdk_purchase.xianyu_url = ''
    expect(parsePublicContentDraft(configured).cdk_purchase.xianyu_url).toBe('')

    configured.cdk_purchase.xianyu_url = `https://example.com/${'a'.repeat(2049)}`
    expect(() => parsePublicContentDraft(configured)).toThrow()
  })

  it('normalizes omitted optional credit links and avatars to empty values', () => {
    const draft = structuredClone(DEFAULT_PUBLIC_CONTENT_DRAFT)
    const entry = draft.thanks.sections[0].entries[0] as { url?: string; avatar_url?: string }
    delete entry.url
    delete entry.avatar_url
    expect(parsePublicContentDraft(draft).thanks.sections[0].entries[0]).toMatchObject({ url: '', avatar_url: '' })
  })

  it('migrates only the untouched legacy default developer credit', () => {
    const legacy = cloneDefaultPublicContentSettings()
    delete (legacy as unknown as { defaults_revision?: number }).defaults_revision
    legacy.thanks.sections[1].entries[0] = {
      id: 'lingyu',
      name: '铃语',
      description: 'MaaTool 开发与维护。',
      url: '',
      avatar_url: '',
    }
    expect(normalizePublicContentSettings(legacy).thanks.sections[1].entries[0]).toMatchObject({
      id: 'ntgmc',
      name: 'ntgmc',
      url: 'https://github.com/ntgmc',
      avatar_url: '/assets/credits/ntgmc.jpg',
    })

    legacy.thanks.sections[1].entries[0].description = '管理员自定义说明'
    expect(normalizePublicContentSettings(legacy).thanks.sections[1].entries[0]).toMatchObject({
      id: 'lingyu',
      name: '铃语',
      description: '管理员自定义说明',
    })
  })

  it('upgrades the intermediate GitHub-hosted default avatar once', () => {
    const intermediate = cloneDefaultPublicContentSettings()
    delete (intermediate as unknown as { defaults_revision?: number }).defaults_revision
    intermediate.thanks.sections[1].entries[0].avatar_url = 'https://avatars.githubusercontent.com/u/74061867?v=4'
    expect(normalizePublicContentSettings(intermediate)).toMatchObject({
      defaults_revision: PUBLIC_CONTENT_DEFAULTS_REVISION,
      thanks: {
        sections: expect.arrayContaining([
          expect.objectContaining({
            id: 'developers',
            entries: [expect.objectContaining({ avatar_url: '/assets/credits/ntgmc.jpg' })],
          }),
        ]),
      },
    })
  })

  it('migrates untouched pricing copy to the grouped Pricing presentation', () => {
    const legacy = cloneDefaultPublicContentSettings()
    const legacyRecord = legacy as unknown as { defaults_revision: number }
    legacyRecord.defaults_revision = 5
    legacy.pricing.eyebrow = '公开 SKU'
    legacy.pricing.intro = '先了解完整权益与限制，再选择适合自己的版本。现在提供月卡、半年卡、年卡、终身卡，以及个人和商用积分单次排班。'

    expect(normalizePublicContentSettings(legacy)).toMatchObject({
      defaults_revision: PUBLIC_CONTENT_DEFAULTS_REVISION,
      pricing: {
        eyebrow: 'Pricing',
        intro: '个人维护方案有 30 天、90 天、365 天和终身卡可选，每份方案绑定一个游戏 UID。',
      },
    })

    legacy.pricing.eyebrow = '管理员自定义页眉'
    legacy.pricing.intro = '管理员自定义介绍'
    expect(normalizePublicContentSettings(legacy).pricing).toMatchObject({
      eyebrow: '管理员自定义页眉',
      intro: '管理员自定义介绍',
    })
  })

  it('retires the revision-eight default points introduction without reapplying previous migrations', () => {
    const stored = cloneDefaultPublicContentSettings()
    ;(stored as unknown as { defaults_revision: number }).defaults_revision = 8
    stored.pricing.intro = '个人维护方案有 30 天、90 天、365 天和终身卡可选，每份方案绑定一个游戏 UID。偶尔使用或需要商用时，也可以选择积分单次排班。'
    stored.pricing.comparison_rows = stored.pricing.comparison_rows.filter((row) => row.feature !== '手动排班')
    stored.pricing.disclosures = [
      '个人按次档案仅限本人非商业使用；商用档案仅可处理数据权利人已授权的数据。',
      '商用主排班按成功任务计费；MaaTool 账号、CDK、档案和积分均不可转让或转售。',
      '管理员自定义提醒',
    ]
    const migrated = normalizePublicContentSettings(stored)
    expect(migrated.pricing.intro).toBe(DEFAULT_PUBLIC_CONTENT_DRAFT.pricing.intro)
    expect(migrated.pricing.disclosures).toEqual([DEFAULT_PUBLIC_CONTENT_DRAFT.pricing.disclosures[3], '管理员自定义提醒'])
    expect(migrated.pricing.comparison_rows).toEqual(stored.pricing.comparison_rows)
    expect(normalizePublicContentSettings(migrated)).toEqual(migrated)

    stored.pricing.intro = '管理员自定义介绍'
    expect(normalizePublicContentSettings(stored).pricing.intro).toBe('管理员自定义介绍')
  })

  it('migrates only the untouched generic helper credit to DaKe.', () => {
    const legacy = cloneDefaultPublicContentSettings()
    delete (legacy as unknown as { defaults_revision?: number }).defaults_revision
    legacy.thanks.sections[2].entries[0] = {
      id: 'all-helpers',
      name: '所有参与开发、测试、反馈与验证的协助者',
      description: '每一次复现、建议、测试和反馈都让 MaaTool 更可靠。',
      url: '',
      avatar_url: '',
    }
    expect(normalizePublicContentSettings(legacy).thanks.sections[2].entries[0]).toEqual({
      id: 'dake',
      name: 'DaKe.',
      description: '',
      url: '',
      avatar_url: '',
    })

    legacy.thanks.sections[2].entries[0].description = '管理员自定义说明'
    expect(normalizePublicContentSettings(legacy).thanks.sections[2].entries[0]).toMatchObject({
      id: 'all-helpers',
      name: '所有参与开发、测试、反馈与验证的协助者',
      description: '管理员自定义说明',
    })
  })

  it('adds the current CDK purchase URL to legacy records without overwriting custom content or explicit empty values', () => {
    const legacy = cloneDefaultPublicContentSettings()
    const legacyRecord = legacy as unknown as { defaults_revision: number }
    legacyRecord.defaults_revision = 2
    legacy.qq_group.name = '管理员自定义群名'
    delete (legacy as unknown as { cdk_purchase?: unknown }).cdk_purchase

    const migrated = normalizePublicContentSettings(legacy)
    expect(migrated.defaults_revision).toBe(PUBLIC_CONTENT_DEFAULTS_REVISION)
    expect(migrated.qq_group.name).toBe('管理员自定义群名')
    expect(migrated.cdk_purchase.xianyu_url).toBe(DEFAULT_PUBLIC_CONTENT_DRAFT.cdk_purchase.xianyu_url)

    const disabled = cloneDefaultPublicContentSettings()
    const disabledRecord = disabled as unknown as { defaults_revision: number }
    disabledRecord.defaults_revision = 2
    disabled.cdk_purchase.xianyu_url = ''
    expect(normalizePublicContentSettings(disabled).cdk_purchase.xianyu_url).toBe('')

    expect(resolvePublicContentSettings({ ...legacy, cdk_purchase: null }).isFallback).toBe(true)
  })

  it('falls back to a fresh default for invalid stored records', () => {
    const fallback = normalizePublicContentSettings({ version: 0 })
    fallback.faq.items.splice(0, 1)
    expect(cloneDefaultPublicContentSettings().faq.items).toHaveLength(48)
  })

  it('upgrades the untouched stored FAQ without changing other content or its timestamp', () => {
    const stored = {
      ...cloneDefaultPublicContentSettings(),
      defaults_revision: 9,
      updated_at: '2026-10-01T00:00:00.000Z',
    }
    Object.assign(stored.faq, structuredClone(copy.publicContent.legacy_faq))
    stored.qq_group.name = '管理员自定义群名'
    stored.pricing.intro = copy.publicContent.retired_pricing_intro

    const migrated = normalizePublicContentSettings(stored)
    expect(migrated.faq).toEqual(DEFAULT_PUBLIC_CONTENT_DRAFT.faq)
    expect(migrated.defaults_revision).toBe(PUBLIC_CONTENT_DEFAULTS_REVISION)
    expect(migrated.updated_at).toBe(stored.updated_at)
    expect(migrated.qq_group).toEqual(stored.qq_group)
    expect(migrated.pricing).toEqual(stored.pricing)
    expect(normalizePublicContentSettings(migrated)).toEqual(migrated)
    expect(stored.faq.items).toHaveLength(19)
  })

  it.each(['edited', 'reordered', 'removed', 'added', 'empty', 'full'] as const)('preserves %s FAQ content while restoring missing presets during the default upgrade', (change) => {
    const stored = { ...cloneDefaultPublicContentSettings(), defaults_revision: 9 }
    Object.assign(stored.faq, structuredClone(copy.publicContent.legacy_faq))
    stored.faq.intro = '管理员自定义介绍'
    stored.faq.cta_heading = '管理员自定义标题'
    stored.faq.cta_body = '管理员自定义说明'
    if (change === 'edited') stored.faq.items[0].answer = '管理员自定义答案'
    if (change === 'reordered') stored.faq.items.reverse()
    if (change === 'removed') stored.faq.items.splice(0, 1)
    if (change === 'added') stored.faq.items.push({ id: 'custom', question: '自定义问题', answer: '自定义答案', action: 'none' })
    if (change === 'empty') stored.faq.items = []
    if (change === 'full') stored.faq.items = Array.from({ length: 50 }, (_, index) => ({ id: `custom-${index}`, question: '自定义问题', answer: '自定义答案', action: 'none' }))

    const migrated = normalizePublicContentSettings(stored)
    const missingItems = DEFAULT_PUBLIC_CONTENT_DRAFT.faq.items.filter((item) => !stored.faq.items.some((existing) => existing.id === item.id))
    expect(migrated.faq).toEqual({
      ...stored.faq,
      items: change === 'empty' || change === 'full'
        ? stored.faq.items
        : [...stored.faq.items, ...missingItems].map((item) => item.id === 'qq-group' ? DEFAULT_PUBLIC_CONTENT_DRAFT.faq.items.find((entry) => entry.id === 'qq-group') : item),
    })
    expect(normalizePublicContentSettings(migrated)).toEqual(migrated)
  })

  it.each([9, 10, 11])('restores the forty-eight presets from a revision-%i historical overwrite without losing the custom FAQ', (revision) => {
    const stored = {
      ...cloneDefaultPublicContentSettings(),
      defaults_revision: revision,
      updated_at: '2026-10-10T03:59:56.422Z',
    }
    stored.faq.items = structuredClone([...copy.publicContent.legacy_faq.items])
    stored.faq.items[0].answer = '管理员自定义答案'
    stored.faq.items.splice(11, 0, { id: 'custom-dormitory', question: '宿舍规则有什么区别？', answer: '管理员补充的宿舍说明', action: 'none' })
    const original = structuredClone(stored)

    const resolved = resolvePublicContentSettings(stored)
    const migrated = resolved.content
    expect(resolved.isFallback).toBe(false)
    expect(migrated.faq.items).toHaveLength(49)
    expect(migrated.faq.items.slice(0, 20)).toEqual(original.faq.items.map((item) => item.id === 'qq-group' ? DEFAULT_PUBLIC_CONTENT_DRAFT.faq.items.find((entry) => entry.id === 'qq-group') : item))
    expect(new Set(migrated.faq.items.map((item) => item.id))).toEqual(new Set([
      ...DEFAULT_PUBLIC_CONTENT_DRAFT.faq.items.map((item) => item.id), 'custom-dormitory',
    ]))
    expect(migrated).toEqual({ ...original, defaults_revision: PUBLIC_CONTENT_DEFAULTS_REVISION, faq: migrated.faq })
    expect(normalizePublicContentSettings(migrated)).toEqual(migrated)
    expect(stored).toEqual(original)

    migrated.faq.items = migrated.faq.items.filter((item) => item.id !== 'requirements')
    expect(normalizePublicContentSettings(migrated).faq).toEqual(migrated.faq)
  })

  it('keeps FAQ backfilling within the item limit without dropping existing entries', () => {
    const stored = { ...cloneDefaultPublicContentSettings(), defaults_revision: 11 }
    stored.faq.items = [stored.faq.items[0], ...Array.from({ length: 48 }, (_, index) => ({
      id: `custom-${index}`, question: '自定义问题', answer: '自定义答案', action: 'none' as const,
    }))]

    const migrated = normalizePublicContentSettings(stored)
    expect(migrated.faq.items).toHaveLength(50)
    expect(migrated.faq.items.slice(0, 49)).toEqual(stored.faq.items)
    expect(migrated.faq.items[49].id).toBe('account-concepts')
    expect(() => parsePublicContentDraft({ ...DEFAULT_PUBLIC_CONTENT_DRAFT, faq: migrated.faq })).not.toThrow()
    expect(normalizePublicContentSettings(migrated)).toEqual(migrated)
  })

  it('moves default contact copy to website feedback while preserving custom answers and community configuration', () => {
    const stored = { ...cloneDefaultPublicContentSettings(), defaults_revision: 12 }
    stored.faq.cta_body = copy.publicContent.legacy_feedback_cta
    const contact = stored.faq.items.find((item) => item.id === 'qq-group')!
    contact.question = copy.publicContent.legacy_faq.items.find((item) => item.id === 'qq-group')!.question
    contact.answer = copy.publicContent.legacy_feedback_join_answer
    const migrated = normalizePublicContentSettings(stored)
    expect(migrated.faq.cta_body).toBe(DEFAULT_PUBLIC_CONTENT_DRAFT.faq.cta_body)
    expect(migrated.faq.items.find((item) => item.id === 'qq-group')?.question).toBe(copy.publicContent.faq_join_question)
    expect(migrated.qq_group).toEqual(stored.qq_group)
    contact.answer = '管理员自定义的联系说明'
    expect(normalizePublicContentSettings(stored).faq.items.find((item) => item.id === 'qq-group')?.answer).toBe(contact.answer)
  })

  it('does not reapply the FAQ upgrade after an administrator restores earlier copy', () => {
    const stored = cloneDefaultPublicContentSettings()
    Object.assign(stored.faq, structuredClone(copy.publicContent.legacy_faq))
    expect(normalizePublicContentSettings(stored).faq).toEqual(stored.faq)
  })
})
