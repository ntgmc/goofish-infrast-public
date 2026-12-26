import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSklandConnectorServer } from './skland-connector'
import { SKLAND_REGIONS } from '../src/lib/skland-region'
import { fetchSkland, getSklandConnectorConfiguration, getSklandRegionOptions, isSklandConnectorReady, resolveSklandBindingRegion, SklandConnectorError } from './skland-transport'
import { createHypergryphScan, getScanCode, getHypergryphTokenByScanCode, getCredByHypergryphToken, SklandClient, SklandClientError } from './handlers/skland-client'

const TOKEN = 'connector-test-token-with-at-least-32-characters'
const realFetch = globalThis.fetch
let server: Server
let base: string
let upstream: ReturnType<typeof vi.fn<typeof fetch>>

beforeEach(async () => {
  server = createSklandConnectorServer(TOKEN)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  vi.stubEnv('SKLAND_CONNECTOR_URL', base)
  vi.stubEnv('SKLAND_CONNECTOR_TOKEN', TOKEN)
  upstream = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ code: 0, message: 'OK', data: {} }))
  vi.stubGlobal('fetch', vi.fn<typeof fetch>((input, init) => {
    if (String(input).startsWith(base)) return realFetch(input, init)
    return upstream(input, init)
  }))
})

afterEach(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

function relay(input: unknown, token = TOKEN) {
  return realFetch(`${base}/request`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  })
}

const signedRequest = { url: 'https://zonai.skland.com/api/v1/auth/refresh', method: 'GET', headers: { cred: 'user-cred' } }

describe('Skland connector isolation', () => {
  it('requires service authentication before forwarding or probing', async () => {
    expect((await relay(signedRequest, 'wrong-service-token')).status).toBe(401)
    expect((await realFetch(`${base}/health/ready`)).status).toBe(401)
    expect(upstream).not.toHaveBeenCalled()
  })

  it.each([
    { ...signedRequest, url: 'http://127.0.0.1:5432/' },
    { ...signedRequest, url: 'https://zonai.skland.com.evil.example/api/v1/auth/refresh' },
    { ...signedRequest, url: 'https://user:password@zonai.skland.com/api/v1/auth/refresh' },
    { ...signedRequest, url: 'https://zonai.skland.com/api/v1/user/delete' },
    { ...signedRequest, method: 'POST' },
    { ...signedRequest, body: 'GET body' },
    { ...signedRequest, headers: { host: 'evil.example' } },
    { ...signedRequest, headers: { authorization: 'must-not-forward' } },
  ])('rejects destinations, methods and headers outside the integration: %j', async (input) => {
    expect((await relay(input)).status).toBe(400)
    expect(upstream).not.toHaveBeenCalled()
  })

  it('limits the request body and rejects invalid JSON', async () => {
    expect((await relay({ ...signedRequest, body: 'x'.repeat(17 * 1024) })).status).toBe(413)
    const invalid = await realFetch(`${base}/request`, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}` }, body: '{' })
    expect(invalid.status).toBe(400)
    expect(upstream).not.toHaveBeenCalled()
  })

  it('preserves upstream error status and retry information without forwarding cookies', async () => {
    upstream.mockResolvedValue(Response.json({ code: 429, message: 'retry' }, { status: 429, headers: { 'Retry-After': '60', 'Set-Cookie': 'private=value' } }))
    const response = await fetchSkland(signedRequest.url, signedRequest)
    expect(response.status).toBe(429)
    expect(response.headers.get('Retry-After')).toBe('60')
    expect(response.headers.get('Set-Cookie')).toBeNull()
    await expect(response.json()).resolves.toEqual({ code: 429, message: 'retry' })
    expect(upstream).toHaveBeenCalledWith(signedRequest.url, expect.objectContaining({ redirect: 'error', headers: { cred: 'user-cred' } }))
  })

  it('fails closed on connector authentication failure without invalidating personal credentials', async () => {
    vi.stubEnv('SKLAND_CONNECTOR_TOKEN', 'different-connector-token-with-32-characters')
    await expect(new SklandClient('valid-user-cred').getArknightsBindings()).rejects.toMatchObject({
      code: 'request_failed', publicCode: 'skland_connector_unavailable', httpStatus: 503,
    })
    expect(upstream).not.toHaveBeenCalled()
  })

  it('still identifies a genuine upstream credential failure', async () => {
    upstream.mockImplementation(async () => Response.json({ message: 'invalid credential' }, { status: 401 }))
    await expect(new SklandClient('expired-user-cred').getArknightsBindings()).rejects.toBeInstanceOf(SklandClientError)
    await expect(new SklandClient('expired-user-cred').getArknightsBindings()).rejects.toMatchObject({ code: 'credential_invalid' })
  })

  it('returns a sanitized failure and never retries from the API when upstream access fails', async () => {
    upstream.mockRejectedValue(new Error('private credential details'))
    const response = await relay(signedRequest)
    expect(response.status).toBe(502)
    expect(await response.text()).not.toContain('private')
    await expect(fetchSkland(signedRequest.url, signedRequest)).rejects.toBeInstanceOf(SklandConnectorError)
    expect(upstream).toHaveBeenCalledTimes(2)
  })
})

describe('Skland login and import transport', () => {
  it.each(SKLAND_REGIONS)('routes every login and data endpoint through %s with signed headers intact', async (region) => {
    if (region === 'local') {
      vi.stubEnv('NODE_ENV', 'production')
      vi.stubEnv('SKLAND_EGRESS_MODE', 'local')
      vi.stubEnv('SKLAND_CONNECTOR_URL', '')
      vi.stubEnv('SKLAND_CONNECTOR_TOKEN', '')
    } else if (region !== 'hangzhou') {
      vi.stubEnv(`SKLAND_CONNECTOR_${region.toUpperCase()}_URL`, base)
      vi.stubEnv(`SKLAND_CONNECTOR_${region.toUpperCase()}_TOKEN`, TOKEN)
      vi.stubEnv('SKLAND_CONNECTOR_URL', 'http://127.0.0.1:1')
    }
    upstream.mockImplementation(async (input) => {
      const path = new URL(String(input)).pathname
      const data: Record<string, unknown> = {
        '/general/v1/gen_scan/login': { status: 0, msg: 'OK', data: { scanId: 'scan-id' } },
        '/general/v1/scan_status': { status: 0, data: { scanCode: 'scan-code' } },
        '/user/auth/v1/token_by_scan_code': { status: 0, msg: 'OK', data: { token: 'account-token' } },
        '/user/oauth2/v2/grant': { msg: 'OK', data: { code: 'grant-code' } },
        '/api/v1/user/auth/generate_cred_by_code': { message: 'OK', data: { cred: 'user-cred' } },
        '/api/v1/auth/refresh': { code: 0, message: 'OK', data: { token: 'signing-token' } },
        '/api/v1/game/player/binding': { code: 0, message: 'OK', data: { list: [{ appCode: 'arknights', bindingList: [{ uid: '123', nickName: 'test' }] }] } },
      }
      return Response.json(data[path] ?? { code: 0, message: 'OK', data: {} })
    })
    expect((await createHypergryphScan(region)).scanId).toBe('scan-id')
    expect(await getScanCode('scan-id', region)).toBe('scan-code')
    expect(await getHypergryphTokenByScanCode('scan-code', region)).toBe('account-token')
    expect(await getCredByHypergryphToken('account-token', region)).toBe('user-cred')
    const client = new SklandClient('user-cred', region)
    expect(await client.getArknightsBindings()).toMatchObject([{ uid: '123' }])
    await client.getGamePlayerInfo('123')
    await client.getCultivatePlayer('123')
    await client.getCultivateInfo()
    await client.getCultivateCharacter('connector-test-character')
    await client.getAttendance('123')
    await client.attend('123')
    await client.getEndfieldRoles()
    const role = { gameId: 3, roleId: '456', serverId: '1', nickname: '管理员', serverName: '官服' }
    await client.getEndfieldAttendance(role)
    await client.attendEndfield(role)
    expect(upstream).toHaveBeenCalledTimes(16)
    const paths = upstream.mock.calls.map(([input]) => new URL(String(input)).pathname)
    expect(new Set(paths).size).toBe(13)
    expect(upstream.mock.calls.find(([input]) => String(input).includes('/game/player/info'))?.[1]).toMatchObject({
      headers: { cred: 'user-cred', token: 'signing-token', sign: expect.any(String) }, redirect: 'error',
    })
    const outgoing = vi.mocked(globalThis.fetch).mock.calls.filter(([input]) => String(input).startsWith(base))
    expect(outgoing).toHaveLength(region === 'local' ? 0 : 16)
    const attendanceRequest = upstream.mock.calls.find(([input, init]) => String(input).includes('/game/attendance') && init?.method === 'POST')?.[1]
    expect(attendanceRequest).toMatchObject({ method: 'POST', body: JSON.stringify({ gameId: 1, uid: '123' }) })
    expect(new Headers(attendanceRequest?.headers).get('content-type')).toBe('application/json')
    expect(new Headers(attendanceRequest?.headers).get('sign')).toBeTruthy()
    const endfield = upstream.mock.calls.filter(([input]) => String(input).includes('/endfield/attendance'))
    expect(endfield.map(([, init]) => init?.method)).toEqual(['GET', 'POST'])
    for (const [, init] of endfield) {
      expect(new Headers(init?.headers).get('sk-game-role')).toBe('3_456_1')
      expect(new Headers(init?.headers).get('sign')).toBeTruthy()
      expect(new Headers(init?.headers).get('cred')).toBe('user-cred')
    }
    expect(endfield[1][1]?.body).toBe('')
    expect(new Headers(endfield[1][1]?.headers).get('origin')).toBe('https://game.skland.com')
    expect(outgoing.every(([input]) => String(input) === `${base}/request`)).toBe(true)
  })
})

describe('Endfield binding discovery', () => {
  const role = { serverId: '1', serverName: '官服', roleId: '456', nickname: '管理员' }
  it.each([
    { list: [], expected: [] },
    { list: [{ appCode: 'arknights', bindingList: [{ uid: '123' }] }], expected: [] },
    { list: [{ appCode: 'endfield', bindingList: [{ gameId: 3, roles: [role, role, { ...role, roleId: 'banned', isBanned: true }] }, { gameId: 3, isDelete: true, roles: [{ ...role, roleId: 'deleted' }] }] }], expected: [{ gameId: 3, ...role }] },
  ])('discovers only usable distinct Endfield roles: %j', async ({ list, expected }) => {
    upstream.mockImplementation(async (input) => Response.json({ code: 0, message: 'OK', data: String(input).includes('/binding') ? { list } : { token: 'signing-token' } }))
    expect(await new SklandClient('user-cred').getEndfieldRoles()).toEqual(expected)
  })
  it('does not treat malformed role data as an unbound account', async () => {
    upstream.mockImplementation(async (input) => Response.json({ code: 0, message: 'OK', data: String(input).includes('/binding') ? { list: [{ appCode: 'endfield', bindingList: [{ gameId: 3 }] }] } : { token: 'signing-token' } }))
    await expect(new SklandClient('user-cred').getEndfieldRoles()).rejects.toMatchObject({ code: 'request_failed' })
  })
})

describe('Skland connector region routing', () => {
  it('keeps concurrent requests on their selected connectors', async () => {
    vi.stubEnv('SKLAND_CONNECTOR_GUANGZHOU_URL', 'https://guangzhou.example.test')
    vi.stubEnv('SKLAND_CONNECTOR_GUANGZHOU_TOKEN', 'guangzhou-token-with-at-least-32-characters')
    const calls: { url: string; auth: string | null }[] = []
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      calls.push({ url, auth: new Headers(init.headers).get('Authorization') })
      await Promise.resolve()
      return Response.json({}, { headers: { 'X-Skland-Upstream': 'true' } })
    })
    await Promise.all([fetchSkland(signedRequest.url, signedRequest, 'hangzhou'), fetchSkland(signedRequest.url, signedRequest, 'guangzhou')])
    expect(calls).toEqual([
      { url: `${base}/request`, auth: `Bearer ${TOKEN}` },
      { url: 'https://guangzhou.example.test/request', auth: 'Bearer guangzhou-token-with-at-least-32-characters' },
    ])
  })

  it('never uses Hangzhou or direct egress when Guangzhou is missing or broken', async () => {
    await expect(new SklandClient('cred', 'guangzhou').getArknightsBindings()).rejects.toMatchObject({ code: 'request_failed', publicCode: 'skland_connector_unavailable' })
    expect(globalThis.fetch).not.toHaveBeenCalled()
    vi.stubEnv('SKLAND_CONNECTOR_GUANGZHOU_URL', base)
    vi.stubEnv('SKLAND_CONNECTOR_GUANGZHOU_TOKEN', 'incorrect-token-with-at-least-32-characters')
    await expect(new SklandClient('cred', 'guangzhou').getArknightsBindings()).rejects.toMatchObject({ code: 'request_failed', publicCode: 'skland_connector_unavailable' })
    expect(upstream).not.toHaveBeenCalled()
    expect(vi.mocked(globalThis.fetch).mock.calls).toHaveLength(1)
  })

  it('preserves a healthy saved region and never defaults credentials to a foreign connector', async () => {
    for (const region of ['GUANGZHOU', 'SEOUL', 'US']) {
      vi.stubEnv(`SKLAND_CONNECTOR_${region}_URL`, base)
      vi.stubEnv(`SKLAND_CONNECTOR_${region}_TOKEN`, TOKEN)
    }
    expect(await getSklandRegionOptions()).toEqual({ regions: ['guangzhou', 'hangzhou', 'seoul', 'us'], default_region: 'guangzhou' })
    for (const region of ['hangzhou', 'seoul', 'us'] as const) expect(await resolveSklandBindingRegion(region)).toBe(region)
    vi.stubEnv('SKLAND_CONNECTOR_GUANGZHOU_TOKEN', '')
    expect(await resolveSklandBindingRegion()).toBe('hangzhou')
    vi.stubEnv('SKLAND_CONNECTOR_TOKEN', '')
    expect(await getSklandRegionOptions()).toEqual({ regions: ['seoul', 'us'], default_region: null })
    await expect(resolveSklandBindingRegion('hangzhou')).rejects.toBeInstanceOf(SklandConnectorError)
    await expect(resolveSklandBindingRegion()).rejects.toBeInstanceOf(SklandConnectorError)
    vi.stubEnv('SKLAND_CONNECTOR_URL', '')
    vi.stubEnv('SKLAND_CONNECTOR_GUANGZHOU_URL', '')
    expect(() => new SklandClient('cred')).toThrow(SklandConnectorError)
    expect(upstream.mock.calls.every(([, init]) => init?.method === 'HEAD')).toBe(true)
  })

  it('reports ready when Guangzhou works while Hangzhou is unreachable', async () => {
    vi.stubEnv('SKLAND_CONNECTOR_GUANGZHOU_URL', base)
    vi.stubEnv('SKLAND_CONNECTOR_GUANGZHOU_TOKEN', TOKEN)
    vi.stubEnv('SKLAND_CONNECTOR_URL', 'http://127.0.0.1:1')
    const previous = globalThis.fetch
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      if (String(url).startsWith('http://127.0.0.1:1/')) return Promise.reject(new Error('Hangzhou down'))
      return previous(url, init)
    })
    expect(await isSklandConnectorReady()).toBe(true)
    expect(await getSklandRegionOptions()).toEqual({ regions: ['guangzhou'], default_region: 'guangzhou' })
    expect(await resolveSklandBindingRegion('hangzhou')).toBe('guangzhou')
    await expect(getScanCode('pending-scan', 'hangzhou')).rejects.toMatchObject({ publicCode: 'skland_connector_unavailable' })
    expect(upstream.mock.calls.every(([, init]) => init?.method === 'HEAD')).toBe(true)
  })
})

describe('Skland connector readiness', () => {
  it('probes both upstreams without credentials and coalesces cached status requests', async () => {
    const ready = await Promise.all([isSklandConnectorReady(), isSklandConnectorReady()])
    expect(ready).toEqual([true, true])
    expect(upstream).toHaveBeenCalledTimes(2)
    expect(upstream.mock.calls.map(([input]) => input)).toEqual(['https://as.hypergryph.com', 'https://zonai.skland.com'])
    expect(upstream.mock.calls.every(([, init]) => init?.method === 'HEAD' && !init.headers && !init.body)).toBe(true)
    expect(await isSklandConnectorReady()).toBe(true)
    expect(upstream).toHaveBeenCalledTimes(2)
  })

  it.each([429, 503])('reports unavailable when an upstream returns %i', async (status) => {
    upstream.mockResolvedValue(new Response(null, { status }))
    expect(await isSklandConnectorReady()).toBe(false)
  })

  it('reports unavailable on network failure', async () => {
    upstream.mockRejectedValue(new Error('network unavailable'))
    expect(await isSklandConnectorReady()).toBe(false)
  })

  it.each(['development', 'production'])('uses explicitly named local egress without a connector in %s', async (environment) => {
    vi.stubEnv('SKLAND_CONNECTOR_URL', '')
    vi.stubEnv('SKLAND_CONNECTOR_TOKEN', '')
    vi.stubEnv('NODE_ENV', environment)
    vi.stubEnv('SKLAND_EGRESS_MODE', 'local')
    expect(await getSklandRegionOptions()).toEqual({ regions: ['local'], default_region: 'local' })
    expect(getSklandConnectorConfiguration()).toBeNull()
    await fetchSkland(signedRequest.url, signedRequest)
    expect(upstream).toHaveBeenCalledWith(signedRequest.url, expect.objectContaining({ headers: signedRequest.headers, redirect: 'error' }))
    expect(() => getSklandConnectorConfiguration('hangzhou')).toThrow()
    expect(() => getSklandConnectorConfiguration('guangzhou')).toThrow()
  })

  it.each(['disabled', 'invalid', 'local'])('blocks conflicting remote settings in %s mode until restored', async mode => {
    vi.stubEnv('SKLAND_EGRESS_MODE', mode)
    expect(await getSklandRegionOptions()).toEqual({ regions: [], default_region: null })
    await expect(fetchSkland(signedRequest.url, signedRequest, 'hangzhou')).rejects.toBeInstanceOf(SklandConnectorError)
    expect(globalThis.fetch).not.toHaveBeenCalled()
    vi.stubEnv('SKLAND_EGRESS_MODE', 'remote')
    expect((await getSklandRegionOptions()).regions).toContain('hangzhou')
  })

  it('never switches a production API to direct egress on removal of its last connector', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('SKLAND_CONNECTOR_URL', '')
    vi.stubEnv('SKLAND_CONNECTOR_TOKEN', '')
    expect(await getSklandRegionOptions()).toEqual({ regions: [], default_region: null })
    await expect(fetchSkland(signedRequest.url, signedRequest)).rejects.toBeInstanceOf(SklandConnectorError)
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('checks local readiness with cached credential-free upstream probes', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 11_000)
    vi.stubEnv('SKLAND_CONNECTOR_URL', '')
    vi.stubEnv('SKLAND_CONNECTOR_TOKEN', '')
    expect(await isSklandConnectorReady()).toBe(true)
    expect(await isSklandConnectorReady()).toBe(true)
    expect(upstream).toHaveBeenCalledTimes(2)
    expect(upstream.mock.calls.every(([, init]) => init?.method === 'HEAD' && !init.headers && !init.body)).toBe(true)
  })

  it('never enables local egress for a configured or partially configured connector', async () => {
    await expect(fetchSkland(signedRequest.url, signedRequest, 'local')).rejects.toBeInstanceOf(SklandConnectorError)
    vi.stubEnv('SKLAND_CONNECTOR_TOKEN', '')
    expect(await getSklandRegionOptions()).toEqual({ regions: [], default_region: null })
    await expect(fetchSkland(signedRequest.url, signedRequest)).rejects.toBeInstanceOf(SklandConnectorError)
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it.each(['http://remote.example', 'https://user:pass@example.com', 'https://example.com/path', 'https://example.com/?token=secret'])('rejects unsafe connector configuration: %s', (url) => {
    vi.stubEnv('SKLAND_CONNECTOR_URL', url)
    expect(() => getSklandConnectorConfiguration()).toThrow()
  })
})
