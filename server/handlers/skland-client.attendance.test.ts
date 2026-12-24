import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SklandClient } from './skland-client'

const fetchMock = vi.fn<typeof fetch>()
beforeEach(() => {
  for (const key of ['SKLAND_CONNECTOR_URL', 'SKLAND_CONNECTOR_TOKEN', 'SKLAND_CONNECTOR_HANGZHOU_URL', 'SKLAND_CONNECTOR_HANGZHOU_TOKEN', 'SKLAND_CONNECTOR_GUANGZHOU_URL', 'SKLAND_CONNECTOR_GUANGZHOU_TOKEN', 'SKLAND_CONNECTOR_US_URL', 'SKLAND_CONNECTOR_US_TOKEN', 'SKLAND_CONNECTOR_SEOUL_URL', 'SKLAND_CONNECTOR_SEOUL_TOKEN']) vi.stubEnv(key, '')
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset().mockResolvedValueOnce(Response.json({ code: 0, message: 'OK', data: { token: 'fixture-token' } }))
})
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

describe('attendance upstream error boundary', () => {
  it.each(['重复签到', '今天已经签到', '请勿重复签到'])('recognizes an explicit duplicate response: %s', async (message) => {
    fetchMock.mockResolvedValueOnce(Response.json({ code: 10001, message }))
    expect(await new SklandClient('fixture-cred', 'local').attend('fixture-uid')).toEqual({ already: true })
  })
  it.each([['请勿重复请求 secret-raw-response', 'request_failed'], ['签到过期，请刷新页面', 'credential_invalid']])('does not mistake a rejection for a completed sign-in: %s', async (message, code) => {
    fetchMock.mockResolvedValueOnce(Response.json({ code: 12345, message }))
    await expect(new SklandClient('fixture-cred', 'local').attend('fixture-uid')).rejects.toMatchObject({ code, details: { upstreamCode: 12345 } })
  })
  it('keeps a failed login refresh identifiable before any attendance request', async () => {
    fetchMock.mockReset().mockRejectedValue(new DOMException('private transport details', 'TimeoutError'))
    await expect(new SklandClient('fixture-cred', 'local').getAttendance('fixture-uid')).rejects.toMatchObject({ details: { kind: 'timeout', stage: 'refresh' } })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
  it('retains HTTP status and Retry-After without returning the response body', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ private: 'raw upstream body' }, { status: 503, headers: { 'Retry-After': '120' } }))
    await expect(new SklandClient('fixture-cred', 'local').attend('fixture-uid')).rejects.toMatchObject({ httpStatus: 503, retryAfterMs: 120000, message: expect.not.stringContaining('raw upstream body') })
  })
  it('keeps unexpected business code types out of diagnostic metadata', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ code: '1902', message: '需要验证' }))
    await expect(new SklandClient('fixture-cred', 'local').getAttendance('fixture-uid')).rejects.toMatchObject({ code: 'account_action_required', details: { upstreamCode: undefined } })
  })
  it('identifies malformed JSON as an unrecognized response', async () => {
    fetchMock.mockResolvedValueOnce(new Response('not-json', { status: 200 }))
    await expect(new SklandClient('fixture-cred', 'local').getAttendance('fixture-uid')).rejects.toMatchObject({ details: { kind: 'response' } })
  })
})
