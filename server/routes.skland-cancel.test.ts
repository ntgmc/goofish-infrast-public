import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  profile: { id: 'profile-1', status: 'active', skland_pending_binding: null as null | { confirmation_id: string } },
  freePending: new Set<string>(),
  lifetimePending: new Set<string>(),
}))

vi.mock('./handlers/user-auth', async (original) => ({
  ...await original<typeof import('./handlers/user-auth')>(),
  requireUserSession: async () => ({ user: { id: 'user-1' } }),
}))
vi.mock('./storage/user-store', async (original) => ({
  ...await original<typeof import('./storage/user-store')>(),
  getProfileForUser: async () => state.profile,
  deleteFreePreviewPendingClaim: async (userId: string, pendingId: string) => state.freePending.delete(`${userId}:${pendingId}`),
  deleteLifetimeVoucherPendingBinding: async (userId: string, pendingId: string) => state.lifetimePending.delete(`${userId}:${pendingId}`),
}))
vi.mock('./storage/postgres', async (original) => ({
  ...await original<typeof import('./storage/postgres')>(),
  withTransaction: async (work: (client: unknown) => Promise<unknown>) => work({ query: async () => ({ rows: [{ record_json: state.profile }] }) }),
}))
vi.mock('./storage/cdk-redemption', async (original) => ({
  ...await original<typeof import('./storage/cdk-redemption')>(),
  saveProfileInTransaction: async (_client: unknown, profile: typeof state.profile) => { state.profile = profile },
}))
vi.mock('./security/layered-auth-rate-limit', async (original) => ({
  ...await original<typeof import('./security/layered-auth-rate-limit')>(),
  reserveSklandAttemptLayered: async () => ({ allowed: true, attempt: { retainFailure() {} } }),
}))
vi.mock('./storage/inventory-store', async (original) => ({
  ...await original<typeof import('./storage/inventory-store')>(),
  getItemBalance: async () => 1,
}))
vi.mock('./storage/feature-settings-store', async (original) => ({
  ...await original<typeof import('./storage/feature-settings-store')>(),
  getSiteFeatureSettings: async () => ({}),
}))

import { createApiServer } from './http-server'
const server = createApiServer()
let baseUrl: string
beforeAll(async () => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
})
beforeEach(() => {
  state.profile = { id: 'profile-1', status: 'active', skland_pending_binding: { confirmation_id: 'pending-1' } }
  state.freePending.add('user-1:pending-1')
  state.lifetimePending.add('user-1:pending-1')
})

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

// Exercise the real body policy before the handler, including encrypted scan IDs.
describe('Skland local authorization HTTP routes', () => {
  it('returns no implicit region for overseas-only service and blocks discovery during a total outage', async () => {
    const realFetch = globalThis.fetch
    vi.stubEnv('SKLAND_CONNECTOR_GUANGZHOU_URL', 'https://guangzhou.test')
    vi.stubEnv('SKLAND_CONNECTOR_SEOUL_URL', 'https://seoul.test')
    vi.stubEnv('SKLAND_CONNECTOR_SEOUL_TOKEN', 'test-connector-token-with-at-least-32-characters')
    const probe = vi.fn(async () => Response.json({ ok: true, role: 'skland-connector' }))
    vi.stubGlobal('fetch', probe)
    const response = await realFetch(`${baseUrl}/api/skland/regions`)
    expect(await response.json()).toEqual({ regions: ['seoul'], default_region: null })
    expect(probe).toHaveBeenCalledTimes(1)
    vi.stubEnv('SKLAND_CONNECTOR_SEOUL_TOKEN', '')
    const outage = await realFetch(`${baseUrl}/api/skland/regions`)
    expect(outage.status).toBe(503)
    expect(outage.headers.get('cache-control')).toBe('no-store')
    expect(probe).toHaveBeenCalledTimes(1)
  })

  it.each(['', '/free-preview', '/lifetime-voucher'])('rejects new %s scans and credentials when the only connector is down', async (suffix) => {
    vi.stubEnv('SKLAND_CREDENTIAL_SECRET', 'test-secret-with-at-least-32-characters')
    vi.stubEnv('FREE_PREVIEW_UID_HASH_SECRET', 'test-uid-secret-with-at-least-32-characters')
    vi.stubEnv('SKLAND_CONNECTOR_GUANGZHOU_URL', 'https://down.test')
    vi.stubEnv('SKLAND_CONNECTOR_GUANGZHOU_TOKEN', 'test-connector-token-with-at-least-32-characters')
    const realFetch = globalThis.fetch
    const connector = vi.fn(async (_url: string) => new Response(null, { status: 503 }))
    vi.stubGlobal('fetch', connector)
    for (const region of ['guangzhou', undefined]) {
      for (const path of ['login/start', 'credential/preview']) {
        const response = await realFetch(`${baseUrl}/api/user/skland${suffix}/${path}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ region,
            ...(!suffix && { profile_id: 'profile-1' }), ...(path === 'credential/preview' && { credential_text: 'manual-skland-cred' }) }),
        })
        expect(response.status).toBe(503)
        expect(await response.json()).toMatchObject({ code: 'skland_connector_unavailable', recovery_action: 'retry' })
      }
    }
    expect(connector.mock.calls.every(([url]) => url.endsWith('/health/ready'))).toBe(true)
  })

  it.each(['', '/free-preview', '/lifetime-voucher'])('starts and polls %s locally in a standalone production deployment', async (suffix) => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('PUBLIC_APP_URL', baseUrl)
    vi.stubEnv('SKLAND_CREDENTIAL_SECRET', 'http-local-test-credential-secret-with-32-characters')
    vi.stubEnv('FREE_PREVIEW_UID_HASH_SECRET', 'http-local-test-uid-secret-with-32-characters')
    for (const name of ['SKLAND_CONNECTOR_URL', 'SKLAND_CONNECTOR_TOKEN', 'SKLAND_CONNECTOR_HANGZHOU_URL', 'SKLAND_CONNECTOR_HANGZHOU_TOKEN', 'SKLAND_CONNECTOR_GUANGZHOU_URL', 'SKLAND_CONNECTOR_GUANGZHOU_TOKEN', 'SKLAND_CONNECTOR_US_URL', 'SKLAND_CONNECTOR_US_TOKEN', 'SKLAND_CONNECTOR_SEOUL_URL', 'SKLAND_CONNECTOR_SEOUL_TOKEN']) vi.stubEnv(name, '')
    const realFetch = globalThis.fetch
    const upstream = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/gen_scan/')) return Response.json({ status: 0, msg: 'OK', data: { scanId: 'upstream-scan-id-'.repeat(8) } })
      return Response.json({ status: 0, data: {} })
    })
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => String(input).startsWith(baseUrl) ? realFetch(input, init) : init?.method === 'HEAD' ? Promise.resolve(new Response()) : upstream(input))
    vi.stubEnv('SKLAND_EGRESS_MODE', '')
    expect((await realFetch(`${baseUrl}/api/skland/regions`)).status).toBe(503)
    expect(upstream).not.toHaveBeenCalled()
    vi.stubEnv('SKLAND_EGRESS_MODE', 'local')
    const regions = await realFetch(`${baseUrl}/api/skland/regions`)
    expect(regions.status).toBe(200)
    expect(await regions.json()).toEqual({ regions: ['local'], default_region: 'local' })
    const profilePayload = suffix ? {} : { profile_id: 'profile-1' }
    const post = (path: string, body: unknown) => realFetch(`${baseUrl}/api/user/skland${suffix}/${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    const started = await post('login/start', { ...profilePayload, region: 'local' })
    expect(started.status).toBe(200)
    const { scan_id: scanId } = await started.json() as { scan_id: string }
    expect(scanId.length).toBeGreaterThan(256)
    const poll = await post('login/complete', { ...profilePayload, scan_id: scanId })
    expect(poll.status).toBe(202)
    expect(await poll.json()).toMatchObject({ status: 'pending' })
    expect(upstream).toHaveBeenCalledTimes(2)
    expect((await post('login/start', { ...profilePayload, region: 'unknown' })).status).toBe(400)
    const unavailable = await post('login/start', { ...profilePayload, region: 'hangzhou' })
    expect(unavailable.status).toBe(503)
    expect(await unavailable.json()).toMatchObject({ code: 'skland_connector_unavailable', recovery_action: 'retry' })
    expect(upstream).toHaveBeenCalledTimes(2)
  })
})

describe('Skland cancellation HTTP routes', () => {
  it.each(['', '/free-preview', '/lifetime-voucher'])('routes %s cancellation to its handler and clears pending state', async (suffix) => {
    const path = `/api/user/skland${suffix}/pending/cancel`
    const response = await fetch(baseUrl + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pending_id: 'pending-1', ...(!suffix && { profile_id: 'profile-1' }) }),
    })
    expect(response.status).toBe(204)
    if (!suffix) expect(state.profile.skland_pending_binding).toBeNull()
    if (suffix === '/free-preview') expect(state.freePending.has('user-1:pending-1')).toBe(false)
    if (suffix === '/lifetime-voucher') expect(state.lifetimePending.has('user-1:pending-1')).toBe(false)
    const invalid = await fetch(baseUrl + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    })
    expect(invalid.status).toBe(400)
  })
})
