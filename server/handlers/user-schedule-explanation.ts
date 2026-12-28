import { createHash } from 'node:crypto'
import type { AiGenerationResult } from '../../src/lib/ai-usage'
import type { ScheduleExplanationState } from '../../src/lib/schedule-explanation'
import { ZodError } from 'zod'
import { projectOptimizeResultForCapabilities } from '../../src/lib/optimize-result-projection'
import { buildCurrentScheduleExplanationSummary, buildScheduleExplanationSummary, generateScheduleExplanation, SCHEDULE_EXPLANATION_VERSION } from '../schedule-explanation'
import { getScheduleExplanationConfig } from '../storage/ai-settings-store'
import { hasTrainingDiagnosisEntitlement } from '../optimization/jobs/entitlements'
import { parseOptimizeResult } from '../optimization/jobs/runtime-contracts'
import { requestSchemas } from '../security/request-policy'
import { getValidatedJson, RequestInputError } from '../security/request-validation'
import { getProfileOptimizationResult } from '../storage/optimization-result-store'
import { readScheduleExplanation, reserveScheduleExplanation, settleScheduleExplanation } from '../storage/schedule-explanation-store'
import { getProfileForUser } from '../storage/user-store'
import { BalanceError } from '../storage/balance-store'
import { resolveProfileAuthorization } from './profile-authorization'
import { jsonResponse, requireUserSession } from './user-auth'
import { featureAccessDeniedResponse } from '../feature-gate'
import { currentFeatureAccess } from '../feature-access'
import { aiGenerationContext, getAiPrompt } from '../ai-prompts'

const generationFailed = '本次解读未能完成，未扣除积分。请稍后重试。'

export default async function userScheduleExplanationHandler(req: Request): Promise<Response> {
  try {
    const auth = await requireUserSession(req)
    if (!auth) return jsonResponse({ error: '请先登录。' }, 401)
    if (req.method !== 'GET' && req.method !== 'POST') return jsonResponse({ error: '方法不允许。' }, 405)
    const url = new URL(req.url)
    const ids = req.method === 'POST' ? await getValidatedJson(req, requestSchemas.scheduleExplanation, true)
      : requestSchemas.scheduleExplanation.parse({ profile_id: url.searchParams.get('profile_id'), result_id: url.searchParams.get('result_id') })
    const profile = await getProfileForUser(auth.user.id, ids.profile_id)
    if (!profile) return jsonResponse({ error: '账号档案不存在。' }, 404)
    if (profile.kind === 'depot_value') return jsonResponse({ error: '仓库分析档案没有排班结果。' }, 403)
    const authorization = await resolveProfileAuthorization(profile)
    if (!authorization.ok) return jsonResponse({ error: authorization.message, code: authorization.code }, authorization.status)
    const stored = await getProfileOptimizationResult(profile.id, ids.result_id)
    if (!stored) return jsonResponse({ error: '排班结果不存在。' }, 404)
    const access = await currentFeatureAccess(auth.user.id)
    if (stored.source === 'manual' && access?.manual_schedule === false) return featureAccessDeniedResponse('manual_schedule')
    const result = projectOptimizeResultForCapabilities(parseOptimizeResult(stored.result), authorization.subject, Boolean(stored.job_id) && await hasTrainingDiagnosisEntitlement(stored.job_id!))
    const reportSummary = buildScheduleExplanationSummary(result)
    const config = await getScheduleExplanationConfig()
    if (config.accessAllowed === false) return featureAccessDeniedResponse('ai_schedule_explanation')
    const summary = req.method === 'POST' ? await buildCurrentScheduleExplanationSummary(result, profile) : reportSummary
    const input = {
      userId: auth.user.id, profileId: profile.id, resultId: stored.id, config,
      acceptedPoints: ids.accepted_points,
      generationContext: aiGenerationContext('schedule_explanation', JSON.stringify(summary), getAiPrompt('schedule_explanation', config), config),
      diagnostics: { system: getAiPrompt('schedule_explanation', config), input: JSON.stringify(summary) },
      // Keep saved answers and pending requests readable when the live inventory changes.
      cacheKey: createHash('sha256').update(JSON.stringify([SCHEDULE_EXPLANATION_VERSION, auth.user.id, profile.id, stored.id, reportSummary])).digest('hex'),
    }
    if (req.method === 'GET') return jsonResponse(await readScheduleExplanation(input))
    const { state, attemptId } = await reserveScheduleExplanation(input)
    if (!attemptId) return jsonResponse(state)
    const finish = async (onDelta?: (text: string) => void) => {
      const started = Date.now()
      let generated: AiGenerationResult
      try {
        generated = onDelta ? await generateScheduleExplanation(summary, config, onDelta) : await generateScheduleExplanation(summary, config)
      } catch (error) {
        const localError = error instanceof Error && (error.message === 'explanation_input_too_large' || error.message === 'explanation_disabled')
        generated = { text: null, outputText: null, cost: localError ? 0 : config.reservation, costBasis: localError ? 'usage' : 'reserved',
          usage: null, breakdown: null, providerRequestId: null,
          errorCode: localError ? (error.message === 'explanation_disabled' ? 'disabled' : 'input_too_large') : 'provider_error' }
      }
      const delivered = await settleScheduleExplanation(input, attemptId, { ...generated, durationMs: Date.now() - started })
      if (!delivered) throw new Error('ai_generation_failed')
      const current = await getScheduleExplanationConfig()
      if (current.accessAllowed === false) throw new Error('feature_access_denied')
      return readScheduleExplanation({ ...input, config: current })
    }
    if (req.headers.get('accept')?.includes('text/event-stream')) return explanationStream(finish)
    return jsonResponse(await finish())
  } catch (error) {
    if (error instanceof BalanceError) return jsonResponse({ error: error.message, code: error.code }, error.status)
    if (error instanceof Error && error.message === 'feature_access_denied') return featureAccessDeniedResponse('ai_schedule_explanation')
    if (error instanceof Error && error.message === 'ai_generation_failed') return jsonResponse({ error: generationFailed, code: 'ai_generation_failed' }, 502)
    if (error instanceof RequestInputError) return jsonResponse({ error: '解读请求无效。', code: error.code }, error.status)
    if (error instanceof ZodError) return jsonResponse({ error: '排班数据无效，无法解读。', code: 'ai_input_invalid' }, 400)
    // Provider errors may contain credentials or report data; never log their payloads.
    return jsonResponse({ error: '读取排班解读失败，请稍后重试。', code: 'ai_unavailable' }, 503)
  }
}

function explanationStream(finish: (onDelta: (text: string) => void) => Promise<ScheduleExplanationState>) {
  let disconnected = false
  let heartbeat: ReturnType<typeof setInterval>
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder()
      const write = (data: string) => { if (!disconnected) controller.enqueue(encoder.encode(data)) }
      const emit = (data: unknown) => write(`data: ${JSON.stringify(data)}\n\n`)
      write(': connected\n\n')
      heartbeat = setInterval(() => write(': keep-alive\n\n'), 15000)
      // A closed browser stops delivery; generation still settles and can be read on reconnect.
      void finish((text) => emit({ type: 'delta', text }))
        .then((state) => emit({ type: 'state', state }))
        .catch((error: unknown) => emit({ type: 'error',
          error: error instanceof Error && error.message === 'ai_generation_failed' ? generationFailed : '读取排班解读失败，请稍后重试。',
          code: error instanceof Error && error.message === 'ai_generation_failed' ? 'ai_generation_failed' : error instanceof Error && error.message === 'feature_access_denied' ? 'feature_access_denied' : 'ai_unavailable' }))
        .finally(() => { clearInterval(heartbeat); if (!disconnected) controller.close() })
    },
    cancel() { disconnected = true; clearInterval(heartbeat) },
  })
  return new Response(body, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' } })
}
