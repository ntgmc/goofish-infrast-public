import { randomUUID } from 'node:crypto'
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { authCopy } from '../src/copy/zh-CN/auth'
import { evaluateOperatorRisk, hashCdk, type ProfileCdkRecord } from './handlers/license-utils'
import { resolveProfileAuthorization } from './handlers/profile-authorization'
import { redeemCdkForExistingProfile } from './handlers/user-auth'
import { createPostgresCdkRecordStore } from './storage/cdk-store'
import { getProfileCapacityLimits, listInventory } from './storage/inventory-store'
import { comparisonPayload, scenarioResult } from './test-fixtures/scenario-comparison'
import { createPostgresOptimizeJobStore } from './storage/optimize-job-store'
import { closePool, query } from './storage/postgres'
import { ensureDatabaseSchema } from './storage/schema'
import { emptyWorkspace, getProfileById, getProfileWorkspace, insertUserAccountForRegistration, saveUserProfile, saveProfileWorkspace, type UserAccountRecord, type UserGameAccountRecord } from './storage/user-store'

let container: StartedPostgreSqlContainer
let user: UserAccountRecord
let profile: UserGameAccountRecord
const initialExpiry = '2099-01-01T00:00:00.000Z'
const store = createPostgresCdkRecordStore()

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start()
  vi.stubEnv('DATABASE_URL', container.getConnectionUri())
  vi.stubEnv('CDK_HASH_SECRET', 'profile-renewal-test-secret')
  await ensureDatabaseSchema()
})
afterAll(async () => {
  await closePool()
  if (container) await container.stop()
  vi.unstubAllEnvs()
})
beforeEach(async () => {
  await query('truncate table user_accounts, cdk_records cascade')
  const now = new Date().toISOString()
  user = { version: 1, id: randomUUID(), email: `${randomUUID()}@example.test`, password_hash: 'hash', salt: 'salt', iterations: 1,
    permission: 'advanced', status: 'active', cdk_key: null, cdk_code_hash: null, cdk_order_hash: null,
    email_verified_at: now, created_at: now, updated_at: now }
  await insertUserAccountForRegistration(user)
  const fingerprint = { hash: 'original-fingerprint', owned_count: 1, operators: { amiya: { name: '阿米娅', own: true, elite: 2, rarity: 4 } } }
  const previous = await cdk({ status: 'used', used_at: now, profile_expires_at: initialExpiry,
    baseline_operator_fingerprint: fingerprint, latest_operator_fingerprint: fingerprint,
    operator_count: 1, config_desc: '原排班配置', risk_events: [{ at: now, type: 'reviewed', reason: '已核验' }] })
  profile = { version: 1, id: randomUUID(), user_id: user.id, kind: 'cdk', permission: 'advanced', status: 'active',
    cdk_key: previous.key, cdk_code_hash: previous.record.code_hash, cdk_order_hash: 'original-order',
    display_name: '主账号', note: '保留备注', expires_at: initialExpiry, created_at: now, updated_at: now,
    skland_binding: { uid: 'doctor-uid', nickname: 'Doctor', channel_name: '官服', bound_at: now, last_imported_at: now, encrypted_cred: 'test-encrypted' } }
  await saveUserProfile(profile)
  await saveProfileWorkspace({ ...emptyWorkspace(profile.id), elite_overrides: { Amiya: 2 } })
})

it.each([['month', 30], ['half_year', 90], ['year', 365]] as const)('adds a %s CDK to the existing expiry and preserves the workspace', async (duration, days) => {
  const next = await cdk({ profile_duration: duration })
  const workspace = await getProfileWorkspace(profile.id)
  const expectedExpiry = new Date(Date.parse(initialExpiry) + days * 86_400_000).toISOString()
  expect(await redeem(next.code)).toMatchObject({ ok: true, profile: { id: profile.id, expires_at: expectedExpiry } })
  expect(await getProfileById(profile.id)).toMatchObject({ ...profile, cdk_key: next.key, cdk_code_hash: next.record.code_hash,
    cdk_order_hash: expect.any(String), expires_at: expectedExpiry, updated_at: expect.any(String) })
  expect(await getProfileWorkspace(profile.id)).toEqual(workspace)
  const renewedCdk = (await store.get(next.key))!
  const originalCdk = (await store.get(profile.cdk_key!))!
  expect(renewedCdk).toMatchObject({ status: 'used', account_id: user.id, profile_id: profile.id, profile_expires_at: expectedExpiry,
    operator_count: originalCdk.operator_count, config_desc: originalCdk.config_desc,
    baseline_operator_fingerprint: originalCdk.baseline_operator_fingerprint,
    latest_operator_fingerprint: originalCdk.latest_operator_fingerprint, risk_events: originalCdk.risk_events })
  expect(evaluateOperatorRisk(renewedCdk, [])).toMatchObject({ ok: false, event: { type: 'operator_ownership_regression' } })
  expect(await resolveProfileAuthorization((await getProfileById(profile.id))!)).toMatchObject({ ok: true, permission: 'advanced' })
  expect((await query('select 1 from user_game_accounts where user_id = $1', [user.id])).rowCount).toBe(1)
})

async function remaining(at = new Date()) {
  return (await listInventory(user.id, at)).capacities.find(row => row.profile_id === profile.id)?.scenario_comparison_remaining
}

it.each(['complete', 'cancel'])('moves a pending reservation through two early renewals and settles once on %s', async action => {
  const jobs = createPostgresOptimizeJobStore()
  const submit = (hash: string) => jobs.admitJob({ id: randomUUID(), owner_key: profile.id, source: 'scenario_comparison', permission: 'advanced',
    priority: 10, payload_json: comparisonPayload(hash, profile.id), idempotency_key: randomUUID(), request_hash: randomUUID() })
  const { job } = await submit(profile.cdk_code_hash!)
  expect(await remaining()).toBe(0)
  const year = await cdk({ profile_duration: 'year' })
  const month = await cdk()
  expect((await redeem(year.code)).ok).toBe(true)
  expect(await remaining()).toBe(8)
  expect((await redeem(month.code)).ok).toBe(true)
  expect(await remaining(new Date('2099-02-01'))).toBe(9)
  await expect(submit(profile.cdk_code_hash!)).rejects.toMatchObject({ code: 'subscription_scenario_quota_exceeded' })
  if (action === 'complete') {
    const token = randomUUID()
    const claimed = await jobs.claimNextJob('scenario', token, new Date(Date.now() + 60_000).toISOString(), 2)
    expect(claimed?.id).toBe(job.id)
    const complete = () => jobs.completeAttempt(job.id, 1, 'scenario', token, scenarioResult())
    expect(await complete()).toBe(true)
    expect(await complete()).toBe(false)
    expect(await jobs.getJob(job.id)).toMatchObject({ status: 'succeeded' })
  } else {
    await jobs.requestCancel(job.id)
    await jobs.requestCancel(job.id)
  }
  expect(await remaining()).toBe(action === 'complete' ? 9 : 10)
  expect(await remaining(new Date('2101-01-01'))).toBe(0)
  expect(await store.get(month.key)).toMatchObject({ scenario_comparison_reserved_count: 0 })
  const next = await submit(month.record.code_hash)
  expect(await remaining()).toBe(action === 'complete' ? 8 : 9)
  await jobs.requestCancel(next.job.id)
})

it('preserves legacy missing terms but rejects unknown terms on activation and authorization', async () => {
  const future = await cdk({ profile_duration: 'future' as ProfileCdkRecord['profile_duration'] })
  await expect(redeem(future.code)).resolves.toMatchObject({ ok: false, status: 409 })
  expect(await store.get(future.key)).toMatchObject({ status: 'unused' })
  expect((await getProfileById(profile.id))?.expires_at).toBe(initialExpiry)
  const legacy = await cdk({ profile_duration: undefined })
  expect(await redeem(legacy.code)).toMatchObject({ ok: true, profile: { expires_at: null } })
  await query(`update cdk_records set record_json=record_json||'{"profile_duration":"future"}' where key=$1`, [legacy.key])
  expect(await resolveProfileAuthorization((await getProfileById(profile.id))!)).toMatchObject({ ok: false, code: 'license_unavailable' })
})

it('carries only unspent annual uses to a month', async () => {
  await store.mutate(profile.cdk_key!, record => ({ ...record, profile_duration: 'year', scenario_comparison_count: 3 }))
  expect((await redeem((await cdk()).code)).ok).toBe(true)
  expect(await remaining()).toBe(6)
})

it('renews a limited administrative authorization without requiring an original CDK', async () => {
  profile = { ...profile, cdk_key: null, cdk_code_hash: null, cdk_order_hash: null, authorization_source: 'admin_grant' }
  await saveUserProfile(profile)
  expect(await redeem((await cdk()).code)).toMatchObject({ ok: true, profile: { id: profile.id,
    expires_at: new Date(Date.parse(initialExpiry) + 30 * 86_400_000).toISOString() } })
})

it('starts an expired renewal at redemption time and restores advanced access', async () => {
  await setExpiry('2020-01-01T00:00:00.000Z')
  const next = await cdk()
  const startedAt = Date.now()
  const result = await redeem(next.code)
  expect(result.ok).toBe(true)
  expect(await remaining()).toBe(1)
  const renewed = (await getProfileById(profile.id))!
  expect(Date.parse(renewed.expires_at!) - 30 * 86_400_000).toBeGreaterThanOrEqual(startedAt)
  expect(Date.parse(renewed.expires_at!) - 30 * 86_400_000).toBeLessThanOrEqual(Date.now())
  expect(await resolveProfileAuthorization(renewed)).toMatchObject({ ok: true, permission: 'advanced' })
})

it('stacks distinct concurrent CDKs and replays retries without granting archive slots twice', async () => {
  const cards = await Promise.all([cdk(), cdk({ profile_duration: 'half_year' })])
  const results = await Promise.all(cards.flatMap((card) => [redeem(card.code, card.key), redeem(card.code, card.key)]))
  expect(results.every((result) => result.ok)).toBe(true)
  expect(results[0]).toEqual(results[1])
  expect(results[2]).toEqual(results[3])
  expect(await remaining()).toBe(5)
  expect(await getProfileById(profile.id)).toMatchObject({ expires_at: new Date(Date.parse(initialExpiry) + 120 * 86_400_000).toISOString() })
  expect(await getProfileCapacityLimits(profile.id)).toMatchObject({ archive: 1 })
  expect((await query("select 1 from entitlement_ledger where profile_id = $1 and reference_type = 'cdk_redemption'", [profile.id])).rowCount).toBe(1)
  expect(await redeem((await cdk()).code, cards[0].key)).toMatchObject({ ok: false, status: 409 })
})

it('consumes a CDK only once when submitted with different request keys', async () => {
  const next = await cdk()
  const results = await Promise.all([redeem(next.code, 'first'), redeem(next.code, 'second')])
  expect(results.filter((result) => result.ok)).toHaveLength(1)
  expect(await getProfileById(profile.id)).toMatchObject({ expires_at: new Date(Date.parse(initialExpiry) + 30 * 86_400_000).toISOString() })
})

it('converts to lifetime, grants the lifetime archive allowance once and refuses further renewal', async () => {
  const next = await cdk({ profile_duration: 'lifetime' })
  expect(await redeem(next.code, 'lifetime')).toMatchObject({ ok: true, profile: { id: profile.id, expires_at: null } })
  expect(await redeem(next.code, 'lifetime')).toMatchObject({ ok: true, profile: { expires_at: null } })
  expect(await getProfileCapacityLimits(profile.id)).toMatchObject({ archive: 3 })
  const extra = await cdk()
  expect(await redeem(extra.code)).toMatchObject({ ok: false, status: 409, message: authCopy.api_profile_lifetime_no_renewal })
  expect(await store.get(extra.key)).toMatchObject({ status: 'unused' })
})

it.each(['frozen-profile', 'revoked-profile', 'archived', 'frozen-license', 'revoked-license', 'missing-license', 'wrong-owner', 'wrong-permission', 'fixed-expiry'])(
  'rejects %s without consuming the CDK or changing the profile', async (state) => {
    if (state === 'frozen-profile' || state === 'revoked-profile') profile.status = state === 'frozen-profile' ? 'frozen' : 'revoked'
    if (state === 'archived') profile.archived_at = new Date().toISOString()
    if (state.endsWith('-license')) {
      if (state === 'missing-license') profile.cdk_key = `cdk/${randomUUID()}.json`
      else await store.mutate(profile.cdk_key!, (record) => ({ ...record, status: state === 'frozen-license' ? 'frozen' : 'revoked' }), { allowedStatuses: ['used'] })
    }
    await saveUserProfile(profile)
    const next = await cdk({ ...(state === 'wrong-permission' ? { permission: 'growth' } : {}),
      ...(state === 'fixed-expiry' ? { profile_expires_at: '2099-06-01T00:00:00.000Z' } : {}) })
    const result = state === 'wrong-owner'
      ? await redeemCdkForExistingProfile({ ...user, id: randomUUID() }, profile.id, next.code, undefined, undefined, randomUUID())
      : await redeem(next.code)
    expect(result.ok).toBe(false)
    expect(await store.get(next.key)).toMatchObject({ status: 'unused' })
    expect(await getProfileById(profile.id)).toEqual(profile)
  },
)

async function cdk(overrides: Partial<ProfileCdkRecord> = {}) {
  const code = `RENEW-${randomUUID()}`
  const codeHash = hashCdk(code, process.env.CDK_HASH_SECRET!)
  const key = `cdk/${codeHash}.json`
  const record: ProfileCdkRecord = { version: 2, cdk_type: 'profile', code_hash: codeHash, permission: 'advanced',
    balance_amount: null, profile_duration: 'month', status: 'unused', created_at: new Date().toISOString(), used_at: null,
    order_note: null, license_order_hash: null, operator_count: null, config_desc: null, ...overrides }
  await store.create(key, record)
  return { code, key, record }
}

function redeem(code: string, idempotencyKey = randomUUID()) {
  return redeemCdkForExistingProfile(user, profile.id, code, undefined, undefined, idempotencyKey)
}

async function setExpiry(expiresAt: string) {
  profile.expires_at = expiresAt
  await saveUserProfile(profile)
  await store.mutate(profile.cdk_key!, (record) => ({ ...record, profile_expires_at: expiresAt }))
}
