import { createHash, randomUUID } from 'node:crypto'
import { canonicalJson } from '../../shared/crypto'
import { isDeepStrictEqual } from 'node:util'
import { isProfileExpired } from '../../src/lib/product-catalog'
import type { LicenseOperator, PermissionMode } from '../../src/lib/types'
import { WORKSPACE_RESULT_HISTORY_LIMIT, WORKSPACE_SAVED_CONFIG_LIMIT } from '../../shared/workspace-limits'
import {
  emptyWorkspace,
  getProfileForUser,
  isDepotValueProfile,
  updateProfileWorkspaceAtomically,
  updateProfileWorkspaceInTransaction,
  type UserWorkspaceRecord,
} from '../storage/user-store'
import {
  evaluateOperatorRisk,
  formatOperatorRiskBlockMessage,
  getRiskControlSettings,
  isProfileCdkRecord,
  recordOperatorFingerprint,
  recordSoftBlockedRiskEvent,
  resolveConfigForPermission,
  resolveFreePreviewConfig,
  validateConfig,
  validateOperators,
} from './license-utils'
import { buildAuthPayload, jsonResponse, requireUserSession } from './user-auth'
import { isFreePreviewTrialActive } from '../free-preview-trial'
import { resolveProfileAuthorization } from './profile-authorization'
import { requestSchemas } from '../security/request-policy'
import { getValidatedJson } from '../security/request-validation'
import { getProfileCapacityLimits } from '../storage/inventory-store'
import { hasDatabaseUrl, withTransaction } from '../storage/postgres'
import { recordAuthenticatedRequestBehaviorEvent, recordOperatorDataAnomalyBehaviorEvent } from '../behavior-risk/service'
import { recordOperatorFingerprintInTransaction } from '../storage/cdk-store'

export default async (req: Request): Promise<Response> => {

  try {
    const auth = await requireUserSession(req)
    if (!auth) return jsonResponse({ error: '请先登录。' }, 401)
    const url = new URL(req.url)

    if (req.method === 'GET') {
      const profileId = url.searchParams.get('profile_id')
      if (!profileId) return jsonResponse({ error: '请先选择游戏账号。', code: 'profile_id_invalid' }, 400)
      const profile = await getProfileForUser(auth.user.id, profileId)
      if (!profile) return jsonResponse({ error: '账号档案不存在。' }, 404)
      if (isDepotValueProfile(profile)) return jsonResponse({ error: '仓库分析档案没有排班工作区。' }, 403)
      const authorization = await resolveProfileAuthorization(profile)
      if (!authorization.ok) return jsonResponse({ error: authorization.message, code: authorization.code }, authorization.status)
      const payload = await buildAuthPayload(auth.user, profile.id, auth.profiles)
      // A preview may merge while building the payload. Never serve a fallback profile.
      if (payload.active_profile && payload.active_profile.id !== profile.id) {
        const merged = await getProfileForUser(auth.user.id, profile.id)
        if (merged?.id !== payload.active_profile.id) return jsonResponse({ error: '账号档案不存在。' }, 404)
        const access = await resolveProfileAuthorization(merged)
        if (!access.ok) return jsonResponse({ error: access.message, code: access.code }, access.status)
      }
      return jsonResponse(payload)
    }

    if (req.method !== 'PATCH' && req.method !== 'POST') {
      return jsonResponse({ error: '方法不允许。' }, 405)
    }

    const body = await getValidatedJson(req, requestSchemas.userWorkspace)
    if (typeof body.profile_id !== 'string' || !body.profile_id) {
      return jsonResponse({ error: '请先选择游戏账号。', code: 'profile_id_invalid' }, 400)
    }
    const profile = await getProfileForUser(auth.user.id, body.profile_id)
    if (!profile) return jsonResponse({ error: '账号档案不存在。' }, 404)
    if (isDepotValueProfile(profile)) return jsonResponse({ error: '仓库分析档案不能保存排班工作区。' }, 403)
    if (profile.archived_at) return jsonResponse({ error: '归档档案不能写入工作区。', code: 'profile_archived' }, 409)
    const authorization = await resolveProfileAuthorization(profile)
    if (!authorization.ok) return jsonResponse({ error: authorization.message, code: authorization.code }, authorization.status)

    const isPreviewProfile = authorization.subject.kind === 'free_preview'
    const isPreviewTrial = !isProfileExpired(authorization.subject) && isFreePreviewTrialActive(profile)
    const effectivePermission = authorization.permission
    const isRestrictedPreview = isPreviewProfile && !isPreviewTrial
    const capacityLimits = await getWorkspaceCapacityLimits(profile.id)
    if (isPreviewProfile && !profile.skland_binding) {
      return jsonResponse({ error: '免费个人排班档案必须先绑定森空岛后才能保存工作区数据。' }, 403)
    }

    let operatorsValue: UserWorkspaceRecord['operators'] | undefined

    if ('operators' in body) {
      if (isPreviewProfile) {
        return jsonResponse({ error: '免费个人排班档案的干员数据只能通过森空岛导入更新。' }, 403)
      }
      if (body.operators === null) {
        operatorsValue = null
      } else {
        const operatorsCheck = validateOperators(body.operators)
        if (!operatorsCheck.ok) return jsonResponse({ error: operatorsCheck.message }, 400)
        operatorsValue = operatorsCheck.operators
      }
    }

    const checkedConfig = (value: unknown) => {
      if (value === null) return null
      const checked = validateConfig(value)
      if (!checked.ok) throw new WorkspaceMutationError(checked.message, 400)
      const permitted = isRestrictedPreview
        ? resolveFreePreviewConfig(checked.config)
        : resolveConfigForPermission(effectivePermission, checked.config)
      if (!permitted.ok) throw new WorkspaceMutationError(permitted.message, 403)
      return permitted.config
    }
    const configValue = 'config' in body ? checkedConfig(body.config) : undefined

    let acceptedOperatorFingerprint: Parameters<typeof recordOperatorFingerprint> | null = null
    if (operatorsValue) {
      const cdkRecord = authorization.cdkRecord
      if (cdkRecord && isProfileCdkRecord(cdkRecord) && authorization.permission === 'advanced') {
        const riskSettings = await getRiskControlSettings()
        if (riskSettings.operator_data_risk_enabled) {
          const operatorRisk = evaluateOperatorRisk(cdkRecord, operatorsValue)
          if (!operatorRisk.ok) {
            const blocked = await recordSoftBlockedRiskEvent(
              cdkRecord,
              operatorRisk.event,
              formatOperatorRiskBlockMessage(operatorRisk.event.reason),
              operatorRisk.fingerprint,
            )
            await recordOperatorDataAnomalyBehaviorEvent({
              req,
              auth,
              profileId: profile.id,
              uid: profile.skland_binding?.uid ?? null,
              anomalyType: operatorRisk.event.type,
              fingerprintHash: operatorRisk.fingerprint.hash,
              ownedCount: operatorRisk.fingerprint.owned_count,
              occurredAt: new Date(operatorRisk.event.at),
            })
            return jsonResponse({ error: blocked.message }, blocked.frozen ? 403 : 409)
          }
          acceptedOperatorFingerprint = [cdkRecord, operatorRisk.fingerprint]
        }
      }
    }

    const mutateWorkspace = (currentWorkspace: UserWorkspaceRecord | null) => {
      const workspace: UserWorkspaceRecord = { ...(currentWorkspace ?? emptyWorkspace(profile.id)) }
      if ('operators' in body) {
        if (body.expected_operator_digest) {
          const digest = createHash('sha256').update(canonicalJson([workspace.operators, workspace.elite_overrides])).digest('hex')
          if (digest !== body.expected_operator_digest) throw new OperatorConflict(digest, workspace.updated_at)
        }
        workspace.operators = operatorsValue ?? null
      }
      if (configValue !== undefined) {
        const current = workspace.config
        const base = body.expected_config ?? null
        if (isDeepStrictEqual(current, base) || isDeepStrictEqual(current, configValue)) {
          workspace.config = configValue
        } else {
          if (!current || !base || !configValue) throw new ConfigConflict()
          // Merge only independent top-level edits. Arrays and nested settings stay atomic.
          const merged = { ...current }
          for (const key of new Set([...Object.keys(base), ...Object.keys(configValue)])) {
            const field = key as keyof typeof configValue
            if (isDeepStrictEqual(base[field], configValue[field])) continue
            if (!isDeepStrictEqual(current[field], base[field]) && !isDeepStrictEqual(current[field], configValue[field])) throw new ConfigConflict()
            if (Object.hasOwn(configValue, field)) Object.assign(merged, { [field]: configValue[field] })
            else delete merged[field]
          }
          workspace.config = checkedConfig(merged)
        }
      }
      if ('elite_overrides' in body && body.elite_overrides) {
        const operators = 'operators' in body ? operatorsValue ?? null : workspace.operators
        workspace.elite_overrides = validateEliteOverridesForOperators(body.elite_overrides, operators)
      }
      if ('saved_config_action' in body) {
        const savedConfigResult = applySavedConfigAction(workspace, body.saved_config_action, effectivePermission, isRestrictedPreview, capacityLimits.plan)
        if (!savedConfigResult.ok) throw new WorkspaceMutationError(savedConfigResult.message, savedConfigResult.status ?? 400)
      }
      workspace.updated_at = new Date().toISOString()
      return workspace
    }
    if (acceptedOperatorFingerprint && hasDatabaseUrl()) {
      await withTransaction(async (client) => {
        await updateProfileWorkspaceInTransaction(client, profile.id, mutateWorkspace)
        await recordOperatorFingerprintInTransaction(client, ...acceptedOperatorFingerprint!)
      })
    } else {
      await updateProfileWorkspaceAtomically(profile.id, mutateWorkspace)
      if (acceptedOperatorFingerprint) await recordOperatorFingerprint(...acceptedOperatorFingerprint)
    }
    await recordAuthenticatedRequestBehaviorEvent({ req, auth, eventType: 'workspace_save', profileId: profile.id })
    return jsonResponse(await buildAuthPayload(auth.user, profile.id))
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'profile_merged') {
      return jsonResponse({ error: error.message, code: error.code }, 409)
    }
    if (error instanceof OperatorConflict) return jsonResponse({ code: 'operator_conflict', error: '干员或精英化设置已在别处更新，本次未导入。',
      current_digest: error.digest, updated_at: error.updatedAt }, 409)
    if (error instanceof ConfigConflict) return jsonResponse({ code: 'config_conflict', error: '配置已在别处修改，请核对后再保存。' }, 409)
    if (error instanceof WorkspaceMutationError) {
      return jsonResponse({ error: error.message }, error.status)
    }
    console.error('user workspace error:', error)
    return jsonResponse({ error: 'Internal server error' }, 500)
  }
}

function getWorkspaceCapacityLimits(profileId: string): Promise<{ plan: number; history: number; archive: number }> {
  if (hasDatabaseUrl()) return getProfileCapacityLimits(profileId)
  return Promise.resolve({ plan: WORKSPACE_SAVED_CONFIG_LIMIT, history: WORKSPACE_RESULT_HISTORY_LIMIT, archive: 0 })
}

class OperatorConflict extends Error {
  constructor(readonly digest: string, readonly updatedAt: string) { super('operator_conflict') }
}

class ConfigConflict extends Error {}

class WorkspaceMutationError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
    this.name = 'WorkspaceMutationError'
  }
}

function validateEliteOverridesForOperators(
  value: Record<string, number>,
  operators: LicenseOperator[] | null,
): Record<string, number> {
  const operatorIds = new Set((operators ?? []).map((operator) => operator.id))
  for (const operatorId of Object.keys(value)) {
    if (!operatorIds.has(operatorId)) {
      throw new WorkspaceMutationError(`精英覆盖中的干员 ${operatorId} 不属于当前工作区。`, 400)
    }
  }
  return { ...value }
}

type SavedConfigActionResult =
  | { ok: true }
  | { ok: false; message: string; status?: number }

function applySavedConfigAction(
  workspace: UserWorkspaceRecord,
  rawAction: unknown,
  permission: PermissionMode,
  isRestrictedPreview = false,
  savedConfigLimit = 3,
): SavedConfigActionResult {
  if (!isRecord(rawAction) || typeof rawAction.type !== 'string') {
    return { ok: false, message: '保存方案操作不正确。' }
  }

  const actionId = typeof rawAction.id === 'string' ? rawAction.id : null
  const readOnlyTarget = actionId ? workspace.saved_configs.find((item) => item.id === actionId) : null
  if (readOnlyTarget?.read_only && rawAction.type !== 'delete') {
    return { ok: false, message: '体验期保存的高级配置已只读，不能修改或再次套用。', status: 403 }
  }

  if (rawAction.type === 'save') {
    const nameResult = normalizeSavedConfigName(rawAction.name)
    if (!nameResult.ok) return nameResult

    const configCheck = validateConfig(rawAction.config)
    if (!configCheck.ok) return { ok: false, message: configCheck.message }
    const permissionCheck = isRestrictedPreview
      ? resolveFreePreviewConfig(configCheck.config)
      : resolveConfigForPermission(permission, configCheck.config)
    if (!permissionCheck.ok) return { ok: false, message: permissionCheck.message, status: 403 }

    const now = new Date().toISOString()
    const id = typeof rawAction.id === 'string' && rawAction.id ? rawAction.id : randomUUID()
    const existing = workspace.saved_configs.find((item) => item.id === id)
    if (existing?.read_only) return { ok: false, message: '体验期保存的高级配置已只读，不能覆盖。', status: 403 }
    const duplicate = workspace.saved_configs.find((item) => item.id !== id && item.name === nameResult.name)
    if (duplicate) return { ok: false, message: '已存在同名方案。' }
    if (!existing && workspace.saved_configs.length >= savedConfigLimit) {
      return { ok: false, message: `最多保存 ${savedConfigLimit} 套配置，请先删除不再需要的方案。` }
    }

    const saved = {
      id,
      name: nameResult.name,
      config: permissionCheck.config,
      created_at: existing?.created_at ?? now,
      updated_at: now,
      last_used_at: existing?.last_used_at ?? null,
    }
    workspace.saved_configs = existing
      ? workspace.saved_configs.map((item) => item.id === id ? saved : item)
      : [saved, ...workspace.saved_configs]
    return { ok: true }
  }

  if (rawAction.type === 'rename') {
    const idResult = normalizeActionId(rawAction.id)
    if (!idResult.ok) return idResult
    const nameResult = normalizeSavedConfigName(rawAction.name)
    if (!nameResult.ok) return nameResult
    const target = workspace.saved_configs.find((item) => item.id === idResult.id)
    if (!target) return { ok: false, message: '方案不存在。', status: 404 }
    const duplicate = workspace.saved_configs.find((item) => item.id !== idResult.id && item.name === nameResult.name)
    if (duplicate) return { ok: false, message: '已存在同名方案。' }
    const now = new Date().toISOString()
    workspace.saved_configs = workspace.saved_configs.map((item) => item.id === idResult.id
      ? { ...item, name: nameResult.name, updated_at: now }
      : item)
    return { ok: true }
  }

  if (rawAction.type === 'delete') {
    const idResult = normalizeActionId(rawAction.id)
    if (!idResult.ok) return idResult
    if (!workspace.saved_configs.some((item) => item.id === idResult.id)) {
      return { ok: false, message: '方案不存在。', status: 404 }
    }
    workspace.saved_configs = workspace.saved_configs.filter((item) => item.id !== idResult.id)
    return { ok: true }
  }

  if (rawAction.type === 'touch') {
    const idResult = normalizeActionId(rawAction.id)
    if (!idResult.ok) return idResult
    if (!workspace.saved_configs.some((item) => item.id === idResult.id)) {
      return { ok: false, message: '方案不存在。', status: 404 }
    }
    const now = new Date().toISOString()
    workspace.saved_configs = workspace.saved_configs.map((item) => item.id === idResult.id
      ? { ...item, last_used_at: now }
      : item)
    return { ok: true }
  }

  return { ok: false, message: '未知的保存方案操作。' }
}

function normalizeSavedConfigName(value: unknown): { ok: true; name: string } | { ok: false; message: string } {
  if (typeof value !== 'string') return { ok: false, message: '方案名称不正确。' }
  const name = value.trim()
  if (name.length < 1 || name.length > 40) return { ok: false, message: '方案名称需为 1-40 个字符。' }
  return { ok: true, name }
}

function normalizeActionId(value: unknown): { ok: true; id: string } | { ok: false; message: string } {
  if (typeof value !== 'string' || !value) return { ok: false, message: '方案不存在。' }
  return { ok: true, id: value }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}
