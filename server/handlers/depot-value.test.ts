import { afterEach, expect, it, vi } from 'vitest'
import handler from './depot-value'
import { encryptSklandCredential, SklandClientError } from './skland-client'

const { usage, snapshot } = vi.hoisted(() => ({ usage: vi.fn(), snapshot: vi.fn() }))
vi.mock('../storage/tool-usage-store', () => ({ recordToolRun: usage }))
vi.mock('./user-auth', () => ({ requireUserSession: async () => ({ user: { id: 'user-1' }, profiles: [{ id: 'profile', status: 'active',
  skland_binding: { uid: 'fixture', encrypted_cred: encryptSklandCredential('fixture-credential') } }] }) }))
vi.mock('../feature-gate', () => ({ requireSiteFeatures: async () => null }))
vi.mock('../skland-snapshot', async (original) => ({ ...await original<typeof import('../skland-snapshot')>(),
  getSklandSnapshot: snapshot }))
vi.mock('./material-value', async load => ({ ...await load<typeof import('./material-value')>(),
  getYituliuPricing: async () => ({ status: 'fresh', prices: new Map(), fetched_at: null, age_ms: 0, snapshot_id: 'test', valuation_version: 'test' }) }))
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

it('values an authorized snapshot without a live metadata route', async () => {
  vi.stubEnv('SKLAND_CREDENTIAL_SECRET', 'depot-regression-fixture-secret')
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
  const fetchedAt = new Date().toISOString()
  snapshot.mockResolvedValueOnce({ inventory: { data: { items: [{ id: '4001', count: 10000 }] }, fetchedAt }, version: '1', errors: { inventory: '离线' } })
  const response = await handler(new Request('http://localhost/api/depot-value', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ source: 'skland', profile_id: 'profile', sample_consent: false }) }))
  expect(response.status).toBe(200)
  const result = await response.json()
  expect(result.warnings).toContain('离线')
  expect(result.imported_at).toBe(fetchedAt)
  expect(result.total_equivalent_sanity).toBeGreaterThan(0)
  expect(fetch).not.toHaveBeenCalled()
})

it.each(['credential', 'temporary', 'timeout', 'unknown'])('maps %s failures at the depot boundary', async (mode) => {
  vi.stubEnv('SKLAND_CREDENTIAL_SECRET', 'depot-regression-fixture-secret')
  snapshot.mockRejectedValueOnce(mode === 'timeout' ? new DOMException('timeout', 'TimeoutError')
    : mode === 'unknown' ? new Error('unexpected fixture failure')
      : new SklandClientError(mode === 'credential' ? 'credential_invalid' : 'request_failed', 'service unavailable'))
  const response = await handler(new Request('http://localhost/api/depot-value', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ source: 'skland', profile_id: 'profile', sample_consent: false }) }))
  expect(usage).toHaveBeenLastCalledWith(expect.objectContaining({ tool: 'depot_value', userId: 'user-1', outcome: 'failure' }))
  expect(response.status).toBe(mode === 'credential' ? 400 : mode === 'unknown' ? 500 : 503)
  expect(await response.json()).toMatchObject(mode === 'unknown' ? { error: 'Internal server error' }
    : { code: mode === 'credential' ? 'skland_credential_invalid' : 'skland_upstream_failed', action: mode === 'credential' ? 'rebind' : 'retry' })
})
