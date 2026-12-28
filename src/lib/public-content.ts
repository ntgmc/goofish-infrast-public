import { z } from 'zod'
import { publicCopy } from '../copy/zh-CN/public'
import { publicContentCopy } from '../copy/zh-CN/public-content'
import { getSku, productPolicies } from './product-catalog'
import { pricingPresentationSchema } from './pricing-content'
import { attendanceCopy } from '../copy/zh-CN/attendance'
import { legacyAttendancePricingCopy } from '../copy/zh-CN/pricing-content'

const copy = { public: publicCopy, publicContent: publicContentCopy }

export const PUBLIC_CONTENT_VERSION = 1 as const
export const PUBLIC_CONTENT_DEFAULTS_REVISION = 30 as const
export const ATTENDANCE_COMPARISON_ID = 'skland-attendance' as const
export const PUBLIC_PRICING_PLAN_IDS = [
  'free_preview',
  'single_account_monthly',
  'single_account_half_year',
  'single_account_annual',
  'single_account_lifetime',
] as const
type PublicPricingPlanId = typeof PUBLIC_PRICING_PLAN_IDS[number]
const LEGACY_PRICING_EYEBROW = copy.publicContent.legacy_pricing_eyebrow
const LEGACY_PRICING_INTRO = copy.publicContent.legacy_pricing_intro
export const PUBLIC_CONTENT_LIMITS = Object.freeze({
  faqItems: 50,
  pricingDisclosures: 30,
  pricingComparisonRows: 50,
  thanksSections: 12,
  thanksEntries: 50,
})

const identifier = z.string().trim().min(1).max(80).regex(/^[A-Za-z0-9_-]+$/)
const text = (max: number) => z.string().trim().min(1).max(max)
const httpsUrlOrEmpty = z.string().trim().max(2048).refine((value) => value === '' || isHttpsUrl(value), {
  message: copy.publicContent.validation_invalid,
})
const optionalHttpsUrl = httpsUrlOrEmpty.optional().default('')
const optionalImageUrl = z.string().trim().max(2048).refine((value) => value === '' || isHttpsUrl(value) || isSafeSiteAssetUrl(value), {
  message: copy.publicContent.validation_invalid,
}).optional().default('')
const defaultDeveloper = {
  id: 'ntgmc',
  name: copy.publicContent.thanks_developer_name,
  url: 'https://github.com/ntgmc',
  avatarUrl: '/assets/credits/ntgmc.jpg',
} as const

const faqItemSchema = z.strictObject({
  id: identifier,
  question: text(160),
  answer: text(4000),
  action: z.enum(['none', 'qq_group']),
})

const pricingPriceLabel = z.string().trim().max(40).regex(/^\d+(?:\.\d{1,2})?\s*元(?:\s*\/\s*\S.*)?$/, {
  message: copy.publicContent.validation_pricing_price_format,
})
const pricingDiscountFold = z.number().int().min(1).max(10)

const purchaseImageUrl = z.string().trim().max(2048).refine((value) => value === '' || isHttpsUrl(value) || isSafeSiteAssetUrl(value)
  || /^\/api\/site\/public-content-image\?id=[a-f0-9]{64}$/.test(value), { message: copy.publicContent.validation_invalid }).optional().default('')
const purchaseMediaFields = {
  share_image_url: purchaseImageUrl,
}

const pricingPlanSchema = z.strictObject({
  ...purchaseMediaFields,
  purchase_url: optionalHttpsUrl,
  label: text(80),
  badge: text(40),
  display_price: text(40),
  original_price: pricingPriceLabel,
  discount_fold: pricingDiscountFold,
  summary: text(1000),
  account_scope: text(500),
  audience: text(500),
})

const pricingPlanInputSchema = z.preprocess(discardUploadedQr, z.strictObject({
  ...purchaseMediaFields,
  purchase_url: optionalHttpsUrl,
  label: text(80),
  badge: text(40),
  display_price: text(40).optional(),
  original_price: pricingPriceLabel.optional(),
  discount_fold: pricingDiscountFold.optional(),
  summary: text(1000),
  account_scope: text(500),
  audience: text(500).optional(),
}))

// Saved content can still contain the retired upload field.
function discardUploadedQr(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  const { qr_code_url: _uploadedQr, ...content } = value as Record<string, unknown>
  return content
}

type PublicPricingSku = ReturnType<typeof getSku> & {
  display_price: string
  original_display_price: string
  default_discount_fold: number
}

const freePreview = getSku('free_preview') as PublicPricingSku
const singleAccountMonthly = getSku('single_account_monthly') as PublicPricingSku
const singleAccountHalfYear = getSku('single_account_half_year') as PublicPricingSku
const singleAccountAnnual = getSku('single_account_annual') as PublicPricingSku
const singleAccountLifetime = getSku('single_account_lifetime') as PublicPricingSku

const defaultPricingPlans = {
  free_preview: {
    purchase_url: '',
    share_image_url: '',
    label: freePreview.label,
    badge: copy.public.pages_PricingPage_005,
    display_price: freePreview.display_price!,
    original_price: freePreview.original_display_price!,
    discount_fold: freePreview.default_discount_fold,
    summary: freePreview.summary,
    account_scope: freePreview.account_scope,
    audience: freePreview.audience,
  },
  single_account_monthly: {
    purchase_url: '',
    share_image_url: '',
    label: singleAccountMonthly.label,
    badge: copy.publicContent.default_pricing_badge_monthly,
    display_price: singleAccountMonthly.display_price!,
    original_price: singleAccountMonthly.original_display_price!,
    discount_fold: singleAccountMonthly.default_discount_fold,
    summary: singleAccountMonthly.summary,
    account_scope: singleAccountMonthly.account_scope,
    audience: singleAccountMonthly.audience,
  },
  single_account_half_year: {
    purchase_url: '',
    share_image_url: '',
    label: singleAccountHalfYear.label,
    badge: copy.publicContent.default_pricing_badge_half_year,
    display_price: singleAccountHalfYear.display_price!,
    original_price: singleAccountHalfYear.original_display_price!,
    discount_fold: singleAccountHalfYear.default_discount_fold,
    summary: singleAccountHalfYear.summary,
    account_scope: singleAccountHalfYear.account_scope,
    audience: singleAccountHalfYear.audience,
  },
  single_account_annual: {
    purchase_url: '',
    share_image_url: '',
    label: singleAccountAnnual.label,
    badge: copy.publicContent.default_pricing_badge_annual,
    display_price: singleAccountAnnual.display_price!,
    original_price: singleAccountAnnual.original_display_price!,
    discount_fold: singleAccountAnnual.default_discount_fold,
    summary: singleAccountAnnual.summary,
    account_scope: singleAccountAnnual.account_scope,
    audience: singleAccountAnnual.audience,
  },
  single_account_lifetime: {
    purchase_url: '',
    share_image_url: '',
    label: singleAccountLifetime.label,
    badge: copy.publicContent.default_pricing_badge_lifetime,
    display_price: singleAccountLifetime.display_price!,
    original_price: singleAccountLifetime.original_display_price!,
    discount_fold: singleAccountLifetime.default_discount_fold,
    summary: singleAccountLifetime.summary,
    account_scope: singleAccountLifetime.account_scope,
    audience: singleAccountLifetime.audience,
  },
} satisfies Record<PublicPricingPlanId, z.infer<typeof pricingPlanSchema>>

const previousDefaultPricingPlans = copy.publicContent.legacy_pricing_plans

const pricingPlansSchema = z.strictObject({
  free_preview: pricingPlanInputSchema,
  single_account_monthly: pricingPlanInputSchema.optional(),
  single_account_half_year: pricingPlanInputSchema.optional(),
  single_account_annual: pricingPlanInputSchema.optional(),
  single_account_lifetime: pricingPlanInputSchema,
}).transform((plans) => ({
  free_preview: normalizePricingPlan(plans.free_preview, defaultPricingPlans.free_preview, freePreview.display_price!),
  single_account_monthly: normalizePricingPlan(plans.single_account_monthly, defaultPricingPlans.single_account_monthly, singleAccountMonthly.display_price!),
  single_account_half_year: normalizePricingPlan(plans.single_account_half_year, defaultPricingPlans.single_account_half_year, singleAccountHalfYear.display_price!),
  single_account_annual: normalizePricingPlan(plans.single_account_annual, defaultPricingPlans.single_account_annual, singleAccountAnnual.display_price!),
  single_account_lifetime: normalizePricingPlan(plans.single_account_lifetime, defaultPricingPlans.single_account_lifetime, singleAccountLifetime.display_price!),
}))

const comparisonRowSchema = z.strictObject({
  id: identifier,
  availability: z.literal('skland_attendance').optional(),
  feature: text(120),
  free_preview: text(1000),
  single_account_monthly: text(1000).optional(),
  single_account_half_year: text(1000).optional(),
  single_account_annual: text(1000).optional(),
  single_account_lifetime: text(1000),
})

const thanksEntrySchema = z.strictObject({
  id: identifier,
  name: text(120),
  description: z.string().trim().max(1000),
  url: optionalHttpsUrl,
  avatar_url: optionalImageUrl,
})

const thanksSectionSchema = z.strictObject({
  id: identifier,
  heading: text(120),
  intro: text(1000),
  entries: z.array(thanksEntrySchema).max(PUBLIC_CONTENT_LIMITS.thanksEntries).superRefine((entries, context) => addDuplicateIdIssues(entries, context)),
})

export const publicContentDraftSchema = z.strictObject({
  cdk_purchase: z.preprocess(discardUploadedQr, z.strictObject({
    ...purchaseMediaFields,
    xianyu_url: httpsUrlOrEmpty,
    instructions: z.string().trim().max(2000).optional().default(''),
  })),
  qq_group: z.strictObject({
    name: text(80),
    number: z.string().trim().regex(/^[1-9]\d{4,11}$/),
    join_url: z.string().trim().max(2048).refine(isHttpsUrl, { message: copy.publicContent.validation_invalid }),
    link_label: text(80),
  }),
  faq: z.strictObject({
    eyebrow: text(80),
    title: text(80),
    intro: text(1000),
    cta_heading: text(120),
    cta_body: text(1000),
    items: z.array(faqItemSchema).max(PUBLIC_CONTENT_LIMITS.faqItems).superRefine((items, context) => addDuplicateIdIssues(items, context)),
  }),
  pricing: z.strictObject({
    eyebrow: text(80),
    title: text(80),
    intro: text(1000),
    plans: pricingPlansSchema,
    presentation: pricingPresentationSchema,
    lifetime_upgrade: z.preprocess(discardUploadedQr, z.strictObject({
      ...purchaseMediaFields,
      purchase_url: optionalHttpsUrl,
      service_fee: pricingPriceLabel.default(copy.publicContent.default_lifetime_upgrade_fee),
    })).default({ purchase_url: '', share_image_url: '', service_fee: copy.publicContent.default_lifetime_upgrade_fee }),
    policy_heading: text(120),
    disclosures: z.array(text(500)).max(PUBLIC_CONTENT_LIMITS.pricingDisclosures),
    comparison_heading: text(120),
    comparison_rows: z.array(comparisonRowSchema).max(PUBLIC_CONTENT_LIMITS.pricingComparisonRows).superRefine((items, context) => addDuplicateIdIssues(items, context)),
    support_heading: text(120),
    support_body: text(1000),
  }),
  thanks: z.strictObject({
    eyebrow: text(80),
    title: text(80),
    intro: text(1000),
    sections: z.array(thanksSectionSchema).max(PUBLIC_CONTENT_LIMITS.thanksSections).superRefine((items, context) => addDuplicateIdIssues(items, context)),
  }),
})

export type PublicContentDraftV1 = z.infer<typeof publicContentDraftSchema>
export type PublicContentSettingsV1 = PublicContentDraftV1 & {
  version: typeof PUBLIC_CONTENT_VERSION
  defaults_revision: typeof PUBLIC_CONTENT_DEFAULTS_REVISION
  updated_at: string | null
}
export type AdminPublicContentSettingsV1 = PublicContentSettingsV1 & {
  revision: number
}

export const DEFAULT_PUBLIC_CONTENT_DRAFT: PublicContentDraftV1 = {
  cdk_purchase: {
    xianyu_url: 'https://m.tb.cn/h.RGCWZHH?tk=X063g9yLZxZ%20MF287',
    share_image_url: '',
    instructions: '',
  },
  qq_group: {
    name: copy.publicContent.default_qq_name,
    number: '891655477',
    join_url: 'https://qm.qq.com/cgi-bin/qm/qr?_wv=1027&k=Hx_aCfNq_KOuGJ2w0KiRdvzIo33PlkQ6',
    link_label: copy.publicContent.default_qq_link_label,
  },
  faq: {
    eyebrow: copy.public.pages_PublicInfoPage_044,
    title: copy.public.pages_PublicInfoPage_043,
    intro: copy.public.pages_PublicInfoPage_045,
    cta_heading: copy.public.pages_PublicInfoPage_065,
    cta_body: copy.public.pages_PublicInfoPage_066,
    items: [
      faq('requirements', copy.public.pages_PublicInfoPage_002, copy.public.pages_PublicInfoPage_003),
      faq('account-concepts', copy.public.pages_PublicInfoPage_081, copy.public.pages_PublicInfoPage_082),
      faq('game-password', copy.public.pages_PublicInfoPage_083, copy.public.pages_PublicInfoPage_084),
      faq('free-versus-lifetime', copy.public.pages_PublicInfoPage_085, copy.public.pages_PublicInfoPage_086),
      faq('cdk-account', copy.public.pages_PublicInfoPage_004, copy.public.pages_PublicInfoPage_005),
      faq('skland-data', copy.public.pages_PublicInfoPage_006, copy.public.pages_PublicInfoPage_007),
      faq('skland-save', copy.public.pages_PublicInfoPage_087, copy.public.pages_PublicInfoPage_088),
      faq('skland-refresh', copy.public.pages_PublicInfoPage_089, copy.public.pages_PublicInfoPage_090),
      faq('use-json', copy.public.pages_PublicInfoPage_008, copy.public.pages_PublicInfoPage_009),
      faq('json-unavailable', copy.public.pages_PublicInfoPage_091, copy.public.pages_PublicInfoPage_092),
      faq('schedule-modes', copy.public.pages_PublicInfoPage_093, copy.public.pages_PublicInfoPage_094),
      faq('result-differences', copy.public.pages_PublicInfoPage_010, copy.public.pages_PublicInfoPage_011),
      faq('depot-versus-schedule', copy.public.pages_PublicInfoPage_012, copy.public.pages_PublicInfoPage_013),
      faq('import-failure', copy.public.pages_PublicInfoPage_014, copy.public.pages_PublicInfoPage_015),
      faq('change-bound-account', copy.public.pages_PublicInfoPage_095, copy.public.pages_PublicInfoPage_096),
      faq('data-security', copy.public.pages_PublicInfoPage_097, copy.public.pages_PublicInfoPage_098),
      faq('delete-account', copy.public.pages_PublicInfoPage_016, copy.public.pages_PublicInfoPage_017),
      faq('support-info', copy.public.pages_PublicInfoPage_099, copy.public.pages_PublicInfoPage_100),
      ...copy.public.faq_additional_items.map((item) => faq(item.id, item.question, item.answer)),
      faq('qq-group', copy.publicContent.faq_join_question, copy.publicContent.faq_join_answer, 'qq_group'),
    ],
  },
  pricing: {
    eyebrow: copy.public.pages_PricingPage_002,
    title: copy.public.pages_PricingPage_001,
    intro: copy.public.pages_PricingPage_003,
    plans: {
      free_preview: { ...defaultPricingPlans.free_preview },
      single_account_monthly: { ...defaultPricingPlans.single_account_monthly },
      single_account_half_year: { ...defaultPricingPlans.single_account_half_year },
      single_account_annual: { ...defaultPricingPlans.single_account_annual },
      single_account_lifetime: { ...defaultPricingPlans.single_account_lifetime },
    },
    presentation: pricingPresentationSchema.parse(undefined),
    lifetime_upgrade: { purchase_url: '', share_image_url: '', service_fee: copy.publicContent.default_lifetime_upgrade_fee },
    policy_heading: copy.public.pages_PricingPage_006,
    disclosures: [...productPolicies.public_disclosures],
    comparison_heading: copy.public.pages_PricingPage_007,
    comparison_rows: [
      ...productPolicies.public_feature_comparison.map((row, index) => ({
        id: `comparison-${index + 1}`,
        ...row,
      })).filter((row) => row.feature !== copy.publicContent.retired_commercial_comparison),
      {
        id: ATTENDANCE_COMPARISON_ID,
        availability: 'skland_attendance',
        feature: attendanceCopy.comparisonName,
        free_preview: attendanceCopy.manualOnly,
        single_account_monthly: attendanceCopy.included,
        single_account_half_year: attendanceCopy.included,
        single_account_annual: attendanceCopy.included,
        single_account_lifetime: attendanceCopy.included,
      },
    ],
    support_heading: copy.public.pages_PricingPage_009,
    support_body: productPolicies.support.sla_statement,
  },
  thanks: {
    eyebrow: copy.publicContent.thanks_eyebrow,
    title: copy.publicContent.thanks_title,
    intro: copy.publicContent.thanks_intro,
    sections: [
      {
        id: 'data-community',
        heading: copy.publicContent.thanks_data_heading,
        intro: copy.publicContent.thanks_data_intro,
        entries: [
          thanksEntry('yituliu', copy.publicContent.thanks_yituliu_name, copy.publicContent.thanks_yituliu_description),
          thanksEntry('penguin-statistics', copy.publicContent.thanks_penguin_name, copy.publicContent.thanks_penguin_description),
          thanksEntry('prts-wiki', copy.publicContent.thanks_prts_name, copy.publicContent.thanks_prts_description),
          thanksEntry('maa', copy.publicContent.thanks_maa_name, copy.publicContent.thanks_maa_description),
        ],
      },
      {
        id: 'developers',
        heading: copy.publicContent.thanks_developer_heading,
        intro: copy.publicContent.thanks_developer_intro,
        entries: [thanksEntry(
          defaultDeveloper.id,
          defaultDeveloper.name,
          copy.publicContent.thanks_developer_description,
          defaultDeveloper.url,
          defaultDeveloper.avatarUrl,
        )],
      },
      {
        id: 'helpers',
        heading: copy.publicContent.thanks_helpers_heading,
        intro: copy.publicContent.thanks_helpers_intro,
        entries: [thanksEntry('dake', copy.publicContent.thanks_helpers_name, '')],
      },
    ],
  },
}

const DEFAULT_PUBLIC_CONTENT_SETTINGS: PublicContentSettingsV1 = {
  version: PUBLIC_CONTENT_VERSION,
  defaults_revision: PUBLIC_CONTENT_DEFAULTS_REVISION,
  ...DEFAULT_PUBLIC_CONTENT_DRAFT,
  updated_at: null,
}

export function parsePublicContentDraft(value: unknown): PublicContentDraftV1 {
  return publicContentDraftSchema.parse(value)
}

export function normalizePublicContentSettings(value: unknown): PublicContentSettingsV1 {
  return resolvePublicContentSettings(value).content
}

export function resolvePublicContentSettings(value: unknown): { content: PublicContentSettingsV1; isFallback: boolean } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { content: cloneDefaultPublicContentSettings(), isFallback: true }
  }
  const source = value as Record<string, unknown>
  const parsed = publicContentDraftSchema.safeParse({
    cdk_purchase: Object.prototype.hasOwnProperty.call(source, 'cdk_purchase')
      ? source.cdk_purchase
      : DEFAULT_PUBLIC_CONTENT_DRAFT.cdk_purchase,
    qq_group: source.qq_group,
    faq: source.faq,
    pricing: source.pricing,
    thanks: source.thanks,
  })
  if (!parsed.success || source.version !== PUBLIC_CONTENT_VERSION) {
    return { content: cloneDefaultPublicContentSettings(), isFallback: true }
  }
  const storedDefaultsRevision = normalizeDefaultsRevision(source.defaults_revision)
  const normalizedDraft = normalizePricingComparisonDefaults(parsed.data)
  let migratedDraft = storedDefaultsRevision < 8
    ? migrateDefaultPricingContent(migrateLegacyDefaultCredits(normalizedDraft))
    : normalizedDraft
  if (storedDefaultsRevision < 9) migratedDraft = migrateLegacyPricingCopy(migratedDraft)
  if (storedDefaultsRevision < 11) migratedDraft = migrateLegacyLifetimePricing(migratedDraft)
  if (storedDefaultsRevision < 12) migratedDraft = migrateDefaultFaqContent(migratedDraft)
  if (storedDefaultsRevision < 13) {
    if (migratedDraft.faq.cta_body === copy.publicContent.legacy_feedback_cta) {
      migratedDraft.faq.cta_body = DEFAULT_PUBLIC_CONTENT_DRAFT.faq.cta_body
    }
    const previousContact = copy.publicContent.legacy_faq.items.find((item) => item.id === 'qq-group')!
    migratedDraft.faq.items = migratedDraft.faq.items.map((item) => item.id === previousContact.id && item.question === previousContact.question
      && (item.answer === previousContact.answer || item.answer === copy.publicContent.legacy_feedback_join_answer)
      ? { ...item, question: copy.publicContent.faq_join_question, answer: copy.publicContent.faq_join_answer } : item)
  }
  if (storedDefaultsRevision < 14) {
    const previous = copy.publicContent.legacy_account_binding
    for (const planId of PUBLIC_PRICING_PLAN_IDS) {
      const plan = migratedDraft.pricing.plans[planId]
      if (plan.account_scope === previous.scopes[planId]) plan.account_scope = defaultPricingPlans[planId].account_scope
    }
    const comparison = productPolicies.public_feature_comparison.find((row) => row.feature === copy.publicContent.pricing_comparison_bound_account)!
    for (const row of migratedDraft.pricing.comparison_rows) {
      if (row.feature !== comparison.feature) continue
      for (const planId of PUBLIC_PRICING_PLAN_IDS) {
        const oldValue = planId === 'free_preview' ? previous.comparison_free : previous.comparison_paid
        if (row[planId] === oldValue) row[planId] = comparison[planId]
      }
    }
    migratedDraft.faq.items = migratedDraft.faq.items.map((item) => item.id === 'change-bound-account'
      && item.question === copy.public.pages_PublicInfoPage_095 && item.answer === previous.faq_answer
      ? { ...item, answer: copy.public.pages_PublicInfoPage_096 } : item)
  }
  if (storedDefaultsRevision < 15) {
    for (const row of migratedDraft.pricing.comparison_rows) {
      const index = copy.publicContent.legacy_pricing_comparison.findIndex((previous) => previous.feature === row.feature)
      const previous = copy.publicContent.legacy_pricing_comparison[index]
      // Default comparison IDs follow catalog order; keep saved IDs and custom fields intact.
      const current = DEFAULT_PUBLIC_CONTENT_DRAFT.pricing.comparison_rows.find((item) => item.id === `comparison-${index + 1}`)
      if (!previous || !current) continue
      for (const field of ['feature', ...PUBLIC_PRICING_PLAN_IDS] as const) {
        const value = current[field]
        if (value !== undefined && (row[field] === undefined || row[field] === previous[field])) row[field] = value
      }
    }
  }
  if (storedDefaultsRevision < 16) {
    migratedDraft.faq.items = migratedDraft.faq.items.map((item) => {
      const previous = copy.publicContent.legacy_v1_workspace_faq.find((entry) => entry.id === item.id)
      const current = DEFAULT_PUBLIC_CONTENT_DRAFT.faq.items.find((entry) => entry.id === item.id)
      return previous && current && item.question === previous.question && item.answer === previous.answer && item.action === current.action
        ? { ...item, question: current.question, answer: current.answer } : item
    })
  }
  if (storedDefaultsRevision < 17) {
    const current = DEFAULT_PUBLIC_CONTENT_DRAFT.pricing.comparison_rows.find((row) => row.feature === copy.publicContent.pricing_comparison_skland)!
    migratedDraft.pricing.comparison_rows = migratedDraft.pricing.comparison_rows.map((row) => row.feature === current.feature && row.free_preview === copy.publicContent.legacy_free_skland_comparison
      ? { ...row, free_preview: current.free_preview } : row)
  }
  if (storedDefaultsRevision < 18) {
    const [account, lifetime, review, transfer] = productPolicies.public_disclosures
    const replacements = new Map<string, string | null>([
      [copy.publicContent.legacy_pricing_account_rule, account!],
      [copy.publicContent.legacy_pricing_prepaid_rule, lifetime!],
      [copy.publicContent.lifetime_existing_rights_disclosure, lifetime!],
      [copy.publicContent.legacy_pricing_anomaly_rule, review!],
      [copy.publicContent.legacy_pricing_review_rule, review!],
      [copy.publicContent.pricing_transfer_disclosure, transfer!],
      [copy.publicContent.legacy_pricing_unlimited_rule, null],
    ])
    const replaced = new Set<string>()
    migratedDraft.pricing.disclosures = migratedDraft.pricing.disclosures.flatMap((line) => {
      const next = replacements.get(line)
      if (next === undefined) return [line]
      if (next === null || replaced.has(next)) return []
      replaced.add(next)
      return [next]
    })
  }
  if (storedDefaultsRevision < 19) {
    const rows = migratedDraft.pricing.comparison_rows
    const archive = DEFAULT_PUBLIC_CONTENT_DRAFT.pricing.comparison_rows.find((row) => row.feature === copy.public.pricing_cards.archive_comparison)!
    if (rows.length < PUBLIC_CONTENT_LIMITS.pricingComparisonRows
      && !rows.some((row) => row.feature === archive.feature || row.id === archive.id)) {
      rows.push({ ...archive })
    }
  }
  if (storedDefaultsRevision < 20) {
    migratedDraft.faq.items = migratedDraft.faq.items.map((item) => {
      const previous = copy.publicContent.legacy_result_guide_faq.find((entry) => entry.id === item.id)
      const current = DEFAULT_PUBLIC_CONTENT_DRAFT.faq.items.find((entry) => entry.id === item.id)
      return previous && current && item.question === previous.question && item.answer === previous.answer && item.action === current.action
        ? { ...item, question: current.question, answer: current.answer } : item
    })
  }
  if (storedDefaultsRevision < 21) {
    migratedDraft.faq.items = migratedDraft.faq.items.map((item) => {
      const previous = copy.publicContent.legacy_help_faq.find((entry) => entry.id === item.id)
      const current = DEFAULT_PUBLIC_CONTENT_DRAFT.faq.items.find((entry) => entry.id === item.id)
      return previous && current && item.question === previous.question && item.answer === previous.answer && item.action === current.action
        ? { ...item, question: current.question, answer: current.answer } : item
    })
  }
  if (storedDefaultsRevision < 22) {
    migratedDraft.faq.items = migratedDraft.faq.items.map((item) => item.id === 'profile-expiry'
      && item.answer === copy.publicContent.legacy_profile_expiry_answer
      ? { ...item, answer: DEFAULT_PUBLIC_CONTENT_DRAFT.faq.items.find((entry) => entry.id === item.id)!.answer } : item)
  }
  if (storedDefaultsRevision < 23) {
    for (const planId of PUBLIC_PRICING_PLAN_IDS) {
      if (planId === 'free_preview') continue
      const plan = migratedDraft.pricing.plans[planId]
      if (plan.summary === copy.publicContent.legacy_recompute_summaries[planId]) plan.summary = defaultPricingPlans[planId].summary
    }
    for (const row of migratedDraft.pricing.comparison_rows) {
      if (row.feature === copy.publicContent.legacy_recompute_feature) row.feature = copy.publicContent.pricing_comparison_recompute
    }
  }
  if (storedDefaultsRevision < 24) {
    const rows = migratedDraft.pricing.comparison_rows
    const attendance = DEFAULT_PUBLIC_CONTENT_DRAFT.pricing.comparison_rows.find((row) => row.id === ATTENDANCE_COMPARISON_ID)!
    const existing = rows.find((row) => row.id === attendance.id || row.feature === attendance.feature || row.availability === 'skland_attendance')
    if (existing) existing.availability = 'skland_attendance'
    else if (rows.length < PUBLIC_CONTENT_LIMITS.pricingComparisonRows) rows.push({ ...attendance })
  }
  if (storedDefaultsRevision < 25) {
    for (const row of migratedDraft.pricing.comparison_rows) {
      if (row.availability !== 'skland_attendance' && row.id !== ATTENDANCE_COMPARISON_ID) continue
      for (const planId of PUBLIC_PRICING_PLAN_IDS) {
        if (planId !== 'free_preview' && row[planId] === legacyAttendancePricingCopy.comparison) row[planId] = attendanceCopy.included
      }
    }
    const account = migratedDraft.pricing.presentation.account
    if (account.attendance_entitlement === legacyAttendancePricingCopy.entitlement) account.attendance_entitlement = attendanceCopy.entitlement
  }
  if (storedDefaultsRevision < 26) {
    const previous = copy.publicContent.legacy_pricing_task_copy
    const presentation = migratedDraft.pricing.presentation
    for (const planId of ['single_account_monthly', 'single_account_lifetime'] as const) {
      if (presentation.cards.recommendations[planId] === previous.recommendations[planId]) {
        presentation.cards.recommendations[planId] = DEFAULT_PUBLIC_CONTENT_DRAFT.pricing.presentation.cards.recommendations[planId]
      }
    }
    for (const field of ['title', 'body'] as const) {
      if (presentation.story.exports[field] === previous.exports[field]) {
        presentation.story.exports[field] = DEFAULT_PUBLIC_CONTENT_DRAFT.pricing.presentation.story.exports[field]
      }
    }
  }
  if (storedDefaultsRevision < 30) {
    const item = migratedDraft.faq.items.find(entry => entry.id === 'invitation-rewards')
    if (item?.answer === copy.publicContent.legacy_invitation_answer) {
      item.answer = DEFAULT_PUBLIC_CONTENT_DRAFT.faq.items.find(entry => entry.id === item.id)!.answer
    }
  }
  if (storedDefaultsRevision < 29) {
    const task = migratedDraft.faq.items.find(item => item.id === 'task-failure')
    if (task?.answer === copy.publicContent.legacy_task_failure_answer) {
      task.answer = DEFAULT_PUBLIC_CONTENT_DRAFT.faq.items.find(item => item.id === 'task-failure')!.answer
    }
  }
  if (storedDefaultsRevision < 28) {
    const cards = migratedDraft.pricing.presentation.cards
    cards.features = cards.features.map(line => line === copy.publicContent.legacy_unlimited_generation ? copy.public.pricing_cards.features[0]! : line)
  }
  if (storedDefaultsRevision < 27) {
    const current = DEFAULT_PUBLIC_CONTENT_DRAFT.faq.items.find(item => item.id === 'training-roi')!
    const previous = copy.publicContent.legacy_help_faq.find(item => item.id === current.id)!
    migratedDraft.faq.items = migratedDraft.faq.items.map(item => item.id === current.id && item.question === current.question
      && item.answer === previous.answer ? { ...item, answer: current.answer } : item)
  }
  return {
    content: {
      version: PUBLIC_CONTENT_VERSION,
      defaults_revision: PUBLIC_CONTENT_DEFAULTS_REVISION,
      ...migratedDraft,
      updated_at: typeof source.updated_at === 'string' ? source.updated_at : null,
    },
    isFallback: false,
  }
}

export function cloneDefaultPublicContentSettings(): PublicContentSettingsV1 {
  return structuredClone(DEFAULT_PUBLIC_CONTENT_SETTINGS)
}

function faq(id: string, question: string, answer: string, action: 'none' | 'qq_group' = 'none') {
  return { id, question, answer, action }
}

function thanksEntry(id: string, name: string, description: string, url = '', avatarUrl = '') {
  return { id, name, description, url, avatar_url: avatarUrl }
}

export function formatPricingDiscountedPrice(originalPrice: string, discountFold: number): string {
  const match = /^(\d+(?:\.\d{1,2})?)(\s*元(?:\s*\/\s*\S.*)?)$/u.exec(originalPrice.trim())
  if (!match || !Number.isInteger(discountFold) || discountFold < 1 || discountFold > 10) return originalPrice
  const discountedAmount = Math.round((Number(match[1]) * discountFold / 10) * 100) / 100
  const formattedAmount = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 }).format(discountedAmount)
  return `${formattedAmount}${match[2]}`
}

function normalizePricingPlan(
  plan: z.infer<typeof pricingPlanInputSchema> | undefined,
  defaultPlan: z.infer<typeof pricingPlanSchema>,
  legacyDisplayPrice: string,
): z.infer<typeof pricingPlanSchema> {
  const next: Partial<z.infer<typeof pricingPlanInputSchema>> = plan ?? {}
  const originalPrice = next.original_price ?? defaultPlan.original_price
  const discountFold = next.discount_fold ?? defaultPlan.discount_fold
  const pricingWasConfigured = next.original_price !== undefined || next.discount_fold !== undefined
  const displayPrice = pricingWasConfigured || !next.display_price || next.display_price === legacyDisplayPrice || next.display_price === defaultPlan.original_price
    ? formatPricingDiscountedPrice(originalPrice, discountFold)
    : next.display_price
  return {
    ...defaultPlan,
    ...next,
    display_price: displayPrice,
    original_price: originalPrice,
    discount_fold: discountFold,
  }
}

function normalizePricingComparisonDefaults(draft: PublicContentDraftV1): PublicContentDraftV1 {
  const defaults = productPolicies.public_feature_comparison as readonly Record<string, string>[]
  return {
    ...draft,
    pricing: {
      ...draft.pricing,
      comparison_rows: draft.pricing.comparison_rows.map((row) => {
        const defaultRow = defaults.find((item) => item.feature === row.feature)
        if (!defaultRow) return row
        const next = { ...row } as Record<string, string | undefined>
        for (const planId of PUBLIC_PRICING_PLAN_IDS) {
          if (next[planId] === undefined && typeof defaultRow[planId] === 'string') next[planId] = defaultRow[planId]
        }
        return next as typeof row
      }),
    },
  }
}

function migrateDefaultFaqContent(draft: PublicContentDraftV1): PublicContentDraftV1 {
  const previous = copy.publicContent.legacy_faq
  const current = DEFAULT_PUBLIC_CONTENT_DRAFT.faq
  for (const field of ['intro', 'cta_heading', 'cta_body'] as const) {
    if (draft.faq[field] === previous[field]) draft.faq[field] = current[field]
  }
  const unchangedItems = draft.faq.items.length === previous.items.length
    && draft.faq.items.every((item, index) => {
      const old = previous.items[index]
      return item.id === old.id && item.question === old.question && item.answer === old.answer && item.action === old.action
    })
  if (unchangedItems) draft.faq.items = structuredClone(current.items)
  else {
    const existingIds = new Set(draft.faq.items.map((item) => item.id))
    if (current.items.some((item) => existingIds.has(item.id))) {
      const missingItems = current.items.filter((item) => !existingIds.has(item.id))
      draft.faq.items.push(...structuredClone(missingItems.slice(0, PUBLIC_CONTENT_LIMITS.faqItems - draft.faq.items.length)))
    }
  }
  return draft
}

function migrateLegacyLifetimePricing(draft: PublicContentDraftV1): PublicContentDraftV1 {
  if (draft.pricing.intro === copy.publicContent.legacy_lifetime_pricing_intro) {
    draft.pricing.intro = DEFAULT_PUBLIC_CONTENT_DRAFT.pricing.intro
  }
  const plan = draft.pricing.plans.single_account_lifetime
  if (plan.discount_fold === 10 && plan.display_price === copy.publicContent.legacy_lifetime_price
    && (plan.original_price === copy.publicContent.legacy_lifetime_price || plan.original_price === singleAccountLifetime.original_display_price)) {
    plan.original_price = singleAccountLifetime.original_display_price
    plan.display_price = singleAccountLifetime.display_price
  }
  draft.pricing.disclosures = draft.pricing.disclosures.map((line) => line === copy.publicContent.legacy_lifetime_disclosure
    ? copy.publicContent.lifetime_existing_rights_disclosure : line)
  return draft
}

function migrateLegacyPricingCopy(draft: PublicContentDraftV1): PublicContentDraftV1 {
  if (draft.pricing.eyebrow === LEGACY_PRICING_EYEBROW) draft.pricing.eyebrow = copy.public.pages_PricingPage_002
  if (draft.pricing.intro === LEGACY_PRICING_INTRO || draft.pricing.intro === copy.publicContent.retired_pricing_intro) {
    draft.pricing.intro = copy.public.pages_PricingPage_003
  }
  draft.pricing.disclosures = draft.pricing.disclosures
    .filter((line) => line !== copy.publicContent.retired_personal_disclosure)
    .map((line) => line === copy.publicContent.retired_commercial_disclosure ? copy.publicContent.pricing_transfer_disclosure : line)
  draft.pricing.comparison_rows = draft.pricing.comparison_rows.filter((row) => (
    row.feature !== copy.publicContent.retired_commercial_comparison
    || PUBLIC_PRICING_PLAN_IDS.some((planId) => row[planId] !== copy.publicContent.retired_comparison_unavailable)
  ))
  return draft
}

function migrateDefaultPricingContent(draft: PublicContentDraftV1): PublicContentDraftV1 {
  for (const planId of Object.keys(previousDefaultPricingPlans) as Array<keyof typeof previousDefaultPricingPlans>) {
    const plan = draft.pricing.plans[planId]
    const previous = previousDefaultPricingPlans[planId]
    const current = defaultPricingPlans[planId]
    if (plan.original_price === previous.original_price
      && plan.discount_fold === previous.discount_fold
      && plan.display_price === previous.display_price) {
      plan.original_price = current.original_price
      plan.discount_fold = current.discount_fold
      plan.display_price = current.display_price
    }
    for (const field of ['label', 'badge', 'summary', 'account_scope'] as const) {
      if (plan[field] === previous[field]) plan[field] = current[field]
    }
  }
  const presetDefault = DEFAULT_PUBLIC_CONTENT_DRAFT.pricing.comparison_rows.find((row) => row.feature === copy.publicContent.pricing_comparison_presets)!
  for (const row of draft.pricing.comparison_rows) {
    if (row.feature !== presetDefault.feature) continue
    for (const planId of PUBLIC_PRICING_PLAN_IDS) {
      const value = presetDefault[planId]
      if (value !== undefined && row[planId] === copy.publicContent.legacy_pricing_preset_supported) row[planId] = value
    }
  }
  const manualDefault = DEFAULT_PUBLIC_CONTENT_DRAFT.pricing.comparison_rows.find((row) => row.feature === copy.publicContent.pricing_comparison_manual)!
  if (!draft.pricing.comparison_rows.some((row) => row.feature === manualDefault.feature || row.id === manualDefault.id)
    && draft.pricing.comparison_rows.length < PUBLIC_CONTENT_LIMITS.pricingComparisonRows) {
    draft.pricing.comparison_rows.push({ ...manualDefault })
  }
  return draft
}

function migrateLegacyDefaultCredits(draft: PublicContentDraftV1): PublicContentDraftV1 {
  const developerSection = draft.thanks.sections.find((item) => item.id === 'developers')
  const developer = developerSection?.entries.find((item) => item.id === 'lingyu')
  if (developer
    && developer.name === copy.publicContent.thanks_legacy_developer_name
    && developer.description === copy.publicContent.thanks_developer_description
    && developer.url === ''
    && developer.avatar_url === ''
    && !developerSection?.entries.some((item) => item !== developer && item.id === defaultDeveloper.id)) {
    developer.id = defaultDeveloper.id
    developer.name = defaultDeveloper.name
    developer.url = defaultDeveloper.url
    developer.avatar_url = defaultDeveloper.avatarUrl
  }

  const intermediateDeveloper = developerSection?.entries.find((item) => item.id === defaultDeveloper.id)
  if (intermediateDeveloper
    && intermediateDeveloper.name === defaultDeveloper.name
    && intermediateDeveloper.description === copy.publicContent.thanks_developer_description
    && intermediateDeveloper.url === defaultDeveloper.url
    && (intermediateDeveloper.avatar_url === '' || intermediateDeveloper.avatar_url === 'https://avatars.githubusercontent.com/u/74061867?v=4')) {
    intermediateDeveloper.avatar_url = defaultDeveloper.avatarUrl
  }

  const helperSection = draft.thanks.sections.find((item) => item.id === 'helpers')
  const helper = helperSection?.entries.find((item) => item.id === 'all-helpers')
  if (helper
    && helper.name === copy.publicContent.thanks_legacy_helpers_name
    && helper.description === copy.publicContent.thanks_legacy_helpers_description
    && helper.url === ''
    && helper.avatar_url === ''
    && !helperSection?.entries.some((item) => item !== helper && item.id === 'dake')) {
    helper.id = 'dake'
    helper.name = copy.publicContent.thanks_helpers_name
    helper.description = ''
  }
  return draft
}

function normalizeDefaultsRevision(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0
}

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:'
  } catch {
    return false
  }
}

function isSafeSiteAssetUrl(value: string): boolean {
  if (!value.startsWith('/assets/') || value.startsWith('//') || value.includes('\\')) return false
  try {
    const base = new URL('https://maatool.invalid')
    const parsed = new URL(value, base)
    return parsed.origin === base.origin && parsed.pathname.startsWith('/assets/') && !parsed.search && !parsed.hash
  } catch {
    return false
  }
}

function addDuplicateIdIssues(items: Array<{ id: string }>, context: z.RefinementCtx): void {
  const seen = new Set<string>()
  items.forEach((item, index) => {
    if (seen.has(item.id)) {
      context.addIssue({ code: 'custom', path: [index, 'id'], message: copy.publicContent.validation_invalid })
    }
    seen.add(item.id)
  })
}
