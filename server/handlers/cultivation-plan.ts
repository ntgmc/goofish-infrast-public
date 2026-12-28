import type { OperationsTool } from '../../src/lib/operations-tools'
import { recordToolRun } from '../storage/tool-usage-store'
import { defaultCultivationQuery } from '../../src/lib/cultivation-contract'
import { computeEffectiveSiteFeatures, computeVisiblePauseNotices } from '../../shared/site-features'
import { getSiteFeatureSettings } from '../storage/feature-settings-store'
import { CultivationReadError, readCultivationPlan } from '../cultivation/worker-client'
import { featureDisabledResponse } from '../feature-gate'
import { requestSchemas } from '../security/request-policy'
import { getValidatedJson, RequestInputError } from '../security/request-validation'
import { getSklandSnapshot, SklandSnapshotError } from '../skland-snapshot'
import { requireUserSession, jsonResponse } from './user-auth'

export default async function cultivationPlanHandler(req: Request): Promise<Response> {
  if (req.method !== 'POST') return jsonResponse({ error: '方法不允许。' }, 405)
  const deadline = new AbortController()
  const signal = AbortSignal.any([req.signal, deadline.signal])
  let timer: ReturnType<typeof setTimeout>
  const timeout = new Promise<Response>(resolve => {
    timer = setTimeout(() => {
      deadline.abort()
      resolve(jsonResponse({ error: '养成数据读取超时，请稍后重试。', code: 'cultivation_timeout' }, 504))
    }, 80_000)
  })
  try { return await Promise.race([runPlan(req, signal), timeout]) }
  finally { clearTimeout(timer!) }
}

async function runPlan(req: Request, signal: AbortSignal): Promise<Response> {
  const startedAt = Date.now()
  let tool: OperationsTool = 'cultivation'
  let userId: string | undefined
  let outcome: 'success' | 'failure' | 'cancelled' = 'failure'
  try {
    const auth = await requireUserSession(req)
    signal.throwIfAborted()
    if (!auth) return jsonResponse({ error: '请先登录。' }, 401)
    userId = auth.user.id
    const body = await getValidatedJson(req, requestSchemas.cultivationPlan, true)
    tool = body.projects !== undefined ? 'cultivation_projects' : body.training ? 'training_ratio' : 'cultivation'
    const profile = auth.profiles.find((row) => row.id === body.profile_id)
    if (!profile) return jsonResponse({ error: '账号档案不存在。' }, 404)
    if (profile.status !== 'active' || profile.archived_at) return jsonResponse({ error: '当前档案不可用。' }, 403)
    const binding = profile.skland_binding
    if (!binding?.encrypted_cred) return jsonResponse({ error: '请先在档案中绑定森空岛，再导入练度和材料。' }, 400)
    const featureSettings = await getSiteFeatureSettings()
    const effectiveFeatures = computeEffectiveSiteFeatures(featureSettings, userId)
    if (!effectiveFeatures.skland) return featureDisabledResponse('skland')
    const feature = tool === 'cultivation' ? 'cultivation_plan' : tool
    if (!effectiveFeatures[feature]) return featureDisabledResponse(feature, computeVisiblePauseNotices(featureSettings, userId)[feature])
    signal.throwIfAborted()
    const snapshot = await getSklandSnapshot(profile)
    signal.throwIfAborted()
    const data = await readCultivationPlan({ game: snapshot.game!.data, inventory: snapshot.inventory!.data,
      importedAt: snapshot.inventory!.fetchedAt, snapshotVersion: snapshot.version, warnings: Object.values(snapshot.errors),
      query: { ...defaultCultivationQuery, ...body.recommendation }, thanksRecruitmentEnabled: effectiveFeatures.thanks_recruitment, ...(body.training ? { training: true } : {}), ...(body.projects !== undefined ? { projects: body.projects } : {}) }, signal)
    signal.throwIfAborted()
    outcome = 'success'
    return new Response(data, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })
  } catch (error) {
    if (signal.aborted) {
      if (req.signal.aborted) outcome = 'cancelled'
      return jsonResponse({ error: '养成数据读取已取消。', code: 'request_aborted' }, 499)
    }
    if (error instanceof RequestInputError) return jsonResponse({ error: error.message, code: error.code }, error.status)
    if (error instanceof SklandSnapshotError) return jsonResponse({ error: error.message, code: error.code }, error.status)
    if (error instanceof CultivationReadError) return jsonResponse({ error: error.message, code: error.code }, error.status)
    console.error('cultivation planning data failed:', error instanceof Error ? error.name : 'unknown')
    return jsonResponse({ error: '读取养成数据失败，请稍后重试。' }, 502)
  } finally {
    if (userId) await recordToolRun({ tool, userId, startedAt, outcome })
  }
}
