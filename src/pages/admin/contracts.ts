import type { AnnouncementStats as AnnouncementReachStats, LicenseOperator, ProductPermissionMode, RawPermissionMode, UserGameAccountKind } from '../../lib/types'
import type { AdminSection } from '../../lib/app-routes'
import type { OperationsUserProgress } from '../../lib/operations-drilldown'
import { copy } from '../../copy/index'
import { getPermissionProfile, getPermissionRank, listAdminIssuablePermissions, productPolicies } from '../../lib/product-catalog'

export type { AdminSection } from '../../lib/app-routes'
export type Permission = RawPermissionMode

export type GeneratedPermission = ProductPermissionMode

export type AdminCapability =
  | 'risk_view'
  | 'risk_review'
  | 'risk_config'
  | 'usage_view'
  | 'user_view'
  | 'sensitive_data_view'
  | 'user_manage'
  | 'user_delete'
  | 'optimization_view'
  | 'optimization_manage'
  | 'optimization_rate_limit_bypass'
  | 'admin_manage'

export interface AdminSessionUser {
  username: string;
  role: 'risk_viewer' | 'risk_reviewer' | 'security_admin';
  capabilities: AdminCapability[];
  authenticated_at: string;
}

export type CdkStatus = 'unused' | 'claiming' | 'used' | 'frozen' | 'revoked'
export type CdkType = 'profile' | 'balance' | 'item'
type ItemCdkCode = 'lifetime_profile_voucher' | 'limited_profile_voucher'
type ProfileCdkDuration = 'lifetime' | 'month' | 'half_year' | 'year'

export type AppUserStatus = 'active' | 'frozen' | 'revoked' | 'pending_deletion'

export type StatusFilter = CdkStatus | 'all'

export type PermissionFilter = GeneratedPermission | 'all'

export type CdkTypeFilter = CdkType | 'all'

export type BinaryFilter = 'all' | 'yes' | 'no'

export type FieldErrors = Record<string, string>

export interface PaginationMeta {
  page: number;
  page_size: number;
  total: number;
  total_pages: number;
}

export const EMPTY_PAGINATION: PaginationMeta = { page: 1, page_size: 25, total: 0, total_pages: 0 }

export interface CdkTableFilters {
  status: StatusFilter;
  cdk_type: CdkTypeFilter;
  permission: PermissionFilter;
  risk: BinaryFilter;
  generated: BinaryFilter;
}

export interface GeneratedCdk {
  code: string;
  cdk_type: CdkType;
  permission?: GeneratedPermission;
  profile_duration?: ProfileCdkDuration;
  profile_duration_days?: number | null;
  profile_expires_at?: string | null;
  amount?: string;
  item_code?: ItemCdkCode;
  item_name?: string;
  item_expires_at?: string | null;
  created_at: string;
}

export interface AdminCdkCreateResponse {
  code?: string;
  cdk_type?: CdkType;
  permission?: GeneratedPermission;
  profile_duration?: ProfileCdkDuration;
  profile_duration_days?: number | null;
  profile_expires_at?: string | null;
  amount?: string;
  item_code?: ItemCdkCode;
  item_name?: string;
  item_expires_at?: string | null;
  created_at?: string;
  count?: number;
  cdks?: Array<Partial<GeneratedCdk>>;
}

export interface AdminCdkRecord {
  code_hash: string;
  cdk_id: string;
  cdk_type: CdkType;
  permission: Permission | null;
  profile_duration?: ProfileCdkDuration | null;
  profile_duration_days?: number | null;
  profile_expires_at?: string | null;
  amount: string | null;
  item_code?: ItemCdkCode | null;
  item_name?: string | null;
  item_expires_at?: string | null;
  status: CdkStatus;
  created_at: string;
  used_at: string | null;
  revoked_at: string | null;
  frozen_at?: string | null;
  freeze_reason?: string | null;
  schedule_generate_count?: number;
  order_note: string | null;
  license_order_hash: string | null;
  operator_count: number | null;
  config_desc: string | null;
  risk_event_count?: number;
  risk_events?: Array<{ at: string; type: string; reason: string; soft_block?: boolean; escalation?: boolean }>;
  latest_risk_event?: { at: string; type: string; reason: string; soft_block?: boolean; escalation?: boolean } | null;
}

export interface AdminCdkDetail extends AdminCdkRecord {
  baseline_operator_count?: number | null;
  latest_operator_count?: number | null;
  operator_baseline_options?: Array<{
    source: 'latest' | 'workspace' | 'next_import';
    available: boolean;
    owned_count: number | null;
    updated_at: string | null;
  }>;
  risk_events?: Array<{ at: string; type: string; reason: string; detail?: Record<string, unknown> | null }>;
  linked_account?: { account_id: string; profile_id: string } | null;
}

export interface CdkPermissionDistribution {
  permission: Permission;
  total: number;
  unused: number;
  claiming: number;
  used: number;
  frozen: number;
  revoked: number;
}

export interface CdkStatusDistribution {
  status: CdkStatus;
  total: number;
}

interface CdkTypeDistribution {
  cdk_type: CdkType;
  total: number;
}

export interface RiskReasonStats {
  reason: string;
  type: string;
  count: number;
  last_seen_at: string | null;
  latest_record: AdminCdkRecord | null;
}

export interface RiskTrendDay {
  date: string;
  soft_blocks: number;
  freezes: number;
  escalations: number;
  total: number;
}

export interface CdkOpsSummary {
  type_distribution: CdkTypeDistribution[];
  permission_distribution: CdkPermissionDistribution[];
  status_distribution: CdkStatusDistribution[];
  risk_reasons: RiskReasonStats[];
  risk_trend: RiskTrendDay[];
  soft_blocks: number;
  freezes: number;
  escalations: number;
  risk_records: number;
  generated_records: number;
}

export interface RiskControlSettings {
  operator_data_risk_enabled: boolean;
  revision: number;
  can_configure: boolean;
  updated_at: string | null;
}

export type RiskControlSettingsPatch = Partial<Pick<RiskControlSettings, 'operator_data_risk_enabled'>>

export interface AdminOptimizationDeadLetter {
  id: string;
  job_id: string;
  profile_id: string | null;
  source: string;
  failure_kind: string;
  public_error_code: string;
  internal_error_message: string;
  diagnostic_json: Record<string, unknown>;
  attempt_count: number;
  status: 'pending_review' | 'replayed' | 'discarded' | 'resolved';
  replay_count: number;
  replayed_job_id: string | null;
  replayed_by: string | null;
  replayed_at: string | null;
  resolution_reason: string | null;
  resolved_by: string | null;
  resolved_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface AdminOptimizationDeadLetterDetail extends AdminOptimizationDeadLetter {
  payload_json: unknown;
}

export type AdminOptimizationQueueStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'dead_lettered'

export interface AdminOptimizationQueueJob {
  id: string;
  status: AdminOptimizationQueueStatus;
  queue_position: number | null;
  source: string;
  priority: {
    value: number;
    label: '优先券' | '付费任务' | '分析任务' | '标准任务';
  };
  permission: string | null;
  user: { id: string; email: string } | null;
  profile: { id: string; display_name: string } | null;
  attempt_count: number;
  failure_count: number;
  worker_id: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  updated_at: string;
  heartbeat_at: string | null;
  next_attempt_at: string | null;
  expires_at: string | null;
  cancel_requested_at: string | null;
  failure_kind: string | null;
  public_error_code: string | null;
  error_summary: string | null;
}

export interface AdminOptimizationQueueSnapshot {
  snapshot_at: string;
  capacity: {
    queue_limit: number;
    worker_concurrency: number;
    worker_instances: number;
    billable_worker_instances?: number;
    source: 'runtime_registry' | 'configured_fallback';
    heartbeat_interval_ms: number;
    stale_after_ms: number;
  };
  counts: {
    queued: number;
    ready_queued: number;
    oldest_ready_wait_ms: number | null;
    running: number;
    retry_waiting: number;
    recent_failed: number;
  };
  queued_jobs: AdminOptimizationQueueJob[];
  running_jobs: AdminOptimizationQueueJob[];
  recent_jobs: AdminOptimizationQueueJob[];
}

export interface AppUserSummary {
  operations_progress?: OperationsUserProgress
  id: string;
  email: string;
  email_verified_at: string | null;
  last_seen_at?: string | null;
  permission?: Permission;
  status: AppUserStatus;
  cdk_order_hash?: string | null;
  profile_count: number;
  profile_access: AdminProfileAccessSummary[];
  created_at: string;
  updated_at: string;
}

export interface AdminProfileAccessSummary {
  kind: UserGameAccountKind;
  permission: Permission;
}

interface AdminWorkspaceSummary {
  exists: boolean;
  operator_count: number;
  has_operators: boolean;
  has_config: boolean;
  config_desc: string | null;
  layout: string | null;
  schedule_mode: string;
  dormitory_rule: string | null;
  trading_stations_count: number | null;
  manufacturing_stations_count: number | null;
  has_last_result: boolean;
  last_result_title: string | null;
  last_result_source?: import('../../lib/types').WorkspaceResultHistorySummary['source'] | null;
  updated_at: string | null;
}

interface AdminLinkedCdkSummary {
  cdk_id: string;
  permission: Permission;
  status: CdkStatus;
  license_order_hash: string | null;
  order_note: string | null;
  operator_count: number | null;
  used_at: string | null;
  frozen_at: string | null;
  freeze_reason: string | null;
  risk_event_count: number;
}

export interface AdminProfileSummary {
  id: string;
  user_id: string;
  kind: UserGameAccountKind;
  display_name: string;
  note: string;
  permission: Permission;
  status: AppUserStatus;
  cdk_order_hash?: string | null;
  skland_binding: {
    uid: string;
    nickname: string;
    channel_name: string;
    bound_at: string;
    last_imported_at: string | null;
  } | null;
  skland_pending_binding: {
    uid: string;
    nickname: string;
    channel_name: string;
    operator_count: number;
    created_at: string;
    expires_at: string;
  } | null;
  skland_risk: {
    uid_mismatch_count: number;
    last_mismatch_uid: string | null;
    last_mismatch_nickname: string | null;
    last_mismatch_at: string | null;
  } | null;
  operator_count: number;
  created_at: string;
  updated_at: string;
  workspace: AdminWorkspaceSummary;
  cdk: AdminLinkedCdkSummary | null;
}

export interface AdminUserDetail {
  user: AppUserSummary;
  profiles: AdminProfileSummary[];
  profile_pagination?: {
    page: number;
    page_size: number;
    returned: number;
    total: number;
    total_pages: number;
    truncated: boolean;
  };
  personal_use_declarations: Array<{
    profile_id: string | null;
    declaration_id: string;
    declaration_version: string;
    action: PersonalUseDeclarationUsageAction;
    client_ip: string;
    accepted_at: string;
    account_deleted_at: string | null;
    retain_until: string | null;
  }>;
}

export interface AdminProfileOperatorData {
  user: {
    id: string;
    email: string;
  };
  profile: {
    id: string;
    display_name: string;
    kind: UserGameAccountKind;
    status: AppUserStatus;
    permission: Permission;
    skland_binding: {
      uid: string;
      nickname: string;
      channel_name: string;
      bound_at: string;
      last_imported_at: string | null;
    } | null;
    workspace_updated_at: string | null;
  };
  operators: LicenseOperator[];
  total_operator_records: number;
  owned_operator_count: number;
  generated_at: string;
}

export const EMPTY_ANNOUNCEMENT_REACH_STATS: AnnouncementReachStats = {
  impressions: 0,
  reads: 0,
  server_reads: 0,
  visitor_reads: 0,
  unread: 0,
  read_rate: 0,
}

export const DEFAULT_RISK_SETTINGS: RiskControlSettings = {
  operator_data_risk_enabled: productPolicies.risk.operator_data_enabled_by_default,
  revision: 0,
  can_configure: false,
  updated_at: null,
}

export const permissionLabels = new Proxy({} as Record<Permission, string>, {
  get: (_target, permission: string) => getPermissionProfile(permission as Permission).label,
})

export const statusLabels: Record<CdkStatus, string> = {
  unused: '未使用',
  claiming: '兑换中',
  used: '已使用',
  frozen: '已冻结',
  revoked: '已撤销',
}

export const appUserStatusLabels: Record<AppUserStatus, string> = {
  active: '正常',
  frozen: '已冻结',
  revoked: '已撤销',
  pending_deletion: '等待注销',
}

export const sectionLabels: Record<AdminSection, string> = {
  overview: '总览',
  features: copy.features.admin_nav,
  'test-plans': '测试计划',
  ai: 'AI 服务',
  content: copy.publicContent.admin_nav,
  queue: '异步队列',
  items: '道具与礼包',
  cdk: 'CDK',
  risk: '风控',
  registration: copy.admin.registration_nav,
  invitation: '邀请设置',
  announcement: '公告管理',
  users: '用户维护',
  feedback: copy.feedback.title,
  messages: '站内信',
  attendance: '森空岛签到',
  audit: '操作审计',
}

export const cdkProductPermissions: GeneratedPermission[] = listAdminIssuablePermissions()

export const MAX_CDK_BATCH_COUNT = 100

export const cdkProductPermissionRank = Object.fromEntries(
  cdkProductPermissions.map((permission) => [permission, getPermissionRank(permission)]),
) as Record<GeneratedPermission, number>
import type { PersonalUseDeclarationUsageAction } from '../../lib/personal-use-declaration'
