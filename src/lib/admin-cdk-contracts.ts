import type { RawPermissionMode as Permission } from './types'

export type CdkStatus = 'unused' | 'claiming' | 'used' | 'frozen' | 'revoked'
export type CdkType = 'profile' | 'balance' | 'item'
export type ItemCdkCode = 'lifetime_profile_voucher' | 'limited_profile_voucher'
import type { ProfileCdkDuration } from '../../shared/profile-plans'
export type { ProfileCdkDuration } from '../../shared/profile-plans'

export interface AdminCdkRecord {
  profile_linked?: boolean;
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
