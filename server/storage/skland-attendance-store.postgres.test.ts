import { randomUUID } from 'node:crypto'
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { attendanceDay } from '../../src/lib/skland-attendance'
import { DEFAULT_SITE_FEATURES } from '../../src/lib/site-features'
import { SklandClient, SklandClientError, encryptSklandCredential } from '../handlers/skland-client'
import { configureAttendance, executeAttendance, getAttendanceStatus, reconcileAttendance } from '../skland-attendance'
import { runAttendanceMaintenance } from '../skland-attendance-maintenance'
import { attendanceEligibility } from '../skland-attendance-policy'
import { ensureDatabaseSchema } from './schema'
import { closePool, query, withTransaction } from './postgres'
import { saveSiteFeatureSettings } from './feature-settings-store'
import { createLifetimeVoucherProfileAuthorizationInTransaction, saveProfileInTransaction } from './cdk-redemption'
import { insertUserAccountForRegistration, clearProfileSklandCredential, type UserAccountRecord, type UserGameAccountRecord } from './user-store'
import { exportAttendance, readAttendanceSettings } from './skland-attendance-store'
import adminAttendanceHandler from '../handlers/admin-skland-attendance'
import { authenticateAdminRequest } from '../handlers/admin-auth'

vi.mock('../handlers/admin-auth', () => ({ authenticateAdminRequest: vi.fn(async () => ({ ok: true, username: 'attendance-test-security-admin' })) }))

let container: StartedPostgreSqlContainer
let user: UserAccountRecord
let profile: UserGameAccountRecord
let currentTime: Date
let getStatus: ReturnType<typeof vi.spyOn<SklandClient, 'getAttendance'>>
let sign: ReturnType<typeof vi.spyOn<SklandClient, 'attend'>>
beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start()
  vi.stubEnv('DATABASE_URL', container.getConnectionUri())
  vi.stubEnv('SKLAND_CREDENTIAL_SECRET', 'attendance-test-secret-not-a-real-credential')
  await ensureDatabaseSchema()
})
beforeEach(async () => {
  await query('truncate user_accounts,cdk_records,feature_settings,admin_operation_audit cascade')
  currentTime = new Date(`${attendanceDay()}T02:00:00+08:00`)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(currentTime)
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Real upstream calls are disabled in attendance tests'))
  getStatus = vi.spyOn(SklandClient.prototype, 'getAttendance').mockResolvedValue({ records: [] })
  sign = vi.spyOn(SklandClient.prototype, 'attend').mockResolvedValue({ awards: [{ resource: { name: '龙门币' }, count: 500 }] })
  const now = new Date().toISOString()
  user = { version: 1, id: randomUUID(), email: `${randomUUID()}@example.test`, password_hash: 'test-hash', salt: 'test-salt', iterations: 1, password_algorithm: 'pbkdf2-sha256', permission: 'advanced', status: 'active', cdk_key: null, cdk_code_hash: null, cdk_order_hash: null, email_verified_at: now, created_at: now, updated_at: now }
  await insertUserAccountForRegistration(user)
  profile = { version: 1, id: randomUUID(), user_id: user.id, kind: 'cdk', authorization_source: 'admin_grant', cdk_key: null, cdk_code_hash: null, cdk_order_hash: null, permission: 'advanced', status: 'active', display_name: '签到测试', note: '', created_at: now, updated_at: now,
    skland_binding: { uid: 'attendance-uid', nickname: '测试角色', channel_name: '官服', encrypted_cred: encryptSklandCredential('fixture-only-credential'), bound_at: now, last_imported_at: null, credential_status: 'available' } }
  await save(profile)
  await saveSiteFeatureSettings({ ...DEFAULT_SITE_FEATURES, skland_attendance: true, skland_attendance_official: true }, 0)
})
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })
afterAll(async () => { await closePool(); if (container) await container.stop(); vi.unstubAllEnvs() })
function save(value: UserGameAccountRecord) { return withTransaction((client) => saveProfileInTransaction(client, value)) }
async function status() { return getAttendanceStatus(user.id, profile.id) }
function advance(milliseconds: number) { currentTime = new Date(currentTime.getTime() + milliseconds); vi.setSystemTime(currentTime) }

describe('attendance real storage and execution', () => {
  it('defaults off, signs only after enabling, and shares the completed result across same-UID profiles', async () => {
    expect((await status()).settings).toBeNull()
    await configureAttendance(user.id, profile.id, true)
    await executeAttendance(user.id, profile.id, 'automatic')
    const completed = await status()
    expect(completed.today).toMatchObject({ state: 'success', auto_attempts: 1, awards: [{ name: '龙门币', count: 500 }] })
    expect(completed.today!.attempted_at).toMatch(/T.*(?:Z|[+-]\d{2}:\d{2})$/)
    expect(completed.settings!.updated_at).toMatch(/T.*(?:Z|[+-]\d{2}:\d{2})$/)
    const another = { ...profile, id: randomUUID() }
    await save(another)
    await executeAttendance(user.id, another.id, 'manual')
    expect(sign).toHaveBeenCalledTimes(1)
    expect((await getAttendanceStatus(user.id, another.id)).execution_profile?.id).toBe(profile.id)
  })
  it.each(['month', 'half_year', 'year', 'lifetime'])('honors real %s CDK rights and retains the freeze confirmation across unfreeze', async (duration) => {
    const authorization = await withTransaction((client) => createLifetimeVoucherProfileAuthorizationInTransaction(client, { operationId: randomUUID(), userId: user.id, profileId: profile.id, authorizedAt: currentTime.toISOString() }))
    profile = { ...profile, authorization_source: undefined, cdk_key: authorization.cdkKey, cdk_code_hash: authorization.codeHash, cdk_order_hash: authorization.orderHash }
    await save(profile)
    await query("update cdk_records set record_json=record_json || $2::jsonb where key=$1", [authorization.cdkKey, JSON.stringify({ profile_duration: duration, profile_expires_at: duration === 'lifetime' ? null : new Date(currentTime.getTime() + 86400000).toISOString() })])
    expect((await attendanceEligibility(profile)).eligible).toBe(true)
    await configureAttendance(user.id, profile.id, true)
    await query("update cdk_records set status='frozen',record_json=jsonb_set(record_json,'{status}','\"frozen\"') where key=$1", [authorization.cdkKey])
    await query("update cdk_records set status='used',record_json=jsonb_set(record_json,'{status}','\"used\"') where key=$1", [authorization.cdkKey])
    expect(await reconcileAttendance(user.id, profile.skland_binding!.uid)).toBe(false)
    expect((await status()).settings?.requires_confirmation).toBe(true)
  })
  it('allows free manual signing while excluding free temporary advanced permissions from automation', async () => {
    profile = { ...profile, kind: 'free_preview', permission: 'advanced' }
    await save(profile)
    expect((await attendanceEligibility(profile)).eligible).toBe(false)
    await expect(configureAttendance(user.id, profile.id, true)).rejects.toThrow('维护卡')
    await executeAttendance(user.id, profile.id, 'manual')
    expect((await status()).today?.state).toBe('success')
  })
  it('allows expired manual signing and resumes automatic signing after renewal', async () => {
    await configureAttendance(user.id, profile.id, true)
    profile = { ...profile, expires_at: new Date(currentTime.getTime() - 1).toISOString() }
    await save(profile)
    expect(await reconcileAttendance(user.id, profile.skland_binding!.uid)).toBe(false)
    expect((await status()).settings?.enabled).toBe(true)
    await executeAttendance(user.id, profile.id, 'manual')
    expect(sign).toHaveBeenCalledTimes(1)
    profile = { ...profile, expires_at: new Date(currentTime.getTime() + 86400000).toISOString() }
    await save(profile)
    expect(await reconcileAttendance(user.id, profile.skland_binding!.uid)).toBe(true)
  })
  it('checks already-signed status without posting and does not invent rewards', async () => {
    getStatus.mockResolvedValue({ records: [{ ts: currentTime.getTime() / 1000 }] })
    await executeAttendance(user.id, profile.id, 'manual')
    expect(sign).not.toHaveBeenCalled()
    expect((await status()).today).toMatchObject({ state: 'already', awards: null })
  })
  it('merges simultaneous manual/automatic requests into one operation across processes', async () => {
    await configureAttendance(user.id, profile.id, true)
    let release!: () => void
    let entered!: () => void
    const waiting = new Promise<void>((resolve) => { entered = resolve })
    getStatus.mockImplementation(async () => { entered(); await new Promise<void>((resolve) => { release = resolve }); return { records: [] } })
    const first = executeAttendance(user.id, profile.id, 'automatic')
    await waiting
    await executeAttendance(user.id, profile.id, 'manual')
    expect(getStatus).toHaveBeenCalledTimes(1)
    release()
    await first
    expect(sign).toHaveBeenCalledTimes(1)
  })
  it('retains the manual interval and honors a longer upstream Retry-After across reloads', async () => {
    getStatus.mockRejectedValue(new SklandClientError('request_failed', 'rate limited', 429, undefined, 10 * 60000))
    await executeAttendance(user.id, profile.id, 'manual')
    advance(60000)
    await expect(executeAttendance(user.id, profile.id, 'manual')).rejects.toMatchObject({ status: 429 })
    expect(getStatus).toHaveBeenCalledTimes(1)
    expect(Date.parse((await status()).retry_after!)).toBe(currentTime.getTime() + 9 * 60000)
  })
  it('caps the initial automatic attempt plus three retries, sends one necessary failure message, and keeps manual retry separate', async () => {
    await query('insert into inbox_preferences(user_id,system,marketing,important_only) values($1,false,false,true)', [user.id])
    await configureAttendance(user.id, profile.id, true)
    getStatus.mockRejectedValue(new Error('temporary timeout'))
    for (const elapsed of [0, 5 * 60000, 25 * 60000, 90 * 60000]) { advance(elapsed); await executeAttendance(user.id, profile.id, 'automatic') }
    expect(getStatus).toHaveBeenCalledTimes(4)
    expect((await status()).today).toMatchObject({ state: 'failed', auto_attempts: 4, retry_at: null })
    advance(60000)
    await executeAttendance(user.id, profile.id, 'automatic')
    expect(getStatus).toHaveBeenCalledTimes(4)
    await executeAttendance(user.id, profile.id, 'manual')
    expect((await status()).today?.auto_attempts).toBe(4)
    expect((await query("select 1 from user_notifications where user_id=$1 and source_type='skland_attendance'", [user.id])).rowCount).toBe(1)
  })
  it('preserves the scheduled automatic retry when a manual attempt also fails, and cancels it when disabled', async () => {
    await configureAttendance(user.id, profile.id, true)
    getStatus.mockRejectedValue(new Error('temporary timeout'))
    await executeAttendance(user.id, profile.id, 'automatic')
    const scheduled = (await status()).today!.retry_at
    advance(60000)
    await executeAttendance(user.id, profile.id, 'manual')
    expect((await status()).today).toMatchObject({ state: 'retrying', auto_attempts: 1, retry_at: scheduled })
    advance(60000)
    await executeAttendance(user.id, profile.id, 'automatic')
    expect(getStatus).toHaveBeenCalledTimes(2)
    await configureAttendance(user.id, profile.id, false)
    expect((await status()).today).toMatchObject({ state: 'failed', auto_attempts: 1, retry_at: null })
  })
  it('pauses an invalid credential once and resumes after same-UID reauthorization without changing the chosen profile', async () => {
    await configureAttendance(user.id, profile.id, true)
    getStatus.mockRejectedValue(new SklandClientError('credential_invalid', 'expired'))
    await executeAttendance(user.id, profile.id, 'automatic')
    await reconcileAttendance(user.id, profile.skland_binding!.uid)
    expect((await status()).settings).toMatchObject({ enabled: true, requires_confirmation: false })
    expect((await query("select 1 from user_notifications where user_id=$1 and source_type='skland_attendance'", [user.id])).rowCount).toBe(1)
    profile.skland_binding = { ...profile.skland_binding!, encrypted_cred: encryptSklandCredential('fresh-fixture-credential'), credential_status: 'available' }
    await save(profile)
    expect(await reconcileAttendance(user.id, profile.skland_binding.uid)).toBe(true)
    expect((await status()).settings?.pause_reason).toBeNull()
  })
  it.each(['frozen', 'archived', 'account'] as const)('requires a new confirmation after %s recovery, even while service and rights recover', async (reason) => {
    await configureAttendance(user.id, profile.id, true)
    if (reason === 'account') await query("update user_accounts set status='frozen' where id=$1", [user.id])
    else await save({ ...profile, ...(reason === 'frozen' ? { status: 'frozen' as const } : { archived_at: new Date().toISOString() }) })
    await save(profile)
    await query("update user_accounts set status='active' where id=$1", [user.id])
    expect(await reconcileAttendance(user.id, profile.skland_binding!.uid)).toBe(false)
    expect((await status()).settings?.requires_confirmation).toBe(true)
    await configureAttendance(user.id, profile.id, true)
    expect(await reconcileAttendance(user.id, profile.skland_binding!.uid)).toBe(true)
  })
  it('clearing credentials closes automation while retaining history and export, and reauthorization keeps it off', async () => {
    await configureAttendance(user.id, profile.id, true)
    await executeAttendance(user.id, profile.id, 'automatic')
    await clearProfileSklandCredential(user.id, profile.id)
    expect((await readAttendanceSettings(user.id, profile.skland_binding!.uid))?.enabled).toBe(false)
    await save(profile)
    expect((await status()).settings?.enabled).toBe(false)
    expect((await exportAttendance(user.id)).days).toHaveLength(1)
  })
  it('stops before POST when the user closes automation while a status request is in flight', async () => {
    await configureAttendance(user.id, profile.id, true)
    getStatus.mockImplementation(async () => { await configureAttendance(user.id, profile.id, false); return { records: [] } })
    await executeAttendance(user.id, profile.id, 'automatic')
    expect(sign).not.toHaveBeenCalled()
    expect((await status()).settings?.enabled).toBe(false)
  })
  it('keeps history isolated, stops deleted source profiles and cascades account erasure', async () => {
    await configureAttendance(user.id, profile.id, true)
    await executeAttendance(user.id, profile.id, 'automatic')
    await expect(getAttendanceStatus('another-user', profile.id)).rejects.toThrow()
    await query('delete from user_game_accounts where id=$1', [profile.id])
    expect((await readAttendanceSettings(user.id, profile.skland_binding!.uid))?.enabled).toBe(false)
    expect((await exportAttendance(user.id)).days).toHaveLength(1)
    await query('delete from user_accounts where id=$1', [user.id])
    expect((await query('select 1 from skland_attendance_days where user_id=$1', [user.id])).rowCount).toBe(0)
    expect((await query('select 1 from skland_attendance_settings where user_id=$1', [user.id])).rowCount).toBe(0)
  })
  it('retains today and the previous nine days in reads, exports and restart cleanup', async () => {
    await configureAttendance(user.id, profile.id, true)
    await query("update skland_attendance_settings set enabled_at=$2::timestamptz-interval '20 days' where user_id=$1", [user.id, currentTime.toISOString()])
    await query("insert into skland_attendance_days(user_id,uid,day,state) values($1,$2,$3::date-10,'success'),($1,$2,$3::date-9,'success')", [user.id, profile.skland_binding!.uid, attendanceDay()])
    const oldestDay = attendanceDay(new Date(currentTime.getTime() - 9 * 86400000))
    expect((await status()).history.map((row) => row.day)).toEqual([oldestDay])
    expect((await exportAttendance(user.id)).days.map((row) => row.day)).toEqual([oldestDay])
    advance(2 * 3600000)
    await runAttendanceMaintenance()
    const current = await status()
    expect(current.today?.state).toBe('success')
    expect(current.history).toHaveLength(10)
    const records = (await exportAttendance(user.id)).days
    expect(records).toHaveLength(10)
    expect(records.at(-1)).toMatchObject({ day: oldestDay, state: 'success' })
    expect(records.filter((row) => row.state === 'missed')).toHaveLength(8)
    expect((await query('select 1 from skland_attendance_days where user_id=$1', [user.id])).rowCount).toBe(10)
  })
  it('pauses both entry points, sends one service notice, and resumes only previously enabled users', async () => {
    await configureAttendance(user.id, profile.id, true)
    await saveSiteFeatureSettings({ ...DEFAULT_SITE_FEATURES, skland_attendance: false, skland_attendance_official: true }, 1, { skland_attendance: '上游维护中' })
    await expect(executeAttendance(user.id, profile.id, 'manual')).rejects.toThrow('上游维护中')
    await runAttendanceMaintenance(); await runAttendanceMaintenance()
    expect(sign).not.toHaveBeenCalled()
    expect((await query("select 1 from user_notifications where user_id=$1 and source_type='skland_attendance'", [user.id])).rowCount).toBe(1)
    await saveSiteFeatureSettings({ ...DEFAULT_SITE_FEATURES, skland_attendance: true, skland_attendance_official: true }, 2)
    await runAttendanceMaintenance()
    expect(sign).toHaveBeenCalledTimes(1)
  })
  it('reports unscheduled enabled roles and completed results through the protected admin query', async () => {
    await configureAttendance(user.id, profile.id, true)
    const request = new Request(`http://attendance.test/api/admin/skland-attendance?search=${encodeURIComponent(profile.skland_binding!.uid)}`)
    const waiting = await adminAttendanceHandler(request)
    expect(waiting.status).toBe(200)
    expect((await waiting.json()).summary).toMatchObject({ completed: 0, failed: 0, pending: 1 })
    expect(authenticateAdminRequest).toHaveBeenCalledWith(request, 'admin_manage')
    await executeAttendance(user.id, profile.id, 'automatic')
    const response = await adminAttendanceHandler(request)
    const data = await response.json()
    expect(data.summary).toMatchObject({ completed: 1, failed: 0, pending: 0 })
    expect(data.summary.latest).toMatch(/T.*(?:Z|[+-]\d{2}:\d{2})$/)
    expect(data.rows).toHaveLength(1)
    expect(data.rows[0].day.state).toBe('success')
    expect(JSON.stringify(data)).not.toContain('encrypted_cred')
  })
  it('keeps an unverified channel closed', async () => {
    profile.skland_binding!.channel_name = 'B服'
    await save(profile)
    await expect(executeAttendance(user.id, profile.id, 'manual')).rejects.toThrow('渠道')
    expect(sign).not.toHaveBeenCalled()
  })
})
