import { beforeEach, describe, expect, it, vi } from 'vitest'
import handler from './cultivation-plan'
import { CultivationReadError } from '../cultivation/worker-client'
import { DEFAULT_SITE_FEATURE_SETTINGS } from '../../src/lib/site-features'

const mocks = vi.hoisted(() => ({ session: vi.fn(), read: vi.fn(), snapshot: vi.fn(), features: vi.fn(), usage: vi.fn() }))
vi.mock('../storage/tool-usage-store', () => ({ recordToolRun: mocks.usage }))
vi.mock('./user-auth', () => ({ requireUserSession: mocks.session, jsonResponse: (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }) }))
vi.mock('../cultivation/worker-client', async (original) => ({ ...await original<typeof import('../cultivation/worker-client')>(), readCultivationPlan: mocks.read }))
vi.mock('../skland-snapshot', async (original) => ({ ...await original<typeof import('../skland-snapshot')>(), getSklandSnapshot: mocks.snapshot }))
vi.mock('../storage/feature-settings-store', () => ({ getSiteFeatureSettings: mocks.features }))

const request = (body: unknown = { profile_id: 'mine' }) => new Request('http://local/api/cultivation-plan', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.features.mockResolvedValue(DEFAULT_SITE_FEATURE_SETTINGS)
  mocks.session.mockResolvedValue({ user: { id: 'user-1' }, profiles: [{ id: 'mine', status: 'active', skland_binding: { uid: 'player-uid', encrypted_cred: 'encrypted' } }] })
  mocks.snapshot.mockResolvedValue({ game: { data: { chars: [] }, fetchedAt: '2026-10-17T00:00:00Z' },
    inventory: { data: { items: [] }, fetchedAt: '2026-10-17T00:00:00Z' }, version: '1', errors: {} })
  mocks.read.mockResolvedValue(new TextEncoder().encode(JSON.stringify({ candidates: [], recommendation: { query: { rarityGroup: 'high' } } })).buffer)
})

describe('cultivation planning authorization and data boundary', () => {
  it('shares one deadline across snapshot and computation and permits a retry', async () => {
    vi.useFakeTimers()
    try {
      const snapshot = await mocks.snapshot()
      mocks.snapshot.mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve(snapshot), 59_000)))
      mocks.read.mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve(new ArrayBuffer(0)), 6_000)))
      const slow = handler(request())
      await vi.advanceTimersByTimeAsync(65_000)
      expect((await slow).status).toBe(200)
      mocks.snapshot.mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve(snapshot), 65_000)))
      mocks.read.mockImplementationOnce((_input, signal: AbortSignal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))))
      const late = handler(request())
      await vi.advanceTimersByTimeAsync(80_000)
      const response = await late
      expect(response.status).toBe(504)
      expect(await response.json()).toMatchObject({ code: 'cultivation_timeout' })
      expect(mocks.read.mock.calls[1][1].aborted).toBe(true)
      expect((await handler(request())).status).toBe(200)
    } finally { vi.useRealTimers() }
  })

  it('records the actual tool and final outcome without player data', async () => {
    for (const [body, tool] of [[{ profile_id: 'mine' }, 'cultivation'], [{ profile_id: 'mine', projects: [] }, 'cultivation_projects'], [{ profile_id: 'mine', training: true }, 'training_ratio']] as const) {
      expect((await handler(request(body))).status).toBe(200)
      expect(mocks.usage).toHaveBeenLastCalledWith({ tool, userId: 'user-1', outcome: 'success', startedAt: expect.any(Number) })
    }
    mocks.read.mockRejectedValueOnce(new CultivationReadError('超时', 504, 'cultivation_timeout'))
    expect((await handler(request())).status).toBe(504)
    expect(mocks.usage).toHaveBeenLastCalledWith(expect.objectContaining({ tool: 'cultivation', userId: 'user-1', outcome: 'failure' }))
    mocks.usage.mockClear()
    mocks.session.mockResolvedValueOnce(null)
    expect((await handler(request())).status).toBe(401)
    expect(mocks.usage).not.toHaveBeenCalled()
  })

  it('requires a session and never reads an unrelated profile or upstream data', async () => {
    mocks.session.mockResolvedValueOnce(null)
    expect((await handler(request())).status).toBe(401)
    expect((await handler(request({ profile_id: 'someone-else' }))).status).toBe(404)
    expect(mocks.read).not.toHaveBeenCalled()
  })

  it('rejects invalid inputs and archived profiles before starting a reader', async () => {
    for (const body of [{ profile_id: 'mine', mode: 'invalid' }, ...[{ scope: 'invalid' }, { coverage: 2 }, { rarityGroup: 'invalid' }].map((recommendation) => ({ profile_id: 'mine', recommendation }))]) {
      expect((await handler(request(body))).status).toBe(400)
    }
    mocks.session.mockResolvedValueOnce({ user: { id: 'user-1' }, profiles: [{ id: 'mine', status: 'active', archived_at: '2026-01-01' }] })
    expect((await handler(request())).status).toBe(403)
    expect(mocks.read).not.toHaveBeenCalled()
  })

  it.each([
    [503, 'prts_data_unavailable'], [503, 'cultivation_busy'], [503, 'cultivation_unavailable'], [504, 'cultivation_timeout'], [502, 'invalid_credential'],
  ])('returns a retryable HTTP boundary for reader failure %s/%s', async (status, code) => {
    mocks.read.mockRejectedValueOnce(new CultivationReadError('读取暂不可用。', status, code))
    const response = await handler(request())
    expect(response.status).toBe(status)
    expect(await response.json()).toMatchObject({ code })
  })

  it('validates player-selected targets and forwards them only for an authorized profile', async () => {
    const target = { operatorId: 'char_test', elite: 2, level: 60, skill: 1, skillLevel: 10, paused: false, deadline: '2026-11-01' }
    for (const projects of [[target, target], [{ ...target, level: 91 }], [{ ...target, deadline: '2026-02-30' }], Array.from({ length: 31 }, (_, index) => ({ ...target, operatorId: `char_${index}` }))]) {
      expect((await handler(request({ profile_id: 'mine', projects }))).status).toBe(400)
    }
    expect((await handler(request({ profile_id: 'foreign', projects: [target] }))).status).toBe(404)
    expect(mocks.read).not.toHaveBeenCalled()
    const req = request({ profile_id: 'mine', projects: [target] })
    const response = await handler(req)
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(mocks.read).toHaveBeenCalledWith(expect.objectContaining({ projects: [target], game: { chars: [] }, inventory: { items: [] } }), expect.any(AbortSignal))
    expect((await handler(request({ profile_id: 'mine', projects: [] }))).status).toBe(200)
    expect(mocks.read).toHaveBeenLastCalledWith(expect.objectContaining({ projects: [] }), expect.any(AbortSignal))
  })

  it('authorizes the account training catalog and rejects mixed calculation modes', async () => {
    for (const body of [{ profile_id: 'mine', training: false }, { profile_id: 'mine', training: true, projects: [] }, { profile_id: 'mine', training: true, recommendation: {} }]) {
      expect((await handler(request(body))).status).toBe(400)
    }
    expect((await handler(request({ profile_id: 'foreign', training: true }))).status).toBe(404)
    expect(mocks.read).not.toHaveBeenCalled()
    const response = await handler(request({ profile_id: 'mine', training: true }))
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(mocks.read).toHaveBeenCalledWith(expect.objectContaining({ training: true, snapshotVersion: '1' }), expect.any(AbortSignal))
  })

  it.each([
    ['cultivation_plan', { profile_id: 'mine' }],
    ['cultivation_projects', { profile_id: 'mine', projects: [] }],
    ['training_ratio', { profile_id: 'mine', training: true }],
  ] as const)('blocks %s before reading game data and keeps other tools open', async (feature, body) => {
    mocks.features.mockResolvedValue({ ...DEFAULT_SITE_FEATURE_SETTINGS, features: { ...DEFAULT_SITE_FEATURE_SETTINGS.features, [feature]: false } })
    const response = await handler(request(body))
    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toMatchObject({ code: 'feature_disabled', feature })
    expect(mocks.snapshot).not.toHaveBeenCalled()
    expect(mocks.read).not.toHaveBeenCalled()
    const other = feature === 'cultivation_projects' ? { training: true } : { projects: [] }
    expect((await handler(request({ profile_id: 'mine', ...other }))).status).toBe(200)
  })

  it('passes the backend-controlled activity switch to the isolated reader', async () => {
    mocks.features.mockResolvedValue({ ...DEFAULT_SITE_FEATURE_SETTINGS, features: { ...DEFAULT_SITE_FEATURE_SETTINGS.features, thanks_recruitment: false } })
    const response = await handler(request())
    expect(response.status).toBe(200)
    expect(mocks.read).toHaveBeenCalledWith(expect.objectContaining({ thanksRecruitmentEnabled: false }), expect.any(AbortSignal))
  })

  it('passes cached source data and request cancellation to the isolated reader without exposing credentials', async () => {
    const req = request({ profile_id: 'mine', recommendation: { stageId: 'main_01', rarityGroup: 'low' } })
    const response = await handler(req)
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(mocks.read).toHaveBeenCalledWith({ game: { chars: [] }, inventory: { items: [] },
      importedAt: '2026-10-17T00:00:00Z', snapshotVersion: '1', warnings: [],
      query: expect.objectContaining({ stageId: 'main_01', rarityGroup: 'low', coverage: 0.8 }), thanksRecruitmentEnabled: true,
    }, expect.any(AbortSignal))
    const text = await response.text()
    expect(text).not.toContain('private-credential')
    expect(text).not.toContain('player-uid')
    expect(JSON.parse(text).candidates).toEqual([])
  })
})
