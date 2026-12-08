import { z } from 'zod'
import type { AiGenerationResult } from '../../src/lib/ai-usage'
import { aiPromptTrialRequestSchema, type AiPromptSample } from '../../src/lib/ai-prompts'
import { hasWorkspaceAssistantDelivery, parseWorkspaceAssistantReply } from '../../src/lib/workspace-assistant'
import { projectOptimizeResultForCapabilities } from '../../src/lib/optimize-result-projection'
import { WORKSPACE_ASSISTANT_FEATURES, type ModelFeature } from '../../src/lib/site-features'
import { aiGenerationContext, hashAiInput } from '../ai-prompts'
import { requireFeatureAccess, requireSiteFeatures } from '../feature-gate'
import { buildScheduleExplanationSummary, generateAiText } from '../schedule-explanation'
import { getScheduleExplanationConfig } from '../storage/ai-settings-store'
import { readScheduleExplanation, reserveScheduleExplanation, settleScheduleExplanation, AiPromptTrialConflictError } from '../storage/schedule-explanation-store'
import { findAiPromptTrial, readAiPromptTrial } from '../storage/ai-prompt-trial-store'
import { getProfileForUser, listProfilesForUser } from '../storage/user-store'
import { getProfileOptimizationResult, listProfileOptimizationResults } from '../storage/optimization-result-store'
import { hasTrainingDiagnosisEntitlement } from '../optimization/jobs/entitlements'
import { parseOptimizeResult } from '../optimization/jobs/runtime-contracts'
import { getValidatedJson, RequestInputError } from '../security/request-validation'
import { BalanceError } from '../storage/balance-store'
import { authenticateAdminRequest } from './admin-auth'
import { resolveProfileAuthorization } from './profile-authorization'
import { jsonResponse as userJsonResponse, requireUserSession } from './user-auth'

const jsonResponse = (body: unknown, status = 200) => userJsonResponse(body, status, { 'Cache-Control': 'private, no-store', Vary: 'Cookie' })

export default async function adminAiPromptTrialHandler(req: Request): Promise<Response> {
  const admin = await authenticateAdminRequest(req, 'admin_manage')
  if (!admin.ok) return admin.response
  try {
    const auth = await requireUserSession(req)
    if (!auth) return jsonResponse({ error: '请先在同一浏览器登录网站测试账号。', code: 'user_session_required' }, 403)
    const baseGate = await requireSiteFeatures(['login', 'v2', 'profiles'], auth.user.id)
    if (baseGate) return baseGate
    const params = new URL(req.url).searchParams
    if (req.method === 'GET') {
      if (params.has('id')) return readTrial(auth.user.id, z.uuid().parse(params.get('id')))
      const profiles = await listProfilesForUser(auth.user.id)
      const profileId = params.get('profile_id')
      const profile = profileId ? await getProfileForUser(auth.user.id, z.string().min(1).max(128).parse(profileId)) : null
      if (profileId && !profile) return jsonResponse({ error: '账号档案不存在。' }, 404)
      let results: Array<{ id: string; name: string; source: string }> = []
      if (profile) {
        const authorization = await resolveProfileAuthorization(profile)
        if (!authorization.ok) return jsonResponse({ error: authorization.message, code: authorization.code }, authorization.status)
        if (!await requireFeatureAccess(['schedule_generation'], auth.user.id)) {
          const [active, archived, manualGate] = await Promise.all([listProfileOptimizationResults(profile.id, 'active', { limit: 50 }),
            listProfileOptimizationResults(profile.id, 'archived', { limit: 50 }), requireFeatureAccess(['manual_schedule'], auth.user.id)])
          results = [...active.items, ...archived.items].filter((item) => item.source !== 'manual' || !manualGate)
            .map(({ id, name, source }) => ({ id, name, source }))
        }
      }
      return jsonResponse({ user: { id: auth.user.id, email: auth.user.email }, profiles: profiles.map(({ id, display_name }) => ({ id, name: display_name })), results })
    }
    if (req.method !== 'POST') return jsonResponse({ error: '方法不允许。' }, 405)
    const body = await getValidatedJson(req, aiPromptTrialRequestSchema, true)
    const prepared = await prepareSample(auth.user.id, body.sample)
    if (prepared instanceof Response) return prepared
    const { content, config, resultId } = prepared
    const inputHash = hashAiInput(content)
    const input = { userId: auth.user.id, profileId: body.sample.profile_id, resultId, config, service: body.sample.task,
      cacheKey: hashAiInput(`ai-prompt-trial:${auth.user.id}:${body.action === 'run' ? body.request_id : 'prepare'}`),
      ...(body.action === 'run' ? { acceptedPoints: body.accepted_points, trial: { requestId: body.request_id,
        requestHash: hashAiInput(JSON.stringify([body.sample, body.prompt, body.input_hash])) },
      generationContext: aiGenerationContext(body.sample.task, content, body.prompt, config, true),
      diagnostics: { system: body.prompt, input: content } } : {}) }
    if (body.action === 'prepare') return jsonResponse({ user_id: auth.user.id, sample: body.sample, content, input_hash: inputHash,
      state: await readScheduleExplanation({ ...input, resultId: null }) })
    if (body.input_hash !== inputHash) return jsonResponse({ error: '报告或可见数据已变化，请重新固定测试输入。', code: 'trial_input_changed' }, 409)
    const { attemptId, state } = await reserveScheduleExplanation(input)
    if (!attemptId) {
      const existing = await findAiPromptTrial(auth.user.id, body.request_id)
      return existing ? readTrial(auth.user.id, body.request_id) : jsonResponse({ state, trial: null })
    }
    const started = Date.now()
    let generated: AiGenerationResult
    try { generated = await generateAiText(content, config, body.prompt) } catch (error) {
      const local = error instanceof Error && (error.message === 'explanation_disabled' || error.message === 'explanation_input_too_large')
      generated = { text: null, outputText: null, cost: local ? 0 : config.reservation, costBasis: local ? 'usage' : 'reserved', usage: null, breakdown: null,
        providerRequestId: null, errorCode: local ? error.message === 'explanation_disabled' ? 'disabled' : 'input_too_large' : 'provider_error' }
    }
    const reply = body.sample.task !== 'schedule_explanation' && generated.text ? parseWorkspaceAssistantReply(generated.text, body.sample) : null
    const valid = Boolean(generated.text && (body.sample.task === 'schedule_explanation' || reply && hasWorkspaceAssistantDelivery(reply)))
    await settleScheduleExplanation(input, attemptId, { ...generated, text: valid ? generated.text : null, trialReply: reply,
      errorCode: generated.errorCode ?? (valid ? null : reply ? 'no_actionable_result' : 'incomplete_output'), durationMs: Date.now() - started })
    return readTrial(auth.user.id, body.request_id)
  } catch (error) {
    if (error instanceof BalanceError) return jsonResponse({ error: error.message, code: error.code }, error.status)
    if (error instanceof AiPromptTrialConflictError) return jsonResponse({ error: '该请求已用于其他输入，请开始新一轮试运行。', code: 'trial_request_conflict' }, 409)
    if (error instanceof RequestInputError) return jsonResponse({ error: '请核对提示词和测试输入。', code: error.code }, error.status)
    if (error instanceof z.ZodError) return jsonResponse({ error: '测试输入无效，请核对档案、报告和请求内容。', code: 'invalid_request' }, 400)
    return jsonResponse({ error: '试运行暂时不可用；请求可能已开始，请先查询本轮状态。', code: 'trial_unavailable' }, 503)
  }
}

function taskFeature(task: AiPromptSample['task']): ModelFeature {
  return task === 'schedule_explanation' ? 'ai_schedule_explanation' : WORKSPACE_ASSISTANT_FEATURES[task]
}

async function prepareSample(userId: string, sample: AiPromptSample) {
  const gate = await requireFeatureAccess([taskFeature(sample.task), ...(sample.task === 'schedule_explanation' ? ['schedule_generation' as const] : [])], userId)
  if (gate) return gate
  const profile = await getProfileForUser(userId, sample.profile_id)
  if (!profile) return jsonResponse({ error: '账号档案不存在。' }, 404)
  const authorization = await resolveProfileAuthorization(profile)
  if (!authorization.ok) return jsonResponse({ error: authorization.message, code: authorization.code }, authorization.status)
  const config = await getScheduleExplanationConfig(taskFeature(sample.task))
  if (sample.task !== 'schedule_explanation') return { config, resultId: null,
    content: JSON.stringify(sample.task === 'comparison' ? { question: sample.question, context: sample.context } : { question: sample.question, candidates: sample.candidates }) }
  if (profile.kind === 'depot_value') return jsonResponse({ error: '仓库分析档案没有排班结果。' }, 403)
  const stored = await getProfileOptimizationResult(profile.id, sample.result_id)
  if (!stored) return jsonResponse({ error: '排班结果不存在。' }, 404)
  if (stored.source === 'manual') {
    const manualGate = await requireFeatureAccess(['manual_schedule'], userId)
    if (manualGate) return manualGate
  }
  const result = projectOptimizeResultForCapabilities(parseOptimizeResult(stored.result), authorization.subject,
    Boolean(stored.job_id) && await hasTrainingDiagnosisEntitlement(stored.job_id!))
  return { config, resultId: stored.id, content: JSON.stringify(buildScheduleExplanationSummary(result)) }
}

async function readTrial(userId: string, requestId: string): Promise<Response> {
  const reference = await findAiPromptTrial(userId, requestId)
  if (!reference) return jsonResponse({ error: '本轮试运行尚未开始，或记录已删除。', code: 'trial_not_found' }, 404)
  const gate = await requireFeatureAccess(['login', 'v2', 'profiles', taskFeature(reference.task), ...(reference.task === 'schedule_explanation' ? ['schedule_generation' as const] : [])], userId)
  if (gate) return gate
  const profile = await getProfileForUser(userId, reference.profile_id)
  if (!profile) return jsonResponse({ error: '账号档案不存在。' }, 404)
  const authorization = await resolveProfileAuthorization(profile)
  if (!authorization.ok) return jsonResponse({ error: authorization.message, code: authorization.code }, authorization.status)
  if (reference.result_id) {
    const result = await getProfileOptimizationResult(profile.id, reference.result_id)
    if (!result) return jsonResponse({ error: '排班结果不存在。' }, 404)
    if (result.source === 'manual') {
      const manualGate = await requireFeatureAccess(['manual_schedule'], userId)
      if (manualGate) return manualGate
    }
  }
  const config = await getScheduleExplanationConfig(taskFeature(reference.task))
  const input = { userId, profileId: profile.id, resultId: null, config, service: reference.task, cacheKey: hashAiInput(`ai-prompt-trial:${userId}:${requestId}`) }
  return jsonResponse({ trial: await readAiPromptTrial(userId, requestId), state: await readScheduleExplanation(input) })
}
