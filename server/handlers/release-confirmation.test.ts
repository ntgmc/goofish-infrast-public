import type { ChangelogItem } from '../../src/lib/changelog-contract'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  createWebsiteNotificationEvent: vi.fn(),
  releaseItems: ['新增批量操作', '修复登录异常'] as ChangelogItem[],
  getValidatedJson: vi.fn(),
}))

vi.mock('../../src/lib/build-meta', () => ({
  APP_BUILD_META: { frontend_version: '2.1.0', backend_version: '2.1.0', source_mode: 'full', git_sha: 'a'.repeat(40) },
}))
vi.mock('../../src/lib/changelog', () => ({
  CHANGELOG_RELEASES: [{
    id: 'release-2.1.0',
    version: '2.1.0',
    displayVersion: '2.1.0 正式版',
    releasedAt: '2026-08-04T08:00:00.000Z',
    kind: 'release',
    sections: [{ id: 'feature', kind: 'feature', items: mocks.releaseItems }],
  }],
}))
vi.mock('../security/request-policy', () => ({ requestSchemas: { releaseConfirmation: {} } }))
vi.mock('../security/request-validation', () => ({ getValidatedJson: mocks.getValidatedJson }))
vi.mock('../storage/website-notification-event-store', () => ({
  WebsiteNotificationEventConflictError: class WebsiteNotificationEventConflictError extends Error {},
  createWebsiteNotificationEvent: mocks.createWebsiteNotificationEvent,
}))

import handler from './release-confirmation'

const token = 'release-confirmation-token-at-least-32-bytes'
const originalToken = process.env.WEBSITE_RELEASE_CONFIRMATION_TOKEN
const originalPublicAppUrl = process.env.PUBLIC_APP_URL

beforeEach(() => {
  vi.clearAllMocks()
  mocks.releaseItems.splice(0, mocks.releaseItems.length, '新增批量操作', '修复登录异常')
  process.env.WEBSITE_RELEASE_CONFIRMATION_TOKEN = token
  process.env.PUBLIC_APP_URL = 'https://example.test'
  mocks.getValidatedJson.mockResolvedValue({ version: '2.1.0', git_sha: 'a'.repeat(40) })
  mocks.createWebsiteNotificationEvent.mockResolvedValue({
    created: true,
    event: { id: 'release:2.1.0' },
  })
})

afterEach(() => {
  restoreEnvironment('WEBSITE_RELEASE_CONFIRMATION_TOKEN', originalToken)
  restoreEnvironment('PUBLIC_APP_URL', originalPublicAppUrl)
})

describe('release confirmation handler', () => {
  it('creates an event only for the deployed public changelog release', async () => {
    const response = await handler(request())

    expect(response.status).toBe(201)
    expect(mocks.createWebsiteNotificationEvent).toHaveBeenCalledWith({
      id: 'release:2.1.0',
      type: 'release.published',
      title: '2.1.0 正式版',
      summary: '新增批量操作；修复登录异常',
      url: 'https://example.test/v2?section=updates#release-release-2.1.0',
      published_at: '2026-08-04T08:00:00.000Z',
      version: '2.1.0',
    })
    await expect(response.json()).resolves.toEqual({ ok: true, created: true, event_id: 'release:2.1.0' })
  })

  it('uses structured item text in release events without leaking decision metadata', async () => {
    mocks.releaseItems.splice(0, mocks.releaseItems.length, { text: '修正宿舍排班约束。', tags: ['optimizer'],
      actions: [{ type: 'regenerate_schedule', scope: '宿舍床位不足的排班' }] })
    expect((await handler(request())).status).toBe(201)
    expect(mocks.createWebsiteNotificationEvent.mock.calls[0][0].summary).toBe('修正宿舍排班约束。')
  })

  it('limits Unicode release summaries to the event storage bound', async () => {
    mocks.releaseItems.splice(0, mocks.releaseItems.length, '😀'.repeat(251))
    expect((await handler(request())).status).toBe(201)
    expect(mocks.createWebsiteNotificationEvent.mock.calls[0][0].summary).toBe('😀'.repeat(250))
  })

  it('returns an idempotent success when the release event already exists unchanged', async () => {
    mocks.createWebsiteNotificationEvent.mockResolvedValue({
      created: false,
      event: { id: 'release:2.1.0' },
    })

    const response = await handler(request())

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({ created: false })
  })

  it.each([['2.0.9', 'a'], ['2.1.0', 'b']])('rejects a mismatched deployment %s/%s', async (version, sha) => {
    mocks.getValidatedJson.mockResolvedValue({ version, git_sha: sha.repeat(40) })

    const response = await handler(request())

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ code: 'deployed_release_mismatch' })
    expect(mocks.createWebsiteNotificationEvent).not.toHaveBeenCalled()
  })

  it('requires an independent release confirmation token', async () => {
    const response = await handler(request('Bearer wrong-token'))

    expect(response.status).toBe(401)
    expect(mocks.getValidatedJson).not.toHaveBeenCalled()
  })
})

function request(authorization = `Bearer ${token}`): Request {
  return new Request('https://example.test/api/internal/releases/confirm', {
    method: 'POST',
    headers: { Authorization: authorization, 'Content-Type': 'application/json' },
    body: JSON.stringify({ version: '2.1.0', git_sha: 'a'.repeat(40) }),
  })
}

function restoreEnvironment(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name]
  else process.env[name] = value
}
