import { createHash, randomUUID } from 'node:crypto'
import { ZodError } from 'zod'
import { hasCapability, isProfileExpired } from '../../src/lib/product-catalog'
import { isFreePreviewTrialActive } from '../free-preview-trial'
import { APP_BUILD_META } from '../../src/lib/build-meta'
import { projectOptimizeResultForCapabilities } from '../../src/lib/optimize-result-projection'
import { getUpgradePaybackDays } from '../../src/lib/upgrade-suggestion-roi'
import { attachTrainingCostsToUpgradeSuggestions } from './training-cost'
import { requestSchemas } from '../security/request-policy'
import { getValidatedJson, stableJsonStringify } from '../security/request-validation'
import {
  consumeInventoryItemImmediately,
  getProfileCapacityLimitsInTransaction,
  InventoryError,
} from '../storage/inventory-store'
import {
  getProfileForUser,
  getProfileWorkspace,
  isDepotValueProfile,
  isFreePreviewProfile,
  toPublicWorkspace,
  updateProfileWorkspaceInTransaction,
} from '../storage/user-store'
import {
  getProfileOptimizationResult,
  getWorkspaceOptimizationResultOverviewWithClient,
  listProfileOptimizationResults,
  mutateProfileOptimizationResultInTransaction,
  OPTIMIZATION_RESULT_PAGE_MAX_SIZE,
  OptimizationResultCursorError,
  OptimizationResultMutationError,
} from '../storage/optimization-result-store'
import { withTransaction } from '../storage/postgres'
import { jsonResponse, requireUserSession, type AuthContext } from './user-auth'
import { recordTrackedExportBehaviorEvent } from '../behavior-risk/service'
import {
  PersonalUseDeclarationRequiredError,
  recordPersonalUseDeclarationUsage,
} from '../storage/personal-use-declaration-store'
import { buildMaaExportPayload, MaaExportValidationError } from '../optimization/jobs/maa-export'
import { parseOptimizeResult } from '../optimization/jobs/runtime-contracts'
import { resolveProfileAuthorization } from './profile-authorization'
import { getRequestClientIp } from '../security/client-ip'
import { hasTrainingDiagnosisEntitlement } from '../optimization/jobs/entitlements'
import { recordMaaExport } from './usage-stats'
import { currentFeatureAccess } from '../feature-access'
import { featureAccessDeniedResponse } from '../feature-gate'
import { projectFeatureWorkspace } from '../../src/lib/feature-data-projection'
import type { UserWorkspace } from '../../src/lib/types'

export default async function userResultsHandler(req: Request): Promise<Response> {
  return handleUserResultsRequest(req, () => requireUserSession(req))
}

export async function handleUserResultsRequest(
  req: Request,
  authenticate: () => Promise<(Pick<AuthContext, 'user'> & { tokenHash: string | null }) | null>,
): Promise<Response> {
  const url = new URL(req.url)
  const pathname = url.pathname
  const detailResultId = matchResultDetailId(pathname)
  const isResultListRequest = pathname === '/api/user/results'
  const isResultDetailRequest = detailResultId !== null
  const isMaaExportRequest = pathname.endsWith('/maa-export')
  const isFullResultExportRequest = pathname.endsWith('/full-result-export')

  try {
    const auth = await authenticate()
    if (!auth) return jsonResponse({ error: '请先登录。' }, 401)
    const resultAccess = await currentFeatureAccess(auth.user.id)
    if (resultAccess?.schedule_generation === false) return featureAccessDeniedResponse('schedule_generation')

    if (req.method === 'GET' && (isResultListRequest || isResultDetailRequest)) {
      const profileId = readRequiredQueryParameter(url, 'profile_id')
      if (!profileId) return jsonResponse({ error: '账号档案参数无效。', code: 'profile_id_invalid' }, 400)
      const access = await resolveResultProfileAccess(auth.user.id, profileId)
      if (access.response) return access.response
      const profile = access.profile!
      const authorization = access.authorization!

      if (isResultListRequest) {
        const scope = url.searchParams.get('scope')
        if (scope !== 'active' && scope !== 'archived') {
          return jsonResponse({ error: '结果列表范围无效。', code: 'result_scope_invalid' }, 400)
        }
        const limit = readPageLimit(url)
        if (limit === false) return jsonResponse({ error: '结果列表数量无效。', code: 'result_limit_invalid' }, 400)
        const cursor = url.searchParams.get('cursor')
        if (cursor && cursor.length > 512) {
          return jsonResponse({ error: '结果列表加载位置已失效，请重新打开列表。', code: 'result_cursor_invalid' }, 400)
        }
        const page = await listProfileOptimizationResults(profile.id, scope, { cursor, limit })
        return jsonResponse(resultAccess && !resultAccess.manual_schedule ? { ...page, items: page.items.filter((item) => item.source !== 'manual') } : page)
      }

      const restricted = authorization.subject.kind === 'free_preview'
        && (isProfileExpired(authorization.subject) || !isFreePreviewTrialActive(profile))
      const stored = await getProfileOptimizationResult(profile.id, detailResultId!, {
        permission: restricted ? 'free_preview' : authorization.permission,
        includeSuggestions: !restricted && hasCapability({ permission: authorization.permission }, 'view_upgrade_suggestions'),
      })
      if (!stored) return jsonResponse({ error: '排班结果不存在。', code: 'result_not_found' }, 404)
      if (stored.source === 'manual' && resultAccess?.manual_schedule === false) return featureAccessDeniedResponse('manual_schedule')
      const parsed = parseOptimizeResult(JSON.parse(JSON.stringify(stored.result)))
      const result = projectOptimizeResultForCapabilities(parsed, authorization.subject, Boolean(stored.job_id) && await hasTrainingDiagnosisEntitlement(stored.job_id!))
      if (url.searchParams.get('training_costs') === 'latest' && result.upgrade_suggestions?.length) {
        const workspace = await getProfileWorkspace(profile.id)
        const suggestions = await attachTrainingCostsToUpgradeSuggestions({
          suggestions: result.upgrade_suggestions,
          operators: workspace?.operators ?? [],
          profile,
        })
        result.upgrade_suggestions = suggestions.map((suggestion) => suggestion.roi ? {
          ...suggestion,
          roi: { ...suggestion.roi, payback_days: getUpgradePaybackDays(suggestion) },
        } : suggestion)
      }
      // Check before projection strips build metadata for restricted results.
      const matchable = stored.source === 'generated' && stored.operator_digest
        && (parsed.calculation_mode ?? 'standard') === (stored.config?.calculation_mode ?? 'standard')
        && parsed.build_meta?.data_version === APP_BUILD_META.data_version
        && parsed.build_meta.backend_version === APP_BUILD_META.backend_version
        && parsed.build_meta.git_sha === APP_BUILD_META.git_sha
      return jsonResponse({ item: { ...stored, result, operator_digest: matchable ? stored.operator_digest : undefined,
        match_data_version: matchable ? APP_BUILD_META.data_version : undefined } })
    }

    if (req.method !== 'POST') return jsonResponse({ error: '方法不允许。' }, 405)

    if (isFullResultExportRequest) {
      const body = await getValidatedJson(req, requestSchemas.fullResultExport)
      const access = await resolveResultProfileAccess(auth.user.id, body.profile_id)
      if (access.response) return access.response
      const profile = access.profile!
      const authorization = access.authorization!
      if (!hasCapability(authorization.subject, 'export_full_result_json')) {
        return jsonResponse({
          error: '当前档案不支持下载完整计算数据。',
          code: 'full_result_export_forbidden',
        }, 403)
      }
      const historyItem = await getProfileOptimizationResult(profile.id, body.result_id)
      if (!historyItem) return jsonResponse({ error: '排班结果不存在。' }, 404)
      const featureAccess = await currentFeatureAccess(auth.user.id)
      if (historyItem.source === 'manual' && featureAccess?.manual_schedule === false) return featureAccessDeniedResponse('manual_schedule')
      const result = parseOptimizeResult(JSON.parse(JSON.stringify(historyItem.result)))
      const behaviorDeclaration = isFreePreviewProfile(profile) || profile.kind === 'metered_personal'
        ? await recordPersonalUseDeclarationUsage({
            userId: auth.user.id,
            profileId: profile.id,
            action: 'generated_result_export',
            clientIp: getRequestClientIp(req),
          })
        : null
      await recordTrackedExportBehaviorEvent({
        req,
        auth,
        profileId: profile.id,
        jobId: historyItem.job_id ?? historyItem.id,
        uid: profile.skland_binding?.uid,
        result,
        eventKey: `full-result-export:${auth.user.id}:${body.idempotency_key}`,
        activityClaimedAt: isFreePreviewProfile(profile) ? profile.created_at : null,
        declarationVersion: behaviorDeclaration?.declaration_version,
        declarationAcceptedAt: behaviorDeclaration?.acceptance_accepted_at,
      }).catch((error) => {
        console.warn('Full result export behavior event skipped:', error instanceof Error ? error.message : 'unknown error')
        return false
      })
      return jsonResponse({
        result,
        result_id: historyItem.id,
        filename: `maatool_full_result_${historyItem.id}.json`,
      })
    }

    if (isMaaExportRequest) {
      const { recover_only, ...body } = await getValidatedJson(req, requestSchemas.maaExport)
      const access = await resolveResultProfileAccess(auth.user.id, body.profile_id)
      if (access.response) return access.response
      const profile = access.profile!
      const authorization = access.authorization!
      const historyItem = await getProfileOptimizationResult(profile.id, body.result_id)
      if (!historyItem) return jsonResponse({ error: recover_only ? '排班结果已不可用，无法恢复下载。请联系支持核对上次扣券记录。' : '排班结果不存在。' }, 404)
      const featureAccess = await currentFeatureAccess(auth.user.id)
      if (historyItem.source === 'manual' && featureAccess?.manual_schedule === false) return featureAccessDeniedResponse('manual_schedule')
      if (historyItem.result.schedule_mode === 'rotation') {
        return jsonResponse({ error: '轮班制结果不能导出为 MAA JSON。' }, 409)
      }
      const canExportWithoutCoupon = hasCapability(authorization.subject, 'export_maa_json')
      if (!canExportWithoutCoupon && body.use_coupon !== true) {
        return jsonResponse({
          error: '当前档案需要使用 1 张 MAA 导出体验券，请确认后重试。',
          code: 'maa_export_coupon_required',
        }, 403)
      }
      const result = buildMaaExportPayload(historyItem.result)
      const behaviorDeclaration = authorization.subject.kind === 'free_preview' || profile.kind === 'metered_personal'
        ? await recordPersonalUseDeclarationUsage({
            userId: auth.user.id,
            profileId: profile.id,
            action: 'generated_result_export',
            clientIp: getRequestClientIp(req),
          })
        : null
      const recordExportBehavior = () => recordTrackedExportBehaviorEvent({
        req,
        auth,
        profileId: profile.id,
        jobId: historyItem.job_id ?? historyItem.id,
        uid: profile.skland_binding?.uid,
        result,
        eventKey: `maa-export:${auth.user.id}:${body.idempotency_key}`,
        activityClaimedAt: isFreePreviewProfile(profile) ? profile.created_at : null,
        declarationVersion: behaviorDeclaration?.declaration_version,
        declarationAcceptedAt: behaviorDeclaration?.acceptance_accepted_at,
      }).catch((error) => {
        console.warn('MAA export behavior event skipped:', error instanceof Error ? error.message : 'unknown error')
        return false
      })
      const recordExportUsage = () => recordMaaExport({
        userId: auth.user.id, profileId: profile.id, jobId: historyItem.job_id ?? null, idempotencyKey: body.idempotency_key,
      })
      if (canExportWithoutCoupon && !recover_only) {
        await recordExportBehavior()
        await recordExportUsage()
        return jsonResponse({ result, result_id: historyItem.id, filename: `maa_schedule_${historyItem.id}.json`, consumed_coupon: false })
      }
      const requestHash = createHash('sha256').update(stableJsonStringify(body)).digest('hex')
      const response = await consumeInventoryItemImmediately({
        userId: auth.user.id,
        itemCode: 'maa_export_trial_coupon',
        profileId: profile.id,
        idempotencyKey: body.idempotency_key,
        requestHash,
        operationType: 'maa_export',
        recoverOnly: recover_only,
        response: { result, result_id: historyItem.id, filename: `maa_schedule_${historyItem.id}.json`, consumed_coupon: true },
      })
      await recordExportBehavior()
      await recordExportUsage()
      return jsonResponse(response)
    }

    const body = await getValidatedJson(req, requestSchemas.resultArchive)
    const access = await resolveResultProfileAccess(auth.user.id, body.profile_id)
    if (access.response) return access.response
    const profile = access.profile!
    if (resultAccess?.manual_schedule === false) {
      const stored = await getProfileOptimizationResult(profile.id, body.result_id)
      if (stored?.source === 'manual') return featureAccessDeniedResponse('manual_schedule')
    }
    const requestHash = createHash('sha256').update(stableJsonStringify({
      profile_id: body.profile_id,
      result_id: body.result_id,
      action: body.action,
      ...(body.action === 'rename' ? { name: body.name } : {}),
    })).digest('hex')
    const response = await withTransaction(async (client) => {
      const existing = await client.query<{ request_hash: string; response_json: Record<string, unknown> | null }>(
        'select request_hash, response_json from inventory_operations where user_id = $1 and idempotency_key = $2 for update',
        [auth.user.id, body.idempotency_key],
      )
      if (existing.rows[0]) {
        if (existing.rows[0].request_hash !== requestHash) {
          throw new InventoryError('idempotency_conflict', '提交内容已发生变化，请刷新页面后重新操作。', 409)
        }
        if (!existing.rows[0].response_json) {
          throw new InventoryError('operation_in_progress', '结果操作正在处理中。', 409)
        }
        return existing.rows[0].response_json
      }
      const operationId = randomUUID()
      const now = new Date().toISOString()
      await client.query(
        `insert into inventory_operations (id, user_id, idempotency_key, operation_type, request_hash, created_at)
         values ($1, $2, $3, 'result_history_mutation', $4, $5)`,
        [operationId, auth.user.id, body.idempotency_key, requestHash, now],
      )
      const limits = await getProfileCapacityLimitsInTransaction(client, profile.id)
      await mutateProfileOptimizationResultInTransaction(client, {
        profileId: profile.id,
        resultId: body.result_id,
        ...(body.action === 'rename' ? { action: body.action, name: body.name } : { action: body.action }),
        historyLimit: limits.history,
        archiveLimit: limits.archive,
        now,
      })
      const workspace = await updateProfileWorkspaceInTransaction(client, profile.id, (current) => ({
        ...(current ?? {
          version: 1 as const,
          profile_id: profile.id,
          operators: null,
          config: null,
          elite_overrides: {},
          saved_configs: [],
          free_schedule_entitlement: null,
          free_preview_normalized_activity_id: null,
          updated_at: now,
        }),
        updated_at: now,
      }))
      const overview = await getWorkspaceOptimizationResultOverviewWithClient(client, profile.id)
      const result = {
        workspace: toPublicWorkspace(workspace, limits, overview),
        action: body.action,
        result_id: body.result_id,
        operation_id: operationId,
      }
      await client.query(
        'update inventory_operations set response_json = $3::jsonb, completed_at = $4 where id = $1 and user_id = $2',
        [operationId, auth.user.id, JSON.stringify(result), now],
      )
      return result
    })
    return jsonResponse(resultAccess && response.workspace ? { ...response,
      workspace: projectFeatureWorkspace(response.workspace as UserWorkspace, resultAccess) } : response)
  } catch (error) {
    if (error instanceof PersonalUseDeclarationRequiredError) {
      return jsonResponse({ error: error.message, code: error.code }, error.status)
    }
    if (error instanceof OptimizationResultCursorError || error instanceof OptimizationResultMutationError) {
      return jsonResponse({ error: error.message, code: error.code }, error.status)
    }
    if (error instanceof MaaExportValidationError) {
      return jsonResponse({ error: error.message, code: error.code }, 422)
    }
    if (error instanceof ZodError) {
      return jsonResponse({
        error: '排班结果数据版本不兼容或已损坏，无法读取。',
        code: 'result_data_invalid',
      }, 422)
    }
    if (error instanceof InventoryError) {
      return jsonResponse({ error: error.message, code: error.code }, error.status)
    }
    console.error('user result operation error:', error)
    if (isResultListRequest || isResultDetailRequest) {
      return jsonResponse({ error: '读取排班结果失败，请稍后重试。', code: 'result_read_failed' }, 500)
    }
    if (isFullResultExportRequest) {
      return jsonResponse({ error: '下载完整计算数据失败，请稍后重试。', code: 'full_result_export_failed' }, 500)
    }
    if (isMaaExportRequest) {
      return jsonResponse({ error: '导出 MAA JSON 失败，请稍后重试。', code: 'maa_export_failed' }, 500)
    }
    return jsonResponse({ error: '结果操作失败，请稍后重试。', code: 'result_operation_failed' }, 500)
  }
}

async function resolveResultProfileAccess(userId: string, profileId: string) {
  const profile = await getProfileForUser(userId, profileId)
  if (!profile) return { response: jsonResponse({ error: '账号档案不存在。' }, 404) }
  if (isDepotValueProfile(profile)) {
    return { response: jsonResponse({ error: '仓库分析档案没有排班结果。' }, 403) }
  }
  const authorization = await resolveProfileAuthorization(profile)
  if (!authorization.ok) {
    return {
      response: jsonResponse({ error: authorization.message, code: authorization.code }, authorization.status),
    }
  }
  return { profile, authorization, response: null }
}

function matchResultDetailId(pathname: string): string | null {
  if (!pathname.startsWith('/api/user/results/')) return null
  const encoded = pathname.slice('/api/user/results/'.length)
  if (!encoded || encoded.includes('/')) return null
  try {
    const resultId = decodeURIComponent(encoded)
    return /^[A-Za-z0-9_-]{1,128}$/.test(resultId) ? resultId : null
  } catch {
    return null
  }
}

function readRequiredQueryParameter(url: URL, name: string): string | null {
  const value = url.searchParams.get(name)?.trim() ?? ''
  return value && value.length <= 128 ? value : null
}

function readPageLimit(url: URL): number | undefined | false {
  const raw = url.searchParams.get('limit')
  if (raw === null) return undefined
  if (!/^[1-9][0-9]*$/.test(raw)) return false
  const value = Number(raw)
  return Number.isSafeInteger(value) && value <= OPTIMIZATION_RESULT_PAGE_MAX_SIZE ? value : false
}
