import { randomUUID } from 'node:crypto'
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { closePool, query, withTransaction } from './postgres'
import { ensureDatabaseSchema } from './schema'
import { comparisonPayload, scenarioResult } from '../test-fixtures/scenario-comparison'
import { CdkAlreadyRedeemedError, createRequestHash, redeemCdkAtomically, saveProfileInTransaction, saveWorkspaceInTransaction } from './cdk-redemption'
import {
  CdkScenarioQuotaExceededError,
  claimCdkRecord,
  createPostgresCdkRecordStore,
  releaseCdkScenarioQuotaInTransaction,
  reserveCdkScenarioQuotaInTransaction,
  settleCdkScenarioQuotaInTransaction,
} from './cdk-store'
import { createPostgresUsageEventStore } from './usage-store'
import {
  emptyWorkspace,
  saveUserProfile,
  updateUserProfileMetadata,
  type UserAccountRecord,
  type UserGameAccountRecord,
} from './user-store'
import { hashCdk, isProfileCdkRecord, type CdkRecord, type LegacyProfileCdkRecord } from '../handlers/license-utils'
import { resolveProfileAuthorization } from '../handlers/profile-authorization'
import { redeemProfileCdk, redeemCdkForExistingProfile } from '../handlers/user-auth'
import { adjustBalance, applyBalanceChangeInTransaction, BalanceError, createBalanceRequestHash, getBalanceSummary, releaseScheduleBalanceInTransaction, reserveScheduleBalanceInTransaction, reverseQualificationCredit, settleScheduleBalanceInTransaction } from './balance-store'
import { getMeteredScheduleQuote } from '../../src/lib/metered-billing'
import { batchArchiveCommercialProfiles, createCommercialProfile, createOrConvertMeteredPersonal, deleteCommercialProfile, listCommercialProfiles, patchCommercialProfile, updateCommercialAccount } from './metered-profile-store'
import { createLifetimeProfileForJsonImport, getItemBalance, getProfileCapacityLimits, grantItem, grantItemInTransaction } from './inventory-store'
import { createPostgresOptimizeJobStore } from './optimize-job-store'

let container: StartedPostgreSqlContainer

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start()
  process.env.DATABASE_URL = container.getConnectionUri()
  await ensureDatabaseSchema()
})

afterAll(async () => {
  await closePool()
  if (container) await container.stop()
})

describe('CDK redemption PostgreSQL concurrency', () => {
  it('allows only one concurrent claimant and persists exactly one authorization record', async () => {
    const key = await seedCdk()
    const attempt = (orderHash: string) => redeemCdkAtomically({
      key,
      idempotencyScope: `concurrent:${orderHash}`,
      requestHash: orderHash,
      complete: async (_client, record) => ({
        record: { ...record, status: 'used' as const, used_at: new Date().toISOString(), license_order_hash: orderHash },
        response: { orderHash },
      }),
    })
    const results = await Promise.allSettled([attempt('order-a'), attempt('order-b')])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((result) => result.status === 'rejected' && result.reason instanceof CdkAlreadyRedeemedError)).toHaveLength(1)
    const row = await query<{ status: string; license_order_hash: string }>('select status, license_order_hash from cdk_records where key = $1', [key])
    expect(row.rows[0]).toMatchObject({ status: 'used' })
    expect(['order-a', 'order-b']).toContain(row.rows[0]?.license_order_hash)
  })

  it('builds dashboard account additions from CDK redemptions and free preview claims', async () => {
    const date = new Date().toISOString().slice(0, 10)
    const store = createPostgresUsageEventStore()
    const before = await store.getStats([date])

    await seedUsedCdk()
    const claimedAt = new Date().toISOString()
    const claim = {
      uid_hash: randomUUID().replaceAll('-', ''),
      user_id: randomUUID(),
      profile_id: randomUUID(),
      claimed_at: claimedAt,
    }
    await query(
      `insert into free_preview_claims (uid_hash, user_id, profile_id, claimed_at, record_json)
       values ($1, $2, $3, $4, $5::jsonb)`,
      [claim.uid_hash, claim.user_id, claim.profile_id, claim.claimed_at, JSON.stringify(claim)],
    )

    const after = await store.getStats([date])
    expect(after.totals.cdk_redeems - before.totals.cdk_redeems).toBe(1)
    expect(after.totals.free_previews - before.totals.free_previews).toBe(1)
    expect(after.totals.account_additions - before.totals.account_additions).toBe(2)
    expect(after.days[0]).toMatchObject({
      cdk_redeems: after.totals.cdk_redeems,
      free_previews: after.totals.free_previews,
      account_additions: after.totals.account_additions,
    })
  })

  it('replays a completed idempotent request and rejects a mismatched key reuse', async () => {
    const key = await seedCdk()
    const run = (requestHash: string) => redeemCdkAtomically({
      key,
      idempotencyKey: 'same-key',
      idempotencyScope: 'license-file',
      requestHash,
      complete: async (_client, record) => ({
        record: { ...record, status: 'used' as const, used_at: new Date().toISOString(), license_order_hash: 'order-replay' },
        response: { profile_id: 'profile-a' },
      }),
    })
    expect((await run('request-a')).replayed).toBe(false)
    expect(await run('request-a')).toEqual({ response: { profile_id: 'profile-a' }, replayed: true })
    await expect(run('request-b')).rejects.toMatchObject({ name: 'IdempotencyConflictError' })
  })

  it('replays a default-named profile redemption after the profile count changes', async () => {
    const previousSecret = process.env.CDK_HASH_SECRET
    process.env.CDK_HASH_SECRET = 'profile-replay-test-secret'
    try {
      const userId = await seedUser()
      const now = new Date().toISOString()
      const user: UserAccountRecord = {
        version: 1,
        id: userId,
        email: `${userId}@example.test`,
        password_hash: 'hash',
        salt: 'salt',
        iterations: 1,
        permission: 'growth',
        status: 'active',
        cdk_key: null,
        cdk_code_hash: null,
        cdk_order_hash: null,
        email_verified_at: now,
        created_at: now,
        updated_at: now,
      }
      const code = `REPLAY-${randomUUID()}`
      const codeHash = hashCdk(code, process.env.CDK_HASH_SECRET)
      const key = `cdk/${codeHash}.json`
      await createPostgresCdkRecordStore().create(key, {
        version: 2,
        cdk_type: 'profile',
        code_hash: codeHash,
        permission: 'growth',
        balance_amount: null,
        status: 'unused',
        created_at: now,
        used_at: null,
        order_note: null,
        license_order_hash: null,
        operator_count: null,
        config_desc: null,
      })

      const first = await redeemProfileCdk(user, code, undefined, undefined, 'default-name-replay')
      const replay = await redeemProfileCdk(user, code, undefined, undefined, 'default-name-replay')

      expect(first).toMatchObject({ ok: true, profile: { display_name: '账号 1' } })
      expect(replay).toMatchObject({ ok: true, profile: { id: first.ok ? first.profile.id : '' } })
      expect(first.ok && await getProfileCapacityLimits(first.profile.id)).toMatchObject({ archive: 3 })
      expect((await query('select 1 from entitlement_ledger where reference_type = $1 and reference_id = $2', ['cdk_redemption', key])).rowCount).toBe(1)
      expect((await query('select 1 from reward_grants where user_id = $1', [userId])).rowCount).toBe(0)
    } finally {
      if (previousSecret === undefined) delete process.env.CDK_HASH_SECRET
      else process.env.CDK_HASH_SECRET = previousSecret
    }
  })

  it.each([
    { duration: 'lifetime', kind: 'free_preview', expiresAt: null, units: 3 },
    { duration: 'month', kind: 'free_preview', expiresAt: null, units: 1 },
    { duration: 'half_year', kind: 'metered_personal', expiresAt: null, units: 1 },
    { duration: 'year', kind: 'free_preview', expiresAt: null, units: 1 },
    { duration: undefined, kind: 'free_preview', expiresAt: '2099-01-01T00:00:00.000Z', units: 1 },
  ] as const)('grants $units archive slots for $duration CDKs without stacking renewals or concurrent retries', async ({ duration, kind, expiresAt, units }) => {
    const previousSecret = process.env.CDK_HASH_SECRET
    process.env.CDK_HASH_SECRET = 'archive-gift-test-secret'
    try {
      const userId = await seedUser()
      const now = new Date().toISOString()
      const user: UserAccountRecord = {
        version: 1, id: userId, email: `${userId}@example.test`, password_hash: 'hash', salt: 'salt', iterations: 1,
        permission: 'growth', status: 'active', cdk_key: null, cdk_code_hash: null, cdk_order_hash: null,
        email_verified_at: now, created_at: now, updated_at: now,
      }
      const profileId = randomUUID()
      await saveUserProfile({
        version: 1, id: profileId, user_id: userId, kind, cdk_key: null, cdk_code_hash: null, cdk_order_hash: null,
        permission: 'growth', status: 'active', display_name: 'Existing profile', note: '', created_at: now, updated_at: now,
      })
      await query(
        `insert into profile_entitlement_balances (profile_id, entitlement_type, units, updated_at)
         values ($1, 'archive_slots', 2, now())`, [profileId],
      )
      const code = `ARCHIVE-${randomUUID()}`
      const codeHash = hashCdk(code, process.env.CDK_HASH_SECRET)
      const key = `cdk/${codeHash}.json`
      await createPostgresCdkRecordStore().create(key, {
        version: 2, cdk_type: 'profile', code_hash: codeHash, permission: 'advanced', balance_amount: null,
        profile_duration: duration, profile_expires_at: expiresAt, status: 'unused', created_at: now, used_at: null,
        order_note: null, license_order_hash: null, operator_count: null, config_desc: null,
      })
      const redeem = () => redeemCdkForExistingProfile(user, profileId, code, undefined, undefined, 'archive-gift')
      const results = await Promise.all([redeem(), redeem()])
      expect(results.every((result) => result.ok)).toBe(true)
      expect(results[0]).toEqual(results[1])
      expect(await getProfileCapacityLimits(profileId)).toMatchObject({ archive: 2 + units })
      expect((await query<{ units: number }>(
        'select units from entitlement_ledger where profile_id = $1 and reference_type = $2 and reference_id = $3',
        [profileId, 'cdk_redemption', key],
      )).rows).toEqual([{ units }])
      expect((await query('select 1 from reward_grants where user_id = $1', [userId])).rowCount).toBe(0)
      const rebind = (key: string) => redeemCdkAtomically({
        key,
        idempotencyScope: `renewal:${profileId}`,
        requestHash: key,
        complete: async (_client, record) => ({
          record: { ...record, status: 'used' as const, used_at: now, profile_id: profileId, account_id: userId },
          response: { profile_id: profileId },
        }),
      })
      const renewalKeys = await Promise.all([
        seedCdk({ profile_duration: duration, profile_expires_at: expiresAt }),
        seedCdk({ profile_duration: duration, profile_expires_at: expiresAt }),
      ])
      await Promise.all(renewalKeys.map(rebind))
      expect(await getProfileCapacityLimits(profileId)).toMatchObject({ archive: 2 + units })
      expect((await query(
        "select 1 from entitlement_ledger where profile_id = $1 and reference_type = 'cdk_redemption'", [profileId],
      )).rowCount).toBe(1)
      await rebind(await seedCdk())
      expect(await getProfileCapacityLimits(profileId)).toMatchObject({ archive: 5 })
      expect((await query<{ units: number }>(
        `select sum(units)::integer as units from entitlement_ledger
         where profile_id = $1 and reference_type = 'cdk_redemption'`, [profileId],
      )).rows).toEqual([{ units: 3 }])
    } finally {
      if (previousSecret === undefined) delete process.env.CDK_HASH_SECRET
      else process.env.CDK_HASH_SECRET = previousSecret
    }
  })

  it('rolls back every CDK in a failed batch create', async () => {
    const store = createPostgresCdkRecordStore()
    const codeHash = randomUUID().replaceAll('-', '')
    const key = `cdk/${codeHash}.json`
    const record: LegacyProfileCdkRecord = {
      version: 1,
      code_hash: codeHash,
      permission: 'growth',
      status: 'unused',
      created_at: new Date().toISOString(),
      used_at: null,
      order_note: null,
      license_order_hash: null,
      operator_count: null,
      config_desc: null,
    }

    const operation = { id: randomUUID(), admin: 'issuer', requestHash: 'duplicate' }
    await expect(store.createBatch([{ key, record }, { key, record }], operation)).rejects.toThrow('CDK record already exists')
    expect((await query('select 1 from cdk_issuance_batches where operation_id=$1', [operation.id])).rowCount).toBe(0)
    expect((await query('select 1 from admin_operation_audit where target_id=$1', [operation.id])).rowCount).toBe(0)
    expect((await query('select 1 from cdk_records where key = $1', [key])).rowCount).toBe(0)
  })

  it('keeps conditional delete and redemption claim mutually exclusive', async () => {
    const store = createPostgresCdkRecordStore()
    const key = await seedCdk()
    const [claimed, deleted] = await Promise.all([
      withTransaction((client) => claimCdkRecord(client, key)),
      store.deleteUnused(key),
    ])

    expect(Boolean(claimed)).not.toBe(deleted)
    const remaining = await query<{ status: string }>('select status from cdk_records where key = $1', [key])
    expect(deleted ? remaining.rowCount : remaining.rows[0]?.status).toBe(deleted ? 0 : 'claiming')
  })

  function scenarioAdmission(key: string, couponUserId?: string) {
    const store = createPostgresOptimizeJobStore()
    const submit = (request = randomUUID()) => store.admitJob({
      id: randomUUID(), owner_key: key, permission: couponUserId ? 'growth' : 'advanced', source: 'scenario_comparison', priority: 10,
      payload_json: comparisonPayload(key.slice('cdk/'.length, -'.json'.length)),
      idempotency_key: request, request_hash: request,
      reward_item_codes: couponUserId ? ['scenario_simulation_coupon'] : [], reward_user_id: couponUserId,
    })
    const usage = async () => (await query<{ record_json: LegacyProfileCdkRecord }>(
      'select record_json from cdk_records where key = $1', [key],
    )).rows[0].record_json
    return { store, submit, usage }
  }

  it.each([['month', 1], ['half_year', 3], ['year', 8]] as const)('admits %s scenarios atomically through the last included use', async (profile_duration, limit) => {
    const key = await seedUsedCdk({ permission: 'advanced', profile_duration, scenario_comparison_count: limit - 1 })
    const { store, submit, usage } = scenarioAdmission(key)
    const request = randomUUID()
    const [first, replay] = await Promise.all([submit(request), submit(request)])
    expect(first.job.id).toBe(replay.job.id)
    expect(first.replayed).not.toBe(replay.replayed)
    expect(await usage()).toMatchObject({ scenario_comparison_reserved_count: 1, scenario_comparison_count: limit - 1 })
    await store.requestCancel(first.job.id)
    expect(await usage()).toMatchObject({ scenario_comparison_reserved_count: 0 })
    const attempts = await Promise.allSettled([submit(), submit()])
    expect(attempts.filter(result => result.status === 'rejected')).toMatchObject([
      { reason: { code: 'subscription_scenario_quota_exceeded', status: 409 } },
    ])
    for (const table of ['optimize_jobs', 'optimization_idempotency', 'optimization_submissions']) {
      expect((await query(`select * from ${table} where owner_key = $1`, [key])).rowCount).toBe(2)
    }
    const lock = randomUUID()
    const claimed = await store.claimNextJob('scenario', lock, new Date(Date.now() + 60_000).toISOString(), 2)
    expect(claimed?.owner_key).toBe(key)
    expect(await store.completeAttempt(claimed!.id, 1, 'scenario', lock, scenarioResult())).toBe(true)
    expect(await usage()).toMatchObject({ scenario_comparison_reserved_count: 0, scenario_comparison_count: limit })
  })

  it('admits distinct scenarios with spare capacity and releases a retry stranded by a lower failure limit', async () => {
    const key = await seedUsedCdk({ permission: 'advanced', profile_duration: 'half_year' })
    const { store, submit, usage } = scenarioAdmission(key)
    const jobs = await Promise.all([submit(), submit()])
    expect((await usage()).scenario_comparison_reserved_count).toBe(2)
    await store.requestCancel(jobs[1].job.id)
    const lock = randomUUID()
    const claim = (limit: number) => store.claimNextJob('scenario', lock, new Date(Date.now() + 60_000).toISOString(), limit)
    const job = jobs[0].job
    expect((await claim(2))?.id).toBe(job.id)
    await store.retryFailedAttempt(job.id, 1, 'scenario', lock, 'worker_crash', 'test', 2)
    await query('update optimize_jobs set next_attempt_at = now() where id = $1', [job.id])
    expect(await claim(1)).toBeNull()
    expect((await usage()).scenario_comparison_reserved_count).toBe(1)
    await store.expireQueuedJobs(job.expires_at!)
    expect((await store.getJob(job.id))?.failure_kind).toBe('queue_expired')
    expect((await usage()).scenario_comparison_reserved_count).toBe(0)
  })

  it.each(['lifetime', 'month'] as const)('keeps %s scenarios without included usage separate from periodic reservations', async (profile_duration) => {
    const coupon = profile_duration === 'month'
    const permission = coupon ? 'growth' : 'advanced'
    const key = await seedUsedCdk({ permission, profile_duration })
    const userId = await seedUser()
    await grantItem({ userId, itemCode: 'scenario_simulation_coupon', quantity: 1, expiry: { mode: 'never' },
      sourceType: 'regression', sourceId: randomUUID(), recipientRole: 'user' })
    const { store, submit } = scenarioAdmission(key, coupon ? userId : undefined)
    const { job } = await submit()
    expect((await query('select * from optimization_job_effects where job_id = $1', [job.id])).rowCount).toBe(0)
    const lock = randomUUID()
    const claimed = await store.claimNextJob('scenario', lock, new Date(Date.now() + 60_000).toISOString(), 2)
    expect(claimed?.id).toBe(job.id)
    expect(await store.completeAttempt(job.id, 1, 'scenario', lock, scenarioResult())).toBe(true)
    expect(await getItemBalance(userId, 'scenario_simulation_coupon')).toBe(coupon ? 0 : 1)
  })

  it.each([['', false], ['ff', false], ['s', false], ['fsf', false], ['vs', false], ['ss', true], ['fvv', true], ['sssf', true]] as const)(
    'settles only delivered comparisons (%s) for either quota or a coupon', async (states, delivered) => {
      for (const coupon of [false, true]) {
        const userId = await seedUser()
        const key = await seedUsedCdk({ permission: coupon ? 'growth' : 'advanced', profile_duration: 'month' })
        await grantItem({ userId, itemCode: 'scenario_simulation_coupon', quantity: 1, expiry: { mode: 'never' },
          sourceType: 'regression', sourceId: randomUUID(), recipientRole: 'user' })
        const { store, submit, usage } = scenarioAdmission(key, coupon ? userId : undefined)
        const { job } = await submit()
        const lock = randomUUID()
        expect((await store.claimNextJob('scenario', lock, new Date(Date.now() + 60_000).toISOString(), 2))?.id).toBe(job.id)
        const complete = (token: string, result: unknown) => store.completeAttempt(job.id, 1, 'scenario', token, result)
        expect(await complete('stale', scenarioResult())).toBe(false)
        expect(await complete(lock, scenarioResult(states))).toBe(delivered)
        expect(await complete(lock, scenarioResult())).toBe(false)
        const saved = await store.getJob(job.id)
        expect(saved?.status).toBe(delivered ? 'succeeded' : 'failed')
        if (delivered) expect(saved?.result_json).toMatchObject({ scenarioCount: states.length })
        else expect(saved?.error_message).toContain('不足两个')
        const record = await usage()
        expect(record.scenario_comparison_count ?? 0).toBe(!coupon && delivered ? 1 : 0)
        expect(record.scenario_comparison_reserved_count ?? 0).toBe(0)
        expect(await getItemBalance(userId, 'scenario_simulation_coupon')).toBe(coupon && delivered ? 0 : 1)
      }
    })

  it('reserves, settles, releases, and enforces periodic CDK scenario quotas atomically', async () => {
    const key = await seedUsedCdk({ permission: 'advanced', profile_duration: 'half_year' })
    const codeHash = key.slice('cdk/'.length, -'.json'.length)
    const jobIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID()]
    await query(
      `insert into optimize_jobs
        (id, status, priority, owner_key, permission, source, payload_json, created_at, updated_at)
       select job.id, 'queued', 10, 'scenario-quota:' || job.id, 'advanced',
              'scenario_comparison', '{}'::jsonb, now(), now()
         from unnest($1::text[]) as job(id)`,
      [jobIds],
    )
    const reserve = (jobId: string) => withTransaction((client) => reserveCdkScenarioQuotaInTransaction(client, {
      jobId,
      codeHash,
    }))
    const release = (jobId: string) => withTransaction((client) => releaseCdkScenarioQuotaInTransaction(client, jobId))
    const settle = (jobId: string) => withTransaction((client) => settleCdkScenarioQuotaInTransaction(client, jobId))

    await Promise.all(jobIds.slice(0, 3).map(reserve))
    await expect(reserve(jobIds[3]!)).rejects.toBeInstanceOf(CdkScenarioQuotaExceededError)
    const reservedRecord = (await query<{ record_json: CdkRecord }>(
      'select record_json from cdk_records where key = $1',
      [key],
    )).rows[0]?.record_json
    expect(reservedRecord?.scenario_comparison_count ?? 0).toBe(0)
    expect(reservedRecord?.scenario_comparison_reserved_count).toBe(3)

    await expect(release(jobIds[1]!)).resolves.toBe(true)
    await expect(release(jobIds[1]!)).resolves.toBe(false)
    await expect(reserve(jobIds[3]!)).resolves.toBe(true)
    await expect(Promise.all([settle(jobIds[0]!), settle(jobIds[2]!), settle(jobIds[3]!)])).resolves.toEqual([true, true, true])
    await expect(settle(jobIds[0]!)).resolves.toBe(false)

    const finalRecord = (await query<{ record_json: CdkRecord }>(
      'select record_json from cdk_records where key = $1',
      [key],
    )).rows[0]?.record_json
    expect(finalRecord).toMatchObject({
      scenario_comparison_count: 3,
      scenario_comparison_reserved_count: 0,
    })
    const effects = await query<{ job_id: string; status: string }>(
      `select job_id, metadata_json->>'status' as status
         from optimization_job_effects
        where job_id = any($1::text[]) and effect_type = 'cdk_scenario_quota'`,
      [jobIds],
    )
    expect(new Map(effects.rows.map((row) => [row.job_id, row.status]))).toEqual(new Map([
      [jobIds[0]!, 'applied'],
      [jobIds[1]!, 'released'],
      [jobIds[2]!, 'applied'],
      [jobIds[3]!, 'applied'],
    ]))
  })

  it('synchronizes linked profile authorization in the same CDK mutation', async () => {
    const store = createPostgresCdkRecordStore()
    const userId = await seedUser()
    const key = await seedUsedCdk({ permission: 'ultimate' })
    const cdk = await store.get(key)
    const now = new Date().toISOString()
    const profileId = randomUUID()
    await saveUserProfile({
      version: 1,
      id: profileId,
      user_id: userId,
      kind: 'cdk',
      cdk_key: key,
      cdk_code_hash: cdk!.code_hash,
      cdk_order_hash: cdk!.license_order_hash,
      permission: 'ultimate',
      status: 'active',
      display_name: '同步档案',
      note: '',
      created_at: now,
      updated_at: now,
    })

    await store.mutate(key, (current) => isProfileCdkRecord(current) ? { ...current, permission: 'recommended' } : null)
    expect((await query<{ permission: string; record_json: UserGameAccountRecord }>(
      'select permission, record_json from user_game_accounts where id = $1', [profileId],
    )).rows[0]).toMatchObject({ permission: 'recommended', record_json: { permission: 'recommended', status: 'active' } })

    const effects: boolean[] = []
    const options = { allowedStatuses: ['used' as const], onProfileSync: (updated: boolean) => effects.push(updated) }
    const oldKey = await seedUsedCdk({ permission: 'advanced' })
    await store.mutate(oldKey, current => ({ ...current, status: 'revoked' }), options)
    await store.mutate(key, (current) => ({ ...current, status: 'revoked', revoked_at: new Date().toISOString() }), options)
    expect(effects).toEqual([false, true])
    expect((await query<{ status: string; record_json: UserGameAccountRecord }>(
      'select status, record_json from user_game_accounts where id = $1', [profileId],
    )).rows[0]).toMatchObject({ status: 'revoked', record_json: { permission: 'recommended', status: 'revoked' } })
  })

  it('updates profile metadata without overwriting concurrent binding fields', async () => {
    const userId = await seedUser()
    const profileId = randomUUID()
    const now = new Date().toISOString()
    await saveUserProfile({
      version: 1,
      id: profileId,
      user_id: userId,
      kind: 'free_preview',
      cdk_key: null,
      cdk_code_hash: null,
      cdk_order_hash: null,
      permission: 'growth',
      status: 'active',
      display_name: '旧名称',
      note: '保留备注',
      created_at: now,
      updated_at: now,
    })

    await Promise.all([
      updateUserProfileMetadata(userId, profileId, { displayName: '新名称' }),
      query(
        `update user_game_accounts
            set record_json = record_json || $2::jsonb
          where id = $1`,
        [profileId, JSON.stringify({ skland_risk: { status: 'reviewed' } })],
      ),
    ])
    const saved = (await query<{ record_json: UserGameAccountRecord & { skland_risk?: { status: string } } }>(
      'select record_json from user_game_accounts where id = $1', [profileId],
    )).rows[0]?.record_json
    expect(saved).toMatchObject({ display_name: '新名称', note: '保留备注', skland_risk: { status: 'reviewed' } })
    const changes = await Promise.all([
      updateUserProfileMetadata(userId, profileId, { note: '新备注', expectedNote: '保留备注' }),
      ...['甲', '乙'].map(displayName => updateUserProfileMetadata(userId, profileId, { displayName, expectedDisplayName: '新名称' })),
    ])
    expect(changes[0]).toBeTruthy()
    expect(changes.filter(Boolean)).toHaveLength(2)
    const current = (await query('select display_name, note, record_json from user_game_accounts where id=$1', [profileId])).rows[0]
    expect(current.display_name).toMatch(/^[甲乙]$/)
    expect(current.note).toBe('新备注')
    expect(current.record_json).toMatchObject({ display_name: current.display_name, note: '新备注' })
  })

  it('rolls back profile, workspace, and archive gift when response persistence fails', async () => {
    const key = await seedCdk()
    const profileId = randomUUID()
    const userId = randomUUID()
    await query(
      `insert into user_accounts (id,email,password_hash,salt,iterations,permission,status,record_json,created_at,updated_at)
       values ($1,$2,'hash','salt',1,'growth','active',$3::jsonb,now(),now())`,
      [userId, `${userId}@example.test`, JSON.stringify({ version: 1, id: userId, email: `${userId}@example.test` })],
    )
    await expect(redeemCdkAtomically({
      key,
      idempotencyKey: 'rollback-gift',
      idempotencyScope: 'rollback',
      requestHash: createRequestHash({ profileId }),
      complete: async (client, record) => {
        const profile: UserGameAccountRecord = {
          version: 1, id: profileId, user_id: userId, kind: 'cdk', cdk_key: key, cdk_code_hash: record.code_hash,
          cdk_order_hash: 'order-rollback', permission: 'growth', status: 'active', display_name: 'Account', note: '', created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
        }
        await saveProfileInTransaction(client, profile)
        await saveWorkspaceInTransaction(client, emptyWorkspace(profile.id))
        return {
          record: { ...record, status: 'used' as const, profile_id: profileId, account_id: userId, used_at: profile.created_at },
          response: { toJSON() { throw new Error('injected failure') } },
        }
      },
    })).rejects.toThrow('injected failure')
    expect((await query('select 1 from user_game_accounts where id = $1', [profileId])).rowCount).toBe(0)
    expect((await query('select 1 from user_profile_workspaces where profile_id = $1', [profileId])).rowCount).toBe(0)
    expect((await query('select 1 from profile_entitlement_balances where profile_id = $1', [profileId])).rowCount).toBe(0)
    expect((await query('select 1 from entitlement_ledger where profile_id = $1', [profileId])).rowCount).toBe(0)
    expect((await query<{ status: string }>('select status from cdk_records where key = $1', [key])).rows[0]?.status).toBe('unused')
  })

  it('does not increment a stale job snapshot after the CDK is revoked or frozen', async () => {
    const store = createPostgresCdkRecordStore()
    const revokedKey = await seedUsedCdk({ schedule_generate_count: 3, permission: 'growth' })
    const staleRevoked = await store.get(revokedKey)
    await store.mutate(revokedKey, (current) => ({ ...current, status: 'revoked', revoked_at: new Date().toISOString() }), { allowedStatuses: ['used', 'frozen'] })
    expect(await store.incrementScheduleGenerateCount(revokedKey)).toBe(false)
    expect(await store.get(revokedKey)).toMatchObject({
      status: 'revoked',
      permission: 'growth',
      schedule_generate_count: staleRevoked?.schedule_generate_count,
    })

    const frozenKey = await seedUsedCdk({ schedule_generate_count: 7, freeze_reason: 'risk event', risk_events: [{ at: new Date().toISOString(), type: 'risk', reason: 'risk event' }] })
    await store.mutate(frozenKey, (current) => ({ ...current, status: 'frozen', frozen_at: new Date().toISOString() }), { allowedStatuses: ['used'] })
    expect(await store.incrementScheduleGenerateCount(frozenKey)).toBe(false)
    expect(await store.get(frozenKey)).toMatchObject({
      status: 'frozen',
      freeze_reason: 'risk event',
      schedule_generate_count: 7,
    })
  })

  it('atomically counts concurrent schedule completions and preserves the revoked terminal state', async () => {
    const store = createPostgresCdkRecordStore()
    const key = await seedUsedCdk({ schedule_generate_count: 0 })
    const increments = await Promise.all(Array.from({ length: 24 }, () => store.incrementScheduleGenerateCount(key)))
    expect(increments.every(Boolean)).toBe(true)
    expect(await store.get(key)).toMatchObject({ status: 'used', schedule_generate_count: 24 })

    await Promise.all([
      store.mutate(key, (current) => isProfileCdkRecord(current) ? { ...current, permission: 'ultimate' } : current),
      store.mutate(key, (current) => ({
        ...current,
        risk_events: [...(current.risk_events ?? []), { at: new Date().toISOString(), type: 'concurrent_risk', reason: 'captured' }],
      })),
    ])
    await store.mutate(key, (current) => ({ ...current, status: 'revoked', revoked_at: new Date().toISOString() }), { allowedStatuses: ['used', 'frozen'] })
    const result = await store.mutate(key, (current) => isProfileCdkRecord(current) ? { ...current, status: 'used', permission: 'growth' } : current)
    expect(result).toMatchObject({ status: 'revoked', permission: 'ultimate' })
    expect(result?.risk_events?.some((event) => event.type === 'concurrent_risk')).toBe(true)
    expect((await query<{ record_revision: number }>('select record_revision from cdk_records where key = $1', [key])).rows[0]?.record_revision).toBeGreaterThan(0)
  })

  it('increments a schedule completion only once for the same optimization job', async () => {
    const store = createPostgresCdkRecordStore()
    const key = await seedUsedCdk({ schedule_generate_count: 0 })
    const jobId = randomUUID()
    await query(
      `insert into optimize_jobs
        (id, status, priority, owner_key, permission, source, payload_json, created_at, updated_at)
       values ($1, 'running', 10, $2, 'growth', 'account_profile', '{}'::jsonb, now(), now())`,
      [jobId, `license:${randomUUID()}`],
    )

    const results = await Promise.all(Array.from({ length: 8 }, () => store.incrementScheduleGenerateCount(key, jobId)))

    expect(results.every(Boolean)).toBe(true)
    expect(await store.get(key)).toMatchObject({ schedule_generate_count: 1 })
    expect((await query<{ count: string }>(
      `select count(*)::text as count from optimization_job_effects
       where job_id = $1 and effect_type = 'cdk_schedule_generate'`,
      [jobId],
    )).rows[0]?.count).toBe('1')
  })

  it('credits a balance CDK exactly once under concurrent redemption', async () => {
    const userId = await seedUser()
    const { key, codeHash } = await seedBalanceCdk('12.30')
    const attempt = () => redeemCdkAtomically({
      key,
      idempotencyScope: `balance:${userId}`,
      requestHash: createRequestHash({ codeHash, userId }),
      complete: async (client, record) => {
        if (record.cdk_type !== 'balance') throw new Error('expected balance CDK')
        const change = await applyBalanceChangeInTransaction(client, {
          userId,
          kind: 'cdk_credit',
          amount: record.balance_amount,
          referenceType: 'balance_cdk',
          referenceId: codeHash,
        })
        return {
          record: { ...record, status: 'used' as const, used_at: new Date().toISOString(), account_id: userId },
          response: { available: change.transaction.balance_after },
        }
      },
    })

    const results = await Promise.allSettled([attempt(), attempt()])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((result) => result.status === 'rejected' && result.reason instanceof CdkAlreadyRedeemedError)).toHaveLength(1)
    expect((await query<{ available: string }>('select available::text from user_balance_accounts where user_id = $1', [userId])).rows[0]?.available).toBe('12.30')
    expect((await query<{ count: string }>('select count(*)::text as count from user_balance_transactions where user_id = $1', [userId])).rows[0]?.count).toBe('1')
  })

  it('replays concurrent admin balance adjustments with the same idempotency key', async () => {
    const userId = await seedUser()
    const referenceId = randomUUID()
    const attempt = () => adjustBalance({
      userId,
      kind: 'admin_credit',
      amount: '12.30',
      referenceType: 'admin_adjustment',
      referenceId,
      idempotencyKey: `concurrent-adjust:${userId}`,
      adminUsername: 'operator',
      approvedBy: 'root',
      reason: 'concurrent adjustment test',
    })

    const results = await Promise.all([attempt(), attempt()])

    expect(results.map((result) => result.replayed).sort()).toEqual([false, true])
    expect(results[0].balance.available).toBe('12.30')
    expect(results[1].balance.available).toBe('12.30')
    expect(results[0].transaction.id).toBe(results[1].transaction.id)
    expect((await query<{ count: string }>(
      'select count(*)::text as count from user_balance_transactions where user_id = $1',
      [userId],
    )).rows[0]?.count).toBe('1')
  })

  it('rolls back the balance ledger and CDK claim when completion fails', async () => {
    const userId = await seedUser()
    const { key, codeHash } = await seedBalanceCdk('5.00')
    await expect(redeemCdkAtomically({
      key,
      idempotencyScope: `balance-rollback:${userId}`,
      requestHash: createRequestHash({ codeHash, userId }),
      complete: async (client, record) => {
        if (record.cdk_type !== 'balance') throw new Error('expected balance CDK')
        await applyBalanceChangeInTransaction(client, {
          userId,
          kind: 'cdk_credit',
          amount: record.balance_amount,
          referenceType: 'balance_cdk',
          referenceId: codeHash,
        })
        throw new Error('injected balance failure')
      },
    })).rejects.toThrow('injected balance failure')

    expect((await query('select 1 from user_balance_accounts where user_id = $1', [userId])).rowCount).toBe(0)
    expect((await query('select 1 from user_balance_transactions where user_id = $1', [userId])).rowCount).toBe(0)
    expect((await query<{ status: string }>('select status from cdk_records where key = $1', [key])).rows[0]?.status).toBe('unused')
  })

  it('grants exactly one item under concurrent redemption of the same item CDK', async () => {
    const userId = await seedUser()
    const { key, codeHash } = await seedItemCdk('lifetime_profile_voucher', null)
    const attempt = () => redeemCdkAtomically({
      key,
      idempotencyScope: `item:${userId}`,
      requestHash: createRequestHash({ codeHash, userId }),
      complete: async (client, record) => {
        if (record.cdk_type !== 'item' || record.version !== 3) throw new Error('expected item CDK')
        await grantItemInTransaction(client, {
          userId, itemCode: record.item_code, quantity: 1, expiry: { mode: 'never' }, expiresAt: record.item_expires_at,
          sourceType: 'item_cdk', sourceId: codeHash, recipientRole: 'redeemer',
        })
        return {
          record: { ...record, status: 'used' as const, used_at: new Date().toISOString(), account_id: userId },
          response: { item_code: record.item_code },
        }
      },
    })

    const results = await Promise.allSettled([attempt(), attempt()])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((result) => result.status === 'rejected' && result.reason instanceof CdkAlreadyRedeemedError)).toHaveLength(1)
    expect(await getItemBalance(userId, 'lifetime_profile_voucher')).toBe(1)
    expect((await query<{ count: string }>(
      `select count(*)::text as count from inventory_ledger
        where user_id = $1 and item_code = 'lifetime_profile_voucher' and event_type = 'grant'`, [userId],
    )).rows[0]?.count).toBe('1')
  })

  it('rolls back an item grant when item CDK completion fails', async () => {
    const userId = await seedUser()
    const { key, codeHash } = await seedItemCdk('lifetime_profile_voucher', null)
    await expect(redeemCdkAtomically({
      key,
      idempotencyScope: `item-rollback:${userId}`,
      requestHash: createRequestHash({ codeHash, userId }),
      complete: async (client, record) => {
        if (record.cdk_type !== 'item' || record.version !== 3) throw new Error('expected item CDK')
        await grantItemInTransaction(client, {
          userId, itemCode: record.item_code, quantity: 1, expiry: { mode: 'never' },
          sourceType: 'item_cdk', sourceId: codeHash, recipientRole: 'redeemer',
        })
        throw new Error('injected item failure')
      },
    })).rejects.toThrow('injected item failure')
    expect(await getItemBalance(userId, 'lifetime_profile_voucher')).toBe(0)
    expect((await query<{ status: string }>('select status from cdk_records where key = $1', [key])).rows[0]?.status).toBe('unused')
  })

  it('creates one JSON-ready lifetime profile and consumes one voucher idempotently', async () => {
    const userId = await seedUser()
    await withTransaction((client) => grantItemInTransaction(client, {
      userId,
      itemCode: 'lifetime_profile_voucher',
      quantity: 1,
      expiry: { mode: 'never' },
      sourceType: 'test',
      sourceId: randomUUID(),
      recipientRole: 'owner',
    }))

    const first = await createLifetimeProfileForJsonImport({
      userId,
      idempotencyKey: 'lifetime-json-profile',
      displayName: 'JSON 终身档案',
      note: '手动导入',
    })
    const replay = await createLifetimeProfileForJsonImport({
      userId,
      idempotencyKey: 'lifetime-json-profile',
      displayName: 'JSON 终身档案',
      note: '手动导入',
    })

    expect(first.replayed).toBe(false)
    expect(replay).toEqual({ profileId: first.profileId, replayed: true })
    expect(await getItemBalance(userId, 'lifetime_profile_voucher')).toBe(0)
    const profile = await query<{
      cdk_key: string | null
      cdk_code_hash: string | null
      cdk_order_hash: string | null
      record_json: UserGameAccountRecord
    }>(
      `select cdk_key, cdk_code_hash, cdk_order_hash, record_json
         from user_game_accounts where id = $1 and user_id = $2`,
      [first.profileId, userId],
    )
    expect(profile.rows[0]).toMatchObject({
      cdk_key: expect.any(String),
      cdk_code_hash: expect.stringMatching(/^inventory-lifetime-/),
      cdk_order_hash: expect.stringMatching(/^inventory-lifetime-order-/),
    })
    const storedProfile = profile.rows[0]?.record_json
    expect(storedProfile).toMatchObject({
      kind: 'cdk',
      cdk_key: expect.any(String),
      cdk_code_hash: expect.stringMatching(/^inventory-lifetime-/),
      cdk_order_hash: expect.stringMatching(/^inventory-lifetime-order-/),
      permission: 'advanced',
      display_name: 'JSON 终身档案',
      note: '手动导入',
    })
    expect(storedProfile?.skland_binding).toBeUndefined()
    await expect(resolveProfileAuthorization(storedProfile!)).resolves.toMatchObject({
      ok: true,
      permission: 'advanced',
      cdkRecord: {
        status: 'used',
        account_id: userId,
        profile_id: first.profileId,
        authorization_source: 'lifetime_profile_voucher',
      },
    })
    expect((await query('select 1 from user_profile_workspaces where profile_id = $1', [first.profileId])).rowCount).toBe(1)
  })

  it('serializes concurrent admin adjustments and preserves idempotent responses', async () => {
    const userId = await seedUser()
    const initial = await adjustBalance({
      userId,
      kind: 'admin_credit',
      amount: '10.00',
      referenceType: 'admin_adjustment',
      referenceId: randomUUID(),
      idempotencyKey: 'initial-credit',
      adminUsername: 'root',
      reason: 'initial',
    })
    expect(initial.balance.available).toBe('10.00')

    await Promise.all(Array.from({ length: 20 }, (_, index) => adjustBalance({
      userId,
      kind: 'admin_credit',
      amount: '0.50',
      referenceType: 'admin_adjustment',
      referenceId: randomUUID(),
      idempotencyKey: `concurrent-credit-${index}`,
      adminUsername: 'root',
      reason: 'concurrency test',
    })))
    expect((await query<{ available: string }>('select available::text from user_balance_accounts where user_id = $1', [userId])).rows[0]?.available).toBe('20.00')

    const replayHash = createBalanceRequestHash({ userId, operation: 'credit', amount: '1.00', reason: 'retry', adminUsername: 'root' })
    const replayInput = {
      userId,
      kind: 'admin_credit' as const,
      amount: '1.00',
      referenceType: 'admin_adjustment',
      idempotencyKey: 'retry-key',
      adminUsername: 'root',
      reason: 'retry',
      requestHash: replayHash,
    }
    const first = await adjustBalance({ ...replayInput, referenceId: randomUUID() })
    const replay = await adjustBalance({ ...replayInput, referenceId: randomUUID() })
    expect(replay).toEqual({ ...first, replayed: true })
    await expect(adjustBalance({
      ...replayInput,
      amount: '2.00',
      requestHash: createBalanceRequestHash({ userId, operation: 'credit', amount: '2.00', reason: 'retry', adminUsername: 'root' }),
      referenceId: randomUUID(),
    })).rejects.toMatchObject({ code: 'idempotency_conflict' })

    const transactionCount = (await query<{ count: string }>('select count(*)::text as count from user_balance_transactions where user_id = $1', [userId])).rows[0]?.count
    await expect(adjustBalance({
      userId,
      kind: 'admin_debit',
      amount: '100.00',
      referenceType: 'admin_adjustment',
      referenceId: randomUUID(),
      idempotencyKey: 'overdraft',
      adminUsername: 'root',
      reason: 'must fail',
    })).rejects.toBeInstanceOf(BalanceError)
    expect((await query<{ count: string }>('select count(*)::text as count from user_balance_transactions where user_id = $1', [userId])).rows[0]?.count).toBe(transactionCount)
    expect((await query<{ available: string }>('select available::text from user_balance_accounts where user_id = $1', [userId])).rows[0]?.available).toBe('21.00')
  })

  it('tracks post-launch qualification credits, admin reversals, debt, and automatic repayment', async () => {
    const userId = await seedUser()
    const credited = await adjustBalance({
      userId, kind: 'admin_credit', amount: '10000.00', referenceType: 'admin_adjustment',
      referenceId: randomUUID(), idempotencyKey: 'qualification-credit', adminUsername: 'root', reason: 'commercial activation',
    })
    expect(credited.balance.commercial).toMatchObject({ eligible: true, level: 1, charge_points: '1350.00' })
    await adjustBalance({
      userId, kind: 'admin_debit', amount: '10000.00', referenceType: 'admin_adjustment',
      referenceId: randomUUID(), idempotencyKey: 'normal-spend', adminUsername: 'root', reason: 'normal debit does not affect tier',
    })
    expect((await getBalanceSummary(userId)).commercial.level).toBe(1)

    const reversed = await reverseQualificationCredit({
      userId, originalTransactionId: credited.transaction.id, amount: '1000.00',
      reason: 'fraud correction', idempotencyKey: 'qualification-reversal', adminUsername: 'operator', approvedBy: 'root',
    })
    expect(reversed.balance).toMatchObject({ available: '0.00', debt: '1000.00', lifetime_credited: '9000.00' })
    expect(reversed.balance.commercial.eligible).toBe(false)
    const partiallyReversedAgain = await reverseQualificationCredit({
      userId, originalTransactionId: credited.transaction.id, amount: '500.00',
      reason: 'second fraud correction', idempotencyKey: 'qualification-second-reversal', adminUsername: 'operator', approvedBy: 'root',
    })
    expect(partiallyReversedAgain.balance).toMatchObject({ available: '0.00', debt: '1500.00', lifetime_credited: '8500.00' })
    await expect(reverseQualificationCredit({
      userId, originalTransactionId: credited.transaction.id, amount: '9000.00',
      reason: 'too much', idempotencyKey: 'qualification-over-reversal', adminUsername: 'operator', approvedBy: 'root',
    })).rejects.toMatchObject({ code: 'reversal_exceeds_credit' })

    await adjustBalance({
      userId, kind: 'admin_credit', amount: '400.00', referenceType: 'admin_adjustment',
      referenceId: randomUUID(), idempotencyKey: 'debt-repayment-credit', adminUsername: 'root', reason: 'future credit',
    })
    expect(await getBalanceSummary(userId)).toMatchObject({ available: '0.00', debt: '1100.00', lifetime_credited: '8900.00' })
    expect((await query<{ count: string }>("select count(*)::text as count from user_balance_transactions where user_id = $1 and kind = 'debt_repayment'", [userId])).rows[0]?.count).toBe('1')
    expect((await query<{ count: string }>("select count(*)::text as count from user_balance_qualification_ledger where user_id = $1 and delta < 0", [userId])).rows[0]?.count).toBe('2')
  })

  it('serializes schedule reservations and settles or releases each job exactly once', async () => {
    const userId = await seedUser()
    await adjustBalance({
      userId, kind: 'admin_credit', amount: '2400.00', referenceType: 'admin_adjustment',
      referenceId: randomUUID(), idempotencyKey: 'reservation-funding', adminUsername: 'root', reason: 'reservation test',
    })
    const quote = getMeteredScheduleQuote('metered_personal')
    const jobIds = [randomUUID(), randomUUID(), randomUUID()]
    const profileId = randomUUID()
    const now = new Date().toISOString()
    const profile = {
      version: 1, id: profileId, user_id: userId, kind: 'metered_personal', permission: 'metered_advanced',
      status: 'active', display_name: 'Reservation test', note: '', cdk_key: null, cdk_code_hash: null,
      cdk_order_hash: null, created_at: now, updated_at: now,
    }
    await query(
      `insert into user_game_accounts
        (id, user_id, permission, status, display_name, note, kind, record_json, created_at, updated_at)
       values ($1, $2, 'metered_advanced', 'active', 'Reservation test', '', 'metered_personal', $3::jsonb, $4, $4)`,
      [profileId, userId, JSON.stringify(profile), now],
    )
    for (const jobId of jobIds) {
      await query(
        `insert into optimize_jobs
          (id, status, priority, owner_key, profile_id, permission, source, payload_json, created_at, updated_at)
         values ($1, 'queued', 10, $2, $3, 'metered_advanced', 'account_profile', '{}'::jsonb, $4, $4)`,
        [jobId, `profile:${profileId}`, profileId, now],
      )
    }
    const reserve = (jobId: string) => withTransaction((client) => reserveScheduleBalanceInTransaction(client, {
      jobId, userId, profileId, quote,
    }))
    const firstTwo = await Promise.all([reserve(jobIds[0]!), reserve(jobIds[1]!)])
    expect(firstTwo.map((item) => item.status)).toEqual(['reserved', 'reserved'])
    await expect(reserve(jobIds[2]!)).rejects.toMatchObject({ code: 'insufficient_balance' })
    expect(await getBalanceSummary(userId)).toMatchObject({ available: '400.00', reserved: '2000.00' })

    await withTransaction((client) => settleScheduleBalanceInTransaction(client, jobIds[0]!))
    await withTransaction((client) => settleScheduleBalanceInTransaction(client, jobIds[0]!))
    await withTransaction((client) => releaseScheduleBalanceInTransaction(client, jobIds[1]!))
    await withTransaction((client) => releaseScheduleBalanceInTransaction(client, jobIds[1]!))
    expect(await getBalanceSummary(userId)).toMatchObject({ available: '1400.00', reserved: '0.00' })
    expect((await query<{ count: string }>("select count(*)::text as count from user_balance_transactions where user_id = $1 and kind = 'schedule_debit'", [userId])).rows[0]?.count).toBe('1')
  })

  it('enforces lifetime personal and transactional commercial profile limits', async () => {
    const personalUserId = await seedUser()
    const personalAttempts = await Promise.allSettled([
      createOrConvertMeteredPersonal({ userId: personalUserId, displayName: '个人 A' }),
      createOrConvertMeteredPersonal({ userId: personalUserId, displayName: '个人 B' }),
    ])
    expect(personalAttempts.filter((item) => item.status === 'fulfilled')).toHaveLength(2)
    expect((await query<{ count: string }>("select count(*)::text as count from user_game_accounts where user_id = $1 and kind = 'metered_personal'", [personalUserId])).rows[0]?.count).toBe('1')
    expect((await query<{ count: string }>("select count(*)::text as count from user_profile_workspaces where profile_id = (select profile_id from metered_personal_claims where user_id = $1)", [personalUserId])).rows[0]?.count).toBe('1')

    const commercialUserId = await seedUser()
    await adjustBalance({
      userId: commercialUserId, kind: 'admin_credit', amount: '10000.00', referenceType: 'admin_adjustment',
      referenceId: randomUUID(), idempotencyKey: 'commercial-profile-funding', adminUsername: 'root', reason: 'activate commercial',
    })
    await updateCommercialAccount({
      userId: commercialUserId,
      activeLimit: 1,
      totalLimit: 2,
      reason: 'configure commercial test limits',
      expectedRevision: 1,
      actorUsername: 'operator',
      approvedBy: 'root',
      requestId: randomUUID(),
    })
    const first = await createCommercialProfile({ userId: commercialUserId, displayName: '商用一号' })
    expect((await query<{ count: string }>('select count(*)::text as count from user_profile_workspaces where profile_id = $1', [first.profile.id])).rows[0]?.count).toBe('1')
    await expect(createCommercialProfile({ userId: commercialUserId, displayName: '并发越限' })).rejects.toMatchObject({ code: 'active_profile_limit' })
    await patchCommercialProfile({ userId: commercialUserId, profileId: first.profile.id, action: 'archive' })
    const second = await createCommercialProfile({ userId: commercialUserId, displayName: '商用二号' })
    await expect(createCommercialProfile({ userId: commercialUserId, displayName: '总量越限' })).rejects.toMatchObject({ code: 'total_profile_limit' })
    await deleteCommercialProfile({ userId: commercialUserId, profileId: first.profile.id, confirmed: true })
    await expect(patchCommercialProfile({ userId: commercialUserId, profileId: second.profile.id, action: 'archive' })).resolves.toBeTruthy()
    await expect(createCommercialProfile({ userId: commercialUserId, displayName: '删除释放总量' })).resolves.toBeTruthy()
  })

  it('searches commercial profiles literally and archives a batch atomically with replay', async () => {
    const userId = await seedUser()
    await adjustBalance({
      userId,
      kind: 'admin_credit',
      amount: '10000.00',
      referenceType: 'admin_adjustment',
      referenceId: randomUUID(),
      idempotencyKey: `commercial-search-funding:${userId}`,
      adminUsername: 'operator',
      approvedBy: 'root',
      reason: 'activate commercial search test',
    })
    const percent = await createCommercialProfile({ userId, displayName: '渠道%甲' })
    const underscore = await createCommercialProfile({ userId, displayName: '渠道_乙' })
    await createCommercialProfile({ userId, displayName: '渠道X乙' })
    await createCommercialProfile({ userId, displayName: '反\\斜线' })

    await expect(listCommercialProfiles({ userId, state: 'active', query: '%' }))
      .resolves.toMatchObject({ profiles: [{ id: percent.profile.id }] })
    await expect(listCommercialProfiles({ userId, state: 'active', query: '_' }))
      .resolves.toMatchObject({ profiles: [{ id: underscore.profile.id }] })
    await expect(listCommercialProfiles({ userId, state: 'active', query: '\\' }))
      .resolves.toMatchObject({ profiles: [{ display_name: '反\\斜线' }] })
    const firstPage = await listCommercialProfiles({ userId, state: 'active', query: 'QUDAO', limit: 1 })
    expect(firstPage.profiles).toHaveLength(1)
    expect(firstPage.next_cursor).not.toBeNull()
    const secondPage = await listCommercialProfiles({ userId, state: 'active', query: 'qd', limit: 1, cursor: firstPage.next_cursor })
    expect(secondPage.profiles).toHaveLength(1)
    expect(secondPage.profiles[0].id).not.toBe(firstPage.profiles[0].id)
    await expect(listCommercialProfiles({ userId: await seedUser(), state: 'active', query: 'qd' }))
      .resolves.toMatchObject({ profiles: [], next_cursor: null })

    const operationId = randomUUID()
    await expect(batchArchiveCommercialProfiles({
      userId,
      profileIds: [percent.profile.id, underscore.profile.id, 'missing-profile'],
      operationId,
    })).rejects.toMatchObject({ code: 'profile_not_found' })
    expect((await query<{ count: string }>(
      'select count(*)::text as count from user_game_accounts where id = any($1::text[]) and archived_at is not null',
      [[percent.profile.id, underscore.profile.id]],
    )).rows[0]?.count).toBe('0')

    const input = {
      userId,
      profileIds: [percent.profile.id, underscore.profile.id],
      operationId,
    }
    const archived = await batchArchiveCommercialProfiles(input)
    const replay = await batchArchiveCommercialProfiles(input)

    expect(archived).toMatchObject({
      results: [
        { profile_id: percent.profile.id, status: 'archived' },
        { profile_id: underscore.profile.id, status: 'archived' },
      ],
      replayed: false,
    })
    expect(replay).toEqual({ ...archived, replayed: true })
    const archivedMatches = await listCommercialProfiles({ userId, state: 'archived', query: 'qd' })
    expect(archivedMatches.profiles.map((profile) => profile.id).sort()).toEqual([percent.profile.id, underscore.profile.id].sort())
  })

  it('deletes balance accounts and transactions with the user', async () => {
    const userId = await seedUser()
    await adjustBalance({
      userId,
      kind: 'admin_credit',
      amount: '1.00',
      referenceType: 'admin_adjustment',
      referenceId: randomUUID(),
      idempotencyKey: 'cascade-credit',
      adminUsername: 'root',
      reason: 'cascade test',
    })
    await query('delete from user_accounts where id = $1', [userId])
    expect((await query('select 1 from user_balance_accounts where user_id = $1', [userId])).rowCount).toBe(0)
    expect((await query('select 1 from user_balance_transactions where user_id = $1', [userId])).rowCount).toBe(0)
  })
})

async function seedCdk(overrides: Partial<LegacyProfileCdkRecord> = {}): Promise<string> {
  const codeHash = randomUUID().replaceAll('-', '')
  const key = `cdk/${codeHash}.json`
  const record: LegacyProfileCdkRecord = {
    version: 1, code_hash: codeHash, permission: 'growth', status: 'unused', created_at: new Date().toISOString(), used_at: null,
    order_note: null, license_order_hash: null, operator_count: null, config_desc: null,
    ...overrides,
  }
  await query(
    `insert into cdk_records (key, code_hash, status, permission, license_order_hash, record_json, created_at, updated_at)
     values ($1,$2,$3,$4,$5,$6::jsonb,now(),now())`,
    [key, record.code_hash, record.status, record.permission, null, JSON.stringify(record)],
  )
  return key
}

async function seedUsedCdk(overrides: Partial<LegacyProfileCdkRecord> = {}): Promise<string> {
  const key = await seedCdk()
  const stored = await query<{ record_json: CdkRecord }>('select record_json from cdk_records where key = $1', [key])
  if (stored.rows[0]!.record_json.version !== 1) throw new Error('expected legacy profile CDK fixture')
  const record: LegacyProfileCdkRecord = {
    ...stored.rows[0]!.record_json,
    ...overrides,
    status: 'used',
    used_at: new Date().toISOString(),
    license_order_hash: overrides.license_order_hash ?? randomUUID(),
  }
  await query(
    `update cdk_records
     set status = $2, permission = $3, license_order_hash = $4, record_json = $5::jsonb, updated_at = now()
     where key = $1`,
    [key, record.status, record.permission, record.license_order_hash, JSON.stringify(record)],
  )
  return key
}

async function seedUser(): Promise<string> {
  const userId = randomUUID()
  await query(
    `insert into user_accounts (id,email,password_hash,salt,iterations,permission,status,record_json,created_at,updated_at)
     values ($1,$2,'hash','salt',1,'growth','active',$3::jsonb,now(),now())`,
    [userId, `${userId}@example.test`, JSON.stringify({ version: 1, id: userId, email: `${userId}@example.test` })],
  )
  return userId
}

async function seedBalanceCdk(amount: string): Promise<{ key: string; codeHash: string }> {
  const codeHash = randomUUID().replaceAll('-', '')
  const key = `cdk/${codeHash}.json`
  const record: CdkRecord = {
    version: 2,
    cdk_type: 'balance',
    code_hash: codeHash,
    permission: null,
    balance_amount: amount,
    status: 'unused',
    created_at: new Date().toISOString(),
    used_at: null,
    order_note: null,
    license_order_hash: null,
    operator_count: null,
    config_desc: null,
  }
  await query(
    `insert into cdk_records (key, code_hash, cdk_type, status, permission, balance_amount, license_order_hash, record_json, created_at, updated_at)
     values ($1,$2,'balance',$3,null,$4::numeric,null,$5::jsonb,now(),now())`,
    [key, codeHash, record.status, amount, JSON.stringify(record)],
  )
  return { key, codeHash }
}

async function seedItemCdk(
  itemCode: 'lifetime_profile_voucher' | 'limited_profile_voucher',
  itemExpiresAt: string | null,
): Promise<{ key: string; codeHash: string }> {
  const codeHash = randomUUID().replaceAll('-', '')
  const key = `cdk/${codeHash}.json`
  const record: CdkRecord = {
    version: 3,
    cdk_type: 'item',
    code_hash: codeHash,
    permission: null,
    balance_amount: null,
    item_code: itemCode,
    item_expires_at: itemExpiresAt,
    status: 'unused',
    created_at: new Date().toISOString(),
    used_at: null,
    order_note: null,
    license_order_hash: null,
    operator_count: null,
    config_desc: null,
  }
  await createPostgresCdkRecordStore().create(key, record)
  return { key, codeHash }
}
