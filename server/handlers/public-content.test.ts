import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PUBLIC_CONTENT_DRAFT, PUBLIC_CONTENT_DEFAULTS_REVISION, cloneDefaultPublicContentSettings } from '../../src/lib/public-content'

const auth = vi.hoisted(() => ({ authenticateAdminRequest: vi.fn() }))
const store = vi.hoisted(() => ({ getPublicContentSettings: vi.fn(), savePublicContentSettings: vi.fn() }))

vi.mock('./admin-auth', () => auth)
vi.mock('../storage/public-content-settings-store', () => store)

import adminHandler from './admin-public-content'
import siteHandler from './site-public-content'
import { SettingsConflictError } from '../storage/settings-conflict'

describe('public content handlers', () => {
  it('accepts per-plan purchase links and exposes them in public content', async () => {
    const draft = structuredClone(DEFAULT_PUBLIC_CONTENT_DRAFT)
    draft.pricing.plans.single_account_monthly.purchase_url = ' https://example.com/month '
    draft.pricing.plans.single_account_lifetime.purchase_url = 'https://example.com/lifetime'
    Object.assign(draft.pricing.plans.single_account_monthly, { qr_code_url: ' https://example.com/month-qr.png ' })
    draft.pricing.lifetime_upgrade.share_image_url = '/assets/purchase/upgrade.png'
    draft.cdk_purchase.share_image_url = 'https://example.com/general.png'
    draft.cdk_purchase.instructions = '  通过闲鱼订单领取 CDK。  '
    const response = await adminHandler(new Request('http://localhost/api/admin/public-content', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...draft, expected_revision: 3 }),
    }))
    expect(response.status).toBe(200)
    expect(store.savePublicContentSettings).toHaveBeenCalledWith(expect.objectContaining({
      pricing: expect.objectContaining({
        plans: expect.objectContaining({
          single_account_monthly: expect.objectContaining({ purchase_url: 'https://example.com/month' }),
          single_account_lifetime: expect.objectContaining({ purchase_url: 'https://example.com/lifetime' }),
        }),
      }),
    }), 3, expect.objectContaining({ actorUsername: 'publisher' }))
    store.getPublicContentSettings.mockResolvedValue({
      ...cloneDefaultPublicContentSettings(), ...store.savePublicContentSettings.mock.calls[0][0], revision: 4,
    })
    const publicResponse = await siteHandler(new Request('http://localhost/api/site/public-content'))
    const body = await publicResponse.json()
    expect(body.pricing.plans.single_account_monthly.purchase_url).toBe('https://example.com/month')
    expect(body.pricing.plans.single_account_lifetime.purchase_url).toBe('https://example.com/lifetime')
    expect(body.pricing.plans.single_account_monthly).not.toHaveProperty('qr_code_url')
    expect(body.pricing.lifetime_upgrade.share_image_url).toBe('/assets/purchase/upgrade.png')
    expect(body.cdk_purchase.share_image_url).toBe('https://example.com/general.png')
    expect(body.cdk_purchase.instructions).toBe('通过闲鱼订单领取 CDK。')
  })

  beforeEach(() => {
    const settings = cloneDefaultPublicContentSettings()
    auth.authenticateAdminRequest.mockReset().mockResolvedValue({ ok: true, username: 'publisher' })
    store.getPublicContentSettings.mockReset().mockResolvedValue({ ...settings, revision: 3 })
    store.savePublicContentSettings.mockReset().mockResolvedValue({ ...settings, revision: 4, updated_at: '2026-07-22T00:00:00.000Z' })
  })

  it('serves public content without authentication and disables caching', async () => {
    const response = await siteHandler(new Request('http://localhost/api/site/public-content'))
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    const body = await response.json()
    expect(body).toMatchObject({
      version: 1,
      defaults_revision: PUBLIC_CONTENT_DEFAULTS_REVISION,
      cdk_purchase: { xianyu_url: DEFAULT_PUBLIC_CONTENT_DRAFT.cdk_purchase.xianyu_url },
      qq_group: { number: '891655477' },
    })
    expect(body).not.toHaveProperty('revision')
    expect(auth.authenticateAdminRequest).not.toHaveBeenCalled()
  })

  it('returns a no-store 503 when public storage is unavailable', async () => {
    store.getPublicContentSettings.mockRejectedValue(new Error('offline'))
    const response = await siteHandler(new Request('http://localhost/api/site/public-content'))
    expect(response.status).toBe(503)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
  })

  it('authenticates admin reads and complete writes', async () => {
    const getResponse = await adminHandler(new Request('http://localhost/api/admin/public-content'))
    expect(getResponse.status).toBe(200)

    const putResponse = await adminHandler(jsonRequest({ ...DEFAULT_PUBLIC_CONTENT_DRAFT, expected_revision: 3 }))
    expect(putResponse.status).toBe(200)
    expect(store.savePublicContentSettings).toHaveBeenCalledWith(DEFAULT_PUBLIC_CONTENT_DRAFT, 3, expect.objectContaining({ actorUsername: 'publisher' }))
  })

  it('rejects unauthenticated and invalid admin writes', async () => {
    auth.authenticateAdminRequest.mockResolvedValueOnce({ ok: false, response: new Response(null, { status: 401 }) })
    expect((await adminHandler(new Request('http://localhost/api/admin/public-content'))).status).toBe(401)

    const invalid = structuredClone(DEFAULT_PUBLIC_CONTENT_DRAFT)
    invalid.cdk_purchase.xianyu_url = 'javascript:alert(1)'
    const invalidResponse = await adminHandler(jsonRequest({ ...invalid, expected_revision: 3 }))
    expect(invalidResponse.status).toBe(400)
    await expect(invalidResponse.json()).resolves.toMatchObject({ code: 'invalid_request', issues: expect.any(Array) })
    expect(store.savePublicContentSettings).not.toHaveBeenCalled()
  })

  it('returns a stable conflict and lets unexpected store failures propagate', async () => {
    store.savePublicContentSettings.mockRejectedValueOnce(new SettingsConflictError())
    const conflict = await adminHandler(jsonRequest({ ...DEFAULT_PUBLIC_CONTENT_DRAFT, expected_revision: 3 }))
    expect(conflict.status).toBe(409)
    await expect(conflict.json()).resolves.toMatchObject({ code: 'settings_conflict' })

    store.savePublicContentSettings.mockRejectedValueOnce(new Error('postgres password leaked'))
    await expect(adminHandler(jsonRequest({ ...DEFAULT_PUBLIC_CONTENT_DRAFT, expected_revision: 3 }))).rejects.toThrow('postgres password leaked')
  })
})

function jsonRequest(body: unknown): Request {
  return new Request('http://localhost/api/admin/public-content', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}
