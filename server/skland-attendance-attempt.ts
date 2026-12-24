import { randomUUID } from 'node:crypto'
import type { AttendanceAward, AttendanceDiagnostic } from '../src/lib/skland-attendance'
import type { SklandRegion } from '../shared/skland-region'
import { SklandClientError } from './handlers/skland-client'
import { SklandConnectorError } from './skland-transport'

type AttendanceResult = { already: boolean; awards: AttendanceAward[] | null; diagnostic?: AttendanceDiagnostic | null }
const reasons: Record<AttendanceDiagnostic['category'], string> = {
  credential: '森空岛授权已失效，请重新授权。', account: '森空岛账号需要验证，请前往森空岛处理后重新授权。',
  rate_limit: '森空岛请求过于频繁，请在页面显示的时间后重试。', connector: '签到连接服务暂时不可用。',
  http: '森空岛服务暂时不可用。', timeout: '连接森空岛超时。', network: '无法连接森空岛。',
  response: '森空岛返回的签到数据暂时无法识别。', upstream: '森空岛未接受本次请求。', internal: '网站处理签到时发生异常，请提供排查编号联系管理员。',
}
export class AttendanceAttemptError extends Error {
  readonly diagnostic: AttendanceDiagnostic
  readonly retryError: unknown
  constructor(original: unknown, stage: AttendanceDiagnostic['stage'], region: SklandRegion | null, readonly uncertain: boolean, verification: AttendanceDiagnostic['verification'] = null, verificationError?: unknown) {
    const failure = describeFailure(original, stage)
    const secondary = verificationError === undefined ? null : describeFailure(verificationError, 'status')
    const outcome = failure.stage === 'submit' ? uncertain ? '签到结果待确认，可能已经完成，请在可再次请求后继续签到。' : '本次签到未完成。'
      : '今日签到状态未确认，本次未提交签到。'
    super(`${reasons[failure.category]}${failure.category === 'credential' || failure.category === 'account' ? '' : outcome}${secondary ? `复核时：${reasons[secondary.category]}` : ''}`)
    this.name = 'AttendanceAttemptError'
    this.retryError = verificationError instanceof SklandClientError && (verificationError.code !== 'request_failed' || verificationError.httpStatus === 429 || verificationError.retryAfterMs) ? verificationError : original
    this.diagnostic = { ...failure, id: randomUUID(), at: new Date().toISOString(), region,
      verification, uncertain: uncertain && verification !== 'signed', verification_failure: secondary }
    // Log only typed metadata: upstream bodies and exception messages can contain credentials.
    console.warn('[skland-attendance] attempt', this.diagnostic)
  }
}

export function attendanceMustWait(error: unknown): boolean {
  const cause = error instanceof AttendanceAttemptError ? error.retryError : error
  return cause instanceof SklandClientError && (cause.httpStatus === 429 || (cause.retryAfterMs ?? 0) > 60_000)
}

export async function runAttendanceAttempt(readStatus: () => Promise<AttendanceResult>, submit: (() => Promise<AttendanceResult>) | null, beforePost: () => Promise<void>, region: SklandRegion): Promise<AttendanceResult> {
  let status: AttendanceResult
  try { status = await readStatus() } catch (error) { throw new AttendanceAttemptError(error, 'status', region, true) }
  if (status.already || !submit) return status
  await beforePost()
  try { return await submit() } catch (error) {
    const client = error instanceof SklandClientError ? error : null
    const rejected = client && (client.code !== 'request_failed' || client.details.kind === 'upstream' || client.details.stage === 'refresh' || !!client.httpStatus && client.httpStatus < 500)
    if (rejected) throw new AttendanceAttemptError(error, 'submit', region, false)
    // A transport failure can happen after the upstream accepted the POST; verify once before another attempt.
    let verification: AttendanceDiagnostic['verification'] = 'deferred'
    let verificationError: unknown
    if (!client?.retryAfterMs) {
      try {
        status = await readStatus()
        verification = status.already ? 'signed' : 'not_signed'
      } catch (error) { verification = 'unavailable'; verificationError = error }
    }
    const failure = new AttendanceAttemptError(error, 'submit', region, true, verification, verificationError)
    if (verification === 'signed') return { ...status, diagnostic: failure.diagnostic }
    throw failure
  }
}

function describeFailure(error: unknown, stage: AttendanceDiagnostic['stage']): NonNullable<AttendanceDiagnostic['verification_failure']> {
  const client = error instanceof SklandClientError ? error : null
  const category: AttendanceDiagnostic['category'] = client?.code === 'credential_invalid' || client?.code === 'credential_format_invalid' ? 'credential'
    : client?.code === 'account_action_required' ? 'account' : client?.httpStatus === 429 ? 'rate_limit'
    : error instanceof SklandConnectorError || client?.publicCode === 'skland_connector_unavailable' ? 'connector' : client?.httpStatus ? 'http'
    : client?.details.kind ?? (client ? 'response' : 'internal')
  return { stage: client?.details.stage ?? stage, category, http_status: client?.httpStatus ?? null, upstream_code: client?.details.upstreamCode ?? null }
}
