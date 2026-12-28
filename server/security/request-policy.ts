import { z } from 'zod'
import { profileDurations } from '../../shared/profile-plans'
import { adminMessageRequestSchema, inboxUserRequestSchema } from '../../src/lib/inbox-contracts'
import { attendanceRequestSchema, attendanceAdminRequestSchema } from '../../src/lib/skland-attendance'
import { SKLAND_REGIONS } from '../../shared/skland-region'
import { adminAiSettingsUpdateSchema } from '../../src/lib/ai-settings'
import { adminAiPromptUpdateSchema, aiPromptTrialRequestSchema } from '../../src/lib/ai-prompts'
import { aiAcceptedPointsSchema } from '../../src/lib/ai-credits'
import { accountDeletionSurveySchema } from '../../src/lib/account-deletion-contracts'
import { feedbackRequestSchema, feedbackReplySchema, adminFeedbackUpdateSchema, optimizationFailureFeedbackRequestSchema } from '../../src/lib/feedback-contracts'
import { giftPackOpeningRuleSchema } from '../../src/lib/admin-inventory-contracts'
import { qqBotCampaignInputSchema } from '../../src/lib/qqbot-reward-contracts'
import { qqBotVerificationActionSchema, qqBotVerificationProofSchema } from '../../src/lib/qqbot-verification-contracts'
import {
  MAX_DEPOT_ITEM_COUNT,
  MAX_DEPOT_ITEM_TYPES,
  MAX_DEPOT_PROFILE_ID_LENGTH,
} from '../../src/lib/depot-value-constraints'
import { PERSONAL_USE_DECLARATION_ACTIONS } from '../../src/lib/personal-use-declaration'
import {
  AUTH_EMAIL_MAX_LENGTH,
  AUTH_PASSWORD_MAX_LENGTH,
  AUTH_PASSWORD_MIN_LENGTH,
} from '../../src/lib/auth-constraints'
import { publicContentDraftSchema } from '../../src/lib/public-content'
import { imageUploadSchema } from '../../src/lib/image-upload'
import { FEATURE_PAUSE_NOTICE_LIMIT, PAUSABLE_SITE_FEATURES, SITE_FEATURE_KEYS, type SiteFeatureKey } from '../../shared/site-features'
import { featureTestPlansSchema } from '../../src/lib/feature-test-plans'
import { listAdminIssuablePermissions } from '../../src/lib/product-catalog'
import type { ProductPermissionMode } from '../../src/lib/types'
import {
  eliteOverridesSchema,
  licenseConfigSchema,
  licenseOperatorsSchema,
  workspaceSavedConfigActionSchema,
} from '../../src/lib/workspace-validation'
import { scenarioComparisonFactorsSchema } from '../optimization/jobs/runtime-contracts'
import { comparisonGoalSchema, workspaceAssistantRequestSchema } from '../../src/lib/workspace-assistant'
import { manualPlansSchema } from '../../src/lib/manual-schedule'
import { manualScheduleSourceSchema } from '../../src/lib/manual-schedule-tool'
import { valueClockComparisonRequestSchema } from '../../src/lib/value-clock-comparison'

export const REQUEST_BODY_LIMITS = Object.freeze({
  none: 0,
  auth: 16 * 1024,
  credential: 32 * 1024,
  standard: 64 * 1024,
  admin: 128 * 1024,
  compute: 256 * 1024,
  depot: 1024 * 1024,
  feedback: 2 * 1024 * 1024,
  image: 2 * 1024 * 1024,
})

export type RequestBodyProfile = keyof typeof REQUEST_BODY_LIMITS
export type RequestMethodPolicy = {
  bodyProfile: RequestBodyProfile
  schema?: z.ZodType
}

export type RoutePolicy = {
  methods: Readonly<Record<string, RequestMethodPolicy>>
  queryKeys: ReadonlySet<string>
}

const shortString = (max = 256) => z.string().min(1).max(max)
const optionalString = (max = 256) => z.string().max(max).optional()
const optionalUnknown = z.unknown().optional()
const strict = z.strictObject
const depotCountSchema = z.number().int().min(0).max(MAX_DEPOT_ITEM_COUNT)
const depotItemIdSchema = z.union([
  z.string().trim().min(1).max(128),
  z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
])
const depotItemSchema = strict({
  id: depotItemIdSchema.optional(),
  itemId: depotItemIdSchema.optional(),
  name: z.string().max(256).optional(),
  have: depotCountSchema.optional(),
  count: depotCountSchema.optional(),
  quantity: depotCountSchema.optional(),
}).superRefine((value, context) => {
  if (value.id === undefined && value.itemId === undefined) {
    context.addIssue({ code: 'custom', path: ['id'], message: '物品必须提供 id 或 itemId。' })
  }
  if (value.have === undefined && value.count === undefined && value.quantity === undefined) {
    context.addIssue({ code: 'custom', path: ['count'], message: '物品必须提供 have、count 或 quantity。' })
  }
})
const depotInventorySchema = z.union([
  z.record(z.string().min(1).max(128), depotCountSchema).refine((value) => {
    const itemCount = Object.keys(value).length
    return itemCount > 0 && itemCount <= MAX_DEPOT_ITEM_TYPES
  }),
  strict({
    '@type': z.literal('@penguin-statistics/depot').optional(),
    items: z.array(depotItemSchema).min(1).max(MAX_DEPOT_ITEM_TYPES),
  }),
])
const depotValueRequestSchema = z.discriminatedUnion('source', [
  strict({ source: z.literal('upload'), inventory: depotInventorySchema }),
  strict({
    source: z.literal('skland'),
    profile_id: z.string().trim().min(1).max(MAX_DEPOT_PROFILE_ID_LENGTH),
    sample_consent: z.boolean().optional(),
  }),
])
const inventoryExpirySchema = z.discriminatedUnion('mode', [
  strict({ mode: z.literal('never') }),
  strict({ mode: z.literal('relative_days'), days: z.number().int().min(1).max(3650) }),
])
const inventoryRewardSchema = strict({
  item_code: shortString(128),
  quantity: z.number().int().min(1).max(10000),
  expiry: inventoryExpirySchema,
})
const invitationRewardSchema = inventoryRewardSchema.extend({
  recipient: z.enum(['inviter', 'invitee']),
  gift_pack_version_id: shortString(128).nullable(),
})
const inventoryReasonSchema = z.string().trim().min(2).max(500)

const siteFeatureShape = Object.fromEntries(
  SITE_FEATURE_KEYS.map((key) => [key, z.boolean()]),
) as Record<SiteFeatureKey, z.ZodBoolean>
const siteFeaturesSchema = strict(siteFeatureShape)
const expectedRevisionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const adminPermissionSchema = z.enum(
  listAdminIssuablePermissions() as [ProductPermissionMode, ...ProductPermissionMode[]],
)
const adminOperationReasonSchema = z.string().trim().min(2).max(500)
const adminTargetUserShape = {
  user_id: optionalString(128),
  email: optionalString(AUTH_EMAIL_MAX_LENGTH),
  reason: adminOperationReasonSchema,
}
const adminTargetProfileShape = {
  ...adminTargetUserShape,
  profile_id: shortString(128),
  expected_updated_at: z.string().datetime(),
}

export const requestSchemas = {
  cultivationPlan: strict({ profile_id: shortString(128), training: z.literal(true).optional(), projects: z.array(strict({
    operatorId: shortString(128), elite: z.number().int().min(0).max(2), level: z.number().int().min(1).max(90),
    skill: z.number().int().min(1).max(3), skillLevel: z.number().int().min(1).max(10), paused: z.boolean(),
    deadline: z.union([z.literal(''), z.iso.date()]),
  })).max(30).refine((rows) => new Set(rows.map((row) => row.operatorId)).size === rows.length, '每名干员只能设置一个目标。').optional(), recommendation: strict({
    scope: z.enum(['recent', 'permanent', 'history']).optional(),
    days: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(365)]).optional(),
    coverage: z.union([z.literal(0.6), z.literal(0.8), z.literal(0.9)]).optional(),
    stageId: z.string().trim().max(256).optional(), activity: z.string().trim().max(256).optional(), category: z.string().trim().max(128).optional(),
    profession: z.string().trim().max(64).optional(), rarity: z.number().int().min(0).max(6).optional(), rarityGroup: z.enum(['high', 'low', 'all']).optional(), search: z.string().trim().max(128).optional(),
    includeClosed: z.boolean().optional(), includeAlternatives: z.boolean().optional(), includeUncertain: z.boolean().optional(),
  }).optional() }).refine((body) => !body.training || body.projects === undefined && body.recommendation === undefined, '培养目标读取不能同时指定养成项目或推荐条件。'),
  depotValue: depotValueRequestSchema,
  adminPublicContentImage: imageUploadSchema,
  scheduleExplanation: strict({ profile_id: shortString(128), result_id: shortString(128), accepted_points: aiAcceptedPointsSchema }),
  valueClockComparison: valueClockComparisonRequestSchema,
  workspaceAssistant: workspaceAssistantRequestSchema,
  userFeedback: z.union([feedbackRequestSchema, optimizationFailureFeedbackRequestSchema]),
  userFeedbackReply: feedbackReplySchema,
  adminFeedbackUpdate: adminFeedbackUpdateSchema,
  adminSession: strict({ username: shortString(64), password: shortString(128) }),
  authRegister: strict({
    email: shortString(AUTH_EMAIL_MAX_LENGTH),
    password: z.string().min(AUTH_PASSWORD_MIN_LENGTH).max(AUTH_PASSWORD_MAX_LENGTH),
    cdk: optionalString(256),
    invite_code: optionalString(128),
  }),
  authLogin: strict({ email: shortString(AUTH_EMAIL_MAX_LENGTH), password: z.string().max(AUTH_PASSWORD_MAX_LENGTH) }),
  authEmail: strict({ email: shortString(AUTH_EMAIL_MAX_LENGTH) }),
  authReset: strict({
    token: shortString(512),
    new_password: z.string().min(AUTH_PASSWORD_MIN_LENGTH).max(AUTH_PASSWORD_MAX_LENGTH),
  }),
  authToken: strict({ token: shortString(512) }),
  authChangePassword: strict({
    old_password: z.string().max(AUTH_PASSWORD_MAX_LENGTH),
    new_password: z.string().min(AUTH_PASSWORD_MIN_LENGTH).max(AUTH_PASSWORD_MAX_LENGTH),
  }),
  userInvitationCode: strict({ action: z.enum(['ensure', 'rotate', 'pause', 'resume']) }),
  accountDelete: accountDeletionSurveySchema.extend({
    email: z.string().email().max(AUTH_EMAIL_MAX_LENGTH),
    password: z.string().min(1).max(AUTH_PASSWORD_MAX_LENGTH),
  }),
  profileId: strict({ profile_id: shortString(128) }),
  deletionToken: strict({ token: shortString(512) }),
  adminCdkCreate: strict({
    operation_id: z.string().uuid().optional(),
    cdk_type: z.enum(['profile', 'balance', 'item']).optional(),
    permission: adminPermissionSchema.optional(),
    profile_duration: z.enum(profileDurations).optional(),
    amount: optionalString(32),
    item_code: z.enum(['lifetime_profile_voucher', 'limited_profile_voucher']).optional(),
    item_validity_mode: z.enum(['never', 'days', 'date']).optional(),
    item_validity_days: z.number().int().min(1).max(3650).optional(),
    item_expires_at: optionalString(64),
    validity_days: z.number().int().min(1).max(3650).optional(),
    expires_at: optionalString(64),
    order_note: optionalString(500),
    count: z.number().int().min(1).max(100).optional(),
  }),
  adminCdkPatch: strict({
    code_hash: optionalString(64),
    code_hashes: z.array(shortString(64)).min(1).max(100).optional(),
    action: z.enum([
      'revoke',
      'upgrade',
      'unfreeze',
      'update_note',
      'set_permission',
      'set_operator_baseline',
      'accept_operator_baseline_and_unfreeze',
    ]),
    permission: adminPermissionSchema.optional(),
    order_note: optionalString(500),
    reason: optionalString(500),
    baseline_source: z.enum(['latest', 'workspace', 'next_import']).optional(),
  }),
  adminCdkDelete: z.union([
    strict({ action: z.literal('void_unused_batch'), operation_id: z.string().uuid(), reason: adminOperationReasonSchema }),
    strict({ code_hash: z.string().regex(/^[a-f0-9]{64}$/i) }),
    strict({ code_hashes: z.array(z.string().regex(/^[a-f0-9]{64}$/i)).min(1).max(100).refine((values) => new Set(values).size === values.length) }),
  ]),
  adminOptimization: z.discriminatedUnion('action', [
    strict({ action: z.literal('replay'), id: shortString(128), reason: adminOperationReasonSchema }),
    strict({ action: z.literal('discard'), id: shortString(128), reason: adminOperationReasonSchema }),
    strict({ action: z.literal('discard_all'), reason: adminOperationReasonSchema }),
  ]),
  adminServiceMachines: z.discriminatedUnion('action', [
    strict({
      action: z.literal('create_skland_connector'),
      operation_id: z.string().uuid(),
      display_name: shortString(120),
      region: z.enum(['guangzhou', 'hangzhou', 'seoul', 'us']),
      endpoint_url: z.string().trim().url().max(2048),
      token: z.string().min(32).max(512).refine((value) => !/\s/.test(value), 'token 不得包含空白字符。'),
      reason: adminOperationReasonSchema,
    }),
    strict({
      action: z.literal('update'),
      machine_id: shortString(128),
      expected_revision: z.number().int().positive(),
      display_name: shortString(120).optional(),
      region: z.enum(['guangzhou', 'hangzhou', 'seoul', 'us']).optional(),
      endpoint_url: z.string().trim().url().max(2048).optional(),
      token: z.string().min(32).max(512).refine((value) => !/\s/.test(value), 'token 不得包含空白字符。').optional(),
      enabled: z.boolean().optional(),
      reason: adminOperationReasonSchema,
    }),
    strict({ action: z.literal('delete'), machine_id: shortString(128), expected_revision: z.number().int().positive(), reason: adminOperationReasonSchema }),
  ]),
  adminServiceStatusCreate: z.discriminatedUnion('action', [
    strict({
      action: z.literal('create_incident'),
      component_id: z.literal('optimization'),
      title: z.string().trim().min(2).max(160),
      impact: z.enum(['minor', 'major', 'critical']),
      status: z.enum(['investigating', 'identified', 'monitoring', 'resolved']),
      started_at: z.string().datetime(),
      body: z.string().trim().min(2).max(2000),
      reason: adminOperationReasonSchema,
    }),
    strict({
      action: z.literal('save_cost_config'),
      component_id: z.literal('optimization'),
      billing_model: z.literal('ecs_payg'),
      currency: z.literal('CNY'),
      resident_hourly_price_cny: z.number().finite().min(0).max(10000).nullable(),
      hourly_price_cny: z.number().finite().min(0).max(10000).nullable(),
      timezone: z.literal('Asia/Shanghai'),
      schedule_enabled: z.boolean(),
      valley_worker_instances: z.number().int().min(0).max(100),
      peak_windows: z.array(strict({
        start: z.string().regex(/^(?:(?:[01]\d|2[0-3]):[0-5]\d|24:00)$/),
        end: z.string().regex(/^(?:(?:[01]\d|2[0-3]):[0-5]\d|24:00)$/),
        worker_instances: z.number().int().min(0).max(100),
      })).max(24),
      expected_updated_at: z.string().datetime().nullable(),
      reason: adminOperationReasonSchema,
    }),
  ]),
  adminServiceStatusPatch: strict({
    action: z.literal('append_update'),
    incident_id: shortString(128),
    status: z.enum(['investigating', 'identified', 'monitoring', 'resolved']),
    body: z.string().trim().min(2).max(2000),
    expected_updated_at: z.string().datetime(),
    reason: adminOperationReasonSchema,
  }),
  adminInvitationSettings: strict({
    enabled: z.boolean().optional(),
    daily_inviter_reward_limit: z.number().int().min(1).max(1000).optional(),
    rewards: z.array(invitationRewardSchema).max(32).optional(),
    expected_revision: expectedRevisionSchema,
  }),
  adminRegistrationSettings: strict({
    expected_updated_at: z.string().datetime().nullable(),
    email_verification_required: z.boolean(),
    invite_code_required: z.boolean(),
    bot_registration_enabled: z.boolean().optional(),
    email_provider_priority: z.array(z.enum(['brevo', 'ses'])).min(1).max(2)
      .refine(([first, second]) => first !== second, 'Email providers must not be repeated'),
    brevo_quota_action: z.enum(['pause_registration', 'allow_unverified_registration']),
    admin_invite_email_reserve: z.number().int().min(0).max(300),
    password_reset_email_reserve: z.number().int().min(0).max(300),
  }),
  adminFeatureSettings: strict({
    features: siteFeaturesSchema,
    pause_notices: z.partialRecord(z.enum(PAUSABLE_SITE_FEATURES), z.string().trim().min(1).max(FEATURE_PAUSE_NOTICE_LIMIT)).optional(),
    reason: adminOperationReasonSchema,
    expected_revision: expectedRevisionSchema,
  }).refine(({ features, pause_notices }) => !PAUSABLE_SITE_FEATURES.some((feature) => features[feature] && pause_notices?.[feature]), {
    path: ['pause_notices'], message: '暂停说明只能用于已暂停的功能。',
  }),
  adminFeatureTestPlans: strict({
    test_plans: featureTestPlansSchema,
    enable_features: z.array(z.enum(SITE_FEATURE_KEYS)).min(1).max(SITE_FEATURE_KEYS.length).optional(),
    reason: adminOperationReasonSchema,
    expected_revision: expectedRevisionSchema,
  }).refine(({ test_plans, enable_features }) => !enable_features || enable_features.every((feature) => test_plans.some((plan) => plan.status === 'active' && plan.features.includes(feature))), {
    path: ['enable_features'], message: '只能开启测试中计划已选择的功能。',
  }),
  adminAiSettings: adminAiSettingsUpdateSchema,
  adminAiPrompt: adminAiPromptUpdateSchema,
  aiPromptTrial: aiPromptTrialRequestSchema,
  adminPublicContent: publicContentDraftSchema.extend({ expected_revision: expectedRevisionSchema }),
  adminRegistrationInvitationCreate: strict({
    reason: inventoryReasonSchema,
    idempotency_key: shortString(200),
    root_password: shortString(128),
  }),
  adminRegistrationInvitationPatch: z.discriminatedUnion('action', [
    strict({
      invitation_id: shortString(128),
      action: z.literal('revoke'),
      reason: inventoryReasonSchema,
      root_password: shortString(128),
    }),
    strict({
      invitation_id: shortString(128),
      action: z.literal('resend_verification'),
      reason: inventoryReasonSchema,
      root_password: shortString(128),
    }),
  ]),
  adminInvitationSettlement: strict({
    invitation_id: shortString(128),
    action: z.literal('replay'),
    reason: inventoryReasonSchema,
    root_password: shortString(128),
  }),
  adminRiskSettings: strict({
    operator_data_risk_enabled: z.boolean(),
    expected_revision: z.number().int().min(0),
    reason: z.string().trim().min(2).max(500),
    root_password: z.string().max(128).optional(),
  }),
  adminBehaviorRiskReview: strict({
    case_id: shortString(128),
    outcome: z.enum(['dismiss', 'restrict']),
    note: shortString(1000),
    root_password: z.string().max(128).optional(),
    members: z.array(strict({
      user_id: shortString(128),
      action: z.enum(['freeze_account', 'freeze_profile']),
      profile_id: optionalString(128),
    })).max(100),
  }),
  adminUserCreate: strict({
    root_password: shortString(512),
    username: z.string().trim().min(3).max(32),
    password: z.string().min(8).max(128),
    role: z.enum(['risk_viewer', 'risk_reviewer', 'security_admin']).optional(),
    replace_existing: z.boolean().optional(),
    reason: z.string().trim().min(2).max(500),
  }),
  adminUserDelete: strict({
    root_password: shortString(512),
    username: z.string().trim().min(3).max(32),
    reason: z.string().trim().min(2).max(500),
  }),
  adminUserPatch: z.discriminatedUnion('action', [
    strict({
      action: z.enum(['batch_freeze_accounts', 'batch_unfreeze_accounts']),
      user_ids: z.array(shortString(128)).min(1).max(100).refine((values) => new Set(values).size === values.length),
      reason: adminOperationReasonSchema,
    }),
    strict({
      ...adminTargetUserShape,
      action: z.literal('reset_password'),
      new_password: z.string().min(AUTH_PASSWORD_MIN_LENGTH).max(AUTH_PASSWORD_MAX_LENGTH),
    }),
    strict({ ...adminTargetUserShape, action: z.literal('freeze_account') }),
    strict({ ...adminTargetUserShape, action: z.literal('unfreeze_account') }),
    strict({
      ...adminTargetUserShape,
      action: z.literal('delete_account'),
      confirm_email: z.string().email().max(AUTH_EMAIL_MAX_LENGTH),
    }),
    strict({
      ...adminTargetProfileShape,
      action: z.literal('update_profile'),
      display_name: optionalString(40),
      note: optionalString(500),
    }),
    strict({
      ...adminTargetProfileShape,
      action: z.literal('set_profile_status'),
      status: z.enum(['active', 'frozen', 'revoked']),
    }),
    strict({
      ...adminTargetProfileShape,
      action: z.literal('set_profile_permission'),
      permission: adminPermissionSchema,
    }),
    strict({
      ...adminTargetProfileShape,
      action: z.literal('upgrade_preview_profile'),
      permission: adminPermissionSchema,
    }),
    strict({
      ...adminTargetProfileShape,
      action: z.literal('clear_profile_skland_binding'),
    }),
    strict({
      ...adminTargetProfileShape,
      action: z.literal('clear_profile_workspace'),
      expected_workspace_updated_at: z.string().datetime().nullable(),
    }),
  ]),
  announcement: strict({
    banner: z.unknown().nullable(),
    announcements: z.array(z.unknown()).max(100),
    expected_revision: expectedRevisionSchema,
  }),
  releaseConfirmation: strict({
    git_sha: z.string().regex(/^[a-f0-9]{40}$/),
    version: z.string().trim().min(1).max(120).regex(/^[0-9A-Za-z][0-9A-Za-z._+-]*$/),
  }),
  qqBotRegistrationInvitation: strict({
    qq_number: z.string().trim().regex(/^[1-9][0-9]{4,11}$/),
  }),
  qqBotReward: strict({
    delivery_id: z.string().min(1).max(200).regex(/^[A-Za-z0-9:_-]+$/),
    qq_number: z.string().regex(/^[1-9][0-9]{4,11}$/),
    group_id: z.string().regex(/^[1-9][0-9]{0,19}$/),
    actor_qq: z.string().regex(/^[1-9][0-9]{4,11}$/),
    item_code: z.string().min(1).max(120).regex(/^[A-Za-z0-9_-]+$/),
    quantity: z.number().int().min(1).max(10000),
    validity_days: z.number().int().min(0).max(3650),
    gift_pack_version_id: shortString(128).nullable(),
    reason: shortString(200),
  }),
  qqBotPreferences: strict({ notifications_enabled: z.boolean() }),
  qqBotBinding: strict({
    qq_number: z.string().trim().regex(/^[1-9][0-9]{4,11}$/),
    binding_code: z.string().regex(/^[A-Za-z0-9_-]{24}$/),
  }),
  qqBotAccountPreferences: strict({
    qq_number: z.string().trim().regex(/^[1-9][0-9]{4,11}$/),
    notifications_enabled: z.boolean(),
  }),
  qqBotNotificationAck: strict({
    qq_number: z.string().trim().regex(/^[1-9][0-9]{4,11}$/),
    notification_id: shortString(128),
  }),
  qqBotMaaExport: strict({
    qq_number: z.string().trim().regex(/^[1-9][0-9]{4,11}$/),
    binding_id: shortString(128),
    profile_id: shortString(128),
    result_id: shortString(128),
    idempotency_key: shortString(120),
    automatic: z.boolean().optional(),
    use_coupon: z.literal(true).optional(),
  }).refine((body) => !body.automatic || !body.use_coupon, { message: '自动发送不能消耗体验券。' }),
  usageStats: strict({
    event: shortString(64),
    page: optionalString(64),
    announcement_id: optionalString(120),
    announcement_kind: optionalString(32),
    announcement_version: optionalString(64),
    source: optionalString(120),
  }),
  userAnnouncement: z.union([
    strict({ announcement_id: shortString(128), updated_at: z.string().datetime() }),
    strict({ all: z.literal(true) }),
  ]),
  userNotification: z.union([
    strict({ notification_id: shortString(128), updated_at: z.string().datetime() }),
    strict({ all: z.literal(true) }),
  ]),
  personalUseDeclarationConfirmation: strict({
    action: z.enum(PERSONAL_USE_DECLARATION_ACTIONS),
    profile_id: optionalString(128),
    declaration_id: shortString(128),
    content_hash: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  profilePreview: strict({ display_name: optionalString(40), note: optionalString(500) }),
  profileRedeem: strict({
    cdk: shortString(256),
    display_name: optionalString(40),
    note: optionalString(500),
    profile_id: optionalString(128),
  }),
  cdkRedeem: strict({
    cdk: shortString(256),
    display_name: optionalString(40),
    note: optionalString(500),
    profile_id: optionalString(128),
    idempotency_key: shortString(200),
  }),
  profilePatch: strict({
    expected_display_name: optionalString(40),
    expected_note: optionalString(500),
    profile_id: shortString(128),
    display_name: optionalString(40),
    note: optionalString(500),
  }).refine((body) => body.display_name !== undefined || body.note !== undefined, {
    message: 'At least one profile metadata field is required.',
  }),
  meteredPersonalProfile: strict({ profile_id: optionalString(128), display_name: optionalString(40), note: optionalString(500) }),
  commercialProfileCreate: strict({ display_name: optionalString(40), note: optionalString(500) }),
  commercialProfilePatch: z.discriminatedUnion('action', [
    strict({
      profile_id: shortString(128), action: z.enum(['update', 'archive', 'restore']),
      display_name: optionalString(40), note: optionalString(500),
    }),
    strict({
      action: z.literal('batch_archive'),
      profile_ids: z.array(shortString(128)).min(1).max(100),
      operation_id: shortString(128),
    }),
  ]),
  commercialProfileDelete: strict({ profile_id: shortString(128), confirm_permanent_delete: z.literal(true) }),
  userWorkspace: strict({
    profile_id: shortString(128),
    operators: licenseOperatorsSchema.nullable().optional(),
    config: licenseConfigSchema.nullable().optional(),
    expected_config: licenseConfigSchema.nullable().optional(),
    expected_operator_digest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    elite_overrides: eliteOverridesSchema.optional(),
    saved_config_action: workspaceSavedConfigActionSchema.optional(),
  }).refine((body) => (
    body.operators !== undefined
    || body.config !== undefined
    || body.elite_overrides !== undefined
    || body.saved_config_action !== undefined
  ), { message: 'At least one workspace mutation field is required.' }),
  behaviorRiskEngagement: strict({
    page_category: z.enum(['landing', 'auth', 'profiles', 'workspace', 'optimizer', 'result', 'account', 'public_info', 'other']),
  }),
  sklandProfile: strict({ profile_id: shortString(128) }),
  sklandStart: strict({ profile_id: shortString(128), region: z.enum(SKLAND_REGIONS).optional() }),
  profilelessSklandStart: strict({ region: z.enum(SKLAND_REGIONS).optional() }),
  sklandSnapshotRefresh: strict({ profile_id: shortString(128), force: z.boolean().optional() }),
  sklandScan: strict({ profile_id: shortString(128), scan_id: shortString(2048), purpose: z.literal('reauthorize').optional() }),
  sklandCredential: strict({
    profile_id: shortString(128),
    region: z.enum(SKLAND_REGIONS).optional(),
    purpose: z.literal('reauthorize').optional(),
    credential_text: z.string().min(1).max(16 * 1024),
    source: z.enum(['manual', 'bookmarklet']).optional(),
  }),
  sklandSelection: strict({ profile_id: shortString(128), selection_id: shortString(256), uid: shortString(128) }),
  sklandPendingCancel: strict({ profile_id: shortString(128), pending_id: shortString(256) }),
  sklandConfirmation: strict({
    receipt_only: z.boolean().optional(),
    profile_id: shortString(128),
    confirmation_id: shortString(256),
    idempotency_key: shortString(200),
  }),
  freePreviewScan: strict({ scan_id: shortString(2048) }),
  freePreviewCredential: strict({
    region: z.enum(SKLAND_REGIONS).optional(),
    credential_text: z.string().min(1).max(16 * 1024),
    source: z.enum(['manual', 'bookmarklet']).optional(),
    display_name: optionalString(40),
    note: optionalString(500),
  }),
  freePreviewScanComplete: strict({ scan_id: shortString(2048), display_name: optionalString(40), note: optionalString(500) }),
  freePreviewSelection: strict({ selection_id: shortString(256), uid: shortString(128) }),
  profilelessSklandPendingCancel: strict({ pending_id: shortString(256) }),
  freePreviewConfirmation: strict({ receipt_only: z.boolean().optional(), confirmation_id: shortString(256), idempotency_key: shortString(200) }),
  lifetimeVoucherScanComplete: strict({ scan_id: shortString(2048) }),
  lifetimeVoucherCredential: strict({
    region: z.enum(SKLAND_REGIONS).optional(),
    credential_text: z.string().min(1).max(16 * 1024),
    source: z.enum(['manual', 'bookmarklet']).optional(),
  }),
  lifetimeVoucherSelection: strict({ selection_id: shortString(256), uid: shortString(128) }),
  lifetimeVoucherConfirmation: strict({ receipt_only: z.boolean().optional(), confirmation_id: shortString(256), idempotency_key: shortString(200) }),
  lifetimeVoucherProfileCreate: strict({
    idempotency_key: shortString(200),
    display_name: optionalString(40),
    note: optionalString(500),
  }),
  optimizationJob: z.discriminatedUnion('kind', [
    strict({
      kind: z.literal('schedule'),
      identity: strict({ type: z.literal('profile'), profileId: shortString(128) }),
      operators: licenseOperatorsSchema,
      config: licenseConfigSchema,
      includeUpgradeSuggestions: z.boolean(),
      use_priority_coupon: z.boolean().optional(),
      use_items: z.array(z.enum([
        'priority_compute_coupon', 'scenario_simulation_coupon',
        'training_diagnosis_coupon', 'additional_recompute_coupon', 'plan_capacity_certificate',
        'history_capacity_certificate', 'result_archive_folder', 'maa_export_trial_coupon',
        'newcomer_supply_pack',
      ])).max(3).optional(),
      historySource: z.enum(['generated', 'applied_suggestions']).optional(),
      billing_quote_id: optionalString(128),
      pricing_version: optionalString(64),
      accepted_max_points: optionalString(32),
      billing_operation: z.enum(['main_schedule', 'incremental_recompute']).optional(),
      baseline_history_id: optionalString(128),
      manualSchedule: z.union([
        strict({ baselineHistoryId: shortString(128), plans: manualPlansSchema }),
        strict({ source: manualScheduleSourceSchema, plans: manualPlansSchema, purpose: z.literal('comparison').optional() }),
      ]).optional(),
    }),
    strict({
      kind: z.literal('scenario_comparison'),
      identity: strict({ type: z.literal('profile'), profileId: shortString(128) }),
      operators: licenseOperatorsSchema,
      config: licenseConfigSchema,
      factors: scenarioComparisonFactorsSchema,
      goal: comparisonGoalSchema.optional(),
      billing_quote_id: optionalString(128),
      pricing_version: optionalString(64),
      accepted_max_points: optionalString(32),
      use_items: z.array(z.enum([
        'priority_compute_coupon', 'scenario_simulation_coupon',
        'training_diagnosis_coupon', 'additional_recompute_coupon', 'plan_capacity_certificate',
        'history_capacity_certificate', 'result_archive_folder', 'maa_export_trial_coupon',
        'newcomer_supply_pack',
      ])).max(1).optional(),
    }),
  ]),
  inventoryUse: strict({
    item_code: shortString(128),
    quantity: z.number().int().min(1).max(100),
    profile_id: optionalString(128),
    gift_pack_version_id: optionalString(128),
    selected_item_codes: z.array(shortString(128)).min(1).max(100).optional(),
    idempotency_key: shortString(200),
  }),
  balanceRedeem: strict({
    cdk: shortString(256),
    idempotency_key: shortString(200),
  }),
  adminDetailRetention: z.union([
    strict({ action: z.enum(['hold', 'release']), kind: z.enum(['quote', 'event', 'letter']), id: shortString(128),
      hold_id: z.string().uuid(), reason: adminOperationReasonSchema }),
    strict({ action: z.literal('configure'), enabled: z.boolean(), expected_revision: z.number().int().positive(), reason: adminOperationReasonSchema }),
  ]),
  adminBillingReconciliation: strict({
    id: z.string().uuid(), expected_last_seen_at: z.string().datetime({ offset: true }),
    reason: adminOperationReasonSchema, root_password: shortString(128),
  }),
  adminBalanceAdjust: strict({
    user_id: shortString(128),
    operation: z.enum(['credit', 'debit', 'reverse_credit']),
    amount: shortString(32),
    reason: shortString(500),
    idempotency_key: shortString(200),
    root_password: shortString(128),
    original_transaction_id: optionalString(128),
  }),
  adminCommercial: strict({
    user_id: shortString(128),
    active_profile_limit: z.number().int().min(1).max(100000).optional(),
    total_profile_limit: z.number().int().min(1).max(100000).optional(),
    suspended: z.boolean().optional(),
    reason: inventoryReasonSchema,
    expected_revision: expectedRevisionSchema,
    idempotency_key: shortString(128),
    root_password: shortString(128),
  }).refine((body) => body.active_profile_limit !== undefined
    || body.total_profile_limit !== undefined || body.suspended !== undefined, {
    message: 'At least one commercial account mutation is required.',
  }),
  onboardingTaskClaim: strict({
    task_code: z.enum(['welcome_inventory', 'bind_skland', 'first_main_schedule']).optional(),
    idempotency_key: shortString(200),
  }),
  maaExport: strict({
    recover_only: z.literal(true).optional(),
    profile_id: shortString(128),
    result_id: shortString(128),
    idempotency_key: shortString(200),
    use_coupon: z.literal(true).optional(),
  }),
  fullResultExport: strict({
    profile_id: shortString(128),
    result_id: shortString(128),
    idempotency_key: shortString(200),
  }),
  resultArchive: z.discriminatedUnion('action', [
    strict({
      profile_id: shortString(128),
      result_id: shortString(128),
      action: z.enum(['archive', 'unarchive', 'delete']),
      idempotency_key: shortString(200),
    }),
    strict({
      profile_id: shortString(128),
      result_id: shortString(128),
      action: z.literal('rename'),
      name: z.string().trim().min(1).max(40),
      idempotency_key: shortString(200),
    }),
  ]),
  adminItems: z.discriminatedUnion('action', [
    strict({
      action: z.literal('create_gift_pack'),
      name: shortString(80),
      description: shortString(500),
      icon_key: optionalString(128),
      contents: z.array(inventoryRewardSchema).min(1).max(100),
      opening_rule: giftPackOpeningRuleSchema.optional(),
      publish: z.boolean().optional(),
      idempotency_key: shortString(200),
    }),
    strict({
      action: z.literal('create_gift_pack_version'),
      item_code: shortString(128),
      contents: z.array(inventoryRewardSchema).min(1).max(100),
      opening_rule: giftPackOpeningRuleSchema.optional(),
      publish: z.boolean().optional(),
      idempotency_key: shortString(200),
    }),
    strict({ action: z.literal('publish_gift_pack_version'), version_id: shortString(128) }),
    strict({ action: z.literal('retire_gift_pack_version'), version_id: shortString(128) }),
    strict({
      action: z.literal('update_item'),
      item_code: shortString(128),
      name: optionalString(80),
      description: optionalString(500),
      icon_key: optionalString(128),
      issuance_enabled: z.boolean().optional(),
    }),
    strict({
      action: z.literal('configure_onboarding_task'),
      task_code: z.enum(['welcome_inventory', 'bind_skland', 'first_main_schedule']),
      enabled: z.boolean(),
      rewards: z.array(inventoryRewardSchema).max(100),
    }),
  ]),
  adminInventory: z.discriminatedUnion('action', [
    qqBotCampaignInputSchema.extend({ action: z.literal('create_qqbot_campaign'), idempotency_key: shortString(200) }),
    strict({
      action: z.literal('set_qqbot_campaign_status'),
      group_id: z.string().regex(/^[1-9][0-9]{0,19}$/),
      campaign_id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/),
      enabled: z.boolean(),
      expected_revision: z.number().int().positive(),
    }),
    strict({
      action: z.literal('grant'),
      user_id: shortString(128),
      item_code: shortString(128),
      gift_pack_version_id: optionalString(128),
      quantity: z.number().int().min(1).max(10000),
      validity_days: z.number().int().min(0).max(3650),
      reason: inventoryReasonSchema,
      idempotency_key: shortString(200),
    }),
    strict({ action: z.literal('revoke_grant'), grant_id: shortString(128), reason: inventoryReasonSchema }),
    strict({
      action: z.literal('create_campaign'),
      root_password: optionalUnknown,
      user_ids: z.array(shortString(128)).max(10000).optional(),
      item_code: shortString(128),
      gift_pack_version_id: optionalString(128),
      quantity: z.number().int().min(1).max(10000),
      validity_days: z.number().int().min(0).max(3650),
      target_mode: z.enum(['user_ids', 'all_users']),
      reason: inventoryReasonSchema,
      confirmation: optionalString(128),
      idempotency_key: shortString(200),
    }),
    strict({ action: z.literal('pause_campaign'), campaign_id: shortString(128), reason: inventoryReasonSchema }),
    strict({ action: z.literal('resume_campaign'), campaign_id: shortString(128), reason: inventoryReasonSchema }),
    strict({ action: z.literal('cancel_campaign'), campaign_id: shortString(128), reason: inventoryReasonSchema }),
    strict({
      action: z.literal('reverse_campaign'),
      campaign_id: shortString(128),
      reason: inventoryReasonSchema,
      root_password: optionalUnknown,
    }),
    strict({ action: z.literal('retry_campaign_failures'), campaign_id: shortString(128), reason: inventoryReasonSchema }),
    strict({ action: z.literal('process_campaigns') }),
  ]),
} as const

const none = (): RequestMethodPolicy => ({ bodyProfile: 'none' })
const json = (bodyProfile: Exclude<RequestBodyProfile, 'none'>, schema: z.ZodType): RequestMethodPolicy => ({ bodyProfile, schema })
const route = (methods: Record<string, RequestMethodPolicy>, queryKeys: string[] = []): RoutePolicy => ({
  methods: Object.freeze(methods),
  queryKeys: new Set(queryKeys),
})

const SKLAND_PATHS: Record<string, z.ZodType> = {
  '/api/user/skland/login/start': requestSchemas.sklandStart,
  '/api/user/skland/login/complete': requestSchemas.sklandScan,
  '/api/user/skland/login/confirm': requestSchemas.sklandConfirmation,
  '/api/user/skland/pending/cancel': requestSchemas.sklandPendingCancel,
  '/api/user/skland/credential/preview': requestSchemas.sklandCredential,
  '/api/user/skland/account/select': requestSchemas.sklandSelection,
  '/api/user/skland/import/refresh': requestSchemas.sklandProfile,
  '/api/user/skland/facilities': requestSchemas.sklandProfile,
  '/api/user/skland/free-preview/login/complete': requestSchemas.freePreviewScanComplete,
  '/api/user/skland/free-preview/login/confirm': requestSchemas.freePreviewConfirmation,
  '/api/user/skland/free-preview/pending/cancel': requestSchemas.profilelessSklandPendingCancel,
  '/api/user/skland/free-preview/credential/preview': requestSchemas.freePreviewCredential,
  '/api/user/skland/free-preview/account/select': requestSchemas.freePreviewSelection,
  '/api/user/skland/lifetime-voucher/login/complete': requestSchemas.lifetimeVoucherScanComplete,
  '/api/user/skland/lifetime-voucher/login/confirm': requestSchemas.lifetimeVoucherConfirmation,
  '/api/user/skland/lifetime-voucher/pending/cancel': requestSchemas.profilelessSklandPendingCancel,
  '/api/user/skland/lifetime-voucher/credential/preview': requestSchemas.lifetimeVoucherCredential,
  '/api/user/skland/lifetime-voucher/account/select': requestSchemas.lifetimeVoucherSelection,
}

const ROUTE_POLICIES = new Map<string, RoutePolicy>([
  ['/api/health', route({ GET: none() })],
  ['/api/health/live', route({ GET: none() })],
  ['/api/health/ready', route({ GET: none() })],
  ['/api/data', route({ GET: none() })],
  ['/api/admin/cdk', route({ GET: none(), POST: json('admin', requestSchemas.adminCdkCreate), PATCH: json('admin', requestSchemas.adminCdkPatch), DELETE: json('admin', requestSchemas.adminCdkDelete) }, ['code_hash', 'view', 'permission', 'cdk_type', 'risk', 'generated', 'status', 'page', 'page_size', 'search', 'operation_id'])],
  ['/api/admin/risk-settings', route({ GET: none(), PUT: json('admin', requestSchemas.adminRiskSettings), PATCH: json('admin', requestSchemas.adminRiskSettings) })],
  ['/api/admin/behavior-risk', route({ GET: none(), POST: json('admin', requestSchemas.adminBehaviorRiskReview) }, ['status', 'page', 'page_size', 'purge'])],
  ['/api/admin/operation-audit', route({ GET: none() }, ['page', 'page_size', 'actor', 'from', 'to', 'action', 'target_type', 'target_id', 'request_id', 'source', 'id', 'related_source', 'related_id'])],
  ['/api/admin/invitation-settings', route({ GET: none(), PUT: json('admin', requestSchemas.adminInvitationSettings), PATCH: json('admin', requestSchemas.adminInvitationSettings) })],
  ['/api/admin/registration-settings', route({ GET: none(), PUT: json('admin', requestSchemas.adminRegistrationSettings) })],
  ['/api/admin/feature-settings', route({ GET: none(), PUT: json('admin', requestSchemas.adminFeatureSettings) })],
  ['/api/admin/feature-test-plans', route({ GET: none(), PUT: json('admin', requestSchemas.adminFeatureTestPlans) }, ['view', 'page', 'page_size', 'search'])],
  ['/api/admin/ai-settings', route({ GET: none(), PUT: json('admin', requestSchemas.adminAiSettings) })],
  ['/api/admin/ai-usage', route({ GET: none() }, ['page', 'page_size', 'from', 'to', 'status', 'user_id', 'provider', 'model', 'id'])],
  ['/api/admin/ai-prompts', route({ GET: none(), PUT: json('admin', requestSchemas.adminAiPrompt) })],
  ['/api/admin/ai-prompt-trial', route({ GET: none(), POST: json('admin', requestSchemas.aiPromptTrial) }, ['id', 'profile_id'])],
  ['/api/admin/public-content', route({ GET: none(), PUT: json('admin', requestSchemas.adminPublicContent) })],
  ['/api/admin/public-content-image', route({ POST: json('image', requestSchemas.adminPublicContentImage) })],
  ['/api/admin/registration-invitations', route({
    GET: none(),
    POST: json('admin', requestSchemas.adminRegistrationInvitationCreate),
    PATCH: json('admin', requestSchemas.adminRegistrationInvitationPatch),
  }, ['page', 'page_size', 'status'])],
  ['/api/admin/invitation-settlements', route({ GET: none(), POST: json('admin', requestSchemas.adminInvitationSettlement) }, ['after', 'id'])],
  ['/api/admin/optimization', route({ GET: none(), POST: json('admin', requestSchemas.adminOptimization) }, ['view', 'status', 'limit', 'id', 'related', 'after', 'order'])],
  ['/api/admin/service-machines', route({ GET: none(), POST: json('admin', requestSchemas.adminServiceMachines) })],
  ['/api/admin/service-status', route({
    GET: none(),
    POST: json('admin', requestSchemas.adminServiceStatusCreate),
    PATCH: json('admin', requestSchemas.adminServiceStatusPatch),
  }, ['view'])],
  ['/api/admin/session', route({ GET: none(), POST: json('auth', requestSchemas.adminSession), DELETE: none() })],
  ['/api/admin/users', route({ GET: none(), POST: json('admin', requestSchemas.adminUserCreate), PATCH: json('admin', requestSchemas.adminUserPatch), DELETE: json('admin', requestSchemas.adminUserDelete) }, ['user_id', 'profile_id', 'include', 'page', 'page_size', 'profile_page', 'profile_page_size', 'search', 'status', 'permission', 'profile_kind', 'email_verified', 'activity', 'registered_from', 'registered_to', 'last_seen_from', 'last_seen_to', 'sort', 'cohort', 'from', 'to', 'observed_at', 'reason'])],
  ['/api/admin/detail-retention', route({ GET: none(), POST: json('admin', requestSchemas.adminDetailRetention) }, ['kind', 'id'])],
  ['/api/admin/billing-reconciliation', route({ GET: none(), POST: json('admin', requestSchemas.adminBillingReconciliation) }, ['id'])],
  ['/api/admin/balance', route({ GET: none(), POST: json('admin', requestSchemas.adminBalanceAdjust) }, ['user_id', 'cursor', 'limit'])],
  ['/api/admin/commercial', route({ GET: none(), POST: json('admin', requestSchemas.adminCommercial) }, ['user_id', 'summary'])],
  ['/api/auth/register', route({ POST: json('auth', requestSchemas.authRegister) })],
  ['/api/auth/registration-settings', route({ GET: none() })],
  ['/api/auth/login', route({ POST: json('auth', requestSchemas.authLogin) })],
  ['/api/auth/logout', route({ POST: none() })],
  ['/api/auth/forgot-password', route({ POST: json('auth', requestSchemas.authEmail) })],
  ['/api/auth/reset-password', route({ POST: json('auth', requestSchemas.authReset) })],
  ['/api/auth/verify-email', route({ POST: json('auth', requestSchemas.authToken) })],
  ['/api/auth/resend-verification', route({ POST: json('auth', requestSchemas.authEmail) })],
  ['/api/auth/change-password', route({ POST: json('auth', requestSchemas.authChangePassword) })],
  ['/api/auth/me', route({ GET: none() }, ['profile_id'])],
  ['/api/site/features', route({ GET: none() })],
  ['/api/site/public-content', route({ GET: none() })],
  ['/api/site/public-content-image', route({ GET: none() }, ['id'])],
  ['/api/changelog', route({ GET: none() }, ['page', 'release'])],
  ['/api/status', route({ GET: none() })],
  ['/api/site/value-clock', route({ GET: none() }, ['view'])],
  ['/api/user/data/export', route({ GET: none() })],
  ['/api/user/data/delete-request', route({ POST: json('auth', requestSchemas.accountDelete) })],
  ['/api/user/data/cancel', route({ POST: json('auth', requestSchemas.deletionToken) })],
  ['/api/user/data/credential/clear', route({ POST: json('standard', requestSchemas.profileId) })],
  ['/api/announcement', route({ GET: none() }, ['admin', 'page', 'announcement_id'])],
  ['/api/admin/announcement', route({ GET: none(), PUT: json('admin', requestSchemas.announcement) }, ['admin'])],
  ['/api/integrations/qqbot/events', route({ GET: none() }, ['cursor', 'limit'])],
  ['/api/integrations/qqbot/registration-invitations', route({
    POST: json('standard', requestSchemas.qqBotRegistrationInvitation),
  })],
  ['/api/integrations/qqbot/binding', route({ POST: json('standard', requestSchemas.qqBotBinding), DELETE: json('standard', requestSchemas.qqBotRegistrationInvitation) })],
  ['/api/integrations/qqbot/account', route({ GET: none(), PATCH: json('standard', requestSchemas.qqBotAccountPreferences) }, ['qq_number'])],
  ['/api/integrations/qqbot/notifications', route({ GET: none() }, ['limit', 'cursor'])],
  ['/api/integrations/qqbot/notifications/ack', route({ POST: json('standard', requestSchemas.qqBotNotificationAck) })],
  ['/api/integrations/qqbot/results', route({ GET: none() }, ['qq_number', 'profile_id', 'scope', 'cursor', 'limit'])],
  ['/api/integrations/qqbot/maa-export', route({ POST: json('standard', requestSchemas.qqBotMaaExport) })],
  ['/api/integrations/qqbot/reward-items', route({ GET: none() })],
  ['/api/integrations/qqbot/reward-campaigns', route({ GET: none() }, ['group_id', 'campaign_id'])],
  ['/api/integrations/qqbot/member-account', route({ GET: none() }, ['qq_number'])],
  ['/api/integrations/qqbot/rewards', route({ POST: json('standard', requestSchemas.qqBotReward) })],
  ['/api/user/qqbot', route({ GET: none(), POST: none(), PATCH: json('standard', requestSchemas.qqBotPreferences), DELETE: none() })],
  ['/api/user/qqbot/activities', route({ GET: none() }, ['group_id', 'campaign_id'])],
  ['/api/user/qqbot/verification', route({ GET: none(), POST: json('standard', qqBotVerificationActionSchema) })],
  ['/api/integrations/qqbot/verifications', route({ GET: none(), POST: json('standard', qqBotVerificationProofSchema) })],
  ['/api/internal/releases/confirm', route({ POST: json('standard', requestSchemas.releaseConfirmation) })],
  ['/api/usage-stats', route({ POST: json('standard', requestSchemas.usageStats) }, ['admin'])],
  ['/api/admin/usage-stats', route({ GET: none() }, ['admin', 'format', 'from', 'to', 'range', 'view'])],
  ['/api/depot-value', route({ POST: json('depot', requestSchemas.depotValue) })],
  ['/api/cultivation-plan', route({ POST: json('standard', requestSchemas.cultivationPlan) })],
  ['/api/skland/regions', route({ GET: none() })],
  ['/api/user/skland/snapshot', route({ GET: none() }, ['profile_id'])],
  ['/api/user/skland/snapshot/refresh', route({ POST: json('standard', requestSchemas.sklandSnapshotRefresh) })],
  ['/api/user/announcements', route({ GET: none(), PATCH: json('standard', requestSchemas.userAnnouncement) }, ['page', 'announcement_id', 'unread_only'])],
  ['/api/user/feedback', route({ GET: none(), POST: json('feedback', requestSchemas.userFeedback), PATCH: json('standard', requestSchemas.userFeedbackReply) }, ['page', 'page_size', 'feedback_id', 'image_id', 'before_revision', 'job_id'])],
  ['/api/admin/feedback', route({ GET: none(), PATCH: json('standard', requestSchemas.adminFeedbackUpdate) }, ['page', 'page_size', 'status', 'todo', 'category', 'email', 'min_wait_hours', 'user_id', 'feedback_id', 'image_id', 'before_revision'])],
  ['/api/user/notifications', route({ GET: none(), PATCH: json('standard', requestSchemas.userNotification) }, ['cursor', 'limit', 'category', 'unread', 'archived', 'id'])],
  ['/api/user/inbox', route({ GET: none(), POST: json('standard', inboxUserRequestSchema) })],
  ['/api/user/skland/attendance', route({ GET: none(), POST: json('standard', attendanceRequestSchema) }, ['profile_id'])],
  ['/api/admin/skland-attendance', route({ GET: none(), POST: json('admin', attendanceAdminRequestSchema) }, ['page', 'search'])],
  ['/api/admin/messages', route({ GET: none(), POST: json('admin', adminMessageRequestSchema) }, ['page', 'id'])],
  ['/api/user/profiles', route({ GET: none(), PATCH: json('standard', requestSchemas.profilePatch) })],
  ['/api/user/profiles/depot-value', route({ POST: none() })],
  ['/api/user/profiles/preview', route({ POST: json('standard', requestSchemas.profilePreview) })],
  ['/api/user/profiles/redeem', route({ POST: json('standard', requestSchemas.profileRedeem) })],
  ['/api/user/profiles/metered-personal', route({ POST: json('standard', requestSchemas.meteredPersonalProfile) })],
  ['/api/user/commercial/profiles', route({
    GET: none(), POST: json('standard', requestSchemas.commercialProfileCreate),
    PATCH: json('standard', requestSchemas.commercialProfilePatch),
    DELETE: json('standard', requestSchemas.commercialProfileDelete),
  }, ['state', 'q', 'cursor', 'limit'])],
  ['/api/user/billing/quote', route({ GET: none() }, ['profile_id', 'operation'])],
  ['/api/user/status', route({ GET: none() }, ['profile_id'])],
  ['/api/user/workspace', route({ GET: none(), POST: json('compute', requestSchemas.userWorkspace), PATCH: json('compute', requestSchemas.userWorkspace) }, ['profile_id'])],
  ['/api/user/behavior-risk/engagement', route({ POST: json('standard', requestSchemas.behaviorRiskEngagement) })],
  ['/api/user/invitations', route({ GET: none() }, ['cursor', 'limit'])],
  ['/api/user/invitations/code', route({ POST: json('standard', requestSchemas.userInvitationCode) })],
  ['/api/user/priority-coupon-balance', route({ GET: none() })],
  ['/api/user/inventory', route({ GET: none(), POST: json('standard', requestSchemas.inventoryUse) })],
  ['/api/user/inventory/lifetime-profile', route({ POST: json('standard', requestSchemas.lifetimeVoucherProfileCreate) })],
  ['/api/user/cdk/redeem', route({ POST: json('standard', requestSchemas.cdkRedeem) })],
  ['/api/user/balance', route({ GET: none() }, ['cursor', 'limit'])],
  ['/api/user/balance/redeem', route({ POST: json('standard', requestSchemas.balanceRedeem) })],
  ['/api/user/onboarding-tasks', route({ GET: none() })],
  ['/api/user/onboarding-tasks/claim', route({ POST: json('standard', requestSchemas.onboardingTaskClaim) })],
  ['/api/user/results', route({ GET: none() }, ['profile_id', 'scope', 'cursor', 'limit'])],
  ['/api/user/schedule-explanation', route({ GET: none(), POST: json('standard', requestSchemas.scheduleExplanation) }, ['profile_id', 'result_id'])],
  ['/api/user/value-clock/comparisons', route({ GET: none(), POST: json('standard', requestSchemas.valueClockComparison) }, ['profile_id'])],
  ['/api/user/workspace-assistant', route({ GET: none(), POST: json('standard', requestSchemas.workspaceAssistant) }, ['profile_id', 'task', 'request_id'])],
  ['/api/user/maa-export', route({ POST: json('standard', requestSchemas.maaExport) })],
  ['/api/user/full-result-export', route({ POST: json('standard', requestSchemas.fullResultExport) })],
  ['/api/user/result-archive', route({ POST: json('standard', requestSchemas.resultArchive) })],
  ['/api/admin/items', route({ GET: none(), POST: json('admin', requestSchemas.adminItems), PATCH: json('admin', requestSchemas.adminItems) })],
  ['/api/admin/inventory', route({ GET: none(), POST: json('admin', requestSchemas.adminInventory), PATCH: json('admin', requestSchemas.adminInventory) }, ['campaign_id', 'view', 'status', 'after'])],
  ['/api/user/personal-use-declaration', route({ GET: none(), POST: json('standard', requestSchemas.personalUseDeclarationConfirmation) }, ['profile_id'])],
  ['/api/optimization/jobs', route({ GET: none(), POST: json('compute', requestSchemas.optimizationJob) }, ['profile_id', 'limit', 'before'])],
  ['/api/user/skland/free-preview/login/start', route({ POST: json('auth', requestSchemas.profilelessSklandStart) })],
  ['/api/user/skland/lifetime-voucher/login/start', route({ POST: json('auth', requestSchemas.profilelessSklandStart) })],
  ...Object.entries(SKLAND_PATHS).map(([path, schema]) => [path, route({ POST: json('credential', schema) })] as [string, RoutePolicy]),
])

export function getRoutePolicy(pathname: string): RoutePolicy | null {
  const exact = ROUTE_POLICIES.get(pathname)
  if (exact) return exact
  if (/^\/api\/user\/onboarding-tasks\/(welcome_inventory|bind_skland|first_main_schedule)\/claim$/.test(pathname)) {
    return route({ POST: json('standard', requestSchemas.onboardingTaskClaim) })
  }
  if (pathname.startsWith('/api/user/results/')) {
    const encoded = pathname.slice('/api/user/results/'.length)
    if (!encoded || encoded.includes('/')) return null
    try {
      const resultId = decodeURIComponent(encoded)
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(resultId)) return null
    } catch {
      return null
    }
    return route({ GET: none() }, ['profile_id', 'training_costs'])
  }
  if (!pathname.startsWith('/api/optimization/jobs/')) return null
  const suffix = pathname.slice('/api/optimization/jobs/'.length)
  const segments = suffix.split('/')
  if (!segments[0] || segments.length > 2 || (segments[1] && segments[1] !== 'cancel')) return null
  try {
    const jobId = decodeURIComponent(segments[0])
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(jobId)) return null
  } catch {
    return null
  }
  return segments[1] === 'cancel' ? route({ POST: none() }) : route({ GET: none() })
}

export function getAllowedMethods(policy: RoutePolicy): string[] {
  return Object.keys(policy.methods).sort()
}

export function getDeclaredApiPolicyRoutes(): string[] {
  return [
    ...ROUTE_POLICIES.keys(),
    '/api/user/onboarding-tasks/:code/claim',
    '/api/user/results/:resultId',
    '/api/optimization/jobs/:jobId',
    '/api/optimization/jobs/:jobId/cancel',
  ].sort()
}
