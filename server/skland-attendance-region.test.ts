import { afterEach, expect, it, vi } from 'vitest'
import { executeAttendance } from './skland-attendance'
import { attendanceStatusSchema } from '../src/lib/skland-attendance'

const mocks = vi.hoisted(() => ({ query: vi.fn(), profile: vi.fn(), notify: vi.fn() }))
vi.mock('./storage/schema', () => ({ ensureDatabaseSchema: async () => {} }))
vi.mock('./storage/postgres', () => ({ query: mocks.query,
  withPostgresAdvisoryLock: (_key: string, work: () => Promise<void>) => work(),
  withTransaction: (work: (client: object) => Promise<void>) => work({ query: mocks.query }),
}))
vi.mock('./handlers/profile-authorization', () => ({ resolveProfileAuthorization: async () => ({ ok: true }) }))
vi.mock('./handlers/skland-client', async (original) => ({ ...await original<typeof import('./handlers/skland-client')>(), decryptSklandCredential: () => 'fixture' }))
vi.mock('./skland-attendance-policy', async (original) => ({ ...await original<typeof import('./skland-attendance-policy')>(),
  attendanceAvailability: async () => ({ available: true }), attendanceEligibility: async () => ({ eligible: true }),
}))
vi.mock('./storage/skland-attendance-store', () => ({ attendanceProfile: mocks.profile, ensureAttendanceSettings: async () => {},
  notifyAttendance: mocks.notify, readAttendanceDays: async () => [], readAttendanceSettings: async () => ({ profile_id: 'profile', enabled: true }),
}))

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.useRealTimers(); vi.restoreAllMocks(); vi.clearAllMocks() })

it.each([1, 4])('records connector diagnostics and respects the automatic retry budget at attempt %i', async (attempt) => {
  vi.useFakeTimers().setSystemTime(new Date('2026-01-02T02:00:00Z'))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.stubEnv('SKLAND_CONNECTOR_SEOUL_URL', 'https://seoul.test')
  vi.stubEnv('SKLAND_CONNECTOR_SEOUL_TOKEN', 'fixture-connector-token-with-at-least-32-characters')
  const fetch = vi.fn(async (_url: string) => Response.json({ ok: true, role: 'skland-connector' }))
  vi.stubGlobal('fetch', fetch)
  mocks.profile.mockResolvedValue({ id: 'profile', status: 'active', skland_binding: { uid: 'uid', encrypted_cred: 'fixture' } })
  mocks.query.mockImplementation(async (sql: string) => ({ rows: sql.startsWith('select status') ? [{ status: 'active' }]
    : sql.startsWith('select auto_attempts') ? [{ auto_attempts: attempt }] : [{ enabled: true, profile_id: 'profile' }] }))
  await executeAttendance('user', 'profile', 'automatic')
  const failure = mocks.query.mock.calls.find(([sql]) => sql.includes('diagnostic_json=$10'))?.[1]
  expect(failure?.[3]).toBe(attempt === 1 ? 'retrying' : 'failed')
  expect(failure[5]).toBe(attempt === 1 ? '2026-01-02T02:05:00.000Z' : null)
  expect(attendanceStatusSchema.shape.history.element.shape.diagnostic.parse(JSON.parse(failure[9]))).toMatchObject({ stage: 'prepare', category: 'connector', region: null, uncertain: false })
  expect(mocks.notify).toHaveBeenCalledTimes(attempt === 1 ? 0 : 1)
  expect(fetch.mock.calls.every(([url]) => String(url).endsWith('/health/ready'))).toBe(true)
})
