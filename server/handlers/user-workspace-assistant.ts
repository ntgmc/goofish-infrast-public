import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { AiGenerationResult } from '../../src/lib/ai-usage'
import { WORKSPACE_ASSISTANT_FEATURES } from '../../src/lib/site-features'
import { hasWorkspaceAssistantDelivery, parseWorkspaceAssistantReply, workspaceAssistantContent, workspaceAssistantRequestIdentity, workspaceAssistantTaskSchema } from '../../src/lib/workspace-assistant'
import { getValidatedJson, RequestInputError } from '../security/request-validation'
import { requestSchemas } from '../security/request-policy'
import { generateAiText } from '../schedule-explanation'
import { getScheduleExplanationConfig } from '../storage/ai-settings-store'
import { readScheduleExplanation, reserveScheduleExplanation, settleScheduleExplanation, AiWorkspaceRequestConflictError } from '../storage/schedule-explanation-store'
import { readWorkspaceAssistantRequest } from '../storage/workspace-assistant-store'
import { getProfileForUser } from '../storage/user-store'
import { aiGenerationContext, getAiPrompt } from '../ai-prompts'
import { BalanceError } from '../storage/balance-store'
import { resolveProfileAuthorization } from './profile-authorization'
import { jsonResponse, requireUserSession } from './user-auth'
import { featureAccessDeniedResponse } from '../feature-gate'

export default async function userWorkspaceAssistantHandler(req: Request): Promise<Response> {
  try {
    const auth = await requireUserSession(req)
    if (!auth) return jsonResponse({ error: '请先登录。' }, 401)
    if (req.method !== 'GET' && req.method !== 'POST') return jsonResponse({ error: '方法不允许。' }, 405)
    const body = req.method === 'POST' ? await getValidatedJson(req, requestSchemas.workspaceAssistant, true) : null
    const params = new URL(req.url).searchParams
    const profileId = body?.profile_id ?? params.get('profile_id')
    if (!profileId || profileId.length > 128) return jsonResponse({ error: '请先选择档案。' }, 400)
    const task = workspaceAssistantTaskSchema.safeParse(body?.task ?? params.get('task'))
    if (!task.success) return jsonResponse({ error: '请选择要使用的助手功能。', code: 'invalid_request' }, 400)
    const profile = await getProfileForUser(auth.user.id, profileId)
    if (!profile) return jsonResponse({ error: '账号档案不存在。' }, 404)
    const authorization = await resolveProfileAuthorization(profile)
    if (!authorization.ok) return jsonResponse({ error: authorization.message, code: authorization.code }, authorization.status)
    const config = await getScheduleExplanationConfig(WORKSPACE_ASSISTANT_FEATURES[task.data])
    if (config.accessAllowed === false) return featureAccessDeniedResponse(WORKSPACE_ASSISTANT_FEATURES[task.data])
    const requestedId = body?.request_id ?? params.get('request_id') ?? undefined
    if (requestedId !== undefined && !z.uuid().safeParse(requestedId).success || body && !requestedId) return jsonResponse({ error: '请刷新页面后重新提交。', code: 'invalid_request' }, 400)
    const saved = !body ? await readWorkspaceAssistantRequest(auth.user.id, profile.id, task.data, requestedId) : null
    const content = body ? workspaceAssistantContent(body) : ''
    const prompt = getAiPrompt(task.data, config)
    const input = {
      userId: auth.user.id, profileId: profile.id, resultId: null,
      cacheKey: createHash('sha256').update(JSON.stringify(['workspace-assistant', auth.user.id, profile.id, requestedId ?? saved?.request_id])).digest('hex'),
      config, service: task.data, acceptedPoints: body?.accepted_points,
      generationContext: aiGenerationContext(task.data, content, prompt, config),
      diagnostics: { system: prompt, input: content },
      ...(body ? { workspace: { requestId: requestedId!, requestHash: createHash('sha256').update(workspaceAssistantRequestIdentity(body)).digest('hex'), request: body } } : {}),
    }
    if (!body) return jsonResponse({ ...await readScheduleExplanation(input), request: saved })
    if (!config.enabled) return jsonResponse({ reply: null, state: await readScheduleExplanation(input) })
    const { attemptId, state } = await reserveScheduleExplanation(input)
    if (!attemptId) {
      const existing = await readWorkspaceAssistantRequest(auth.user.id, profile.id, task.data, requestedId)
      return jsonResponse({ reply: existing?.reply ?? null, request: existing, state })
    }
    const started = Date.now()
    let generated: AiGenerationResult
    try {
      generated = await generateAiText(content, config, prompt)
    } catch (error) {
      const local = error instanceof Error && (error.message === 'explanation_disabled' || error.message === 'explanation_input_too_large')
      generated = { text: null, outputText: null, cost: local ? 0 : config.reservation, costBasis: local ? 'usage' : 'reserved', usage: null, breakdown: null, providerRequestId: null,
        errorCode: local ? (error.message === 'explanation_disabled' ? 'disabled' : 'input_too_large') : 'provider_error' }
    }
    const reply = generated.text ? parseWorkspaceAssistantReply(generated.text, body) : null
    const delivered = reply && hasWorkspaceAssistantDelivery(reply)
    await settleScheduleExplanation(input, attemptId, { ...generated, text: delivered ? generated.text : null, workspaceReply: reply,
      errorCode: generated.errorCode ?? (!reply ? 'incomplete_output' : delivered ? null : 'no_actionable_result'), durationMs: Date.now() - started })
    if (!reply) return jsonResponse({ error: '助手未能完成整理，未扣除积分。请缩短描述或稍后重试。', code: 'assistant_invalid_output' }, 502)
    const current = await getScheduleExplanationConfig(WORKSPACE_ASSISTANT_FEATURES[task.data])
    if (current.accessAllowed === false) return featureAccessDeniedResponse(WORKSPACE_ASSISTANT_FEATURES[task.data])
    return jsonResponse({ reply, request: await readWorkspaceAssistantRequest(auth.user.id, profile.id, task.data, requestedId), state: await readScheduleExplanation({ ...input, config: current }) })
  } catch (error) {
    if (error instanceof BalanceError) return jsonResponse({ error: error.message, code: error.code }, error.status)
    if (error instanceof AiWorkspaceRequestConflictError) return jsonResponse({ error: '此请求已用于另一份问题，请重新获取建议。', code: 'assistant_request_conflict' }, 409)
    if (error instanceof RequestInputError) return jsonResponse({ error: '请核对问题和待比较的选项。', code: error.code }, error.status)
    return jsonResponse({ error: '助手暂时不可用，请稍后重试。', code: 'assistant_unavailable' }, 503)
  }
}
