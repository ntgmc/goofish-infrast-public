import { createHash, randomUUID } from 'node:crypto'
import { PostgreSqlContainer } from '@testcontainers/postgresql'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { closePool, getPool, query, withPostgresAdvisoryLock, withTransaction } from './postgres'
import { checkPostgresHealth, DATABASE_MIGRATION_VERSIONS, DATABASE_SCHEMA_VERSION, migrateDatabaseSchema, validateRuntimeDatabaseSchema } from './schema'
import {
  getDepotValueSampleStore,
  type DepotValueSampleRecord,
} from './depot-value-sample-store'
import { buildLifetimeVoucherProfileAuthorization } from './cdk-redemption'
import { replayInvitationSettlement } from './invitation-store'
import {
  confirmPersonalUseDeclaration,
  getPersonalUseDeclarationAcceptance,
  recordPersonalUseDeclarationUsage,
} from './personal-use-declaration-store'
import { CURRENT_PERSONAL_USE_DECLARATION } from '../personal-use-declaration'
import { personalUseDeclarationContent } from '../../src/lib/personal-use-declaration'
import { createPostgresAdminUserStore } from './admin-user-store'
import type { AdminUserRecord } from '../handlers/admin-auth'
import type { WorkspaceResultHistoryItem } from '../../src/lib/types'
import {
  getProfileOptimizationResult,
  insertProfileOptimizationResultInTransaction,
  listProfileOptimizationResults,
  mutateProfileOptimizationResultInTransaction,
} from './optimization-result-store'

let container: PostgreSqlContainer

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start()
  process.env.DATABASE_URL = container.getConnectionUri()
  await migrateDatabaseSchema()
})

afterAll(async () => {
  await closePool()
  if (container) await container.stop()
})

describe('PostgreSQL schema migration', () => {
  it('rechecks the connected ledger and writability after startup and recovers without changing history', async () => {
    await validateRuntimeDatabaseSchema()
    await closePool()
    const pool = getPool()
    const calls = vi.spyOn(pool, 'query')
    try {
      expect((await Promise.all([checkPostgresHealth(), checkPostgresHealth()])).every(result => result.ok)).toBe(true)
      expect(calls).toHaveBeenCalledTimes(1)
      await query('set default_transaction_read_only=on')
      expect((await checkPostgresHealth()).ok).toBe(false)
      await expect(query('update goofish_schema_migrations set status=status where false')).rejects.toMatchObject({ code: '25006' })
      await query('reset default_transaction_read_only')
      await query('create temporary table goofish_schema_migrations (like public.goofish_schema_migrations)')
      expect((await checkPostgresHealth()).ok).toBe(false)
      await query('drop table pg_temp.goofish_schema_migrations')
      expect(await checkPostgresHealth()).toMatchObject({ ok: true, schema: { version: DATABASE_SCHEMA_VERSION } })
    } finally { calls.mockRestore(); await closePool() }
  })

  it('retries a failed increment without replaying the completed baseline or changing its ledger', async () => {
    const baseline = await query("select * from goofish_schema_migrations where version = '2026-12-09.1'")
    expect(baseline.rows[0]).toMatchObject({ status: 'completed', checksum: '6563cb58e4e8d2fcfee9a4fcf57d753f3b68c9aae4f1c30cc52331210cf22dbd' })
    const indexVersion = '2026-12-12.1'
    await query('drop index idx_user_game_accounts_value_clock_identity')
    await markCurrentMigrationPending(indexVersion)
    await query("insert into value_clock_pending(identity) values ('test:pending')")
    try {
      await query('alter function value_clock_identity(text, jsonb) rename to unavailable_clock_identity')
      try {
        await expect(migrateDatabaseSchema()).rejects.toMatchObject({ code: '42883' })
      } finally {
        await query('alter function unavailable_clock_identity(text, jsonb) rename to value_clock_identity')
      }
      const failed = await query('select * from goofish_schema_migrations where version = $1', [indexVersion])
      expect(failed.rows[0]).toMatchObject({ status: 'failed', failure_code: '42883' })
      await migrateDatabaseSchema()
      const version = await query('select * from goofish_schema_migrations where version = $1', [indexVersion])
      expect(version.rows[0]).toMatchObject({ status: 'completed', failure_code: null, checksum: failed.rows[0].checksum })
      await migrateDatabaseSchema()
      expect((await query('select * from goofish_schema_migrations where version = $1', [indexVersion])).rows).toEqual(version.rows)
      expect((await query('select status from goofish_schema_migrations where version = $1', [DATABASE_SCHEMA_VERSION])).rows).toEqual([{ status: 'completed' }])
      expect((await query("select * from goofish_schema_migrations where version = '2026-12-09.1'")).rows).toEqual(baseline.rows)
      expect((await query("select 1 from pg_indexes where indexname = 'idx_user_game_accounts_value_clock_identity'")).rowCount).toBe(1)
      expect((await query("select 1 from value_clock_pending where identity = 'test:pending'")).rowCount).toBe(1)
    } finally {
      await query("delete from value_clock_pending where identity = 'test:pending'")
    }
  })

  it('removes retired AI allowance fields while preserving settings and recorded charges', async () => {
    const usageId = randomUUID()
    const settings = { provider: '测试服务商', creditPrices: { schedule_explanation: '1.50' } }
    try {
      await query(`insert into ai_settings (key, settings, revision, updated_at)
        values ('global', $1::jsonb, 1, now())`, [JSON.stringify({ ...settings, trialLimit: 3, monthlyLimit: 10 })])
      await query("alter table ai_schedule_usage add column quota_period text not null default 'trial'")
      await query(`insert into ai_schedule_usage (id, cache_key, status, cost_micro_cny, points_amount, created_at)
        values ($1, $1, 'succeeded', 600, 1.50, now())`, [usageId])
      await markCurrentMigrationPending()
      await migrateDatabaseSchema()
      expect((await query("select settings, revision from ai_settings where key = 'global'")).rows[0]).toEqual({ settings, revision: 1 })
      expect((await query('select status, cost_micro_cny::text, points_amount::text from ai_schedule_usage where id = $1', [usageId])).rows[0])
        .toEqual({ status: 'succeeded', cost_micro_cny: '600', points_amount: '1.50' })
      expect((await query("select column_name from information_schema.columns where table_name = 'ai_schedule_usage' and column_name = 'quota_period'")).rows).toHaveLength(0)
    } finally {
      await query("delete from ai_settings where key = 'global'")
      await query('delete from ai_schedule_usage where id = $1', [usageId])
    }
  })

  it('recovers missing AI usage references from retained explanations and trials without changing expenses', async () => {
    const profile = await seedProfile()
    const resultId = randomUUID(), formalId = randomUUID(), trialId = randomUUID()
    try {
      await query(`insert into optimization_result_history (profile_id, id, name, created_at, result_json, source)
        values ($1, $2, '测试', now()::text, '{}'::jsonb, 'generated')`, [profile.profileId, resultId])
      await query(`insert into ai_schedule_usage (id, user_id, cache_key, status, cost_micro_cny, created_at)
        values ($1, $3, $1, 'succeeded', 600, now()), ($2, $3, $2, 'failed', 700, now())`, [formalId, trialId, profile.userId])
      await query(`insert into ai_schedule_explanations (cache_key, user_id, profile_id, result_id, explanation, created_at)
        values ($1, $2, $3, $4, '已保存的分析', now())`, [formalId, profile.userId, profile.profileId, resultId])
      await query(`insert into ai_prompt_trials (attempt_id, request_id, user_id, profile_id, result_id, task, request_hash)
        values ($1, $2::uuid, $3, $4, null, 'cultivation', 'test')`, [trialId, randomUUID(), profile.userId, profile.profileId])
      await markCurrentMigrationPending()
      await migrateDatabaseSchema()
      expect((await query('select id, profile_id, result_id, cost_micro_cny::text from ai_schedule_usage where user_id = $1 order by cost_micro_cny', [profile.userId])).rows)
        .toEqual([{ id: formalId, profile_id: profile.profileId, result_id: resultId, cost_micro_cny: '600' },
          { id: trialId, profile_id: profile.profileId, result_id: null, cost_micro_cny: '700' }])
    } finally {
      await query('delete from user_accounts where id = $1', [profile.userId])
      await query('delete from ai_schedule_usage where id = any($1::text[])', [[formalId, trialId]])
    }
  })

  it('restores a custom session timeout on the same pooled connection after both completed and new migrations', async () => {
    const previousMax = process.env.POSTGRES_POOL_MAX
    await closePool()
    process.env.POSTGRES_POOL_MAX = '1'
    try {
      await query("select set_config('statement_timeout', '12345ms', false)")
      const before = (await query("select pg_backend_pid() as pid, current_setting('statement_timeout') as timeout")).rows[0]
      await migrateDatabaseSchema()
      expect((await query("select pg_backend_pid() as pid, current_setting('statement_timeout') as timeout")).rows[0]).toEqual(before)
      await markCurrentMigrationPending()
      await migrateDatabaseSchema()
      expect((await query("select pg_backend_pid() as pid, current_setting('statement_timeout') as timeout")).rows[0]).toEqual(before)
    } finally {
      await closePool()
      if (previousMax === undefined) delete process.env.POSTGRES_POOL_MAX
      else process.env.POSTGRES_POOL_MAX = previousMax
    }
  })

  it('backfills last seen from existing sessions once and preserves newer activity on rerun', async () => {
    const profile = await seedProfile()
    const sessionTime = '2026-10-02T08:00:00.000Z'
    try {
      await query(
        `insert into user_sessions (id, user_id, token_hash, record_json, created_at, last_seen_at, expires_at)
         values ($1, $2, $1, '{}'::jsonb, $3, $3, $3::timestamptz + interval '1 day')`,
        [randomUUID(), profile.userId, sessionTime],
      )
      await query('update user_accounts set last_seen_at = null where id = $1', [profile.userId])
      await markCurrentMigrationPending()
      await migrateDatabaseSchema()
      const readLastSeen = async () => (await query<{ last_seen_at: Date }>(
        'select last_seen_at from user_accounts where id = $1', [profile.userId],
      )).rows[0].last_seen_at.toISOString()
      expect(await readLastSeen()).toBe(sessionTime)
      await query('update user_accounts set last_seen_at = $2 where id = $1', [profile.userId, '2026-10-03T08:00:00.000Z'])
      await markCurrentMigrationPending()
      await migrateDatabaseSchema()
      expect(await readLastSeen()).toBe('2026-10-03T08:00:00.000Z')
    } finally { await query('delete from user_accounts where id = $1', [profile.userId]) }
  })

  it('backfills manual provenance from old jobs without changing optimizer history or custom names', async () => {
    const profile = await seedProfile()
    const jobId = randomUUID()
    const result = { author: 'test', title: '手动测算', description: '', buildingType: 243, planTimes: '8×3', plans: [], raw_results: [] }
    try {
      await query(
        `insert into optimize_jobs (id, profile_id, status, priority, owner_key, source, payload_json, result_json, created_at, updated_at)
         values ($1, $2, 'succeeded', 0, $2, 'account_profile', $3::jsonb, $4::jsonb, now(), now())`,
        [jobId, profile.profileId, JSON.stringify({ request: { manual_schedule: result } }), JSON.stringify(result)],
      )
      for (const [id, archivedAt, linkedJob] of [
        ['manual-active', null, jobId],
        ['manual-archive', '2026-10-01T00:00:00.000Z', jobId],
        ['optimizer', null, null],
      ]) {
        await query(
          `insert into optimization_result_history
           (profile_id, id, job_id, name, created_at, result_json, source, archived_at)
           values ($1, $2, $3, '自定义名称', '2026-10-01T00:00:00.000Z', $4::jsonb, 'generated', $5::timestamptz)`,
          [profile.profileId, id, linkedJob, JSON.stringify(result), archivedAt],
        )
      }
      await markCurrentMigrationPending()
      await migrateDatabaseSchema()
      for (const id of ['manual-active', 'manual-archive']) {
        await expect(getProfileOptimizationResult(profile.profileId, id)).resolves.toMatchObject({
          name: '自定义名称', source: 'manual', result: { schedule_source: 'manual' },
        })
      }
      const optimizer = await getProfileOptimizationResult(profile.profileId, 'optimizer')
      expect(optimizer?.source).toBe('generated')
      expect(optimizer?.result).not.toHaveProperty('schedule_source')
      expect((await query<{ result_json: unknown }>('select result_json from optimize_jobs where id = $1', [jobId])).rows[0].result_json)
        .toMatchObject({ schedule_source: 'manual' })
      await markCurrentMigrationPending()
      await migrateDatabaseSchema()
      expect((await query('select id from optimization_result_history where profile_id = $1', [profile.profileId])).rows).toHaveLength(3)
    } finally {
      await query('delete from optimize_jobs where id = $1', [jobId])
      await query('delete from user_accounts where id = $1', [profile.userId])
    }
  })

  it('allows only one maintenance leader for the same advisory lock', async () => {
    const lockName = `maintenance-test:${randomUUID()}`
    let releaseLeader: () => void = () => undefined
    let leaderAcquired: () => void = () => undefined
    const acquired = new Promise<void>((resolve) => { leaderAcquired = resolve })
    const leader = withPostgresAdvisoryLock(lockName, async () => {
      leaderAcquired()
      await new Promise<void>((resolve) => { releaseLeader = resolve })
      return 'leader'
    })

    await acquired
    await expect(withPostgresAdvisoryLock(lockName, async () => 'duplicate'))
      .resolves.toEqual({ acquired: false })
    releaseLeader()
    await expect(leader).resolves.toEqual({ acquired: true, value: 'leader' })
  })

  it('rolls back administrator account changes when their audit insert fails', async () => {
    const store = createPostgresAdminUserStore()
    const username = `audit-rollback-${randomUUID().slice(0, 8)}`
    const now = new Date().toISOString()
    const user: AdminUserRecord = {
      version: 2,
      username,
      role: 'security_admin',
      disabled: false,
      password_hash: 'hash-before',
      salt: 'salt',
      iterations: 1,
      password_algorithm: 'pbkdf2-sha256',
      created_at: now,
      updated_at: now,
    }
    const audit = {
      actorUsername: 'rollback-admin-test',
      action: 'admin_user.create',
      targetType: 'admin_user',
      targetId: username,
      reason: '验证管理员账号与审计共同回滚。',
      requestId: randomUUID(),
      after: { username },
    }
    await query(`
      create function reject_admin_account_audit() returns trigger language plpgsql as $$
      begin
        if new.actor_username = 'rollback-admin-test' then
          raise exception 'injected administrator audit failure';
        end if;
        return new;
      end
      $$
    `)
    await query(`
      create trigger reject_admin_account_audit
      before insert on admin_operation_audit
      for each row execute function reject_admin_account_audit()
    `)

    try {
      await expect(store.create(username, user, audit)).rejects.toThrow('injected administrator audit failure')
      await expect(store.get(username)).resolves.toBeNull()

      await expect(store.create(username, user)).resolves.toBe(true)
      await expect(store.delete(username, { ...audit, action: 'admin_user.delete', before: { username } }))
        .rejects.toThrow('injected administrator audit failure')
      await expect(store.get(username)).resolves.toMatchObject({ username, password_hash: 'hash-before' })
    } finally {
      await query('drop trigger reject_admin_account_audit on admin_operation_audit')
      await query('drop function reject_admin_account_audit()')
      await query('delete from admin_users where username = $1', [username])
    }
  })

  it('keeps unified administrator audit records append-only', async () => {
    const id = randomUUID()
    await query(
      `insert into admin_operation_audit
        (id, actor_username, action, target_type, target_id, reason, request_id, created_at)
       values ($1, 'append-only-test', 'test.insert', 'test', $1, '验证审计不可变。', $1, now())`,
      [id],
    )
    await expect(query(
      'update admin_operation_audit set reason = $2 where id = $1',
      [id, '不得修改'],
    )).rejects.toThrow('admin_operation_audit is append-only')
    await expect(query('delete from admin_operation_audit where id = $1', [id]))
      .rejects.toThrow('admin_operation_audit is append-only')
  })

  it('publishes a new declaration while preserving the previous document, acceptance, and failed migration', async () => {
    const userId = randomUUID()
    const legacyDeclaration = {
      ...CURRENT_PERSONAL_USE_DECLARATION,
      id: 'personal_use_v1_1',
      version: 'V1.1',
      effectiveDate: '2026-07-31',
      sections: CURRENT_PERSONAL_USE_DECLARATION.sections.map((section) => (
        section.id === 'personal-use-scope'
          ? {
              ...section,
              paragraphs: [
                '免费预览和个人按次档案仅限用户本人为其绑定游戏账号进行非商业性排班规划与参考使用。相关生成内容（包括但不限于排班方案、分析报告、MAA JSON 文件、预设配置等）不得用于商业目的；已解锁商用资格后，必须另行使用商用档案处理已获授权的数据。',
              ],
            }
          : section
      )),
    }
    const legacyContent = personalUseDeclarationContent(legacyDeclaration)
    const legacyHash = createHash('sha256').update(legacyContent, 'utf8').digest('hex')
    const previousMigrationVersion = '2026-10-03.2'

    try {
      await query(
        `insert into personal_use_declaration_versions
          (declaration_id, display_version, effective_date, content_text, content_hash, created_at)
         values ($1, $2, $3, $4, $5, now())`,
        [legacyDeclaration.id, legacyDeclaration.version, legacyDeclaration.effectiveDate, legacyContent, legacyHash],
      )
      await query(
        `insert into personal_use_declaration_acceptances
          (id, user_id, declaration_id, declaration_version, content_hash, action, client_ip, accepted_at)
         values ($1, $2, $3, $4, $5, 'free_preview_claim', '203.0.113.12', '2026-08-01T00:00:00.000Z')`,
        [randomUUID(), userId, legacyDeclaration.id, legacyDeclaration.version, legacyHash],
      )
      await query(
        `insert into goofish_schema_migrations
          (version, checksum, minimum_app_version, status, started_at, failed_at, failure_code)
         values ($1, $2, '2.0.0', 'failed', now(), now(), 'migration_failed')`,
        [previousMigrationVersion, 'a'.repeat(64)],
      )
      const previousDocument = await query('select * from personal_use_declaration_versions where declaration_id = $1', [legacyDeclaration.id])
      const previousAcceptance = await query('select * from personal_use_declaration_acceptances where user_id = $1', [userId])
      const previousMigration = await query('select * from goofish_schema_migrations where version = $1', [previousMigrationVersion])
      await markCurrentMigrationPending()
      await query('delete from personal_use_declaration_versions where declaration_id = $1', [CURRENT_PERSONAL_USE_DECLARATION.id])

      await migrateDatabaseSchema()
      await migrateDatabaseSchema()
      await validateRuntimeDatabaseSchema()

      expect((await query('select * from personal_use_declaration_versions where declaration_id = $1', [legacyDeclaration.id])).rows)
        .toEqual(previousDocument.rows)
      expect((await query('select * from personal_use_declaration_acceptances where user_id = $1', [userId])).rows)
        .toEqual(previousAcceptance.rows)
      expect((await query('select * from goofish_schema_migrations where version = $1', [previousMigrationVersion])).rows)
        .toEqual(previousMigration.rows)
      await expect(getPersonalUseDeclarationAcceptance(userId)).resolves.toBeNull()
      const acceptance = await confirmPersonalUseDeclaration(userId, 'free_preview_claim', '203.0.113.12')
      expect(acceptance).toMatchObject({
        declaration_id: CURRENT_PERSONAL_USE_DECLARATION.id,
        declaration_version: CURRENT_PERSONAL_USE_DECLARATION.version,
        content_hash: CURRENT_PERSONAL_USE_DECLARATION.contentHash,
      })
      expect((await query('select * from personal_use_declaration_acceptances where id = $1', [previousAcceptance.rows[0].id])).rows)
        .toEqual(previousAcceptance.rows)
    } finally {
      await query('delete from personal_use_declaration_acceptances where user_id = $1', [userId])
      await query('delete from personal_use_declaration_versions where declaration_id = $1', [legacyDeclaration.id])
      await query('delete from goofish_schema_migrations where version = $1', [previousMigrationVersion])
      await migrateDatabaseSchema()
    }
  })

  it('accepts a first metered-personal confirmation and records protected operations', async () => {
    const userId = randomUUID()
    const acceptance = await confirmPersonalUseDeclaration(
      userId,
      'metered_personal_create',
      '203.0.113.10',
      null,
      new Date('2026-10-03T01:00:00.000Z'),
    )
    const usage = await recordPersonalUseDeclarationUsage({
      userId,
      profileId: 'profile-metered-1',
      action: 'optimization_generate',
      clientIp: '203.0.113.10',
      occurredAt: new Date('2026-10-03T01:05:00.000Z'),
    })

    expect(acceptance).toMatchObject({
      action: 'metered_personal_create',
      declaration_id: CURRENT_PERSONAL_USE_DECLARATION.id,
      declaration_version: CURRENT_PERSONAL_USE_DECLARATION.version,
      content_hash: CURRENT_PERSONAL_USE_DECLARATION.contentHash,
    })
    expect(usage).toMatchObject({
      acceptance_id: acceptance.id,
      action: 'optimization_generate',
      profile_id: 'profile-metered-1',
      acceptance_accepted_at: '2026-10-03T01:00:00.000Z',
      occurred_at: '2026-10-03T01:05:00.000Z',
    })
    await query('delete from personal_use_declaration_acceptances where user_id = $1', [userId])
  })

  it('fails fast when an existing declaration ID has different immutable content', async () => {
    await query(
      'update personal_use_declaration_versions set content_hash = $2 where declaration_id = $1',
      [CURRENT_PERSONAL_USE_DECLARATION.id, '0'.repeat(64)],
    )
    try {
      await expect(migrateDatabaseSchema()).rejects.toThrow(/does not match the immutable runtime document/)
    } finally {
      await query(
        `update personal_use_declaration_versions
            set display_version = $2, effective_date = $3, content_text = $4, content_hash = $5
          where declaration_id = $1`,
        [
          CURRENT_PERSONAL_USE_DECLARATION.id,
          CURRENT_PERSONAL_USE_DECLARATION.version,
          CURRENT_PERSONAL_USE_DECLARATION.effectiveDate,
          CURRENT_PERSONAL_USE_DECLARATION.content,
          CURRENT_PERSONAL_USE_DECLARATION.contentHash,
        ],
      )
    }
  })

  it('does not treat a mismatched version or hash as a current acceptance', async () => {
    const userId = randomUUID()
    await query(
      `insert into personal_use_declaration_acceptances
        (id, user_id, profile_id, declaration_id, declaration_version, content_hash, action,
         client_ip, accepted_at, account_deleted_at, retain_until)
       values ($1, $2, null, $3, 'V0.9', $4, 'free_preview_claim', '203.0.113.11', now(), null, null)`,
      [randomUUID(), userId, CURRENT_PERSONAL_USE_DECLARATION.id, '0'.repeat(64)],
    )
    try {
      await expect(getPersonalUseDeclarationAcceptance(userId)).resolves.toBeNull()
      await expect(confirmPersonalUseDeclaration(
        userId,
        'metered_personal_create',
        '203.0.113.11',
      )).rejects.toThrow(/当前版本或内容哈希不一致/)
    } finally {
      await query('delete from personal_use_declaration_acceptances where user_id = $1', [userId])
    }
  })

  it('moves every legacy result out of workspace JSON across idempotent migrations', async () => {
    const profile = await seedProfile()
    const savedConfigs = Array.from({ length: 4 }, (_, index) => ({ id: `config-${index + 1}` }))
    const resultHistory = Array.from({ length: 50 }, (_, index) => buildLegacyHistoryItem(`result-${index + 1}`))
    const archivedResults = Array.from({ length: 2 }, (_, index) => buildLegacyHistoryItem(`archived-${index + 1}`))
    const workspace = {
      version: 1,
      profile_id: profile.profileId,
      operators: [{ owned: true }, { owned: true }],
      config: { schedule_mode: 'normal' },
      last_result: { schedule_mode: 'normal', plans: [] },
      saved_configs: savedConfigs,
      result_history: resultHistory,
      archived_results: archivedResults,
      updated_at: '2026-07-23T00:00:00.000Z',
    }

    try {
      await query(
        `insert into user_profile_workspaces
          (profile_id, elite_overrides_json, last_result_json, record_json, updated_at)
         values ($1, '{}'::jsonb, $2::jsonb, $3::jsonb, $4)`,
        [profile.profileId, JSON.stringify(workspace.last_result), JSON.stringify(workspace), workspace.updated_at],
      )

      await markCurrentMigrationPending()
      await migrateDatabaseSchema()

      const afterFirstMigration = await readWorkspace(profile.profileId)
      expect(afterFirstMigration.saved_configs.map((item) => item.id)).toEqual(['config-1', 'config-2', 'config-3', 'config-4'])
      expect(afterFirstMigration).not.toHaveProperty('last_result')
      expect(afterFirstMigration).not.toHaveProperty('result_history')
      expect(afterFirstMigration).not.toHaveProperty('archived_results')
      const afterFirstRows = await readOptimizationResults(profile.profileId)
      expect(afterFirstRows).toHaveLength(52)
      expect(afterFirstRows.filter((item) => item.archived_at === null).map((item) => item.id)).toEqual(
        resultHistory.map((item) => item.id),
      )
      expect(afterFirstRows.filter((item) => item.archived_at !== null).map((item) => item.id)).toEqual(
        archivedResults.map((item) => item.id),
      )
      expect(afterFirstRows.find((item) => item.id === 'legacy-last-result')).toBeUndefined()
      const legacyColumn = await query<{ last_result_json: unknown }>(
        'select last_result_json from user_profile_workspaces where profile_id = $1',
        [profile.profileId],
      )
      expect(legacyColumn.rows[0]?.last_result_json).toBeNull()

      await markCurrentMigrationPending()
      await migrateDatabaseSchema()

      const afterSecondMigration = await readWorkspace(profile.profileId)
      expect(afterSecondMigration.saved_configs.map((item) => item.id)).toEqual(['config-1', 'config-2', 'config-3', 'config-4'])
      expect(await readOptimizationResults(profile.profileId)).toEqual(afterFirstRows)
    } finally {
      await query('delete from user_accounts where id = $1', [profile.userId])
    }
  })

  it('paginates profile-scoped result history and moves archived results atomically', async () => {
    const first = await seedProfile()
    const second = await seedProfile()
    const sharedId = `shared-${randomUUID()}`
    try {
      await withPostgresResults(first.profileId, [
        buildStoredHistoryItem(sharedId, 'first-shared'),
        buildStoredHistoryItem(`first-middle-${randomUUID()}`, 'first-middle'),
        buildStoredHistoryItem(`first-newest-${randomUUID()}`, 'first-newest'),
      ])
      await withPostgresResults(second.profileId, [
        buildStoredHistoryItem(sharedId, 'second-shared'),
      ])

      const firstPage = await listProfileOptimizationResults(first.profileId, 'active', { limit: 2 })
      expect(firstPage.items.map((item) => item.name)).toEqual(['first-newest', 'first-middle'])
      expect(firstPage.next_cursor).not.toBeNull()
      const secondPage = await listProfileOptimizationResults(first.profileId, 'active', {
        cursor: firstPage.next_cursor,
        limit: 2,
      })
      expect(secondPage.items.map((item) => item.name)).toEqual(['first-shared'])
      expect(secondPage.next_cursor).toBeNull()

      await expect(getProfileOptimizationResult(first.profileId, sharedId)).resolves.toMatchObject({
        name: 'first-shared',
      })
      await expect(getProfileOptimizationResult(second.profileId, sharedId)).resolves.toMatchObject({
        name: 'second-shared',
      })

      const archivedId = firstPage.items[1].id
      await withTransaction((client) => mutateProfileOptimizationResultInTransaction(client, {
        profileId: first.profileId,
        resultId: archivedId,
        action: 'archive',
        historyLimit: 5,
        archiveLimit: 1,
        now: '2026-08-04T00:00:00.000Z',
      }))
      await expect(listProfileOptimizationResults(first.profileId, 'archived')).resolves.toMatchObject({
        items: [{ id: archivedId, archived: true }],
      })
      expect((await listProfileOptimizationResults(first.profileId, 'active')).items.map((item) => item.id))
        .not.toContain(archivedId)
    } finally {
      await query('delete from user_accounts where id = any($1::text[])', [[first.userId, second.userId]])
    }
  })

  it('rotates depot sample hashes atomically and isolates current distributions by valuation version', async () => {
    const firstProfile = await seedProfile()
    const secondProfile = await seedProfile()
    const previousHash = `previous-${randomUUID()}`
    const currentHash = `current-${randomUUID()}`
    const otherHash = `other-${randomUUID()}`
    const valuationVersion = `valuation-${randomUUID()}`
    const otherValuationVersion = `valuation-${randomUUID()}`
    const store = getDepotValueSampleStore()
    if (!store) throw new Error('Expected the PostgreSQL depot sample store to be available.')

    try {
      await store.save(buildDepotSample({
        uid_hash: previousHash,
        contributor_profile_id: firstProfile.profileId,
        valuation_version: valuationVersion,
      }))
      await store.save(buildDepotSample({
        uid_hash: currentHash,
        uid_hash_key_version: 'current',
        contributor_profile_id: firstProfile.profileId,
        valuation_version: valuationVersion,
      }), [previousHash])
      await store.save(buildDepotSample({
        uid_hash: otherHash,
        contributor_profile_id: secondProfile.profileId,
        valuation_version: otherValuationVersion,
      }))

      const hashes = await query<{ uid_hash: string }>(
        'select uid_hash from depot_value_samples where uid_hash = any($1::text[]) order by uid_hash',
        [[previousHash, currentHash, otherHash]],
      )
      expect(hashes.rows.map((row) => row.uid_hash)).toEqual([currentHash, otherHash].sort())
      await expect(store.getDistribution(100, valuationVersion)).resolves.toEqual({
        sample_count: 1,
        less_count: 0,
        equal_count: 1,
      })
      await expect(store.getDistribution(100, otherValuationVersion)).resolves.toEqual({
        sample_count: 1,
        less_count: 0,
        equal_count: 1,
      })

    } finally {
      await query('delete from user_accounts where id = any($1::text[])', [[firstProfile.userId, secondProfile.userId]])
    }
  })

  it('migrates eligible depot v1 samples into the v2 compatibility pool idempotently', async () => {
    const eligibleHash = `legacy-eligible-${randomUUID()}`
    const lowCoverageHash = `legacy-low-coverage-${randomUUID()}`
    const now = '2026-07-06T00:00:00.000Z'
    const insertLegacySample = async (uidHash: string, pricedCount: number, unpricedCount: number, total: number) => {
      await query(
        `insert into depot_value_samples
          (uid_hash, total_equivalent_sanity, account_level, operator_power_score, operator_count,
           elite2_count, six_star_count, six_star_e2_count, e2_90_count, inventory_item_count,
           priced_count, unpriced_count, sample_json, sampled_at, updated_at)
         values ($1, $2, 120, 10, 3, 2, 2, 2, 1, 10, $3, $4, $5::jsonb, $6, $6)`,
        [uidHash, total, pricedCount, unpricedCount, JSON.stringify({ version: 1, source: 'skland' }), now],
      )
    }

    try {
      await insertLegacySample(eligibleHash, 9, 1, 123)
      await insertLegacySample(lowCoverageHash, 7, 3, 321)

      await markCurrentMigrationPending()
      await migrateDatabaseSchema()
      await markCurrentMigrationPending()
      await migrateDatabaseSchema()

      const samples = await query<{
        uid_hash: string
        version: number
        valuation_version: string | null
        pricing_snapshot_id: string | null
        pricing_status: string | null
        pricing_coverage: string | null
        complete: boolean
        sample_json: Record<string, unknown>
      }>(
        `select uid_hash, version, valuation_version, pricing_snapshot_id, pricing_status,
                pricing_coverage::text, complete, sample_json
           from depot_value_samples
          where uid_hash = any($1::text[])
          order by uid_hash`,
        [[eligibleHash, lowCoverageHash]],
      )
      const eligible = samples.rows.find((sample) => sample.uid_hash === eligibleHash)
      const lowCoverage = samples.rows.find((sample) => sample.uid_hash === lowCoverageHash)
      expect(eligible).toMatchObject({
        version: 2,
        valuation_version: 'depot-v2:migrated:v1',
        pricing_snapshot_id: 'legacy-v1',
        pricing_status: 'stale',
        pricing_coverage: '0.9000',
        complete: true,
        sample_json: {
          version: 2,
          migration_source: 'depot-v1',
          valuation_version: 'depot-v2:migrated:v1',
        },
      })
      expect(lowCoverage).toMatchObject({
        version: 1,
        valuation_version: null,
        complete: false,
      })

      const store = getDepotValueSampleStore()
      if (!store) throw new Error('Expected the PostgreSQL depot sample store to be available.')
      await expect(store.getDistribution(123, `current-${randomUUID()}`)).resolves.toEqual({
        sample_count: 1,
        less_count: 0,
        equal_count: 1,
      })
    } finally {
      await query('delete from depot_value_samples where uid_hash = any($1::text[])', [[eligibleHash, lowCoverageHash]])
    }
  })

  it('rejects unsafe or incomplete depot sample records at the database boundary', async () => {
    const profile = await seedProfile()
    const store = getDepotValueSampleStore()
    if (!store) throw new Error('Expected the PostgreSQL depot sample store to be available.')

    try {
      await expect(store.save(buildDepotSample({
        uid_hash: `negative-level-${randomUUID()}`,
        contributor_profile_id: profile.profileId,
        account_level: -1,
      }))).rejects.toThrow(/depot_samples_account_level_check/)
      await expect(store.save(buildDepotSample({
        uid_hash: `unsafe-total-${randomUUID()}`,
        contributor_profile_id: profile.profileId,
        total_equivalent_sanity: Number.MAX_SAFE_INTEGER + 1,
      }))).rejects.toThrow(/depot_samples_safe_numeric_check/)
      await expect(store.save(buildDepotSample({
        uid_hash: `low-coverage-${randomUUID()}`,
        contributor_profile_id: profile.profileId,
        pricing_coverage: 0.79,
      }))).rejects.toThrow(/depot_samples_complete_metadata_check/)
    } finally {
      await query('delete from user_accounts where id = $1', [profile.userId])
    }
  })

  it('backfills lifetime voucher profile authorization idempotently', async () => {
    const userId = randomUUID()
    const profileId = randomUUID()
    const operationId = randomUUID()
    const now = '2026-08-02T00:00:00.000Z'
    const authorization = buildLifetimeVoucherProfileAuthorization(operationId)
    const profile = {
      version: 1,
      id: profileId,
      user_id: userId,
      kind: 'cdk',
      cdk_key: null,
      cdk_code_hash: null,
      cdk_order_hash: null,
      permission: 'advanced',
      status: 'active',
      display_name: '待修复终身档案',
      note: '',
      created_at: now,
      updated_at: now,
    }
    try {
      await query(
        `insert into user_accounts
          (id, email, password_hash, salt, iterations, permission, status, record_json, created_at, updated_at)
         values ($1, $2, 'hash', 'salt', 1, 'growth', 'active', $3::jsonb, $4, $4)`,
        [userId, `${userId}@example.test`, JSON.stringify({ id: userId }), now],
      )
      await query(
        `insert into user_game_accounts
          (id, user_id, cdk_key, cdk_code_hash, cdk_order_hash, permission, status, display_name, note,
           kind, archived_at, record_json, created_at, updated_at)
         values ($1, $2, null, null, null, 'advanced', 'active', $3, '', 'cdk', null, $4::jsonb, $5, $5)`,
        [profileId, userId, profile.display_name, JSON.stringify(profile), now],
      )
      await query(
        `insert into inventory_operations
          (id, user_id, idempotency_key, operation_type, request_hash, response_json, created_at, completed_at)
         values ($1, $2, $3, 'create_lifetime_profile', $4, $5::jsonb, $6, $6)`,
        [operationId, userId, randomUUID(), randomUUID(), JSON.stringify({ profile_id: profileId, import_mode: 'json' }), now],
      )

      await markCurrentMigrationPending()
      await migrateDatabaseSchema()
      await migrateDatabaseSchema()

      const repairedProfile = await query<{
        cdk_key: string
        cdk_code_hash: string
        cdk_order_hash: string
        record_json: typeof profile
      }>(
        'select cdk_key, cdk_code_hash, cdk_order_hash, record_json from user_game_accounts where id = $1',
        [profileId],
      )
      expect(repairedProfile.rows[0]).toMatchObject({
        cdk_key: authorization.cdkKey,
        cdk_code_hash: authorization.codeHash,
        cdk_order_hash: authorization.orderHash,
        record_json: {
          cdk_key: authorization.cdkKey,
          cdk_code_hash: authorization.codeHash,
          cdk_order_hash: authorization.orderHash,
        },
      })
      const records = await query<{ record_json: Record<string, unknown> }>(
        `select record_json
           from cdk_records where key = $1`,
        [authorization.cdkKey],
      )
      expect(records.rowCount).toBe(1)
      expect(records.rows[0]?.record_json).toMatchObject({
        status: 'used',
        permission: 'advanced',
        account_id: userId,
        profile_id: profileId,
        authorization_source: 'lifetime_profile_voucher',
      })
    } finally {
      await query('delete from cdk_records where key = $1', [authorization.cdkKey])
      await query('delete from user_accounts where id = $1', [userId])
    }
  })

  it('quarantines legacy invitation snapshots before validating the v2 constraint', async () => {
    const pending = await seedProfile()
    const settled = await seedProfile()
    const rejected = await seedProfile()
    const pendingInvitationId = randomUUID()
    const settledInvitationId = randomUUID()
    const now = '2026-08-02T00:00:00.000Z'
    try {
      await query('alter table invitations drop constraint invitations_snapshot_shape_check')
      await query(
        `insert into invitations
          (id, inviter_user_id, invitee_user_id, invitation_code, status, registered_at, activated_at,
           settings_snapshot, next_retry_at, updated_at)
         values ($1, null, $2, 'LEGACY0001', 'activated', $3, $3, null, $3, $3)`,
        [pendingInvitationId, pending.userId, now],
      )
      await query(
        `insert into invitations
          (id, inviter_user_id, invitee_user_id, invitation_code, status, registered_at, activated_at,
           settled_at, settings_snapshot, updated_at)
         values ($1, null, $2, 'LEGACY0002', 'settled', $3, $3, $3, '{"version":1}'::jsonb, $3)`,
        [settledInvitationId, settled.userId, now],
      )

      await markCurrentMigrationPending()
      await migrateDatabaseSchema()
      await migrateDatabaseSchema()

      const migrated = await query<{
        id: string
        status: string
        settings_snapshot: unknown
        legacy_snapshot_unavailable: boolean
        dead_lettered_at: string | null
        last_error: string | null
      }>(
        `select id, status, settings_snapshot, legacy_snapshot_unavailable,
                dead_lettered_at::text, last_error
           from invitations where id = any($1::text[]) order by id`,
        [[pendingInvitationId, settledInvitationId]],
      )
      const byId = new Map(migrated.rows.map((row) => [row.id, row]))
      expect(byId.get(pendingInvitationId)).toMatchObject({
        status: 'dead_letter',
        settings_snapshot: null,
        legacy_snapshot_unavailable: true,
        last_error: 'Legacy invitation snapshot is unavailable; settlement cannot be replayed',
      })
      expect(byId.get(pendingInvitationId)?.dead_lettered_at).not.toBeNull()
      expect(byId.get(settledInvitationId)).toMatchObject({
        status: 'settled',
        settings_snapshot: { version: 1 },
        legacy_snapshot_unavailable: true,
      })
      await expect(replayInvitationSettlement(
        'security_admin',
        pendingInvitationId,
        '尝试重放历史坏快照',
      )).resolves.toBe(false)
      await expect(query(
        `insert into invitations
          (id, inviter_user_id, invitee_user_id, invitation_code, status, registered_at, activated_at,
           settings_snapshot, next_retry_at, updated_at)
         values ($1, null, $2, 'INVALID001', 'activated', $3, $3, null, $3, $3)`,
        [randomUUID(), rejected.userId, now],
      )).rejects.toThrow(/invitations_snapshot_shape_check/)
      const constraint = await query<{ convalidated: boolean }>(
        `select convalidated from pg_constraint
          where conrelid = 'invitations'::regclass and conname = 'invitations_snapshot_shape_check'`,
      )
      expect(constraint.rows[0]?.convalidated).toBe(true)
    } finally {
      await query('delete from user_accounts where id = any($1::text[])', [[pending.userId, settled.userId, rejected.userId]])
      await migrateDatabaseSchema()
    }
  })

  it('releases earlier phase locks before a later migration phase waits', async () => {
    await markCurrentMigrationPending()
    const blocker = await getPool().connect()
    let blockerInTransaction = false
    let migration: Promise<void> | null = null
    try {
      await blocker.query('begin')
      blockerInTransaction = true
      await blocker.query('lock table reward_grants in access share mode')

      migration = migrateDatabaseSchema()
      await waitForBlockedRewardMigration()

      const earlierLocks = await query<{ lock_count: string }>(
        `select count(*)::text as lock_count
         from pg_locks
         where relation = 'cdk_records'::regclass
           and granted`,
      )
      expect(Number(earlierLocks.rows[0]?.lock_count ?? -1)).toBe(0)

      await blocker.query("set local lock_timeout = '2s'")
      await expect(blocker.query('lock table cdk_records in access exclusive mode')).resolves.toBeDefined()
      await blocker.query('commit')
      blockerInTransaction = false

      await migration
    } finally {
      if (blockerInTransaction) await blocker.query('rollback')
      blocker.release()
      if (migration) await migration
    }
  })
})

async function markCurrentMigrationPending(fromVersion = DATABASE_MIGRATION_VERSIONS[0]): Promise<void> {
  // Keep a completed prefix and leave unrelated historical ledger rows intact.
  const start = DATABASE_MIGRATION_VERSIONS.indexOf(fromVersion)
  if (start < 0) throw new Error(`Unknown fixture migration ${fromVersion}`)
  await query('delete from goofish_schema_migrations where version = any($1::text[])', [DATABASE_MIGRATION_VERSIONS.slice(start)])
}

async function waitForBlockedRewardMigration(): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const waiting = await query<{ waiting: boolean }>(
      `select exists (
         select 1
         from pg_stat_activity
         where datname = current_database()
           and pid <> pg_backend_pid()
           and wait_event_type = 'Lock'
           and query like '%ALTER TABLE reward_grants ADD COLUMN%'
       ) as waiting`,
    )
    if (waiting.rows[0]?.waiting) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('Migration did not block on the reward_grants phase')
}

async function readWorkspace(profileId: string): Promise<StoredWorkspaceRecord> {
  const result = await query<{ record_json: StoredWorkspaceRecord }>(
    'select record_json from user_profile_workspaces where profile_id = $1',
    [profileId],
  )
  const workspace = result.rows[0]?.record_json
  if (!workspace) throw new Error('Expected the seeded workspace to exist.')
  return workspace
}

async function seedProfile(): Promise<{ userId: string; profileId: string }> {
  const userId = randomUUID()
  const profileId = randomUUID()
  await query(
    `insert into user_accounts (id, email, password_hash, salt, iterations, permission, status, record_json, created_at, updated_at)
     values ($1, $2, 'hash', 'salt', 1, 'free_preview', 'active', $3::jsonb, now(), now())`,
    [userId, `${userId}@example.test`, JSON.stringify({ id: userId })],
  )
  await query(
    `insert into user_game_accounts (id, user_id, permission, status, display_name, note, record_json, created_at, updated_at)
     values ($1, $2, 'growth', 'active', 'Free', '', $3::jsonb, now(), now())`,
    [profileId, userId, JSON.stringify({ id: profileId, user_id: userId, kind: 'free_preview', permission: 'growth' })],
  )
  return { userId, profileId }
}

type StoredWorkspaceRecord = {
  saved_configs: Array<{ id: string }>
}

type StoredOptimizationResult = {
  id: string
  archived_at: string | null
  position: string
}

async function readOptimizationResults(profileId: string): Promise<StoredOptimizationResult[]> {
  const result = await query<StoredOptimizationResult>(
    `select id, archived_at::text, position::text
       from optimization_result_history
      where profile_id = $1
      order by archived_at nulls first, optimization_result_history.position desc`,
    [profileId],
  )
  return result.rows
}

function buildLegacyHistoryItem(id: string): Record<string, unknown> {
  return {
    id,
    name: id,
    created_at: `2026-07-23T00:${id.replace(/\D/g, '').padStart(2, '0')}:00.000Z`,
    config: { schedule_mode: 'normal' },
    result: { schedule_mode: 'normal', plans: [] },
    operator_count: 2,
    source: 'generated',
  }
}

async function withPostgresResults(
  profileId: string,
  items: WorkspaceResultHistoryItem[],
): Promise<void> {
  await withTransaction(async (client) => {
    for (const item of items) {
      await insertProfileOptimizationResultInTransaction(client, profileId, item, 50)
    }
  })
}

function buildStoredHistoryItem(id: string, name: string): WorkspaceResultHistoryItem {
  return {
    id,
    name,
    created_at: '2026-08-04T00:00:00.000Z',
    config: null,
    result: {
      author: 'test',
      title: name,
      description: name,
      schedule_mode: 'maa',
      buildingType: 253,
      planTimes: '1班',
      plans: [],
      raw_results: [],
    },
    operator_count: 1,
    source: 'generated',
  }
}

function buildDepotSample(overrides: Partial<DepotValueSampleRecord> = {}): DepotValueSampleRecord {
  const now = '2026-08-02T00:00:00.000Z'
  return {
    version: 2,
    uid_hash: `sample-${randomUUID()}`,
    uid_hash_key_version: 'previous',
    contributor_profile_id: null,
    valuation_version: 'valuation-v2',
    pricing_snapshot_id: 'snapshot-v2',
    pricing_fetched_at: now,
    pricing_status: 'fresh',
    pricing_coverage: 1,
    complete: true,
    total_equivalent_sanity: 100,
    account_level: 120,
    operator_power_score: 10,
    operator_count: 1,
    elite2_count: 1,
    six_star_count: 1,
    six_star_e2_count: 1,
    e2_90_count: 0,
    inventory_item_count: 1,
    priced_count: 1,
    unpriced_count: 0,
    sample_json: { version: 2 },
    sampled_at: now,
    updated_at: now,
    ...overrides,
  }
}
