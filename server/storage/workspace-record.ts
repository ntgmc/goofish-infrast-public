import type {
  FreePreviewTrial, FreeScheduleEntitlement, LicenseConfig, LicenseOperator, OptimizeResult,
  SklandCredentialInvalidReason, UserGameAccount, UserGameAccountKind, UserWorkspace,
  WorkspaceResultHistoryItem, WorkspaceSavedConfig,
} from '../../src/lib/types'
import {
  WORKSPACE_RESULT_HISTORY_LIMIT, WORKSPACE_RESULT_HISTORY_MAX_LIMIT,
  WORKSPACE_SAVED_CONFIG_LIMIT, WORKSPACE_SAVED_CONFIG_MAX_LIMIT,
} from '../../shared/workspace-limits'
import type { WorkspaceOptimizationResultOverview } from './optimization-result-store'
import type { UserGameAccountRecord, UserWorkspaceRecord } from './user-store'

export function toPublicWorkspace(
  workspace: UserWorkspaceRecord | null,
  limits: { plan: number; history: number; archive: number } = {
    plan: WORKSPACE_SAVED_CONFIG_LIMIT,
    history: WORKSPACE_RESULT_HISTORY_LIMIT,
    archive: 0,
  },
  overview?: WorkspaceOptimizationResultOverview,
): UserWorkspace {
  const normalized = normalizeWorkspaceRecord(workspace)
  return {
    profile_id: normalized?.profile_id ?? null,
    operators: normalized?.operators ?? null,
    config: normalized?.config ?? null,
    elite_overrides: normalized?.elite_overrides ?? {},
    latest_result: overview?.latest_result ?? null,
    saved_configs: (normalized?.saved_configs ?? []).slice(0, limits.plan),
    result_history: overview?.result_history.items.slice(0, limits.history) ?? [],
    archived_results: overview?.archived_results.items.slice(0, limits.archive) ?? [],
    result_history_next_cursor: overview?.result_history.next_cursor ?? null,
    archived_results_next_cursor: overview?.archived_results.next_cursor ?? null,
    free_schedule_entitlement: normalized?.free_schedule_entitlement ?? null,
    updated_at: normalized?.updated_at ?? null,
  }
}

export function toPublicProfile(
  profile: UserGameAccountRecord,
  workspace?: Pick<UserWorkspaceRecord, 'operators' | 'updated_at'> | null,
  trial: FreePreviewTrial | null = null,
): UserGameAccount {
  return {
    id: profile.id,
    user_id: profile.user_id,
    kind: normalizeProfileKind(profile),
    permission: profile.permission,
    trial,
    status: profile.status,
    expires_at: profile.expires_at ?? null,
    archived_at: profile.archived_at ?? null,
    cdk_order_hash: profile.cdk_order_hash,
    display_name: profile.display_name,
    note: profile.note,
    skland_binding: profile.skland_binding
      ? {
          region: profile.skland_binding.region,
          uid: profile.skland_binding.uid,
          nickname: profile.skland_binding.nickname,
          channel_name: profile.skland_binding.channel_name,
          bound_at: profile.skland_binding.bound_at,
          last_imported_at: profile.skland_binding.last_imported_at,
          credential_status: profile.skland_binding.credential_status === 'invalid' ? 'invalid' : 'available',
          credential_invalid_at: profile.skland_binding.credential_invalid_at ?? null,
          credential_invalid_reason: normalizeSklandCredentialInvalidReason(profile.skland_binding.credential_invalid_reason),
        }
      : null,
    operator_count: countOwnedOperators(workspace?.operators),
    updated_at: workspace?.updated_at ?? profile.updated_at,
    created_at: profile.created_at,
  }
}

export function normalizeWorkspaceRecord(workspace: UserWorkspaceRecord | null | undefined): UserWorkspaceRecord | null {
  if (!workspace) return null
  return {
    version: 1,
    profile_id: workspace.profile_id,
    operators: Array.isArray(workspace.operators) ? workspace.operators : null,
    config: isRecord(workspace.config) ? workspace.config as LicenseConfig : null,
    elite_overrides: isRecord(workspace.elite_overrides) ? workspace.elite_overrides as Record<string, number> : {},
    saved_configs: normalizeSavedConfigs((workspace as { saved_configs?: unknown }).saved_configs),
    free_schedule_entitlement: normalizeFreeScheduleEntitlement((workspace as { free_schedule_entitlement?: unknown }).free_schedule_entitlement),
    free_preview_normalized_activity_id: typeof workspace.free_preview_normalized_activity_id === 'string'
      ? workspace.free_preview_normalized_activity_id
      : null,
    updated_at: typeof workspace.updated_at === 'string' ? workspace.updated_at : new Date().toISOString(),
  }
}

export function normalizeFreeScheduleEntitlement(value: unknown): FreeScheduleEntitlement | null {
  if (!isRecord(value)) return null
  const firstGeneratedAt = typeof value.first_generated_at === 'string' ? value.first_generated_at : null
  const revisionCount = Number(value.revision_count ?? 0)
  const confirmedAt = typeof value.confirmed_at === 'string' ? value.confirmed_at : null
  const lockedAt = typeof value.locked_at === 'string' ? value.locked_at : null
  const lockReason = value.lock_reason === 'confirmed' || value.lock_reason === 'revision_limit' || value.lock_reason === 'window_expired'
    ? value.lock_reason
    : null
  const rawBonus = isRecord(value.strong_reorder_bonus) ? value.strong_reorder_bonus : null
  const strongReorderBonus = rawBonus && typeof rawBonus.month === 'string' && typeof rawBonus.granted_at === 'string'
    ? {
      month: rawBonus.month,
      granted_at: rawBonus.granted_at,
      used_at: typeof rawBonus.used_at === 'string' ? rawBonus.used_at : null,
    }
    : null
  return {
    first_generated_at: firstGeneratedAt,
    revision_count: Number.isFinite(revisionCount) ? Math.max(0, Math.floor(revisionCount)) : 0,
    revision_limit: 3,
    revision_window_hours: 24,
    confirmed_at: confirmedAt,
    locked_at: lockedAt,
    lock_reason: lockReason,
    strong_reorder_bonus: strongReorderBonus,
  }
}

export function normalizeSavedConfigs(value: unknown): WorkspaceSavedConfig[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((raw) => {
    if (!isRecord(raw) || !isRecord(raw.config)) return []
    const id = typeof raw.id === 'string' ? raw.id : ''
    const name = typeof raw.name === 'string' ? raw.name : ''
    const createdAt = typeof raw.created_at === 'string' ? raw.created_at : ''
    const updatedAt = typeof raw.updated_at === 'string' ? raw.updated_at : createdAt
    if (!id || !name || !createdAt || !updatedAt) return []
    return [{
      id,
      name,
      config: raw.config as LicenseConfig,
      created_at: createdAt,
      updated_at: updatedAt,
      last_used_at: typeof raw.last_used_at === 'string' ? raw.last_used_at : null,
      read_only: raw.read_only === true,
    }]
  }).slice(0, WORKSPACE_SAVED_CONFIG_MAX_LIMIT)
}

export function normalizeResultHistory(value: unknown, maximum = WORKSPACE_RESULT_HISTORY_MAX_LIMIT): WorkspaceResultHistoryItem[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((raw) => {
    if (!isRecord(raw) || !isRecord(raw.result)) return []
    const id = typeof raw.id === 'string' ? raw.id : ''
    const name = typeof raw.name === 'string' ? raw.name : ''
    const createdAt = typeof raw.created_at === 'string' ? raw.created_at : ''
    if (!id || !name || !createdAt) return []
    const source: WorkspaceResultHistoryItem['source'] = raw.source === 'manual' || raw.source === 'applied_suggestions' || raw.source === 'legacy'
      ? raw.source
      : 'generated'
    return [{
      id,
      ...(typeof raw.job_id === 'string' && raw.job_id ? { job_id: raw.job_id } : {}),
      name,
      created_at: createdAt,
      config: isRecord(raw.config) ? raw.config as LicenseConfig : null,
      result: raw.result as unknown as OptimizeResult,
      operator_count: typeof raw.operator_count === 'number' && Number.isFinite(raw.operator_count) ? raw.operator_count : 0,
      source,
    }]
  }).slice(0, maximum)
}

function normalizeSklandCredentialInvalidReason(value: unknown): SklandCredentialInvalidReason | null {
  return value === 'expired_or_revoked' || value === 'credential_format_invalid' ? value : null
}

export function normalizeProfileKind(profile: Pick<UserGameAccountRecord, 'kind'>): UserGameAccountKind {
  if (profile.kind === 'free_preview' || profile.kind === 'depot_value'
    || profile.kind === 'metered_personal' || profile.kind === 'metered_commercial') return profile.kind
  return 'cdk'
}

export function isDepotValueProfile(profile: Pick<UserGameAccountRecord, 'kind'>): boolean {
  return normalizeProfileKind(profile) === 'depot_value'
}

export function isFreePreviewProfile(profile: Pick<UserGameAccountRecord, 'kind'>): boolean {
  return normalizeProfileKind(profile) === 'free_preview'
}

export function countOwnedOperators(operators: LicenseOperator[] | null | undefined): number {
  return operators?.filter((operator) => operator.own !== false).length ?? 0
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}
