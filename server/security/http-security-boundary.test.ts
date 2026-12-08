import type { IncomingMessage } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { isLoopbackIpAddress, resolveClientIp, resolveTrustedProxyAddresses } from './client-ip'
import { inspectIncomingRequest } from './http-boundary'
import { applyHttpSecurityHeaders } from './http-security'
import { operationsCohortLabels, operationsUsersPath, type OperationsCohort } from '../../src/lib/operations-drilldown'
import { createOperationsOverview } from '../../src/test/operations-overview-fixture'

const originalNodeEnv = process.env.NODE_ENV
const originalPublicAppUrl = process.env.PUBLIC_APP_URL

afterEach(() => {
  restoreEnvironment('NODE_ENV', originalNodeEnv)
  restoreEnvironment('PUBLIC_APP_URL', originalPublicAppUrl)
})

describe('HTTP security boundary', () => {
  it('trusts forwarded client IP only from explicitly configured production proxies', () => {
    expect(resolveClientIp('127.0.0.1', '203.0.113.8', { NODE_ENV: 'production' })).toBe('127.0.0.1')
    expect(resolveClientIp('::ffff:127.0.0.1', '203.0.113.8', {
      NODE_ENV: 'production',
      TRUSTED_PROXY_ADDRESSES: '127.0.0.1,::1',
    })).toBe('203.0.113.8')
    expect(() => resolveTrustedProxyAddresses({ TRUSTED_PROXY_ADDRESSES: '127.0.0.1,not-an-ip' }))
      .toThrow('TRUSTED_PROXY_ADDRESSES must be a comma-separated list of IP addresses')
  })

  it.each([
    ['0:0:0:0:0:0:0:1', '::1'],
    ['2001:0DB8:0:0:0:0:0:1', '2001:db8::1'],
    ['0:0:0:0:0:ffff:7f00:1', '127.0.0.1'],
    ['::ffff:127.0.0.1', '::ffff:7f00:1'],
    ['fe80:0:0:0:0:0:0:1%eth0', 'fe80::1%eth0'],
  ])('matches equivalent proxy addresses (%s and %s)', (configured, remote) => {
    const environment = { NODE_ENV: 'production', TRUSTED_PROXY_ADDRESSES: configured }
    expect(resolveClientIp(remote, '203.0.113.8', environment)).toBe('203.0.113.8')
    expect(resolveClientIp('2001:db8::2', '203.0.113.8', environment)).toBe('2001:db8::2')
  })

  it('recognizes expanded IPv6 and hexadecimal mapped loopback addresses', () => {
    expect(isLoopbackIpAddress('0:0:0:0:0:0:0:1')).toBe(true)
    expect(isLoopbackIpAddress('::ffff:7f00:1')).toBe(true)
    expect(isLoopbackIpAddress('2001:db8::1')).toBe(false)
    expect(resolveClientIp('fe80::1%eth1', '203.0.113.8', {
      NODE_ENV: 'production', TRUSTED_PROXY_ADDRESSES: 'fe80::1%eth0',
    })).toBe('fe80::1%eth1')
  })

  it('rejects a syntactically valid but unconfigured production Host', async () => {
    process.env.NODE_ENV = 'production'
    process.env.PUBLIC_APP_URL = 'https://app.example.test'

    const decision = inspectIncomingRequest(incomingGet('/api/health/live', 'evil.example.test'))
    expect(decision.allowed).toBe(false)
    if (!decision.allowed) {
      expect(decision.response.status).toBe(400)
      await expect(decision.response.json()).resolves.toMatchObject({ code: 'invalid_request' })
    }
    expect(inspectIncomingRequest(incomingGet('/api/health/live', 'app.example.test')).allowed).toBe(true)
  })

  it('allows only direct loopback health probes to use a loopback Host in production', () => {
    process.env.NODE_ENV = 'production'
    process.env.PUBLIC_APP_URL = 'https://app.example.test'

    for (const path of ['/api/health', '/api/health/live', '/api/health/ready']) {
      expect(inspectIncomingRequest(incomingGet(path, '127.0.0.1:3001', '127.0.0.1')).allowed).toBe(true)
    }
    expect(inspectIncomingRequest(incomingGet('/api/data', '127.0.0.1:3001', '127.0.0.1')).allowed).toBe(false)
    expect(inspectIncomingRequest(incomingGet('/api/health', '127.0.0.1:3001', '203.0.113.8')).allowed).toBe(false)
    expect(inspectIncomingRequest(incomingGet(
      '/api/health',
      '127.0.0.1:3001',
      '127.0.0.1',
      { 'x-forwarded-for': '203.0.113.8' },
    )).allowed).toBe(false)
  })

  it('allows a saved workspace request identifier through the actual HTTP query boundary', () => {
    const url = '/api/user/workspace-assistant?profile_id=p1&task=comparison&request_id=11111111-1111-4111-8111-111111111111'
    expect(inspectIncomingRequest(incomingGet(url, 'localhost:3001', '127.0.0.1')).allowed).toBe(true)
    expect(inspectIncomingRequest(incomingGet(`${url}&request_id=duplicate`, 'localhost:3001', '127.0.0.1')).allowed).toBe(false)
  })

  it('allows admin user profile pagination query parameters and rejects unknown keys', async () => {
    const allowed = inspectIncomingRequest(incomingGet(
      '/api/admin/users?user_id=user-1&profile_page=2&profile_page_size=100',
      'localhost:3001',
      '127.0.0.1',
    ))
    expect(allowed.allowed).toBe(true)

    const rejected = inspectIncomingRequest(incomingGet(
      '/api/admin/users?user_id=user-1&profile_limit=100',
      'localhost:3001',
      '127.0.0.1',
    ))
    expect(rejected.allowed).toBe(false)
    if (!rejected.allowed) {
      expect(rejected.response.status).toBe(400)
      await expect(rejected.response.json()).resolves.toMatchObject({ code: 'invalid_request' })
    }
  })

  it.each([
    'page=1&page_size=25&from=2026-11-01T00%3A00%3A00.000Z',
    new URLSearchParams({ page: '2', page_size: '50', from: '2026-11-01T00:00:00.000Z', to: '2026-11-17T00:00:00.000Z',
      status: 'succeeded', user_id: 'user-1', provider: '测试服务商', model: 'test-model' }).toString(),
    'id=attempt-1',
  ])('allows AI usage list, filter, pagination and detail queries through the HTTP boundary (%s)', (query) => {
    expect(inspectIncomingRequest(incomingGet(`/api/admin/ai-usage?${query}`, 'localhost:3001')).allowed).toBe(true)
  })

  it.each(['page=1&unexpected=true', 'page=1&page=2', 'id=attempt-1&id=attempt-2'])('rejects unknown or duplicate AI usage query parameters (%s)', async (query) => {
    const decision = inspectIncomingRequest(incomingGet(`/api/admin/ai-usage?${query}`, 'localhost:3001'))
    expect(decision.allowed).toBe(false)
    if (!decision.allowed) {
      expect(decision.response.status).toBe(400)
      await expect(decision.response.json()).resolves.toMatchObject({ code: 'invalid_request' })
    }
  })

  it.each(Object.keys(operationsCohortLabels) as OperationsCohort[])('allows overview user lists through the HTTP boundary (%s)', (cohort) => {
    const target = operationsUsersPath(createOperationsOverview(), cohort, cohort === 'failed' ? 'optimizer_runtime_error' : undefined)
    const url = new URL(`/api${target}`, 'http://localhost:3001')
    url.searchParams.set('page', '1')
    url.searchParams.set('page_size', '25')
    url.searchParams.set('search', '')
    url.searchParams.set('status', 'all')
    expect(inspectIncomingRequest(incomingGet(`${url.pathname}${url.search}`, url.host)).allowed).toBe(true)
    url.searchParams.append('observed_at', new Date().toISOString())
    expect(inspectIncomingRequest(incomingGet(`${url.pathname}${url.search}`, url.host)).allowed).toBe(false)
  })

  it.each([
    ['GET', '/api/announcement?page=1'],
    ['GET', '/api/announcement?page=2&announcement_id=%E5%85%AC%E5%91%8A%2F21'],
    ['GET', '/api/user/announcements?page=1'],
    ['GET', '/api/user/announcements?page=2&announcement_id=popup-21&unread_only=1'],
    ['PATCH', '/api/user/announcements?page=2&announcement_id=popup-21&unread_only=1'],
  ])('allows announcement feed requests through the HTTP boundary (%s %s)', (method, target) => {
    const request = incomingGet(target, 'localhost:3001', '127.0.0.1', { 'content-type': 'application/json' })
    request.method = method
    expect(inspectIncomingRequest(request).allowed).toBe(true)
  })

  it.each(['/api/announcement', '/api/user/announcements'])('rejects unknown and duplicate announcement query parameters (%s)', async (path) => {
    for (const query of ['page=1&unknown=value', 'page=1&page=2']) {
      const decision = inspectIncomingRequest(incomingGet(`${path}?${query}`, 'localhost:3001'))
      expect(decision.allowed).toBe(false)
      if (!decision.allowed) {
        expect(decision.response.status).toBe(400)
        await expect(decision.response.json()).resolves.toMatchObject({ code: 'invalid_request' })
      }
    }
  })

  it.each(['profile_id=profile-1', 'profile_id=profile-1&training_costs=latest'])(
    'allows saved-result reads through the HTTP boundary (%s)', (query) => {
      expect(inspectIncomingRequest(incomingGet(`/api/user/results/result-1?${query}`, 'localhost:3001')).allowed).toBe(true)
    },
  )

  it.each([
    '/api/user/results/result-1?profile_id=profile-1&unexpected=true',
    '/api/user/results/result-1?profile_id=profile-1&training_costs=latest&training_costs=latest',
    '/api/user/results/result-1?profile_id=profile-1&profile_id=profile-2&training_costs=latest',
    '/api/user/results?profile_id=profile-1&scope=active&training_costs=latest',
  ])('rejects unsupported or duplicate saved-result query parameters (%s)', async (target) => {
    const decision = inspectIncomingRequest(incomingGet(target, 'localhost:3001'))
    expect(decision.allowed).toBe(false)
    if (!decision.allowed) {
      expect(decision.response.status).toBe(400)
      await expect(decision.response.json()).resolves.toMatchObject({ code: 'invalid_request' })
    }
  })

  it('allows the public service status endpoint without query parameters', () => {
    expect(inspectIncomingRequest(incomingGet('/api/status', 'localhost:3001', '127.0.0.1')).allowed).toBe(true)
    expect(inspectIncomingRequest(incomingGet('/api/status?unexpected=true', 'localhost:3001', '127.0.0.1')).allowed).toBe(false)
  })

  it('ships a strict-style report-only policy during inline-style migration', () => {
    const response = applyHttpSecurityHeaders(new Response('ok'), true)

    expect(response.headers.get('Content-Security-Policy')).toContain("style-src 'self' 'unsafe-inline'")
    expect(response.headers.get('Content-Security-Policy-Report-Only')).toContain("style-src 'self'")
    expect(response.headers.get('Content-Security-Policy-Report-Only')).not.toContain("style-src 'self' 'unsafe-inline'")
    expect(response.headers.get('Strict-Transport-Security')).toContain('max-age=31536000')
  })
})

function incomingGet(
  target: string,
  host: string,
  remoteAddress = '203.0.113.8',
  additionalHeaders: Record<string, string> = {},
): IncomingMessage {
  return {
    method: 'GET',
    url: target,
    headers: { host, ...additionalHeaders },
    rawHeaders: ['Host', host],
    socket: { remoteAddress },
  } as IncomingMessage
}

function restoreEnvironment(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name]
  else process.env[name] = value
}
