import { createHash, randomUUID } from 'node:crypto'
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import accountDataHandler from './account-data'
import userResultsHandler from './user-results'
import { withFeatureRequest } from '../feature-access'
import { createPostgresOptimizeJobStore } from '../storage/optimize-job-store'
import userBalanceHandler from './user-balance'
import { hashCdk } from './license-utils'
import { getBalanceSummary } from '../storage/balance-store'
import { withPersonalDataSnapshot } from '../storage/personal-data-snapshot'
import { mergeDuplicateSklandProfiles } from '../storage/profile-merge-store'
import userProfilesHandler from './user-profiles'
import { closePool, getPool, query } from '../storage/postgres'
import { ensureDatabaseSchema } from '../storage/schema'
import { grantItem, listOnboardingTasks } from '../storage/inventory-store'
import { cleanupExpiredUsageEvents } from '../storage/usage-store'
import { initializeAuthDataMaintenance, shutdownAuthDataMaintenance } from '../auth-data-maintenance'
import {
  emptyWorkspace, getProfileById, getProfileWorkspace, listProfilesForUser, saveUserProfile,
  saveUserProfileByAdmin, updateProfileWorkspaceAtomically,
  type UserAccountRecord, type UserGameAccountRecord, type UserSessionRecord,
} from '../storage/user-store'

const config = { layout: '2-4-3', desc: 'saved', schedule_mode: 'maa', dormitory_rule: 'fixed',
  trading_stations_count: 2, manufacturing_stations_count: 4,
  product_requirements: { trading_stations: { LMD: 2 }, manufacturing_stations: { 'Pure Gold': 2, 'Battle Record': 2 } },
} as const

let container: StartedPostgreSqlContainer | undefined

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start()
  process.env.DATABASE_URL = container.getConnectionUri()
  await ensureDatabaseSchema()
})

beforeEach(async () => {
  await query('truncate table account_deletion_email_outbox, user_accounts cascade')
})

afterAll(async () => {
  await closePool()
  if (container) await container.stop()
})

it.each([
  ['100', '80', '0', '40.00', '0.00'],
  ['80', '80', '12', '8.00', '0.00'],
  ['80', '80', '30', '0.00', '10.00'],
  ['0', '0', '0', '20.00', '0.00'],
])('captures spendable points after redeeming into %s with %s reserved and %s debt', async (total, reserved, debt, expected, remaining) => {
  const user = await seedUser('receipt@example.test', new Date())
  const token = await seedSession(user.id, new Date())
  const secret = randomUUID()
  vi.stubEnv('CDK_HASH_SECRET', secret)
  try {
    const code = randomUUID()
    const hash = hashCdk(code, secret)
    await query(`insert into cdk_records(key,code_hash,cdk_type,status,balance_amount,record_json,created_at,updated_at)
      values ($1,$2,'balance','unused',20,$3,now(),now())`, [`cdk/${hash}.json`, hash, { version: 2, cdk_type: 'balance', code_hash: hash, status: 'unused', balance_amount: '20.00' }])
    await query('insert into user_balance_accounts(user_id,available,reserved,debt,updated_at) values ($1,$2,$3,$4,now())', [user.id, total, reserved, debt])
    const input = { cdk: code, idempotency_key: randomUUID() }
    const redeem = async () => (await userBalanceHandler(userRequest(token, 'balance/redeem', input))).json()
    const receipt = await redeem()
    expect(receipt).toMatchObject({ replayed: false, balance: { available: expected }, transaction: { balance_after: (Number(total) + 20).toFixed(2) } })
    expect(await getBalanceSummary(user.id)).toMatchObject({ available: expected, debt: remaining })
    await query('update user_balance_accounts set available=available+1 where user_id=$1', [user.id])
    expect(await redeem()).toEqual({ ...receipt, replayed: true })
  } finally { vi.unstubAllEnvs() }
})

describe('personal data export V4 PostgreSQL contract', () => {
  it('rejects oversized attachments before reading export rows and releases the snapshot for retry', async () => {
    const now = new Date()
    const user = await seedUser('large@example.test', now)
    const token = await seedSession(user.id, now)
    await query(`insert into user_feedback(id,user_id,category,message,image_type,image_data)
      select i::text,$1,'other','fixture','image/png',decode(repeat('01',1048576),'hex') from generate_series(1,12) i`, [user.id])
    const read = vi.fn()
    await expect(withPersonalDataSnapshot(user.id, new AbortController().signal, read)).rejects.toThrow()
    expect(read).not.toHaveBeenCalled()
    const large = await accountDataHandler(userRequest(token, 'data/export'))
    expect(large.status).toBe(413)
    expect(large.headers.get('cache-control')).toBe('no-store')
    await query('delete from user_feedback where user_id=$1', [user.id])
    expect((await accountDataHandler(userRequest(token, 'data/export'))).status).toBe(200)
  })

  it('requires a single parameterized read for each export cursor', async () => {
    const user = await seedUser('cursor@example.test', new Date())
    const signal = new AbortController().signal
    await expect(withPersonalDataSnapshot(user.id, signal, read => read('select 1'))).rejects.toThrow('single parameterized SELECT')
    await expect(withPersonalDataSnapshot(user.id, signal, read => read('select $1::text; select 2', [user.id])))
      .rejects.toThrow('single parameterized SELECT')
  })

  it('keeps pages and later queries on one snapshot and stops on cancellation', async () => {
    const user = await seedUser('snapshot@example.test', new Date())
    const controller = new AbortController()
    await expect(withPersonalDataSnapshot(user.id, controller.signal, async read => {
      const sql = 'select id from user_feedback where user_id=$1'
      expect((await read(sql, [user.id])).rowCount).toBe(0)
      await query(`insert into user_feedback(id,user_id,category,message) select i::text,$1,'other','fixture' from generate_series(1,33) i`, [user.id])
      expect((await read(sql, [user.id])).rowCount).toBe(0)
      controller.abort()
      await read(sql, [user.id])
    })).rejects.toMatchObject({ name: 'AbortError' })
    const token = await seedSession(user.id, new Date())
    const body = await (await accountDataHandler(userRequest(token, 'data/export'))).json()
    expect(new Set(body.feedback.map((entry: { id: string }) => entry.id)).size).toBe(33)
  })

  it('hides expired user and profile events before cleanup and keeps earned task progress', async () => {
    const now = new Date()
    const user = await seedUser('retention@example.test', now)
    const profile = await seedProfile(user.id, now)
    const token = await seedSession(user.id, now)
    await query(`insert into usage_events (key, event, user_id, profile_id, date, created_at, expires_at, record_json)
      values ('expired-user', 'page_view', $1, null, current_date, now(), now(), '{}'),
             ('expired-profile', 'schedule_generate', null, $2, current_date, now(), now(), '{}'),
             ('current', 'page_view', $1, null, current_date, now(), now() + interval '1 day', '{"current":true}')`, [user.id, profile.id])
    const response = await accountDataHandler(userRequest(token, 'data/export'))
    expect(await response.json()).toMatchObject({ usage_events: [{ current: true }] })
    await query("update onboarding_task_versions set enabled = true where task_code = 'first_main_schedule'")
    const task = async () => (await listOnboardingTasks(user.id)).find(row => row.code === 'first_main_schedule')
    expect((await task())?.status).toBe('incomplete')
    await query("update usage_events set expires_at = now() + interval '1 day' where key = 'expired-profile'")
    expect((await task())?.status).toBe('claimable')
    await query("update usage_events set expires_at = now() where key = 'expired-profile'")
    await cleanupExpiredUsageEvents()
    expect((await task())?.status).toBe('claimable')
  })

  it('drains more than the previous daily capacity without new traffic, skipping locked rows until restart', async () => {
    await query(`insert into usage_events (key, event, date, created_at, expires_at, record_json)
      select 'old-' || n, 'page_view', current_date, now(), now() - interval '1 hour', '{}'::jsonb from generate_series(1, 48001) n
      union all select event, event, current_date, now(), 'infinity', '{}' from unnest(array['business_metrics_started', 'tool_metrics_started']) event`)
    const count = async () => Number((await query('select count(*) from usage_events where expires_at <= now()')).rows[0].count)
    const lock = await getPool().connect()
    try {
      await lock.query('begin')
      await lock.query("select key from usage_events where key = 'old-1' for update")
      await Promise.all([cleanupExpiredUsageEvents(), cleanupExpiredUsageEvents()])
      expect(await count()).toBe(44001)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      await initializeAuthDataMaintenance()
      for (let remaining = 42001; remaining >= 1; remaining -= 2000) {
        await vi.waitFor(async () => expect(await count()).toBe(remaining))
        await vi.advanceTimersByTimeAsync(1200)
      }
    } finally {
      await shutdownAuthDataMaintenance()
      vi.useRealTimers()
      await lock.query('rollback')
      lock.release()
    }
    await initializeAuthDataMaintenance()
    await shutdownAuthDataMaintenance()
    expect(await count()).toBe(0)
    expect((await query("select event from usage_events where expires_at = 'infinity'")).rowCount).toBe(2)
  })

  it.each([false, true])('keeps plans in authorized views and downloads, including coupon recovery (free profile first: %s)', async (includeFree) => {
    const now = new Date()
    const user = await seedUser(`plans-${includeFree}@example.test`, now)
    const token = await seedSession(user.id, now)
    const store = createPostgresOptimizeJobStore()
    const personalFile = async () => {
      const req = userRequest(token, 'data/export')
      const response = await withFeatureRequest(req, () => accountDataHandler(req))
      expect(response.status).toBe(200)
      const text = await response.text()
      expect(text).not.toMatch(/assigned-only|"plans"|"raw_results"|"result_json"|"scheduleType"/)
      return JSON.parse(text)
    }
    const modes = includeFree ? ['rotation', 'maa'] as const : ['maa'] as const
    for (const [index, mode] of modes.entries()) {
      const free = mode === 'rotation'
      const profile = await seedProfile(user.id, now)
      await saveUserProfile(free ? { ...profile, kind: 'free_preview', skland_binding: binding(now) }
        : { ...profile, permission: 'advanced', authorization_source: 'admin_grant' })
      const id = randomUUID()
      const permission = free ? 'free_preview' : 'advanced'
      const profile_id = profile.id
      await store.admitJob({ id, priority: 0, owner_key: `profile:${profile_id}`, profile_id,
        permission, source: free ? 'free_preview' : 'account_profile', idempotency_key: randomUUID(), request_hash: randomUUID(),
        payload_json: { version: 3, submittedAt: Date.now(), activeProfileId: profile_id, configPermission: permission,
          operators: [{ id: 'original', name: 'original', own: true, elite: 2, rarity: 6 }],
          effectiveConfig: { ...config, schedule_mode: mode }, isPreviewProfile: free, isPreviewTrial: false,
          scheduleUsageBase: { profile_id, permission, source: 'optimize' }, freeScheduleDecision: null, cdkUsageRef: null,
          estimate: { estimated_duration_ms: 2000, estimate_bucket: 'maa_plain', estimate_source: 'fallback_p95', estimate_sample_count: 0 },
          request: { include_upgrade_suggestions: false, upgrade_suggestions_allowed: false, history_source: 'generated' } } })
      const claim = await store.claimNextJob('fixture', randomUUID(), new Date(Date.now() + 60000).toISOString(), 1, 1)
      expect(claim?.id).toBe(id)
      const plans = [{ name: 'shift', rooms: { trading: [{ operators: ['assigned-only'], product: 'LMD' }] } }]
      expect(await store.completeAttempt(id, claim!.attempt_count, claim!.worker_id!, claim!.lock_token!, {
        author: 'test', title: 'test', description: 'test', buildingType: 243, planTimes: '8h', schedule_mode: mode,
        plans, raw_results: [{ total_efficiency: 100, assignment_detail: [] }], search_nodes: 123,
      })).toBe(true)
      const body = await personalFile()
      expect(body.profiles).toHaveLength(index + 1)
      expect(body.optimization_results).toContainEqual(expect.objectContaining({ profile_id, id, config: expect.objectContaining({ schedule_mode: mode }) }))
      expect(body.optimize_jobs).toContainEqual(expect.objectContaining({ id, status: 'succeeded' }))
      expect(body.inventory.grants).toEqual([])
      const detail = await userResultsHandler(userRequest(token, `results/${id}?profile_id=${profile_id}`))
      expect(await detail.json()).toMatchObject({ item: { result: { plans, schedule_mode: mode } } })
      if (free) continue
      const params = { profile_id, result_id: id, idempotency_key: randomUUID() }
      const download = async (extra = {}) => (await userResultsHandler(userRequest(token, 'maa-export', { ...params, ...extra }))).json()
      expect(await download()).toMatchObject({ consumed_coupon: false, result: { plans } })
      await saveUserProfile({ ...profile, authorization_source: 'admin_grant', permission: 'growth' })
      await grantItem({ userId: user.id, itemCode: 'maa_export_trial_coupon', quantity: 1,
        expiry: { mode: 'never' }, sourceType: 'test', sourceId: 'export', recipientRole: 'test' })
      expect(await download()).toMatchObject({ code: 'maa_export_coupon_required' })
      const receipt = await download({ use_coupon: true })
      expect(receipt).toMatchObject({ consumed_coupon: true, result: { plans } })
      const file = await personalFile()
      expect(file.inventory.operations).toMatchObject([{ operation_type: 'maa_export', response_json: { consumed_coupon: true, result_id: id } }])
      expect(file.inventory.consumptions).toHaveLength(1)
      expect(await download({ use_coupon: true, recover_only: true })).toEqual(receipt)
      expect((await personalFile()).inventory.consumptions).toHaveLength(1)
    }
  })

  it('exports invitation, reorder submission, idempotency, and legacy workspace fixtures', async () => {
    const now = new Date('2026-07-31T06:00:00.000Z')
    const user = await seedUser('export-user@example.test', now)
    const invitee = await seedUser('export-invitee@example.test', now)
    const profile = await seedProfile(user.id, now)
    const token = await seedSession(user.id, now)
    const ownerKey = `reorder-job:${profile.id}`
    const jobId = randomUUID()
    await query('insert into invitation_codes (user_id, code, created_at) values ($1, $2, $3)', [
      user.id,
      'ABCDEFGHJK',
      now.toISOString(),
    ])
    await query(
      `insert into invitations
        (id, inviter_user_id, invitee_user_id, invitation_code, status, registered_at,
         activated_at, settled_at, settings_snapshot, settlement_json, updated_at)
       values ($1, $2, $3, 'ABCDEFGHJK', 'registered', $4, null, null,
               '{"version":1}'::jsonb, null, $4)`,
      [randomUUID(), user.id, invitee.id, now.toISOString()],
    )
    await query(
      `insert into user_workspaces
        (user_id, operators_json, config_json, elite_overrides_json, last_result_json, record_json, updated_at)
       values ($1, null, null, '{}'::jsonb, null, $2::jsonb, $3)`,
      [user.id, JSON.stringify({ version: 1, config, operators: [{ id: 'original' }], last_result: { plans: ['generated'] },
        result_history: [{ name: 'old', config, result: { plans: ['generated'] } }],
        archived_results: [{ name: 'saved', result: { plans: ['generated'] } }] }), now.toISOString()],
    )
    await query(
      `insert into optimize_jobs
        (id, status, priority, owner_key, permission, source, payload_json, result_json,
         created_at, updated_at, profile_id, billing_user_id)
       values ($1, 'succeeded', 0, $2, 'growth', 'reorder_check', '{}'::jsonb,
               '{"result":"exported"}'::jsonb, $3, $3, $4, $5)`,
      [jobId, ownerKey, now.toISOString(), profile.id, user.id],
    )
    await query(
      `insert into optimization_submissions (id, owner_key, billing_user_id, created_at)
       values ($1, $2, $3, $4)`,
      [randomUUID(), ownerKey, user.id, now.toISOString()],
    )
    await query(
      `insert into optimization_idempotency
        (owner_key, idempotency_key, request_hash, status, job_id, response_json, created_at, updated_at)
       values ($1, 'export-idempotency', 'export-request-hash', 'completed', $2,
               '{"response":"exported"}'::jsonb, $3, $3)`,
      [ownerKey, jobId, now.toISOString()],
    )

    await query(`insert into optimization_result_history
      (profile_id, id, name, created_at, result_json, source, archived_at)
      values ($1, 'archived', 'saved', $2, '{"plans":["generated"]}', 'manual', now())`, [profile.id, now.toISOString()])
    await query(`insert into inventory_operations (id, user_id, idempotency_key, operation_type, request_hash, response_json, created_at)
      values ($1, $2, 'archive', 'result_history_mutation', 'request',
        '{"action":"archive","result_id":"archived","workspace":{"last_result":{"plans":["generated"]}}}', now())`, [randomUUID(), user.id])
    const response = await accountDataHandler(new Request('http://localhost/api/user/data/export', {
      headers: { Cookie: `maa_session=${token}` },
    }))
    const body = await response.json() as Record<string, any>

    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(body.version).toBe(4)
    expect(body.invitation_code).toMatchObject({ code: 'ABCDEFGHJK' })
    expect(body.invitations).toEqual([
      expect.objectContaining({ role: 'inviter', invitation_code: 'ABCDEFGHJK' }),
    ])
    expect(body.legacy_workspace).toEqual({ version: 1, operators: [{ id: 'original' }], config,
      result_history: [{ name: 'old', config }], archived_results: [{ name: 'saved' }] })
    expect(body.optimization_results).toMatchObject([{ id: 'archived', source: 'manual', name: 'saved', archived_at: expect.any(String) }])
    expect(body.inventory.operations[0].response_json).toEqual({ action: 'archive', result_id: 'archived' })
    expect(JSON.stringify(body)).not.toContain('"plans"')
    expect(body.optimize_jobs[0]).not.toHaveProperty('result_json')
    expect(body.optimization_idempotency[0]).not.toHaveProperty('response_json')
    expect(body.optimization_submissions).toEqual([
      expect.objectContaining({ owner_key: ownerKey, billing_user_id: user.id }),
    ])
    expect(body.optimization_idempotency).toEqual([
      expect.objectContaining({
        owner_key: ownerKey,
        request_hash: 'export-request-hash',
      }),
    ])
    expect(body.coverage.account_deletion_email_outbox).toMatchObject({ disposition: 'exclude' })
  })
})

describe('account data concurrent mutations and complete exports', () => {
  it('clears only credentials after an administrator freezes the profile', async () => {
    const now = new Date()
    const user = await seedUser('clear-race@example.test', now)
    const profile = await seedProfile(user.id, now)
    const token = await seedSession(user.id, now)
    await saveUserProfile({ ...profile, skland_binding: binding(now) })
    const response = await afterRead(
      (text) => text.includes('coalesce(target.record_json'),
      () => accountDataHandler(userRequest(token, 'data/credential/clear', { profile_id: profile.id })),
      () => saveUserProfileByAdmin({ ...profile, skland_binding: binding(now), status: 'frozen', note: 'reviewed',
        updated_at: new Date(now.getTime() + 1).toISOString() }, {
        expectedUpdatedAt: profile.updated_at,
        audit: { actorUsername: 'fixture-admin', action: 'profile.freeze', targetType: 'profile',
          targetId: profile.id, reason: 'concurrency regression', requestId: randomUUID() },
      }),
    )
    expect(response.status).toBe(200)
    expect(await getProfileById(profile.id)).toMatchObject({ status: 'frozen', note: 'reviewed',
      skland_binding: { uid: 'fixture-uid', encrypted_cred: '', credential_status: 'invalid' } })
  })

  it('preserves a workspace saved after rename observed a missing workspace', async () => {
    const now = new Date()
    const user = await seedUser('rename-race@example.test', now)
    const profile = await seedProfile(user.id, now)
    await saveUserProfile({ ...profile, authorization_source: 'admin_grant' })
    const token = await seedSession(user.id, now)
    const response = await afterRead(
      (text) => text.includes('select record_json from user_profile_workspaces where profile_id'),
      () => userProfilesHandler(userRequest(token, 'profiles', { profile_id: profile.id, display_name: 'renamed' }, 'PATCH')),
      () => updateProfileWorkspaceAtomically(profile.id, () => ({ ...emptyWorkspace(profile.id), config })),
    )
    expect(response.status).toBe(200)
    expect((await getProfileWorkspace(profile.id))?.config).toEqual(config)
  })

  it('exports every saved plan and the retained merged source workspace without credentials', async () => {
    const now = new Date()
    const user = await seedUser('complete-export@example.test', now)
    const target = { ...await seedProfile(user.id, now), permission: 'advanced' as const,
      authorization_source: 'admin_grant' as const, skland_binding: binding(now) }
    const source = { ...await seedProfile(user.id, now), kind: 'free_preview' as const,
      skland_binding: binding(now) }
    await saveUserProfile(target)
    await saveUserProfile(source)
    await updateProfileWorkspaceAtomically(source.id, () => ({ ...emptyWorkspace(source.id), config,
      operators: [{ id: 'source-operator', name: 'source', own: true, elite: 1, rarity: 5 }] }))
    await updateProfileWorkspaceAtomically(target.id, () => ({ ...emptyWorkspace(target.id), config,
      saved_configs: Array.from({ length: 4 }, (_, index) => ({ id: `plan-${index}`, name: `plan ${index}`, config,
        created_at: now.toISOString(), updated_at: now.toISOString(), last_used_at: null })) }))
    await query(`insert into profile_entitlement_balances (profile_id, entitlement_type, units, updated_at)
      values ($1, 'plan_slots', 1, now())`, [target.id])
    await mergeDuplicateSklandProfiles(user.id, await listProfilesForUser(user.id))
    expect((await getProfileById(source.id))?.merged_into_profile_id).toBe(target.id)
    const token = await seedSession(user.id, now)
    const response = await accountDataHandler(userRequest(token, 'data/export'))
    const exported = await response.json()
    expect(response.status).toBe(200)
    expect(exported.profiles.map((item: { id: string }) => item.id)).toEqual(expect.arrayContaining([target.id, source.id]))
    expect(exported.workspaces.find((item: { profile_id: string }) => item.profile_id === target.id).saved_configs).toHaveLength(4)
    expect(exported.workspaces.find((item: { profile_id: string }) => item.profile_id === source.id).operators[0].id).toBe('source-operator')
    expect(JSON.stringify(exported)).not.toContain('fixture-encrypted-credential')
  })
})

function binding(now: Date) {
  return { uid: 'fixture-uid', nickname: 'fixture', channel_name: 'official', bound_at: now.toISOString(),
    last_imported_at: null, encrypted_cred: 'fixture-encrypted-credential', credential_status: 'available' as const }
}

function userRequest(token: string, path: string, body?: unknown, method = body ? 'POST' : 'GET') {
  return new Request(`http://localhost/api/user/${path}`, { method,
    headers: { Cookie: `maa_session=${token}`, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
}

async function afterRead(
  matches: (text: string) => boolean,
  start: () => Promise<Response>,
  concurrent: () => Promise<unknown>,
): Promise<Response> {
  const pool = getPool()
  const original = pool.query.bind(pool)
  let observed!: () => void
  let release!: () => void
  const read = new Promise<void>((resolve) => { observed = resolve })
  const gate = new Promise<void>((resolve) => { release = resolve })
  let intercepted = false
  const spy = vi.spyOn(pool, 'query').mockImplementation((async (statement: string | { text: string; values?: unknown[] }, values?: unknown[]) => {
    const result = await original(statement, values)
    if (!intercepted && matches(typeof statement === 'string' ? statement : statement.text)) {
      intercepted = true
      observed()
      await gate
    }
    return result
  }) as typeof pool.query)
  const operation = start()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([read, operation.then(() => { throw new Error('Request completed before the read barrier') }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Read barrier timed out')), 10_000) })])
    await concurrent()
  } finally {
    clearTimeout(timer)
    spy.mockRestore()
    release()
  }
  return operation
}

async function seedUser(email: string, now: Date): Promise<UserAccountRecord> {
  const timestamp = now.toISOString()
  const user: UserAccountRecord = {
    version: 1,
    id: randomUUID(),
    email,
    password_hash: 'password-hash',
    salt: 'salt',
    iterations: 1,
    permission: 'growth',
    status: 'active',
    cdk_key: null,
    cdk_code_hash: null,
    cdk_order_hash: null,
    email_verified_at: timestamp,
    created_at: timestamp,
    updated_at: timestamp,
  }
  await query(
    `insert into user_accounts
      (id, email, password_hash, salt, iterations, permission, status, cdk_key,
       cdk_code_hash, cdk_order_hash, email_verified_at, record_json, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, 'active', null, null, null, $7, $8::jsonb, $7, $7)`,
    [user.id, user.email, user.password_hash, user.salt, user.iterations, user.permission, timestamp, JSON.stringify(user)],
  )
  return user
}

async function seedProfile(userId: string, now: Date): Promise<UserGameAccountRecord> {
  const timestamp = now.toISOString()
  const profile: UserGameAccountRecord = {
    version: 1,
    id: randomUUID(),
    user_id: userId,
    kind: 'cdk',
    cdk_key: null,
    cdk_code_hash: null,
    cdk_order_hash: null,
    permission: 'growth',
    status: 'active',
    archived_at: null,
    display_name: '导出档案',
    note: '',
    skland_binding: null,
    skland_pending_binding: null,
    created_at: timestamp,
    updated_at: timestamp,
  }
  await query(
    `insert into user_game_accounts
      (id, user_id, cdk_key, cdk_code_hash, cdk_order_hash, permission, status,
       display_name, note, record_json, created_at, updated_at, kind, archived_at)
     values ($1, $2, null, null, null, $3, 'active', $4, '', $5::jsonb, $6, $6, 'cdk', null)`,
    [profile.id, userId, profile.permission, profile.display_name, JSON.stringify(profile), timestamp],
  )
  return profile
}

async function seedSession(userId: string, now: Date): Promise<string> {
  const token = 'a'.repeat(43)
  const timestamp = now.toISOString()
  const session: UserSessionRecord = {
    version: 1,
    id: randomUUID(),
    user_id: userId,
    token_hash: createHash('sha256').update(token).digest('hex'),
    created_at: timestamp,
    last_seen_at: timestamp,
    expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
  }
  await query(
    `insert into user_sessions
      (id, user_id, token_hash, record_json, created_at, last_seen_at, expires_at)
     values ($1, $2, $3, $4::jsonb, $5, $5, $6)`,
    [session.id, session.user_id, session.token_hash, JSON.stringify(session), timestamp, session.expires_at],
  )
  return token
}
