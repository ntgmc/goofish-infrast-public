import type { ProductPermissionMode, RawPermissionMode } from '../src/lib/types'
import { productPolicies } from '../src/lib/product-catalog'

export type CdkStatus = 'unused' | 'claiming' | 'used' | 'frozen' | 'revoked'
export type CdkType = 'profile' | 'balance' | 'item'
export type ItemCdkCode = 'lifetime_profile_voucher' | 'limited_profile_voucher'
export type ProfileCdkDuration = 'lifetime' | 'month' | 'half_year' | 'year'

export const PROFILE_CDK_DURATION_DAYS: Record<Exclude<ProfileCdkDuration, 'lifetime'>, number> = {
  month: 30,
  half_year: 90,
  year: 365,
}

export interface OperatorFingerprint {
  hash: string;
  owned_count: number;
  operators: Record<string, { name: string; own: boolean; elite: number; rarity: number }>;
}

export function getCdkScenarioQuotaLimit(record: CdkRecord): number | null {
  if (!isProfileCdkRecord(record)) return null
  const duration = getCdkProfileDuration(record)
  const base = productPolicies.metered_billing.scenario_quotas[duration]
  if (base === null) return null
  return record.scenario_quota_successor ? 0 : base + (record.scenario_quota_carried ?? 0)
}

export type OperatorBaselineSource = 'latest' | 'workspace' | 'next_import'

export interface RiskEvent {
  at: string;
  type: string;
  reason: string;
  detail?: Record<string, unknown>;
}

interface CdkRecordBase {
  code_hash: string;
  status: CdkStatus;
  created_at: string;
  used_at: string | null;
  revoked_at?: string | null;
  frozen_at?: string | null;
  freeze_reason?: string | null;
  order_note: string | null;
  license_order_hash: string | null;
  operator_count: number | null;
  config_desc: string | null;
  schedule_generate_count?: number;
  schedule_generate_reserved_count?: number;
  scenario_quota_carried?: number;
  scenario_quota_successor?: string;
  scenario_comparison_count?: number;
  scenario_comparison_reserved_count?: number;
  baseline_operator_fingerprint?: OperatorFingerprint;
  latest_operator_fingerprint?: OperatorFingerprint;
  risk_events?: RiskEvent[];
  account_id?: string | null;
  profile_id?: string | null;
}

export type LegacyProfileCdkRecord = CdkRecordBase & {
  version: 1;
  cdk_type?: undefined;
  permission: RawPermissionMode;
  balance_amount?: null;
  profile_duration?: ProfileCdkDuration;
  profile_duration_days?: number | null;
  profile_expires_at?: string | null;
}
export type ProfileCdkRecord = CdkRecordBase & {
  version: 2;
  cdk_type: 'profile';
  permission: RawPermissionMode;
  balance_amount: null;
  profile_duration?: ProfileCdkDuration;
  profile_duration_days?: number | null;
  profile_expires_at?: string | null;
}
export type BalanceCdkRecord = CdkRecordBase & { version: 2; cdk_type: 'balance'; permission: null; balance_amount: string }
export type LegacyItemCdkRecord = CdkRecordBase & { version: 2; cdk_type: 'item'; permission: null; balance_amount: null; item_code?: null; item_expires_at?: null }
export type ItemCdkRecord = CdkRecordBase & { version: 3; cdk_type: 'item'; permission: null; balance_amount: null; item_code: ItemCdkCode; item_expires_at: string | null }
export type CdkRecord = LegacyProfileCdkRecord | ProfileCdkRecord | BalanceCdkRecord | LegacyItemCdkRecord | ItemCdkRecord

export function getCdkType(record: CdkRecord): CdkType {
  return record.cdk_type ?? 'profile'
}

export function getCdkBalanceAmount(record: CdkRecord): string | null {
  return getCdkType(record) === 'balance' && typeof record.balance_amount === 'string'
    ? record.balance_amount
    : null
}

export function getCdkItemCode(record: CdkRecord): ItemCdkCode | null {
  if (record.cdk_type !== 'item') return null
  return record.item_code === 'lifetime_profile_voucher' || record.item_code === 'limited_profile_voucher'
    ? record.item_code
    : null
}

export function getCdkItemExpiresAt(record: CdkRecord): string | null {
  return record.cdk_type === 'item' && typeof record.item_expires_at === 'string'
    ? record.item_expires_at
    : null
}

export function getCdkProfileDuration(record: CdkRecord): ProfileCdkDuration {
  if (!isProfileCdkRecord(record)) return 'lifetime'
  if (record.profile_duration === 'month' || record.profile_duration === 'half_year' || record.profile_duration === 'year') {
    return record.profile_duration
  }
  return 'lifetime'
}

export function getCdkProfileDurationDays(record: CdkRecord): number | null {
  const duration = getCdkProfileDuration(record)
  return duration === 'lifetime' ? null : PROFILE_CDK_DURATION_DAYS[duration]
}

export function getCdkProfileExpiresAt(record: CdkRecord): string | null {
  return isProfileCdkRecord(record) && typeof record.profile_expires_at === 'string'
    ? record.profile_expires_at
    : null
}

export function addProfileCdkDuration(now: string, duration: ProfileCdkDuration): string | null {
  if (duration === 'lifetime') return null
  const days = PROFILE_CDK_DURATION_DAYS[duration]
  return new Date(Date.parse(now) + days * 86_400_000).toISOString()
}

export function isProfileCdkRecord(record: CdkRecord): record is LegacyProfileCdkRecord | ProfileCdkRecord {
  return getCdkType(record) === 'profile'
}

export interface CdkRecordStore {
  get: (key: string) => Promise<CdkRecord | null>;
  create: (key: string, record: CdkRecord) => Promise<void>;
  createBatch: (entries: Array<{ key: string; record: CdkRecord }>, operation?: {
    id: string; admin: string; requestHash: string
  }) => Promise<undefined | 'replayed' | 'conflict'>;
  mutate: (
    key: string,
    mutate: (current: CdkRecord) => CdkRecord | null,
    options?: { allowedStatuses?: CdkStatus[]; onProfileSync?: (updated: boolean) => void },
  ) => Promise<CdkRecord | null>;
  incrementScheduleGenerateCount: (key: string, jobId?: string) => Promise<boolean>;
  deleteUnused: (key: string) => Promise<boolean>;
  list: (prefix: string) => Promise<CdkRecord[]>;
  listAdminPage?: (options: AdminCdkPageOptions) => Promise<AdminCdkPageResult>;
}

export interface AdminCdkPageOptions {
  page: number;
  pageSize: number;
  search: string;
  status: CdkStatus | 'all';
  permission: ProductPermissionMode | 'all';
  cdkType: CdkType | 'all';
  risk: 'all' | 'yes' | 'no';
  generated: 'all' | 'yes' | 'no';
  riskOnly?: boolean;
}

export interface AdminCdkPageResult {
  records: CdkRecord[];
  linkedHashes?: Set<string>;
  total: number;
  page: number;
  totalPages: number;
}
