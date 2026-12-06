import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SklandClientError } from './handlers/skland-client'
import { AttendanceAttemptError, runAttendanceAttempt } from './skland-attendance-attempt'

const unsigned = { already: false, awards: null }
const signed = { already: true, awards: null }
let log: ReturnType<typeof vi.spyOn>
beforeEach(() => { log = vi.spyOn(console, 'warn').mockImplementation(() => {}) })
afterEach(() => { vi.restoreAllMocks() })

describe('attendance confirmation and recovery', () => {
  it('queries without submitting when already signed or explicitly checking status', async () => {
    const submit = vi.fn(), validate = vi.fn()
    expect(await runAttendanceAttempt(async () => signed, submit, validate, 'local')).toEqual(signed)
    expect(await runAttendanceAttempt(async () => unsigned, null, validate, 'local')).toEqual(unsigned)
    expect(submit).not.toHaveBeenCalled()
    expect(validate).not.toHaveBeenCalled()
  })
  it('confirms a lost POST response once without another POST', async () => {
    const read = vi.fn().mockResolvedValueOnce(unsigned).mockResolvedValueOnce(signed)
    const submit = vi.fn().mockRejectedValue(new SklandClientError('request_failed', 'private exception', undefined, undefined, undefined, { kind: 'timeout' }))
    const result = await runAttendanceAttempt(read, submit, vi.fn(), 'hangzhou')
    expect(result).toMatchObject({ already: true, awards: null, diagnostic: { stage: 'submit', category: 'timeout', verification: 'signed', uncertain: false } })
    expect(read).toHaveBeenCalledTimes(2)
    expect(submit).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(log.mock.calls)).not.toContain('private exception')
  })
  it.each(['not_signed', 'unavailable'] as const)('keeps an ambiguous submission unknown after %s verification', async (verification) => {
    const read = vi.fn().mockResolvedValueOnce(unsigned)
    if (verification === 'not_signed') read.mockResolvedValueOnce(unsigned)
    else read.mockRejectedValueOnce(new Error('verification failed'))
    const submit = vi.fn().mockRejectedValue(new Error('sensitive credential'))
    await expect(runAttendanceAttempt(read, submit, vi.fn(), 'local')).rejects.toMatchObject({ uncertain: true, diagnostic: { stage: 'submit', verification } })
    expect(read).toHaveBeenCalledTimes(2)
    expect(submit).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(log.mock.calls)).not.toContain('sensitive credential')
  })
  it('does not submit when the initial status is unknown', async () => {
    const submit = vi.fn()
    await expect(runAttendanceAttempt(async () => { throw new Error('unknown status') }, submit, vi.fn(), 'local')).rejects.toMatchObject({ uncertain: true, diagnostic: { stage: 'status' }, message: expect.stringContaining('本次未提交签到') })
    expect(submit).not.toHaveBeenCalled()
  })
  it.each([
    new SklandClientError('request_failed', 'rejected', undefined, undefined, undefined, { kind: 'upstream', upstreamCode: 123 }),
    new SklandClientError('request_failed', 'rate limited', 429, undefined, 600000),
    new SklandClientError('credential_invalid', 'invalid'),
  ])('does not immediately requery a rejected submission', async (error) => {
    const read = vi.fn().mockResolvedValue(unsigned)
    await expect(runAttendanceAttempt(read, async () => { throw error }, vi.fn(), 'local')).rejects.toMatchObject({ uncertain: false })
    expect(read).toHaveBeenCalledTimes(1)
  })
  it('respects Retry-After on ambiguous server failures', async () => {
    const read = vi.fn().mockResolvedValue(unsigned)
    await expect(runAttendanceAttempt(read, async () => { throw new SklandClientError('request_failed', 'server error', 503, undefined, 120000) }, vi.fn(), 'local')).rejects.toMatchObject({ uncertain: true, diagnostic: { verification: 'deferred' } })
    expect(read).toHaveBeenCalledTimes(1)
  })
  it('keeps a refresh failure separate from a submitted attendance request', async () => {
    const read = vi.fn().mockResolvedValue(unsigned)
    const error = new SklandClientError('request_failed', 'refresh failed', undefined, undefined, undefined, { kind: 'network', stage: 'refresh' })
    await expect(runAttendanceAttempt(read, async () => { throw error }, vi.fn(), 'local')).rejects.toMatchObject({ diagnostic: { stage: 'refresh' }, message: expect.stringContaining('本次未提交签到') })
    expect(read).toHaveBeenCalledTimes(1)
  })
  it('preserves rate limits and required authorization from a failed verification', async () => {
    for (const error of [new SklandClientError('request_failed', 'limited', 429, undefined, 600000), new SklandClientError('credential_invalid', 'expired')]) {
      const read = vi.fn().mockResolvedValueOnce(unsigned).mockRejectedValueOnce(error)
      try {
        await runAttendanceAttempt(read, async () => { throw new Error('lost response') }, vi.fn(), 'local')
        expect.unreachable('verification must remain unresolved')
      } catch (failure) {
        expect(failure).toBeInstanceOf(AttendanceAttemptError)
        expect((failure as AttendanceAttemptError).retryError).toBe(error)
        expect((failure as AttendanceAttemptError).diagnostic).toMatchObject({ stage: 'submit', verification: 'unavailable', verification_failure: { http_status: error.httpStatus ?? null } })
      }
    }
  })
  it('validates immediately before submitting and preserves cancellation errors', async () => {
    const submit = vi.fn(), error = new Error('consent withdrawn')
    await expect(runAttendanceAttempt(async () => unsigned, submit, async () => { throw error }, 'local')).rejects.toBe(error)
    expect(submit).not.toHaveBeenCalled()
    expect(log).not.toHaveBeenCalled()
  })
  it('never includes arbitrary exception messages in diagnostic metadata', () => {
    const failure = new AttendanceAttemptError(new Error('secret-token-response-body'), 'prepare', 'guangzhou', true)
    expect(failure.diagnostic.id).toMatch(/^[a-f0-9-]{36}$/)
    expect(JSON.stringify(failure.diagnostic) + failure.message + JSON.stringify(log.mock.calls)).not.toContain('secret-token-response-body')
  })
})
