import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SITE_FEATURE_SETTINGS } from '../../src/lib/site-features'
import { SettingsConflictError } from '../storage/settings-conflict'

const mocks = vi.hoisted(() => ({ authenticateAdminRequest: vi.fn(), getSiteFeatureSettings: vi.fn(), saveFeatureTestPlans: vi.fn(), query: vi.fn() }))
vi.mock('./admin-auth', () => ({ authenticateAdminRequest: mocks.authenticateAdminRequest }))
vi.mock('../storage/feature-settings-store', () => ({ getSiteFeatureSettings: mocks.getSiteFeatureSettings, saveFeatureTestPlans: mocks.saveFeatureTestPlans }))
vi.mock('../storage/postgres', () => ({ query: mocks.query }))
import handler from './admin-feature-test-plans'

const settings = { ...DEFAULT_SITE_FEATURE_SETTINGS, revision: 2 }
const plan = { id: 'test', name: '功能测试', status: 'active', features: ['faq'], user_ids: ['alpha'] }
const account = { id: 'alpha', email: 'alpha@example.test', status: 'active' }
const request = (patch: object = {}) => new Request('http://localhost/api/admin/feature-test-plans', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ test_plans: [plan], expected_revision: 2, reason: '开放内测', ...patch }) })

beforeEach(() => {
  vi.resetAllMocks()
  mocks.authenticateAdminRequest.mockResolvedValue({ ok: true, username: 'admin' })
  mocks.getSiteFeatureSettings.mockResolvedValue(settings)
  mocks.saveFeatureTestPlans.mockResolvedValue({ ...settings, test_plans: [plan], revision: 3 })
  mocks.query.mockResolvedValue({ rows: [account] })
})

describe('admin feature test plans', () => {
  it('requires admin_manage for both account search and plan updates', async () => {
    mocks.authenticateAdminRequest.mockResolvedValue({ ok: false, response: new Response(null, { status: 403 }) })
    expect((await handler(new Request('http://localhost/api/admin/feature-test-plans?view=users&search=alpha'))).status).toBe(403)
    expect((await handler(request())).status).toBe(403)
    expect(mocks.authenticateAdminRequest).toHaveBeenCalledWith(expect.any(Request), 'admin_manage')
    expect(mocks.query).not.toHaveBeenCalled()
    expect(mocks.saveFeatureTestPlans).not.toHaveBeenCalled()
  })

  it('searches by email or ID with a supported page size and literal wildcard characters', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [account] }).mockResolvedValueOnce({ rows: [{ total: 26 }] })
    const response = await handler(new Request('http://localhost/api/admin/feature-test-plans?view=users&page=2&page_size=25&search=alpha%25_'))
    expect(response.status).toBe(200)
    expect(mocks.query).toHaveBeenNthCalledWith(1, expect.stringContaining('email ilike $1 or id ilike $1'), ['%alpha\\%\\_%', 25, 25])
    expect(await response.json()).toEqual({ accounts: [account], pagination: { page: 2, page_size: 25, total: 26, total_pages: 2 } })
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    for (const query of ['view=users&search=alpha&page_size=20', 'view=users&search=', `view=users&search=${'a'.repeat(101)}`]) {
      expect((await handler(new Request(`http://localhost/api/admin/feature-test-plans?${query}`))).status).toBe(400)
    }
  })

  it('keeps SQL-like search text in query parameters for both the results and count', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ total: 0 }] })
    const search = "x' OR 1=1 --\\%_"
    const response = await handler(new Request(`http://localhost/api/admin/feature-test-plans?view=users&search=${encodeURIComponent(search)}`))
    const pattern = "%x' OR 1=1 --\\\\\\%\\_%"
    expect(response.status).toBe(200)
    expect(mocks.query).toHaveBeenNthCalledWith(1,
      'select id, email, status from user_accounts where email ilike $1 or id ilike $1 order by email, id limit $2 offset $3',
      [pattern, 25, 0])
    expect(mocks.query).toHaveBeenNthCalledWith(2,
      'select count(*)::integer as total from user_accounts where email ilike $1 or id ilike $1', [pattern])
    expect(await response.json()).toEqual({ accounts: [], pagination: { page: 1, page_size: 25, total: 0, total_pages: 0 } })
  })

  it('converts legacy audiences without changing access and loads names for selected accounts', async () => {
    mocks.getSiteFeatureSettings.mockResolvedValue({ ...settings, rollouts: { faq: { mode: 'selected', user_ids: ['alpha'] } } })
    const response = await handler(new Request('http://localhost/api/admin/feature-test-plans'))
    expect(await response.json()).toMatchObject({ accounts: [account], settings: { revision: 2, test_plans: [{ id: 'legacy-faq', features: ['faq'], user_ids: ['alpha'], status: 'active' }] } })
  })

  it('preserves ordinary saves and rejects unknown accounts and invalid requests', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [] })
    expect((await handler(request())).status).toBe(400)
    expect(mocks.saveFeatureTestPlans).not.toHaveBeenCalled()
    expect((await handler(request())).status).toBe(200)
    expect(mocks.saveFeatureTestPlans).toHaveBeenCalledWith([plan], 2, expect.objectContaining({ actorUsername: 'admin', reason: '开放内测' }), undefined)
    expect((await handler(request({ reason: '' }))).status).toBe(400)
    expect((await handler(request({ features: settings.features }))).status).toBe(400)
    expect((await handler(request({ test_plans: [{ ...plan, features: ['registration'] }] }))).status).toBe(400)
  })

  it('only opens features restricted by active plans in the same save', async () => {
    expect((await handler(request({ enable_features: ['faq'] }))).status).toBe(200)
    expect(mocks.saveFeatureTestPlans).toHaveBeenCalledWith([plan], 2, expect.objectContaining({ reason: '开放内测' }), ['faq'])
    mocks.saveFeatureTestPlans.mockClear()
    for (const patch of [
      { enable_features: ['ai_credits'] },
      { enable_features: ['registration'] },
      { enable_features: ['unknown'] },
      { enable_features: ['faq'], test_plans: [{ ...plan, status: 'paused' }] },
      { enable_features: ['faq'], test_plans: [{ ...plan, status: 'released' }] },
    ]) expect((await handler(request(patch))).status).toBe(400)
    expect(mocks.saveFeatureTestPlans).not.toHaveBeenCalled()
  })

  it('returns a revision conflict without reporting success', async () => {
    mocks.saveFeatureTestPlans.mockRejectedValue(new SettingsConflictError())
    const response = await handler(request())
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ code: 'settings_conflict' })
  })
})
