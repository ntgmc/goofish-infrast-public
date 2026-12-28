// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ApiError,
  apiBlob,
  apiJson,
  apiStream,
  apiVoid,
  getApiErrorCode,
  getApiRetryAfterSeconds,
} from './api-client'
import { enableDebugMode, getDebugDiagnosticsSnapshot } from './debug-diagnostics'
import { USER_LOGOUT_EVENT, USER_SESSION_EXPIRED_EVENT } from './auth-navigation'

const DEBUG_STORAGE_KEY = 'maa:debug-diagnostics:v1'

beforeEach(() => {
  window.localStorage.removeItem(DEBUG_STORAGE_KEY)
  expect(enableDebugMode()).toBe(true)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.localStorage.removeItem(DEBUG_STORAGE_KEY)
})

describe('API client boundary', () => {
  it.each([
    ['/api/user/workspace', 401, true], ['/api/optimization/jobs', 401, true], ['/api/cultivation-plan', 401, true], ['/api/depot-value', 401, true],
    ['/api/auth/login', 401, false], ['/api/admin/users', 401, false], ['/api/user/behavior-risk/engagement', 401, false], ['/api/user/workspace', 503, false],
  ] as const)('signals expired user sessions for %s status %s: %s', async (url, status, expired) => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: '请求失败' }, { status })))
    const listener = vi.fn()
    window.addEventListener(USER_SESSION_EXPIRED_EVENT, listener)
    try {
      await expect(apiJson(url)).rejects.toMatchObject({ status })
      expect(listener).toHaveBeenCalledTimes(expired ? 1 : 0)
    } finally { window.removeEventListener(USER_SESSION_EXPIRED_EVENT, listener) }
  })

  it('clears tab drafts only after the logout request succeeds', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ error: '暂时失败' }, { status: 503 })).mockResolvedValueOnce(Response.json({ ok: true })))
    const listener = vi.fn()
    sessionStorage.setItem('maatool:pending-maa:test', 'operation')
    window.addEventListener(USER_LOGOUT_EVENT, listener)
    try {
      await expect(apiJson('/api/auth/logout', { method: 'POST' })).rejects.toMatchObject({ status: 503 })
      expect(listener).not.toHaveBeenCalled()
      expect(sessionStorage.getItem('maatool:pending-maa:test')).toBe('operation')
      await apiJson('/api/auth/logout', { method: 'POST' })
      expect(sessionStorage.getItem('maatool:pending-maa:test')).toBeNull()
      expect(listener).toHaveBeenCalledTimes(1)
    } finally { window.removeEventListener(USER_LOGOUT_EVENT, listener) }
  })

  it('parses JSON only when the success response declares JSON', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"ok":true}', {
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-Request-ID': 'request-success' },
    })))

    await expect(apiJson<{ ok: boolean }>('/api/test')).resolves.toEqual({ ok: true })
    expect(apiEvents()).toEqual([expect.objectContaining({
      outcome: 'success', status: 200, request_id: 'request-success', path: '/api/test',
    })])
  })

  it('rejects empty, non-JSON, and unexpected 204 responses with a stable code', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('', { headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response('ok', { headers: { 'Content-Type': 'text/plain' } }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(apiJson('/api/empty')).rejects.toMatchObject({ code: 'invalid_response' })
    await expect(apiJson('/api/text')).rejects.toMatchObject({ code: 'invalid_response' })
    await expect(apiJson('/api/no-content')).rejects.toMatchObject({ code: 'invalid_response' })
    expect(apiEvents().map((event) => event.outcome)).toEqual([
      'invalid_response', 'invalid_response', 'invalid_response',
    ])
  })

  it('preserves downloaded bytes and cancels unread bodies for requests without a response value', async () => {
    const bytes = Uint8Array.from([137, 80, 78, 71])
    const cancel = vi.fn()
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(bytes))
      .mockResolvedValueOnce(new Response(new ReadableStream({ cancel }))))
    const blob = await apiBlob('/api/download')
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(bytes)
    await expect(apiVoid('/api/usage-stats', { method: 'POST' })).resolves.toBeUndefined()
    expect(cancel).toHaveBeenCalledOnce()
    expect(apiEvents().map((event) => event.outcome)).toEqual(['success', 'success'])
  })

  it.each([apiJson, apiBlob, apiVoid])('cleans up the deadline and caller listener when %s cannot consume the response', async (consume) => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const removeListener = vi.spyOn(controller.signal, 'removeEventListener')
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({
      start(body) { body.error(new TypeError('response stream failed')) },
    }), { headers: { 'Content-Type': 'application/json' } })))
    await expect(consume('/api/test', { signal: controller.signal })).rejects.toBeInstanceOf(ApiError)
    expect(removeListener).toHaveBeenCalledWith('abort', expect.any(Function))
    expect(vi.getTimerCount()).toBe(0)
    expect(apiEvents()).toHaveLength(1)
    expect(apiEvents()[0].outcome).not.toBe('success')
  })

  it.each([200, 503])('cancels an unread non-JSON response stream with HTTP status %s', async (status) => {
    vi.useFakeTimers()
    const cancel = vi.fn()
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({ cancel }), {
      status, headers: { 'Content-Type': 'text/html' },
    })))

    await expect(apiJson('/api/unexpected')).rejects.toMatchObject({ status })
    expect(cancel).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps the request deadline active while consuming a streamed body and cleans up on timeout', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn(async (_url, init) => new Response(new ReadableStream({ start(controller) {
      init.signal.addEventListener('abort', () => controller.error(init.signal.reason), { once: true })
    } }), { headers: { 'Content-Type': 'text/event-stream' } })))
    const result = apiStream('/api/user/schedule-explanation', { method: 'POST', timeoutMs: 25 }, (response) => response.text())
    const checked = expect(result).rejects.toMatchObject({ code: 'request_timeout' })
    await vi.advanceTimersByTimeAsync(25)
    await checked
    expect(vi.getTimerCount()).toBe(0)
    expect(apiEvents()).toEqual([expect.objectContaining({ outcome: 'timeout' })])
  })

  it('cancels unread streamed content and preserves safe API errors from the consumer', async () => {
    const cancel = vi.fn()
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({ cancel }), { headers: { 'Content-Type': 'text/event-stream' } })))
    await expect(apiStream('/api/user/schedule-explanation', { method: 'POST' }, async () => {
      throw new ApiError('未扣除积分。', 502, { code: 'ai_generation_failed' }, '/api/user/schedule-explanation')
    })).rejects.toMatchObject({ message: '未扣除积分。', code: 'ai_generation_failed' })
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('cleans up the deadline and caller listener if request serialization fails', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const removeListener = vi.spyOn(controller.signal, 'removeEventListener')
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const json: Record<string, unknown> = {}
    json.self = json

    await expect(apiJson('/api/cyclic', { method: 'POST', json, signal: controller.signal })).rejects.toBeInstanceOf(ApiError)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(removeListener).toHaveBeenCalledWith('abort', expect.any(Function))
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('exposes structured server diagnostics and Retry-After metadata', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      error: 'Invalid input',
      code: 'invalid_request',
      request_id: 'request-123',
      issues: [{ path: 'email', code: 'invalid_format' }],
    }), {
      status: 429,
      headers: { 'Content-Type': 'application/json', 'Retry-After': '7' },
    })))

    const error = await apiJson('/api/test').catch((caught) => caught)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({
      status: 429,
      code: 'invalid_request',
      requestId: 'request-123',
      issues: [{ path: 'email', code: 'invalid_format' }],
      retryAfterSeconds: 7,
    })
    expect(getApiErrorCode(error)).toBe('invalid_request')
    expect(getApiRetryAfterSeconds(error)).toBe(7)
    expect(apiEvents()).toEqual([expect.objectContaining({
      outcome: 'http_error', status: 429, request_id: 'request-123', error_code: 'invalid_request',
    })])
  })

  it('turns generic server errors into user-friendly messages without changing diagnostics', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      error: 'Internal server error',
      code: 'internal_error',
      request_id: 'request-friendly',
    }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    })))

    await expect(apiJson('/api/test')).rejects.toMatchObject({
      message: '服务暂时不可用，请稍后重试。',
      status: 500,
      code: 'internal_error',
      requestId: 'request-friendly',
    })
  })

  it('uses stable error codes for user-friendly conflict and result-list messages', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        error: 'legacy conflict message',
        code: 'idempotency_conflict',
      }), { status: 409, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        error: 'legacy cursor message',
        code: 'result_cursor_invalid',
      }), { status: 400, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(apiJson('/api/conflict')).rejects.toMatchObject({
      message: '提交内容已发生变化，请刷新页面后重新操作。',
      code: 'idempotency_conflict',
    })
    await expect(apiJson('/api/results')).rejects.toMatchObject({
      message: '结果列表加载位置已失效，请重新打开列表。',
      code: 'result_cursor_invalid',
    })
  })

  it('maps a deadline abort to request_timeout', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', abortableFetch())

    const request = apiJson('/api/slow', { timeoutMs: 25 })
    const expectation = expect(request).rejects.toMatchObject({ status: 0, code: 'request_timeout' })
    await vi.advanceTimersByTimeAsync(25)

    await expectation
    expect(apiEvents()).toEqual([expect.objectContaining({ outcome: 'timeout', status: null, error_code: 'request_timeout' })])
  })

  it('maps a caller abort separately from a deadline', async () => {
    const controller = new AbortController()
    vi.stubGlobal('fetch', abortableFetch())

    const request = apiJson('/api/cancelled', { signal: controller.signal })
    controller.abort()

    await expect(request).rejects.toMatchObject({ status: 0, code: 'request_aborted' })
    expect(apiEvents()).toEqual([expect.objectContaining({ outcome: 'aborted', status: null, error_code: 'request_aborted' })])
  })

  it('uses fallbackMessage for network failures', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    }))

    await expect(apiJson('/api/offline', { fallbackMessage: '暂时无法连接服务。' }))
      .rejects.toMatchObject({ message: '暂时无法连接服务。', code: 'network_error' })
    expect(apiEvents()).toEqual([expect.objectContaining({ outcome: 'network_error', status: null, error_code: 'network_error' })])
  })

  it('never records query values or request payloads', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"ok":true}', {
      headers: { 'Content-Type': 'application/json' },
    })))

    await apiJson('/api/user/workspace?profile_id=profile-secret&token=query-secret', {
      method: 'POST',
      json: { password: 'payload-secret' },
    })

    const serialized = JSON.stringify(getDebugDiagnosticsSnapshot().events)
    expect(serialized).toContain('/api/user/workspace')
    expect(serialized).not.toContain('profile-secret')
    expect(serialized).not.toContain('query-secret')
    expect(serialized).not.toContain('payload-secret')
  })
})

function apiEvents() {
  return getDebugDiagnosticsSnapshot().events.filter((event) => event.type === 'api')
}

function abortableFetch(): ReturnType<typeof vi.fn> {
  return vi.fn((_url: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => {
      reject(new DOMException('Aborted', 'AbortError'))
    }, { once: true })
  }))
}
