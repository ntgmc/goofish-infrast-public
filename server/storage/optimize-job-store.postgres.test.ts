import { createHash, randomUUID } from 'node:crypto'
import adminBillingReconciliation from '../handlers/admin-billing-reconciliation'
import { cleanupRetainedDetails } from './detail-retention'
import * as adminAuth from '../handlers/admin-auth'
import { PostgreSqlContainer } from '@testcontainers/postgresql'
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import { closePool, getPool, query, withTransaction } from './postgres'
import { ensureDatabaseSchema } from './schema'
import {
  createPostgresOptimizeJobStore,
  createMemoryOptimizeJobStore,
  getAdminOptimizationQueueSnapshot,
  getOptimizationQueueStatus,
  replayOptimizationDeadLetter,
  listOptimizationDeadLetters,
  discardOptimizationDeadLetter,
  OptimizeJobAdmissionError,
} from './optimize-job-store'
import { emptyWorkspace, getWorkspace, saveWorkspace, updateProfileWorkspaceAtomically, updateProfileWorkspaceInTransaction } from './user-store'
import { createOptimizationFailureFeedback, getOptimizationFailureFeedback, getFeedbackDetail, listUserFeedback } from './feedback-store'
import {
  activateInvitationForUser,
  ensureInvitationCode,
  getInvitationSummary,
  getPriorityCouponBalances,
  manageInvitationCode,
  processInvitationSettlementBatch,
  replayInvitationSettlement,
  listInvitationSettlements,
  saveInvitationSettings,
  type InvitationSettingsPatch,
  validateInvitationCode,
} from './invitation-store'
import { adjustBalance, getBalanceSummary, reverseQualificationCredit } from './balance-store'
import { issueMeteredScheduleQuote } from './metered-billing-store'
import { recordOperatorFingerprintInTransaction } from './cdk-store'
import { SettingsConflictError } from './settings-conflict'
import { getItemBalance, grantItem, reserveItemsInTransaction, refundReservedItemsInTransaction } from './inventory-store'
import { saveUserSession } from './user-store'
import { buildOptimizeJobAccepted, getOptimizationJob, submitOptimizationJob } from '../optimization/jobs/job-status'
import userResultsHandler from '../handlers/user-results'
import { processPendingOptimizationJobEffects } from '../optimization/jobs/job-effects'
import * as entitlements from '../optimization/jobs/entitlements'
import {
  getLatestProfileOptimizationResult,
  getProfileOptimizationResult,
  insertProfileOptimizationResultInTransaction,
  listProfileOptimizationResults,
} from './optimization-result-store'

let container: PostgreSqlContainer
const legacyJobId = randomUUID()
const legacyJobCreatedAt = '2026-01-01T00:00:00.000Z'

async function saveTestInvitationSettings(patch: InvitationSettingsPatch) {
  const revision = (await query<{ revision: number }>(
    "select revision from invitation_settings where key = 'global'",
  )).rows[0]?.revision ?? 0
  return saveInvitationSettings('root', patch, revision)
}

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start()
  process.env.DATABASE_URL = container.getConnectionUri()
  await query(`
    create table optimize_jobs (
      id text primary key,
      status text not null,
      priority integer not null,
      owner_key text not null,
      permission text,
      source text not null,
      payload_json jsonb not null,
      result_json jsonb,
      error_message text,
      attempt_count integer not null default 0,
      failure_count integer not null default 0,
      worker_id text,
      heartbeat_at timestamptz,
      lock_token text,
      lock_expires_at timestamptz,
      created_at timestamptz not null,
      started_at timestamptz,
      finished_at timestamptz,
      updated_at timestamptz not null
    )
  `)
  await query(
    `insert into optimize_jobs
      (id, status, priority, owner_key, source, payload_json, created_at, updated_at)
     values ($1, 'queued', -1000000, $2, 'legacy_migration_test', '{}'::jsonb, $3, $3)`,
    [legacyJobId, `legacy:${legacyJobId}`, legacyJobCreatedAt],
  )
  await ensureDatabaseSchema()
})

afterAll(async () => {
  await closePool()
  if (container) await container.stop()
})

describe('PostgreSQL optimization job read projections', () => {
  it('returns summaries for large jobs while detail reads retain the full result', async () => {
    const profileId = await seedProfile()
    const store = createPostgresOptimizeJobStore()
    const largeData = 'x'.repeat(200_000)
    const payload = {
      ...formalSchedulePayload(profileId),
      operators: [{ name: largeData }],
      effectiveConfig: { ...formalConfig(), unrelated: largeData },
    }
    const result = { ...formalScheduleResult('large result'), raw_results: [{ data: largeData }] }
    const job = await store.createJob({ ...input(), profile_id: profileId, payload_json: payload })
    try {
      const queued = await store.getJobForPoll(job.id)
      expect(queued?.result_json).toBeNull()
      expect(queued?.payload_json).not.toHaveProperty('operators')
      await query("update optimize_jobs set status = 'succeeded', result_json = $2::jsonb, finished_at = now() where id = $1", [job.id, JSON.stringify(result)])
      const [entry] = await store.listJobsByProfile(profileId)
      expect(entry).toMatchObject({ resultAvailable: true, queuePosition: null, historyResultId: null })
      expect(entry.job).not.toHaveProperty('result_json')
      expect(entry.job.payload_json).toEqual({
        kind: null,
        estimate: payload.estimate,
        request: { include_upgrade_suggestions: false, upgrade_suggestions_allowed: false, manual_schedule: false, manual_schedule_purpose: null },
        effectiveConfig: { schedule_mode: 'maa', Fiammetta: { enable: null } },
      })
      const poll = await store.getJobForPoll(job.id)
      expect(poll?.payload_json).toEqual(entry.job.payload_json)
      expect(poll?.result_json).toEqual(result)
      expect(poll?.profile_id).toBe(profileId)
      const fullJob = await store.getJob(job.id)
      expect(fullJob?.result_json).toEqual(result)
      expect(fullJob?.payload_json).toEqual(payload)
      expect(JSON.stringify(entry).length).toBeLessThan(JSON.stringify(fullJob).length / 100)
      for (const emptyResult of [null, 'null']) {
        await query('update optimize_jobs set result_json = $2::jsonb where id = $1', [job.id, emptyResult])
        expect((await store.listJobsByProfile(profileId))[0].resultAvailable).toBe(false)
      }
    } finally {
      await query('delete from optimize_jobs where id = $1', [job.id])
    }
  })

  it('withholds the ETA until a live worker can take queued jobs, then uses its actual concurrency', async () => {
    const now = Date.now() - 10_000
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    vi.stubEnv('OPTIMIZE_GLOBAL_WORKER_CONCURRENCY', '4')
    const store = createPostgresOptimizeJobStore()
    const profileId = await seedProfile()
    const job = await store.createJob({ ...input(), profile_id: profileId, created_at: new Date(now).toISOString() })
    const worker = randomUUID()
    try {
      const unavailable = { phase: 'queued', serviceUnavailable: true, remainingMs: null, totalMs: null }
      expect((await buildOptimizeJobAccepted(job)).estimate).toMatchObject(unavailable)
      expect((await store.listJobsByProfile(profileId))[0]).toMatchObject({ serviceUnavailable: true, queueWaitMs: null })
      await query(`insert into optimize_worker_registry
        (worker_id, concurrency, heartbeat_interval_ms, stale_after_ms, capabilities, build_sha, started_at, heartbeat_at, draining)
        values ($1, 1, 10000, 30000, '{optimize_jobs}', 'test', now(), now() - interval '1 minute', false)`, [worker])
      clock.mockReturnValue(now + 1000)
      expect((await buildOptimizeJobAccepted(job)).estimate).toMatchObject(unavailable)
      await query('update optimize_worker_registry set heartbeat_at = now(), draining = true where worker_id = $1', [worker])
      clock.mockReturnValue(now + 2000)
      expect((await buildOptimizeJobAccepted(job)).estimate).toMatchObject(unavailable)
      await query('update optimize_worker_registry set draining = false where worker_id = $1', [worker])
      clock.mockReturnValue(now + 3000)
      const recovered = await buildOptimizeJobAccepted(job)
      expect(recovered.estimate).toMatchObject({ phase: 'queued', remainingMs: recovered.estimate.durationMs })
      expect(recovered.estimate.serviceUnavailable).toBeUndefined()
      expect(await store.getQueueEstimate!(legacyJobId)).toMatchObject({ queuePosition: 2, estimatedWaitMs: 60_000 })
      expect((await store.getJob(job.id))?.attempt_count).toBe(0)
    } finally {
      clock.mockRestore()
      vi.unstubAllEnvs()
      await query('delete from optimize_worker_registry where worker_id = $1', [worker])
      await query('delete from optimize_jobs where id = $1', [job.id])
    }
  })

  it('predicts the same fairness turn as both stores after three paid claims', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 2_000)
    vi.stubEnv('OPTIMIZE_GLOBAL_WORKER_CONCURRENCY', '4')
    const jobs = [10, 10, 10, 10, 5].map((priority) => input({ priority,
      source: priority === 5 ? 'scenario_comparison' : 'account_profile',
      created_at: new Date(Date.now() - 1000).toISOString(),
    }))
    try {
      await query('update optimize_dispatch_state set prioritized_streak = 0 where id = true')
      await query(`insert into optimize_worker_registry
        (worker_id, concurrency, heartbeat_interval_ms, stale_after_ms, capabilities, build_sha, started_at, heartbeat_at, draining)
        values ('queue-test', 4, 10000, 30000, '{optimize_jobs}', 'test', now(), now(), false)`)
      const postgres = createPostgresOptimizeJobStore()
      for (const store of [createMemoryOptimizeJobStore(), postgres]) {
        const claim = () => store.claimNextJob('queue-test', randomUUID(), new Date(Date.now() + 60_000).toISOString(), 3, 4)
        for (const job of jobs.slice(0, 3)) {
          await store.createJob(job)
          expect((await claim())?.id).toBe(job.id)
        }
        for (const job of jobs.slice(3)) await store.createJob(job)
        expect(await store.getQueueEstimate!(jobs[4].id)).toEqual({ queuePosition: 1, estimatedWaitMs: 0 })
        expect(await store.getQueuePosition(jobs[3].id)).toBe(2)
        if (store === postgres) {
          const snapshot = await getAdminOptimizationQueueSnapshot(4)
          expect(snapshot.queued_jobs.slice(0, 2)).toMatchObject([
            { id: jobs[4].id, queue_position: 1 }, { id: jobs[3].id, queue_position: 2 },
          ])
        }
        expect((await claim())?.id).toBe(jobs[4].id)
      }
    } finally {
      clock.mockRestore()
      vi.unstubAllEnvs()
      await query("delete from optimize_worker_registry where worker_id = 'queue-test'")
      await query('delete from optimize_jobs where id = any($1::text[])', [jobs.map((job) => job.id)])
    }
  })

  it('uses fresh queue data for admission even while display estimates are cached', async () => {
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    vi.stubEnv('OPTIMIZE_QUEUE_MAX_AGE_MS', '3600000')
    vi.stubEnv('OPTIMIZE_GLOBAL_WORKER_CONCURRENCY', '1')
    const store = createPostgresOptimizeJobStore()
    const first = input({ payload_json: { estimate: { estimated_duration_ms: 5_000 } } })
    const blocker = input({ payload_json: { estimate: { estimated_duration_ms: 7_200_000 } } })
    try {
      await store.admitJob(first)
      await store.getQueueEstimate!(first.id)
      await store.createJob(blocker)
      // The display snapshot predates the blocker, but admission must still see it.
      await expect(store.getQueueEstimate!(blocker.id)).resolves.toEqual({ queuePosition: null, estimatedWaitMs: null, serviceUnavailable: true })
      await expect(store.admitJob(input())).rejects.toMatchObject({ code: 'queue_wait_capacity_exceeded' })
    } finally {
      clock.mockRestore()
      vi.unstubAllEnvs()
      await query('delete from optimize_jobs where id = any($1::text[])', [[first.id, blocker.id]])
    }
  })
})

describe('user-initiated optimization failure feedback', () => {
  it.each(['terminal', 'invalid_job_payload', 'retry_exhausted', 'lease_expired', 'timed_out'] as const)('creates one prefilled report for %s', async (failure) => {
    const profileId = await seedProfile()
    const userId = (await query('select user_id from user_game_accounts where id = $1', [profileId])).rows[0].user_id
    const store = createPostgresOptimizeJobStore()
    const job = await store.createJob(input({ owner_key: `profile:${profileId}`, profile_id: failure === 'terminal' ? null : profileId, priority: 2_130_000_000 }))
    const firstLock = randomUUID()
    const secondLock = randomUUID()
    const claim = (lock: string) => store.claimNextJob('feedback-worker', lock, new Date(Date.now() + 60_000).toISOString(), 2, 100)
    await query('update optimize_dispatch_state set prioritized_streak = 0 where id = true')
    const first = await claim(firstLock)
    expect(first?.id).toBe(job.id)

    if (failure === 'terminal' || failure === 'invalid_job_payload') {
      const error = { code: failure === 'terminal' ? 'optimizer_error' : failure, failureKind: failure === 'terminal' ? 'application_error' as const : 'validation_error' as const, publicMessage: '优化计算失败。', internalMessage: 'private diagnostic details' }
      await expect(store.failAttempt(job.id, 1, 'feedback-worker', firstLock, error)).resolves.toBe(true)
      await expect(store.failAttempt(job.id, 1, 'feedback-worker', firstLock, error)).resolves.toBe(false)
    } else if (failure === 'retry_exhausted') {
      await expect(store.retryFailedAttempt(job.id, 1, 'feedback-worker', firstLock, 'worker_crash', 'private diagnostic details', 2)).resolves.toBe('queued')
      expect((await listUserFeedback(userId, 1, 25)).items).toHaveLength(0)
      await query("update optimize_jobs set next_attempt_at = now() - interval '1 second' where id = $1", [job.id])
      const second = await claim(secondLock)
      expect(second?.id).toBe(job.id)
      await expect(store.retryFailedAttempt(job.id, 2, 'feedback-worker', secondLock, 'worker_crash', 'private diagnostic details', 2)).resolves.toBe('dead_lettered')
    } else {
      await query(failure === 'timed_out'
        ? "update optimize_jobs set started_at = now() - interval '31 minutes' where id = $1"
        : "update optimize_jobs set lock_expires_at = now() - interval '1 minute' where id = $1", [job.id])
      await store.recoverExpiredAttempts(new Date().toISOString(), 1)
      await store.recoverExpiredAttempts(new Date().toISOString(), 1)
      expect((await store.getJob(job.id))?.status).toBe('dead_lettered')
    }

    expect((await listUserFeedback(userId, 1, 25)).items).toHaveLength(0)
    expect(await getOptimizationFailureFeedback(userId, job.id)).toEqual({ id: null, can_submit: true })
    await expect(getOptimizationFailureFeedback(randomUUID(), job.id)).rejects.toMatchObject({ status: 404 })
    await expect(createOptimizationFailureFeedback(randomUUID(), job.id)).rejects.toMatchObject({ status: 404 })
    const created = await Promise.all([createOptimizationFailureFeedback(userId, job.id), createOptimizationFailureFeedback(userId, job.id)])
    expect(created.filter((item) => item.created)).toHaveLength(1)
    expect(created.map((item) => item.id)).toEqual([job.id, job.id])
    expect(await getOptimizationFailureFeedback(userId, job.id)).toEqual({ id: job.id, can_submit: true })
    expect(await createOptimizationFailureFeedback(userId, job.id)).toEqual({ id: job.id, created: false })
    const page = await listUserFeedback(userId, 1, 25)
    expect(page.items).toHaveLength(1)
    expect(page.items[0]).toMatchObject({ id: job.id, category: 'schedule', status: 'open', context: { profile_id: profileId, job_id: job.id } })
    expect(page.items[0].message).toContain('希望协助排查此问题')
    expect(page.items[0].message).toContain(job.id)
    expect(page.items[0].message).toContain((await store.getJob(job.id))!.error_message)
    expect(JSON.stringify(await getFeedbackDetail(job.id, userId))).not.toContain('private diagnostic details')
    expect((await getFeedbackDetail(job.id, null)).feedback).toMatchObject({ user_id: userId, assignee: null })
    await expect(getFeedbackDetail(job.id, randomUUID())).rejects.toMatchObject({ status: 404 })
  })

  it.each(['permission_denied', 'profile_expired', 'license_revoked', 'capability_not_available', 'feature_disabled', 'insufficient_balance', 'pricing_changed', 'validation_failed', 'risk_frozen'])('does not report the expected error %s', async (code) => {
    const profileId = await seedProfile()
    const store = createPostgresOptimizeJobStore()
    const job = await store.createJob(input({ owner_key: `profile:${profileId}`, profile_id: profileId, priority: 2_130_000_000 }))
    await query('update optimize_dispatch_state set prioritized_streak = 0 where id = true')
    const lock = randomUUID()
    const claimed = await store.claimNextJob('expected-worker', lock, new Date(Date.now() + 60_000).toISOString(), 2, 100)
    expect(claimed?.id).toBe(job.id)
    await store.failAttempt(job.id, 1, 'expected-worker', lock, { code, failureKind: 'application_error', publicMessage: '请检查账号或输入。', internalMessage: code })
    const userId = (await query('select user_id from user_game_accounts where id = $1', [profileId])).rows[0].user_id
    expect(await getOptimizationFailureFeedback(userId, job.id)).toEqual({ id: null, can_submit: false })
    await expect(createOptimizationFailureFeedback(userId, job.id)).rejects.toMatchObject({ code: 'optimization_failure_not_reportable' })
    expect((await query('select id from user_feedback where id = $1', [job.id])).rows).toEqual([])
  })

  it.each(['queued', 'running', 'succeeded', 'cancelled'])('rejects task-failure feedback while the task is %s', async (status) => {
    const profileId = await seedProfile()
    const userId = (await query('select user_id from user_game_accounts where id = $1', [profileId])).rows[0].user_id
    const store = createPostgresOptimizeJobStore()
    const job = await store.createJob(input({ owner_key: `profile:${profileId}`, profile_id: profileId }))
    await query('update optimize_jobs set status = $2 where id = $1', [job.id, status])
    expect(await getOptimizationFailureFeedback(userId, job.id)).toEqual({ id: null, can_submit: false })
    await expect(createOptimizationFailureFeedback(userId, job.id)).rejects.toMatchObject({ status: 400 })
    await query('delete from optimize_jobs where id = $1', [job.id])
  })

  it('settles the failed task independently and allows retrying an unsuccessful feedback submission', async () => {
    const profileId = await seedProfile()
    const store = createPostgresOptimizeJobStore()
    const job = await store.createJob(input({ owner_key: `profile:${profileId}`, profile_id: profileId, priority: 2_130_000_000 }))
    await query('update optimize_dispatch_state set prioritized_streak = 0 where id = true')
    const claimed = await store.claimNextJob('rollback-worker', 'rollback-lock', new Date(Date.now() + 60_000).toISOString(), 2, 100)
    expect(claimed?.id).toBe(job.id)
    const userId = (await query('select user_id from user_game_accounts where id = $1', [profileId])).rows[0].user_id
    await query(`alter table user_feedback add constraint test_failure_feedback check (id <> '${job.id}') not valid`)
    try {
      await expect(store.failAttempt(job.id, 1, 'rollback-worker', 'rollback-lock', 'system failure')).resolves.toBe(true)
      await expect(createOptimizationFailureFeedback(userId, job.id)).rejects.toThrow()
      expect(await store.getJob(job.id)).toMatchObject({ status: 'failed', failure_count: 1 })
      expect(await getOptimizationFailureFeedback(userId, job.id)).toEqual({ id: null, can_submit: true })
    } finally {
      await query('alter table user_feedback drop constraint test_failure_feedback')
    }
    await expect(createOptimizationFailureFeedback(userId, job.id)).resolves.toEqual({ id: job.id, created: true })
    expect((await query('select id from user_feedback where id = $1', [job.id])).rows).toHaveLength(1)
  })
})

describe('PostgreSQL optimization job admission', () => {
  it('upgrades queued jobs created before retry and expiry columns were added', async () => {
    const columns = await query<{ column_name: string }>(
      `select column_name
       from information_schema.columns
       where table_schema = 'public'
         and table_name = 'optimize_jobs'
         and column_name = any($1::text[])
       order by column_name`,
      [['execution_stage', 'expires_at', 'next_attempt_at', 'stage_updated_at']],
    )
    expect(columns.rows.map((row) => row.column_name)).toEqual([
      'execution_stage',
      'expires_at',
      'next_attempt_at',
      'stage_updated_at',
    ])

    const backfill = await query<{ expires_at_backfilled: boolean; next_attempt_at_backfilled: boolean }>(
      `select
         next_attempt_at = created_at as next_attempt_at_backfilled,
         expires_at = created_at + interval '24 hours' as expires_at_backfilled
       from optimize_jobs
       where id = $1`,
      [legacyJobId],
    )
    expect(backfill.rows[0]).toEqual({
      expires_at_backfilled: true,
      next_attempt_at_backfilled: true,
    })

    const indexes = await query<{ indexname: string }>(
      `select indexname
       from pg_indexes
       where schemaname = 'public'
         and tablename = 'optimize_jobs'
         and indexname = any($1::text[])
       order by indexname`,
      [['idx_optimize_jobs_dispatch_ready', 'idx_optimize_jobs_queue_expires_at']],
    )
    expect(indexes.rows.map((row) => row.indexname)).toEqual([
      'idx_optimize_jobs_dispatch_ready',
      'idx_optimize_jobs_queue_expires_at',
    ])
  })

  it('handles unexpected errors from idle pool clients', () => {
    expect(getPool().listenerCount('error')).toBeGreaterThan(0)
  })

  it('validates the production API schema without waiting for a row-write lock', async () => {
    const client = await getPool().connect()
    const previousRole = process.env.APP_ROLE
    const previousNodeEnv = process.env.NODE_ENV
    let timeout: ReturnType<typeof setTimeout> | undefined
    try {
      await client.query('begin')
      await client.query('lock table optimize_jobs in row exclusive mode')
      process.env.APP_ROLE = 'api'
      process.env.NODE_ENV = 'production'

      await expect(Promise.race([
        ensureDatabaseSchema().then(() => 'validated'),
        new Promise<string>((resolve) => {
          timeout = setTimeout(() => resolve('blocked'), 1_000)
        }),
      ])).resolves.toBe('validated')
    } finally {
      if (timeout) clearTimeout(timeout)
      if (previousRole === undefined) delete process.env.APP_ROLE
      else process.env.APP_ROLE = previousRole
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = previousNodeEnv
      await client.query('rollback')
      client.release()
    }
  })

  it('reads an ordered safe admin queue snapshot with user and profile context', async () => {
    const profileId = await seedProfile()
    const queuedHighId = randomUUID()
    const queuedRetryId = randomUUID()
    const runningId = randomUUID()
    const failedId = randomUUID()
    const workerRegistryId = `worker-snapshot-${randomUUID()}`
    const ids = [queuedHighId, queuedRetryId, runningId, failedId]
    const now = new Date()
    const createdAt = new Date(now.getTime() - 60_000).toISOString()
    const finishedAt = new Date(now.getTime() - 5_000).toISOString()
    try {
      await query(
        `insert into optimize_jobs
          (id, status, priority, owner_key, profile_id, permission, source, payload_json,
           result_json, error_message, failure_kind, public_error_code, attempt_count, failure_count,
           worker_id, heartbeat_at, next_attempt_at, expires_at, created_at, started_at, finished_at, updated_at)
         values
          ($1, 'queued', 2000000000, $5, $6, 'growth', 'account_profile', '{"secret":"payload"}'::jsonb,
           null, null, null, null, 0, 0, null, null, $9, $10, $9, null, null, $9),
          ($2, 'queued', 1999999999, $7, null, 'free_preview', 'scenario_comparison', '{}'::jsonb,
           null, 'internal retry detail', 'worker_crash', 'execution_retries_exhausted', 1, 1, null, null, $11, $10, $9, null, null, $9),
          ($3, 'running', 10, $8, null, 'growth', 'account_profile', '{}'::jsonb,
           null, null, null, null, 1, 0, 'worker-integration', $9, null, null, $9, $9, null, $9),
          ($4, 'failed', 0, $12, null, 'free_preview', 'free_preview', '{}'::jsonb,
           null, 'internal exception detail', 'timed_out', 'execution_retries_exhausted', 2, 2, null, null, null, null, $9, $9, $13, $13)`,
        [
          queuedHighId,
          queuedRetryId,
          runningId,
          failedId,
          `profile:${profileId}`,
          profileId,
          `snapshot-retry:${queuedRetryId}`,
          `snapshot-running:${runningId}`,
          createdAt,
          new Date(now.getTime() + 30 * 60_000).toISOString(),
          new Date(now.getTime() + 10_000).toISOString(),
          `snapshot-failed:${failedId}`,
          finishedAt,
        ],
      )
      await query(
        `insert into optimize_worker_registry
          (worker_id, concurrency, heartbeat_interval_ms, stale_after_ms, capabilities,
           build_sha, started_at, heartbeat_at, draining)
         values ($1, 2, 10000, 30000, '{optimize_jobs}', 'test-sha', $2, $2, false)`,
        [workerRegistryId, now.toISOString()],
      )

      const snapshot = await getAdminOptimizationQueueSnapshot(4)
      expect(snapshot.capacity).toMatchObject({
        worker_concurrency: 2,
        worker_instances: 1,
        source: 'runtime_registry',
        stale_after_ms: 30_000,
      })
      const highIndex = snapshot.queued_jobs.findIndex((job) => job.id === queuedHighId)
      const retryIndex = snapshot.queued_jobs.findIndex((job) => job.id === queuedRetryId)
      expect(highIndex).toBeGreaterThanOrEqual(0)
      // Other ready jobs can run while this retry is waiting for its backoff.
      expect(retryIndex).toBeGreaterThan(highIndex)
      expect(snapshot.queued_jobs[retryIndex].queue_position).toBe(retryIndex + 1)
      expect(snapshot.queued_jobs[highIndex].queue_position).toBe(highIndex + 1)
      expect(snapshot.queued_jobs[highIndex]).toMatchObject({
        profile: { id: profileId, display_name: 'Free' },
        user: { email: expect.stringMatching(/@example\.test$/) },
      })
      expect(snapshot.running_jobs).toContainEqual(expect.objectContaining({ id: runningId, worker_id: 'worker-integration' }))
      expect(snapshot.recent_jobs).toContainEqual(expect.objectContaining({
        id: failedId,
        error_summary: '任务执行重试次数已用尽。',
      }))
      expect(snapshot.counts.ready_queued).toBe(snapshot.counts.queued - 1)
      expect(snapshot.counts.oldest_ready_wait_ms).toBeGreaterThan(60_000)
      const status = await getOptimizationQueueStatus()
      expect(snapshot.capacity).toMatchObject(status.capacity)
      expect(snapshot.counts).toMatchObject({ ...status.counts, oldest_ready_wait_ms: expect.any(Number) })
      expect(Date.parse(status.snapshot_at) - status.counts.oldest_ready_wait_ms!).toBe(Date.parse(snapshot.snapshot_at) - snapshot.counts.oldest_ready_wait_ms!)
      expect(status).not.toHaveProperty('queued_jobs')
      expect(snapshot.counts.retry_waiting).toBeGreaterThanOrEqual(1)
      expect(JSON.stringify(snapshot)).not.toContain('secret')
      expect(JSON.stringify(snapshot)).not.toContain('internal exception detail')
    } finally {
      await query('delete from optimize_worker_registry where worker_id = $1', [workerRegistryId])
      await query('delete from optimize_jobs where id = any($1::text[])', [ids])
    }
  })

  it.each(['succeeded', 'failed', 'cancelled', 'dead_lettered', 'queued', 'running'] as const)(
    'keeps the last worker for %s jobs without assigning a waiting retry', async (status) => {
      const store = createPostgresOptimizeJobStore()
      const job = await store.createJob(input())
      try {
        await query(
          `insert into optimize_job_attempts
            (job_id, attempt_no, worker_id, lock_token, status, started_at, heartbeat_at, finished_at)
           values ($1, 1, 'previous-worker', 'first-lock', 'failed', now(), now(), now()),
                  ($1, 2, 'last-worker', 'second-lock', 'succeeded', now(), now(), now())`,
          [job.id],
        )
        await query(
          `update optimize_jobs set status = $2, attempt_count = 2,
             worker_id = case when $2 = 'running' then 'current-worker' else null end,
             finished_at = now(), updated_at = now() where id = $1`,
          [job.id, status],
        )
        const snapshot = await getAdminOptimizationQueueSnapshot(undefined, 20, job.id)
        const rows = [...snapshot.queued_jobs, ...snapshot.running_jobs, ...snapshot.recent_jobs]
        expect(rows.find((row) => row.id === job.id)?.worker_id).toBe(
          status === 'queued' ? null : status === 'running' ? 'current-worker' : 'last-worker',
        )
        await query("update optimize_jobs set status = 'cancelled', attempt_count = 0, worker_id = null where id = $1", [job.id])
        expect((await getAdminOptimizationQueueSnapshot(undefined, 20, job.id)).recent_jobs[0]?.worker_id).toBeNull()
      } finally {
        await query('delete from optimize_jobs where id = $1', [job.id])
      }
    },
  )

  it('starts public wait at retry eligibility even without registered workers', async () => {
    const id = randomUUID()
    const initial = await getOptimizationQueueStatus()
    const due = new Date('2020-01-01T00:00:00.123Z')
    try {
      await query(`insert into optimize_jobs(id,status,priority,owner_key,source,payload_json,created_at,updated_at,next_attempt_at)
        values ($1,'queued',0,$1,'account_profile','{}','2019-01-01',now(),now()+interval '1 day')`, [id])
      const waiting = await getOptimizationQueueStatus()
      expect(waiting.counts.queued).toBe(initial.counts.queued + 1)
      expect(waiting.counts.ready_queued).toBe(initial.counts.ready_queued)
      expect(waiting.capacity.worker_instances).toBe(0)
      await query('update optimize_jobs set next_attempt_at=$2 where id=$1', [id, due])
      const ready = await getOptimizationQueueStatus()
      expect(ready.counts.ready_queued).toBe(initial.counts.ready_queued + 1)
      expect(ready.counts.oldest_ready_wait_ms).toBe(Date.parse(ready.snapshot_at) - due.getTime())
    } finally { await query('delete from optimize_jobs where id=$1', [id]) }
  })

  it('counts only burst workers for variable costs while retaining all live capacity', async () => {
    const prefix = `billing-${randomUUID()}`
    const workers = [
      ['resident', ['runtime:ecs_worker', 'billing:resident', 'worker-claim-priority:10']],
      ['legacy-resident', ['runtime:ecs_worker', 'worker-claim-priority:0']],
      ['local', ['runtime:local_fallback']],
      ['burst', ['runtime:ecs_worker', 'billing:burst', 'worker-claim-priority:0']],
      ['legacy-burst', ['runtime:ecs_worker', 'worker-claim-priority:10']],
    ] as const
    try {
      for (const [name, capabilities] of workers) {
        await query(
          `insert into optimize_worker_registry
            (worker_id, concurrency, heartbeat_interval_ms, stale_after_ms, capabilities,
             started_at, heartbeat_at, draining)
           values ($1, 1, 10000, 30000, $2::text[], now(), now(), false)`,
          [`${prefix}-${name}`, capabilities],
        )
      }
      await query(
        `insert into service_machine_registry
           (machine_id, service_type, display_name, capabilities, heartbeat_interval_ms, stale_after_ms, enabled, created_at, updated_at)
         values ($1, 'optimization_worker', 'burst', '{billing:resident}', 60000, 180000, false, now(), now())`,
        [`${prefix}-burst`],
      )
      expect((await getAdminOptimizationQueueSnapshot()).capacity).toMatchObject({
        worker_instances: 4, worker_concurrency: 2, billable_worker_instances: 1,
      })
      expect((await getOptimizationQueueStatus()).capacity).toMatchObject({ worker_instances: 4, worker_concurrency: 2, billable_worker_instances: 1 })
      await query('update service_machine_registry set enabled = true where machine_id = $1', [`${prefix}-burst`])
      expect((await getAdminOptimizationQueueSnapshot()).capacity).toMatchObject({
        worker_instances: 5, worker_concurrency: 2, billable_worker_instances: 2,
        heartbeat_interval_ms: 10_000, stale_after_ms: 30_000,
      })
      await query("update optimize_worker_registry set draining = true where worker_id = any($1::text[])", [[`${prefix}-burst`, `${prefix}-legacy-burst`]])
      expect((await getAdminOptimizationQueueSnapshot()).capacity).toMatchObject({
        worker_instances: 3, worker_concurrency: 1, billable_worker_instances: 0,
      })
      await query("update optimize_worker_registry set heartbeat_at = now() - interval '1 minute' where worker_id = $1", [`${prefix}-resident`])
      expect((await getAdminOptimizationQueueSnapshot()).capacity).toMatchObject({
        worker_instances: 2, worker_concurrency: 2, billable_worker_instances: 0,
      })
    } finally {
      await query('delete from service_machine_registry where machine_id = $1', [`${prefix}-burst`])
      await query('delete from optimize_worker_registry where worker_id like $1', [`${prefix}-%`])
    }
  })

  it('allows exactly one concurrent free job without reserving a generation entitlement', async () => {
    const profileId = await seedProfile()
    const store = createPostgresOptimizeJobStore()
    const results = await Promise.allSettled(Array.from({ length: 8 }, () => store.admitJob(input({
      owner_key: `profile:${profileId}`,
      source: 'free_preview',
    }))))
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((result) => result.status === 'rejected' && result.reason instanceof OptimizeJobAdmissionError)).toHaveLength(7)
    expect((await query<{ count: string }>("select count(*)::text as count from optimize_jobs where owner_key = $1", [`profile:${profileId}`])).rows[0]?.count).toBe('1')
    expect((await query<{ count: string }>("select count(*)::text as count from entitlement_ledger where profile_id = $1 and entitlement_type = 'free_schedule'", [profileId])).rows[0]?.count).toBe('0')
  })

  it('admits monthly card schedules without reserving a generation quota', async () => {
    const profileId = await seedProfile()
    await query(
      `update user_game_accounts
          set kind = 'cdk', permission = 'advanced',
              record_json = record_json || '{"kind":"cdk","permission":"advanced"}'::jsonb
        where id = $1`,
      [profileId],
    )
    const store = createPostgresOptimizeJobStore()
    const admitted = await store.admitJob(input({
      owner_key: `profile:${profileId}`,
      profile_id: profileId,
      source: 'account_profile',
      payload_json: {
        ...formalSchedulePayload(profileId),
        cdkUsageRef: { code_hash: randomUUID().replaceAll('-', '') },
      },
    }))

    expect(admitted.job.status).toBe('queued')
    expect((await query<{ count: string }>(
      "select count(*)::text as count from optimization_job_effects where job_id = $1 and effect_type = 'cdk_schedule_quota'",
      [admitted.job.id],
    )).rows[0]?.count).toBe('0')
    await store.requestCancel(admitted.job.id)
  })

  it('replays an idempotent submit and limits a paid owner to three queued jobs', async () => {
    const store = createPostgresOptimizeJobStore()
    const owner = `license:${randomUUID()}`
    const first = input({ owner_key: owner, idempotency_key: 'replay-key' })
    const admitted = await store.admitJob(first)
    const replayed = await store.admitJob({ ...first, id: randomUUID() })
    expect(replayed).toMatchObject({ replayed: true, job: { id: admitted.job.id } })

    await store.admitJob(input({ owner_key: owner }))
    await store.admitJob(input({ owner_key: owner }))
    await expect(store.admitJob(input({ owner_key: owner }))).rejects.toMatchObject({ code: 'queue_capacity_exceeded', status: 429 })
  })

  it('counts each merged schedule request once', async () => {
    const store = createPostgresOptimizeJobStore()
    const owner = `license:${randomUUID()}`

    for (let index = 0; index < 12; index += 1) {
      const schedule = await store.admitJob(input({ owner_key: owner }))
      await query("update optimize_jobs set status = 'succeeded', updated_at = now() where id = $1", [schedule.job.id])
    }

    await expect(query<{ count: string }>(
      'select count(*)::text as count from optimization_submissions where owner_key = $1',
      [owner],
    )).resolves.toMatchObject({ rows: [{ count: '12' }] })
    await expect(store.admitJob(input({ owner_key: owner }))).rejects.toMatchObject({
      code: 'submission_rate_exceeded',
      status: 429,
      message: expect.stringContaining('北京时间'),
      retryAt: new Date((await query('select min(created_at) as first from optimization_submissions where owner_key=$1', [owner])).rows[0].first.getTime() + 3600001).toISOString(),
    })
  })

  it.each([['account_profile', 12], ['free_preview', 2]] as const)('honors a trusted administrator rate-limit exemption for %s and still records submissions', async (source, limit) => {
    const store = createPostgresOptimizeJobStore()
    const owner = `profile:${randomUUID()}`
    for (let index = 0; index < limit; index += 1) {
      const accepted = await store.admitJob(input({ owner_key: owner, source }))
      await query("update optimize_jobs set status = 'succeeded' where id = $1", [accepted.job.id])
    }
    await expect(store.admitJob(input({ owner_key: owner, source }))).rejects.toMatchObject({ code: 'submission_rate_exceeded' })
    const accepted = await store.admitJob(input({ owner_key: owner, source, bypass_submission_rate_limit: true }))
    await query("update optimize_jobs set status = 'succeeded' where id = $1", [accepted.job.id])
    expect((await query<{ count: string }>('select count(*)::text as count from optimization_submissions where owner_key = $1', [owner])).rows[0]?.count).toBe(String(limit + 1))
    await expect(store.admitJob(input({ owner_key: owner, source }))).rejects.toMatchObject({ code: 'submission_rate_exceeded' })
  })

  it('limits free previews to two submissions in a rolling six-hour window', async () => {
    const store = createPostgresOptimizeJobStore()
    const owner = `license:${randomUUID()}`

    const first = await store.admitJob(input({ owner_key: owner, source: 'free_preview' }))
    await query("update optimize_jobs set status = 'succeeded', updated_at = now() where id = $1", [first.job.id])
    await query("update optimization_submissions set created_at = now() - interval '5 hours' where owner_key = $1", [owner])
    const second = await store.admitJob(input({ owner_key: owner, source: 'free_preview' }))
    await query("update optimize_jobs set status = 'succeeded', updated_at = now() where id = $1", [second.job.id])

    await expect(store.admitJob(input({ owner_key: owner, source: 'free_preview' }))).rejects.toMatchObject({
      code: 'submission_rate_exceeded',
      status: 429,
      message: expect.stringContaining('免费预览每 6 小时最多受理 2 个新任务'),
    })
  })

  it('settles an activated invitation once using the current settings', async () => {
    const inviterProfileId = await seedProfile()
    const inviter = (await query<{ user_id: string }>('select user_id from user_game_accounts where id = $1', [inviterProfileId])).rows[0]!.user_id
    const code = await ensureInvitationCode(inviter)
    const inviteeProfileId = await seedProfile()
    const invitee = (await query<{ user_id: string }>('select user_id from user_game_accounts where id = $1', [inviteeProfileId])).rows[0]!.user_id
    await query(
      `insert into invitations (id, inviter_user_id, invitee_user_id, invitation_code, status, registered_at, updated_at)
       values ($1, $2, $3, $4, 'registered', now(), now())`,
      [randomUUID(), inviter, invitee, code],
    )
    await saveTestInvitationSettings({
      rewards: [
        { recipient: 'inviter', item_code: 'priority_compute_coupon', quantity: 1, expiry: { mode: 'never' }, gift_pack_version_id: null },
        { recipient: 'invitee', item_code: 'priority_compute_coupon', quantity: 1, expiry: { mode: 'relative_days', days: 30 }, gift_pack_version_id: null },
      ],
    })
    await expect(activateInvitationForUser(invitee)).resolves.toBe(false)
    expect((await query<{ status: string }>('select status from invitations where invitee_user_id = $1', [invitee])).rows[0]?.status).toBe('registered')
    await bindProfileToSkland(inviteeProfileId)
    await Promise.all(Array.from({ length: 4 }, () => activateInvitationForUser(invitee)))
    expect((await query<{ status: string }>('select status from invitations where invitee_user_id = $1', [invitee])).rows[0]?.status).toBe('activated')
    await expect(processInvitationSettlementBatch(10)).resolves.toBeGreaterThanOrEqual(1)
    expect((await getPriorityCouponBalances(inviter))[0].available).toBe(1)
    expect((await getPriorityCouponBalances(invitee))[0].available).toBe(1)
    expect((await query<{ count: string }>('select count(*)::text as count from reward_grants where source_type = $1 and user_id = $2', ['invitation', inviter])).rows[0]?.count).toBe('1')
  })

  it.each(['absent', 'json_null', 'blank_uid', 'expired', 'archived', 'missing_cdk'])('rejects %s invitation activation through direct and worker paths', async (mode) => {
    const inviterProfile = await seedProfile()
    const inviter = (await query('select user_id from user_game_accounts where id = $1', [inviterProfile])).rows[0].user_id
    const code = await ensureInvitationCode(inviter)
    const inviteeProfile = await seedProfile()
    const invitee = (await query('select user_id from user_game_accounts where id = $1', [inviteeProfile])).rows[0].user_id
    if (mode !== 'absent') await bindProfileToSkland(inviteeProfile)
    const patch = mode === 'json_null' ? { skland_binding: null } : mode === 'blank_uid' ? { skland_binding: { uid: ' ' } }
      : mode === 'expired' ? { expires_at: '1970-01-01T00:00:00.000Z' } : {}
    await query('update user_game_accounts set record_json = record_json || $2::jsonb where id = $1', [inviteeProfile, JSON.stringify(patch)])
    if (mode === 'archived') await query('update user_game_accounts set archived_at = now() where id = $1', [inviteeProfile])
    if (mode === 'missing_cdk') await query("update user_game_accounts set kind = 'cdk', cdk_key = 'missing' where id = $1", [inviteeProfile])
    await saveTestInvitationSettings({ rewards: [{ recipient: 'inviter', item_code: 'priority_compute_coupon', quantity: 1,
      expiry: { mode: 'never' }, gift_pack_version_id: null }] })
    await query("insert into invitations (id, inviter_user_id, invitee_user_id, invitation_code, status, registered_at, updated_at) values ($1,$2,$3,$4,'registered',now(),now())",
      [randomUUID(), inviter, invitee, code])
    expect(await activateInvitationForUser(invitee)).toBe(false)
    await processInvitationSettlementBatch(100)
    expect((await query('select status from invitations where invitee_user_id = $1', [invitee])).rows[0].status).toBe('registered')
    await query("update user_game_accounts set kind = 'free_preview', cdk_key = null, archived_at = null, record_json = record_json - 'expires_at' where id = $1", [inviteeProfile])
    await bindProfileToSkland(inviteeProfile)
    expect(await activateInvitationForUser(invitee)).toBe(true)
    await query("update user_game_accounts set record_json = record_json || '{\"expires_at\":\"1970-01-01T00:00:00.000Z\"}'::jsonb where id = $1", [inviterProfile])
    expect((await getInvitationSummary(inviter)).can_invite).toBe(false)
    await expect(validateInvitationCode(code)).rejects.toMatchObject({ code: 'invalid_invite_code' })
    await processInvitationSettlementBatch(100)
    expect((await query('select settlement_json from invitations where invitee_user_id = $1', [invitee])).rows[0].settlement_json.rewards.inviter.status).toBe('inviter_ineligible')
  })

  it('rejects a stale invitation settings revision', async () => {
    const revision = (await query<{ revision: number }>(
      "select revision from invitation_settings where key = 'global'",
    )).rows[0]?.revision ?? 0
    await saveInvitationSettings('first-admin', { daily_inviter_reward_limit: 9 }, revision)
    await expect(saveInvitationSettings('second-admin', { daily_inviter_reward_limit: 8 }, revision))
      .rejects.toBeInstanceOf(SettingsConflictError)
  })

  it('pauses, resumes, and rotates a recommendation code with cooldown audit', async () => {
    const profileId = await seedProfile()
    const userId = (await query<{ user_id: string }>(
      'select user_id from user_game_accounts where id = $1', [profileId],
    )).rows[0]!.user_id
    const original = await ensureInvitationCode(userId)
    const base = Date.now() + 60_000
    await saveTestInvitationSettings({ enabled: false })
    expect(await getInvitationSummary(userId)).toMatchObject({ can_invite: false, share_url: null })
    await expect(ensureInvitationCode(userId)).rejects.toMatchObject({ code: 'invitation_campaign_paused' })
    await manageInvitationCode(userId, 'pause', new Date(base))
    await expect(manageInvitationCode(userId, 'resume')).rejects.toMatchObject({ code: 'invitation_campaign_paused' })
    await saveTestInvitationSettings({ enabled: true })
    await expect(ensureInvitationCode(userId)).rejects.toMatchObject({ code: 'invalid_invite_code' })
    await expect(manageInvitationCode(userId, 'rotate')).rejects.toMatchObject({ code: 'invalid_invite_code' })
    await expect(validateInvitationCode(original)).rejects.toMatchObject({ code: 'invalid_invite_code' })
    await manageInvitationCode(userId, 'resume', new Date(base + 60_000))
    await expect(validateInvitationCode(original)).resolves.toMatchObject({ inviter_user_id: userId })
    const rotated = await manageInvitationCode(userId, 'rotate', new Date(base + 120_000))
    expect(rotated.code).not.toBe(original)
    await expect(validateInvitationCode(original)).rejects.toMatchObject({ code: 'invalid_invite_code' })
    await expect(validateInvitationCode(rotated.code)).resolves.toMatchObject({ inviter_user_id: userId })
    await expect(getInvitationSummary(userId)).resolves.toMatchObject({
      code: rotated.code,
      code_status: 'active',
      as_of: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    })
    await expect(manageInvitationCode(userId, 'rotate', new Date(base + 60 * 60_000)))
      .rejects.toMatchObject({ code: 'rotation_cooldown' })
    expect((await query<{ actions: string[] }>(
      'select array_agg(action order by created_at) as actions from invitation_code_audit where user_id = $1',
      [userId],
    )).rows[0]?.actions).toEqual(['create', 'pause', 'resume', 'rotate'])
  })

  it('counts a multi-item inviter reward group as one daily invitation under concurrency', async () => {
    const inviterProfileId = await seedProfile()
    const inviter = (await query<{ user_id: string }>('select user_id from user_game_accounts where id = $1', [inviterProfileId])).rows[0]!.user_id
    const code = await ensureInvitationCode(inviter)
    const invitees = await Promise.all([seedSklandBoundProfile(), seedSklandBoundProfile()])
    const inviteeUsers = await Promise.all(invitees.map(async (profileId) => (
      (await query<{ user_id: string }>('select user_id from user_game_accounts where id = $1', [profileId])).rows[0]!.user_id
    )))
    await saveTestInvitationSettings({
      enabled: true,
      daily_inviter_reward_limit: 1,
      rewards: [
        { recipient: 'inviter', item_code: 'priority_compute_coupon', quantity: 1, expiry: { mode: 'never' }, gift_pack_version_id: null },
        { recipient: 'inviter', item_code: 'training_diagnosis_coupon', quantity: 2, expiry: { mode: 'never' }, gift_pack_version_id: null },
      ],
    })
    for (const invitee of inviteeUsers) {
      await query(
        `insert into invitations (id, inviter_user_id, invitee_user_id, invitation_code, status, registered_at, updated_at)
         values ($1, $2, $3, $4, 'registered', now(), now())`,
        [randomUUID(), inviter, invitee, code],
      )
    }

    await Promise.all(inviteeUsers.map((invitee) => activateInvitationForUser(invitee)))
    await Promise.all([processInvitationSettlementBatch(10), processInvitationSettlementBatch(10)])

    const invitations = await query<{ rewarded: string; settled: string }>(
      `select count(*) filter (where inviter_rewarded_at is not null)::text as rewarded,
              count(*) filter (where status = 'settled')::text as settled
         from invitations where inviter_user_id = $1 and invitee_user_id = any($2::text[])`,
      [inviter, inviteeUsers],
    )
    expect(invitations.rows[0]).toEqual({ rewarded: '1', settled: '2' })
    expect((await query<{ count: string }>(
      `select count(*)::text as count from reward_grants
        where user_id = $1 and source_type = 'invitation' and recipient_role = 'inviter'`,
      [inviter],
    )).rows[0]?.count).toBe('2')
  })

  it('charges delayed, retried and replayed invitations to their original Shanghai activation day', async () => {
    const userFor = async (profileId: string) => (await query('select user_id from user_game_accounts where id=$1', [profileId])).rows[0].user_id
    const inviter = await userFor(await seedProfile())
    const code = await ensureInvitationCode(inviter)
    await saveTestInvitationSettings({ enabled: true, daily_inviter_reward_limit: 10, rewards: [
      { recipient: 'inviter', item_code: 'priority_compute_coupon', quantity: 1, expiry: { mode: 'never' }, gift_pack_version_id: null },
    ] })
    const activate = async (stamp: string) => {
      const invitee = await userFor(await seedSklandBoundProfile())
      const id = randomUUID()
      await query(`insert into invitations (id, inviter_user_id, invitee_user_id, invitation_code, status, registered_at, updated_at)
        values ($1,$2,$3,$4,'registered',$5,$5)`, [id, inviter, invitee, code, stamp])
      expect(await activateInvitationForUser(invitee)).toBe(true)
      await query('update invitations set activated_at=$2 where id=$1', [id, stamp])
      return id
    }
    const before = '2025-01-01T15:59:59.999999Z', after = '2025-01-01T16:00:00Z'
    const ids = await Promise.all(Array.from({ length: 12 }, (_, i) => activate(i < 6 ? before : after)))
    await query("update invitations set status='failed', next_retry_at=now()-interval '1 minute' where id=$1", [ids[0]])
    await query("update invitations set status='dead_letter', dead_lettered_at=now() where id=$1", [ids[6]])
    const replay = () => replayInvitationSettlement('root', ids[6], 'retry interrupted delivery')
    expect((await Promise.all([replay(), replay()])).filter(Boolean)).toHaveLength(1)
    const drain = () => Promise.all([processInvitationSettlementBatch(30), processInvitationSettlementBatch(30)])
    await drain()
    expect((await getPriorityCouponBalances(inviter))[0].available).toBe(12)
    const extra = await Promise.all(Array.from({ length: 5 }, () => activate(before)))
    await saveTestInvitationSettings({ daily_inviter_reward_limit: 1 })
    await drain()
    expect(await replay()).toBe(false)
    expect((await getPriorityCouponBalances(inviter))[0].available).toBe(16)
    const summary = await getInvitationSummary(inviter)
    expect(summary.stats).toMatchObject({ activated: 17, rewarded_invitations: 16, today_rewarded: 0 })
    expect(summary.daily_limit.used).toBe(0)
    expect(summary.records.filter(row => row.inviter_reward_status === 'daily_limit_skipped' && extra.includes(row.id))).toHaveLength(1)
    expect((await query(`select count(distinct source_id)::int as n from reward_grants where user_id=$1 and source_type='invitation'`, [inviter])).rows[0].n).toBe(16)
  })

  it('keeps an activation snapshot while paused and lets the worker settle it after resume', async () => {
    const inviterProfileId = await seedProfile()
    const inviter = (await query<{ user_id: string }>('select user_id from user_game_accounts where id = $1', [inviterProfileId])).rows[0]!.user_id
    const code = await ensureInvitationCode(inviter)
    const inviteeProfileId = await seedSklandBoundProfile()
    const invitee = (await query<{ user_id: string }>('select user_id from user_game_accounts where id = $1', [inviteeProfileId])).rows[0]!.user_id
    await saveTestInvitationSettings({
      enabled: false,
      rewards: [{ recipient: 'inviter', item_code: 'scenario_simulation_coupon', quantity: 1, expiry: { mode: 'relative_days', days: 7 }, gift_pack_version_id: null }],
    })
    const invitationId = randomUUID()
    await query(
      `insert into invitations (id, inviter_user_id, invitee_user_id, invitation_code, status, registered_at, updated_at)
       values ($1, $2, $3, $4, 'registered', now(), now())`,
      [invitationId, inviter, invitee, code],
    )

    await activateInvitationForUser(invitee)
    expect((await query<{ status: string; settings_snapshot: { enabled: boolean } }>(
      'select status, settings_snapshot from invitations where id = $1', [invitationId],
    )).rows[0]).toMatchObject({ status: 'activated', settings_snapshot: { enabled: false } })
    expect((await query<{ count: string }>('select count(*)::text as count from reward_grants where source_id = $1', [invitationId])).rows[0]?.count).toBe('0')

    await saveTestInvitationSettings({
      enabled: true,
      rewards: [{ recipient: 'inviter', item_code: 'priority_compute_coupon', quantity: 99, expiry: { mode: 'never' }, gift_pack_version_id: null }],
    })
    await expect(processInvitationSettlementBatch(10)).resolves.toBeGreaterThanOrEqual(1)

    const grants = await query<{ reward_type: string; original_quantity: number; validity_days: number }>(
      'select reward_type, original_quantity, validity_days from reward_grants where source_id = $1', [invitationId],
    )
    expect(grants.rows).toEqual([{ reward_type: 'scenario_simulation_coupon', original_quantity: 1, validity_days: 7 }])
    expect((await query<{ status: string }>('select status from invitations where id = $1', [invitationId])).rows[0]?.status).toBe('settled')
  })

  it('reconciles a registered invitation when the invitee already has an active Skland-bound profile', async () => {
    const inviterProfileId = await seedProfile()
    const inviter = (await query<{ user_id: string }>(
      'select user_id from user_game_accounts where id = $1', [inviterProfileId],
    )).rows[0]!.user_id
    const code = await ensureInvitationCode(inviter)
    const inviteeProfileId = await seedSklandBoundProfile()
    const invitee = (await query<{ user_id: string }>(
      'select user_id from user_game_accounts where id = $1', [inviteeProfileId],
    )).rows[0]!.user_id
    const invitationId = randomUUID()
    await saveTestInvitationSettings({
      enabled: true,
      rewards: [{
        recipient: 'invitee', item_code: 'priority_compute_coupon', quantity: 1,
        expiry: { mode: 'never' }, gift_pack_version_id: null,
      }],
    })
    await query(
      `insert into invitations (id, inviter_user_id, invitee_user_id, invitation_code, status, registered_at, updated_at)
       values ($1, $2, $3, $4, 'registered', now(), now())`,
      [invitationId, inviter, invitee, code],
    )

    await expect(processInvitationSettlementBatch(10)).resolves.toBeGreaterThanOrEqual(1)

    expect((await query<{ status: string; activated_at: string | null }>(
      'select status, activated_at::text from invitations where id = $1', [invitationId],
    )).rows[0]).toMatchObject({ status: 'settled', activated_at: expect.any(String) })
    expect((await getPriorityCouponBalances(invitee))[0].available).toBe(1)
  })

  it('isolates a poison invitation and dead-letters it without blocking later settlements', async () => {
    const inviterProfileId = await seedProfile()
    const inviter = (await query<{ user_id: string }>(
      'select user_id from user_game_accounts where id = $1', [inviterProfileId],
    )).rows[0]!.user_id
    const code = await ensureInvitationCode(inviter)
    const inviteeProfileIds = await Promise.all([seedSklandBoundProfile(), seedSklandBoundProfile()])
    const invitees = await Promise.all(inviteeProfileIds.map(async (profileId) => (
      (await query<{ user_id: string }>('select user_id from user_game_accounts where id = $1', [profileId])).rows[0]!.user_id
    )))
    await saveTestInvitationSettings({
      enabled: true,
      rewards: [{
        recipient: 'invitee', item_code: 'priority_compute_coupon', quantity: 1,
        expiry: { mode: 'never' }, gift_pack_version_id: null,
      }],
    })
    const poisonId = randomUUID()
    const healthyId = randomUUID()
    for (const [id, invitee] of [[poisonId, invitees[0]!], [healthyId, invitees[1]!]] as const) {
      await query(
        `insert into invitations (id, inviter_user_id, invitee_user_id, invitation_code, status, registered_at, updated_at)
         values ($1, $2, $3, $4, 'registered', now(), now())`,
        [id, inviter, invitee, code],
      )
      await activateInvitationForUser(invitee)
    }
    await query(
      `update invitations
          set settings_snapshot = jsonb_set(settings_snapshot, '{rewards,0,quantity}', '0'::jsonb),
              activated_at = now() - interval '1 hour'
        where id = $1`,
      [poisonId],
    )

    await expect(processInvitationSettlementBatch(2)).resolves.toBe(2)
    expect((await query<{ status: string; attempt_count: number }>(
      'select status, attempt_count from invitations where id = $1', [poisonId],
    )).rows[0]).toEqual({ status: 'failed', attempt_count: 1 })
    expect((await query<{ status: string }>('select status from invitations where id = $1', [healthyId])).rows[0]?.status).toBe('settled')

    for (let attempt = 1; attempt < 5; attempt += 1) {
      // PostgreSQL now() can be ahead of the claimant's millisecond clock within the same tick.
      await query("update invitations set next_retry_at = now() - interval '1 second' where id = $1 and status = 'failed'", [poisonId])
      await expect(processInvitationSettlementBatch(1)).resolves.toBe(1)
    }
    expect((await query<{ status: string; attempt_count: number; dead_lettered_at: string | null }>(
      'select status, attempt_count, dead_lettered_at::text from invitations where id = $1', [poisonId],
    )).rows[0]).toMatchObject({ status: 'dead_letter', attempt_count: 5, dead_lettered_at: expect.any(String) })
    expect((await getPriorityCouponBalances(invitees[1]!))[0].available).toBe(1)
    const failed = (await listInvitationSettlements('', '')).settlements.find(row => row.id === poisonId)
    expect(failed).toMatchObject({ status: 'dead_letter', attempt_count: 5, replayable: true, reason: expect.any(String) })
    expect(failed).not.toHaveProperty('last_error')
    expect(failed).not.toHaveProperty('invitee_user_id')
    await query(`update invitations set legacy_snapshot_unavailable=true where id=$1`, [poisonId])
    expect((await listInvitationSettlements('', poisonId)).settlements[0]).toMatchObject({ replayable: false })
    expect(await replayInvitationSettlement('root', poisonId, 'legacy')).toBe(false)
    await query(
      `update invitations poison
          set settings_snapshot = healthy.settings_snapshot, legacy_snapshot_unavailable=false
         from invitations healthy
        where poison.id = $1 and healthy.id = $2`,
      [poisonId, healthyId],
    )
    await expect(replayInvitationSettlement('root', poisonId, 'snapshot repaired')).resolves.toBe(true)
    expect((await listInvitationSettlements('', poisonId)).settlements[0]).toMatchObject({ status: 'activated', replayable: false, granted: null })
    await expect(processInvitationSettlementBatch(1)).resolves.toBe(1)
    expect((await listInvitationSettlements('', poisonId)).settlements[0]).toMatchObject({ status: 'settled', granted: true })
    expect((await query<{ status: string }>('select status from invitations where id = $1', [poisonId])).rows[0]?.status).toBe('settled')
    expect((await query<{ count: string }>(
      `select count(*)::text as count from admin_registration_invitation_audit
        where invitation_id = $1 and action = 'replay_settlement'`,
      [poisonId],
    )).rows[0]?.count).toBe('1')
  })

  it('atomically consumes a priority coupon and refunds it once on terminal failure', async () => {
    const profileId = await seedProfile()
    const userId = (await query<{ user_id: string }>('select user_id from user_game_accounts where id = $1', [profileId])).rows[0]!.user_id
    await query(
      `insert into reward_grants
        (id, user_id, reward_type, source_type, source_id, recipient_role, original_quantity, remaining_quantity, validity_days, metadata_json, created_at)
       values ($1, $2, 'priority_compute_coupon', 'test', $3, 'inviter', 1, 1, 0, '{}'::jsonb, now())`,
      [randomUUID(), userId, randomUUID()],
    )
    const store = createPostgresOptimizeJobStore()
    const admitted = await store.admitJob(input({
      owner_key: `profile:${profileId}`,
      profile_id: profileId,
      priority: 20,
      source: 'account_profile',
      reward_user_id: userId,
      use_priority_coupon: true,
    }))
    expect((await getPriorityCouponBalances(userId))[0].available).toBe(0)
    const claimed = await store.claimNextJob('test-worker', 'coupon-lock', new Date(Date.now() + 60_000).toISOString(), 2)
    expect(claimed?.id).toBe(admitted.job.id)
    await store.failAttempt(admitted.job.id, claimed!.attempt_count, 'test-worker', 'coupon-lock', 'system failure')
    await store.failAttempt(admitted.job.id, claimed!.attempt_count, 'test-worker', 'coupon-lock', 'duplicate failure')
    expect((await getPriorityCouponBalances(userId))[0].available).toBe(1)
    expect((await query<{ status: string }>('select status from reward_consumptions where optimization_job_id = $1', [admitted.job.id])).rows[0]?.status).toBe('refunded')
  })

  it('records attempt heartbeats and releases deployment interruptions without failure budget', async () => {
    const store = createPostgresOptimizeJobStore()
    const admitted = await store.admitJob(input({ priority: 1_000 }))
    const claimed = await store.claimNextJob('worker-a', 'attempt-lock', new Date(Date.now() + 60_000).toISOString(), 2)
    expect(claimed).toMatchObject({ id: admitted.job.id, status: 'running', expires_at: null, execution_stage: 'starting' })

    await expect(store.heartbeatAttempt(admitted.job.id, claimed!.attempt_count, 'worker-b', 'attempt-lock', new Date(Date.now() + 60_000).toISOString())).resolves.toBe(false)
    const skewed = Date.now() + 3_600_000
    const clock = vi.spyOn(Date, 'now').mockReturnValue(skewed)
    try {
      await expect(store.heartbeatAttempt(admitted.job.id, claimed!.attempt_count, 'worker-a', 'attempt-lock', new Date(skewed + 120_000).toISOString())).resolves.toBe(true)
    } finally { clock.mockRestore() }
    expect((await query(
      `select job.heartbeat_at = attempt.heartbeat_at as synchronized,
              job.lock_expires_at = job.heartbeat_at + interval '120 seconds' and job.heartbeat_at <= clock_timestamp() as renewed
       from optimize_jobs job join optimize_job_attempts attempt on attempt.job_id = job.id
       where job.id = $1 and attempt.attempt_no = job.attempt_count`,
      [admitted.job.id],
    )).rows[0]).toEqual({ synchronized: true, renewed: true })
    await expect(store.updateAttemptStage(admitted.job.id, claimed!.attempt_count, 'worker-b', 'attempt-lock', 'simulating_upgrades')).resolves.toBe(false)
    await expect(store.updateAttemptStage(admitted.job.id, claimed!.attempt_count, 'worker-a', 'attempt-lock', 'simulating_upgrades')).resolves.toBe(true)
    await expect(store.getJob(admitted.job.id)).resolves.toMatchObject({ execution_stage: 'simulating_upgrades' })
    await expect(store.releaseInterruptedAttempt(admitted.job.id, claimed!.attempt_count, 'worker-a', 'attempt-lock')).resolves.toBe(true)

    expect(await store.getJob(admitted.job.id)).toMatchObject({ status: 'queued', failure_count: 0, attempt_count: 1, execution_stage: null, expires_at: admitted.job.expires_at })
    expect((await query<{ status: string }>(
      'select status from optimize_job_attempts where job_id = $1 and attempt_no = $2',
      [admitted.job.id, claimed!.attempt_count],
    )).rows[0]?.status).toBe('interrupted')
  })

  it('atomically replaces the youngest local idle-class attempt with waiting paid work', async () => {
    const store = createPostgresOptimizeJobStore()
    const workerId = `preempt-worker-${randomUUID()}`
    const olderFree = await store.createJob(input({ priority: 0, source: 'free_preview' }))
    const newerFree = await store.createJob(input({ priority: 0, source: 'free_preview' }))
    const paid = await store.createJob(input({ priority: 10, source: 'account_profile' }))
    const olderLock = randomUUID()
    const newerLock = randomUUID()
    await query(
      `update optimize_jobs
       set status = 'running', attempt_count = 1, worker_id = $2, lock_token = $3,
           heartbeat_at = now(), lock_expires_at = now() + interval '1 minute',
           started_at = $4, expires_at = null, updated_at = now()
       where id = $1`,
      [olderFree.id, workerId, olderLock, '2026-08-29T00:00:00.000Z'],
    )
    await query(
      `update optimize_jobs
       set status = 'running', attempt_count = 1, worker_id = $2, lock_token = $3,
           heartbeat_at = now(), lock_expires_at = now() + interval '1 minute',
           started_at = $4, expires_at = null, updated_at = now()
       where id = $1`,
      [newerFree.id, workerId, newerLock, '2026-08-29T00:00:01.000Z'],
    )
    await query(
      `insert into optimize_job_attempts
        (job_id, attempt_no, worker_id, lock_token, status, started_at, heartbeat_at)
       values ($1, 1, $3, $4, 'running', $5, now()),
              ($2, 1, $3, $6, 'running', $7, now())`,
      [olderFree.id, newerFree.id, workerId, olderLock, '2026-08-29T00:00:00.000Z', newerLock, '2026-08-29T00:00:01.000Z'],
    )
    const paidLock = randomUUID()
    const retryReadyAt = new Date()
    await query(
      'update optimize_jobs set created_at = $2, next_attempt_at = $3 where id = $1',
      [paid.id, new Date(retryReadyAt.getTime() - 60_000).toISOString(), retryReadyAt.toISOString()],
    )
    const preemptionInput = {
      workerId,
      candidateJobIds: [olderFree.id, newerFree.id],
      lockToken: paidLock,
      lockExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      maxFailures: 2,
      maxGlobalRunning: 2,
      claimPriority: 1_000,
      graceMs: 15_000,
    }

    await expect(store.preemptFreeJobForPaid(preemptionInput)).resolves.toBeNull()
    await query(
      'update optimize_jobs set next_attempt_at = $2 where id = $1',
      [paid.id, new Date(Date.now() - 16_000).toISOString()],
    )
    await query('update optimize_jobs set expires_at = now() where id = $1', [paid.id])
    await expect(store.preemptFreeJobForPaid(preemptionInput)).resolves.toBeNull()
    await query('update optimize_jobs set expires_at = $2 where id = $1', [paid.id, paid.expires_at])
    await query(`insert into service_machine_registry (machine_id, service_type, display_name, enabled, created_at, updated_at)
      values ($1, 'optimization_worker', 'preemption', false, now(), now())`, [workerId])
    await expect(store.preemptFreeJobForPaid(preemptionInput)).resolves.toBeNull()
    expect((await store.getJob(newerFree.id))?.status).toBe('running')
    await query('update service_machine_registry set enabled = true where machine_id = $1', [workerId])
    const preemption = await store.preemptFreeJobForPaid(preemptionInput)

    expect(preemption).toMatchObject({ interruptedJobId: newerFree.id, job: { id: paid.id, status: 'running' } })
    await expect(store.getJob(olderFree.id)).resolves.toMatchObject({ status: 'running' })
    await expect(store.getJob(newerFree.id)).resolves.toMatchObject({ status: 'queued', failure_count: 0, started_at: null, expires_at: newerFree.expires_at })
    expect((await query<{ status: string }>(
      'select status from optimize_job_attempts where job_id = $1 and attempt_no = 1',
      [newerFree.id],
    )).rows[0]?.status).toBe('interrupted')

    await store.failAttempt(olderFree.id, 1, workerId, olderLock, 'test cleanup')
    await store.failAttempt(paid.id, preemption!.job.attempt_count, workerId, paidLock, 'test cleanup')
    await store.requestCancel(newerFree.id)
  })

  it('recovers expired attempts and schedules worker retries with timestamp parameters', async () => {
    const store = createPostgresOptimizeJobStore()
    const admitted = await store.admitJob(input({ priority: 150_000 }))
    await query('update optimize_dispatch_state set prioritized_streak = 0 where id = true')
    const first = await store.claimNextJob('recovery-worker', 'recovery-lock', '2020-01-01T00:00:00.000Z', 3, 10)
    expect(first?.id).toBe(admitted.job.id)

    await expect(store.recoverExpiredAttempts(new Date().toISOString(), 3)).resolves.toBeGreaterThanOrEqual(1)
    await expect(store.getJob(admitted.job.id)).resolves.toMatchObject({
      status: 'queued',
      failure_count: 1,
      attempt_count: 1,
      expires_at: admitted.job.expires_at,
    })

    await query('update optimize_jobs set next_attempt_at = $2 where id = $1', [admitted.job.id, '2020-01-01T00:00:00.000Z'])
    await query('update optimize_dispatch_state set prioritized_streak = 0 where id = true')
    const second = await store.claimNextJob('retry-worker', 'retry-lock', new Date(Date.now() + 60_000).toISOString(), 3, 10)
    expect(second?.id).toBe(admitted.job.id)
    await expect(store.retryFailedAttempt(
      admitted.job.id,
      second!.attempt_count,
      'retry-worker',
      'retry-lock',
      'worker_crash',
      'retry regression test',
      3,
    )).resolves.toBe('queued')
    await expect(store.getJob(admitted.job.id)).resolves.toMatchObject({
      status: 'queued',
      failure_count: 2,
      attempt_count: 2,
      expires_at: admitted.job.expires_at,
    })
    const deadline = new Date().toISOString()
    await query('update optimize_jobs set expires_at = $2 where id = $1', [admitted.job.id, deadline])
    await store.expireQueuedJobs(deadline)
    expect(await store.getJob(admitted.job.id)).toMatchObject({ status: 'failed', failure_kind: 'queue_expired' })
  })

  it('dead-letters a long-running attempt even while its lease remains valid', async () => {
    const store = createPostgresOptimizeJobStore()
    const admitted = await store.admitJob(input({ priority: 150_000 }))
    const claimed = await store.claimNextJob('deadline-worker', 'deadline-lock', new Date(Date.now() + 60_000).toISOString(), 2, 10)
    expect(claimed?.id).toBe(admitted.job.id)
    await query(
      `update optimize_jobs
       set started_at = $2, lock_expires_at = $3, updated_at = $3
       where id = $1`,
      [
        admitted.job.id,
        new Date(Date.now() - 30 * 60_000 - 1).toISOString(),
        new Date(Date.now() + 60_000).toISOString(),
      ],
    )

    await expect(store.recoverExpiredAttempts(new Date().toISOString(), 2)).resolves.toBeGreaterThanOrEqual(1)
    await expect(store.getJob(admitted.job.id)).resolves.toMatchObject({
      status: 'dead_lettered',
      attempt_count: claimed!.attempt_count,
      failure_count: 1,
      failure_kind: 'timed_out',
      public_error_code: 'execution_retries_exhausted',
    })
    expect((await query<{ status: string; failure_kind: string }>(
      'select status, failure_kind from optimize_job_attempts where job_id = $1 and attempt_no = $2',
      [admitted.job.id, claimed!.attempt_count],
    )).rows[0]).toEqual({ status: 'timed_out', failure_kind: 'timed_out' })
  })

  it('skips expired work before maintenance and refunds a stranded legacy retry once during cancellation', async () => {
    const store = createPostgresOptimizeJobStore()
    const userId = (await query('select user_id from user_game_accounts where id = $1', [await seedProfile()])).rows[0].user_id
    await grantItem({ userId, itemCode: 'priority_compute_coupon', quantity: 1, expiry: { mode: 'never' },
      sourceType: 'regression', sourceId: randomUUID(), recipientRole: 'user' })
    const { job } = await store.admitJob(input({ priority: 2_000_000_000, reward_user_id: userId, use_priority_coupon: true }))
    const expired = await store.createJob(input({ priority: 2_000_000_001, created_at: new Date(Date.now() - 90_000_000).toISOString() }))
    const lock = randomUUID()
    await query('update optimize_dispatch_state set prioritized_streak = 0 where id = true')
    const claimed = await store.claimNextJob('stranded', lock, new Date(Date.now() + 60_000).toISOString(), 2)
    expect(claimed?.id).toBe(job.id)
    await store.retryFailedAttempt(job.id, 1, 'stranded', lock, 'worker_crash', 'retry', 2)
    await query(`update optimize_jobs set expires_at = null, next_attempt_at = now(), created_at = now() - interval '25 hours' where id = $1`, [job.id])
    expect(await getItemBalance(userId, 'priority_compute_coupon')).toBe(0)
    const legacy = await store.createJob(input())
    await query(`update optimize_jobs set attempt_count = 1, failure_count = 1, expires_at = null,
      created_at = now() - interval '25 hours' where id = $1`, [legacy.id])
    const now = new Date().toISOString()
    await Promise.all([store.expireQueuedJobs(now), store.requestCancel(job.id), store.expireQueuedJobs(now)])
    expect((await store.getJob(expired.id))?.failure_kind).toBe('queue_expired')
    expect((await store.getJob(legacy.id))?.failure_kind).toBe('queue_expired')
    expect(['cancelled', 'failed']).toContain((await store.getJob(job.id))?.status)
    expect(await getItemBalance(userId, 'priority_compute_coupon')).toBe(1)
  })

  it('refunds a priority coupon when its queued job expires before starting', async () => {
    const profileId = await seedProfile()
    const userId = (await query<{ user_id: string }>('select user_id from user_game_accounts where id = $1', [profileId])).rows[0]!.user_id
    await query(
      `insert into reward_grants
        (id, user_id, reward_type, source_type, source_id, recipient_role, original_quantity, remaining_quantity, validity_days, metadata_json, created_at)
       values ($1, $2, 'priority_compute_coupon', 'test', $3, 'inviter', 1, 1, 0, '{}'::jsonb, now())`,
      [randomUUID(), userId, randomUUID()],
    )
    const store = createPostgresOptimizeJobStore()
    const admitted = await store.admitJob(input({
      owner_key: `profile:${profileId}`,
      profile_id: profileId,
      priority: 20,
      source: 'account_profile',
      reward_user_id: userId,
      use_priority_coupon: true,
      created_at: new Date(Date.now() - 25 * 60 * 60_000).toISOString(),
    }))

    expect((await getPriorityCouponBalances(userId))[0].available).toBe(0)
    await expect(store.expireQueuedJobs(new Date().toISOString())).resolves.toBeGreaterThanOrEqual(1)
    expect((await getPriorityCouponBalances(userId))[0].available).toBe(1)
    expect((await query<{ status: string }>(
      'select status from reward_consumptions where optimization_job_id = $1',
      [admitted.job.id],
    )).rows[0]?.status).toBe('refunded')
  })

  it('serializes running jobs per owner while allowing other owners to run', async () => {
    const store = createPostgresOptimizeJobStore()
    const owner = `license:serial-${randomUUID()}`
    const first = await store.createJob(input({ owner_key: owner, priority: 100_000 }))
    const second = await store.createJob(input({ owner_key: owner, priority: 99_999 }))
    const claims = await Promise.all([
      store.claimNextJob('parallel-a', randomUUID(), new Date(Date.now() + 60_000).toISOString(), 2, 10),
      store.claimNextJob('parallel-b', randomUUID(), new Date(Date.now() + 60_000).toISOString(), 2, 10),
    ])

    expect(claims.filter((job) => job?.owner_key === owner)).toHaveLength(1)
    expect((await query<{ count: string }>(
      "select count(*)::text as count from optimize_jobs where owner_key = $1 and status = 'running'",
      [owner],
    )).rows[0]?.count).toBe('1')
    expect([await store.getJob(first.id), await store.getJob(second.id)].filter((job) => job?.status === 'queued')).toHaveLength(1)

    for (const claimed of claims) {
      if (claimed) await store.failAttempt(claimed.id, claimed.attempt_count, claimed.worker_id!, claimed.lock_token!, 'test settlement')
    }
  })

  it('enforces the global running limit across concurrent dispatchers', async () => {
    const store = createPostgresOptimizeJobStore()
    const first = await store.createJob(input({ owner_key: `license:global-a-${randomUUID()}`, priority: 120_000 }))
    const second = await store.createJob(input({ owner_key: `license:global-b-${randomUUID()}`, priority: 119_999 }))
    const claims = await Promise.all([
      store.claimNextJob('global-worker-a', randomUUID(), new Date(Date.now() + 60_000).toISOString(), 2, 1),
      store.claimNextJob('global-worker-b', randomUUID(), new Date(Date.now() + 60_000).toISOString(), 2, 1),
    ])

    expect(claims.filter(Boolean)).toHaveLength(1)
    expect((await query<{ count: string }>(
      "select count(*)::text as count from optimize_jobs where id = any($1::text[]) and status = 'running'",
      [[first.id, second.id]],
    )).rows[0]?.count).toBe('1')

    const claimed = claims.find((job) => job !== null)!
    await store.failAttempt(claimed.id, claimed.attempt_count, claimed.worker_id!, claimed.lock_token!, 'test settlement')
  })

  it('enforces a global queued capacity across different owners', async () => {
    const store = createPostgresOptimizeJobStore()
    await store.admitJob(input({ owner_key: `license:capacity-seed-${randomUUID()}` }))
    const queued = Number((await query<{ count: string }>("select count(*)::text as count from optimize_jobs where status = 'queued'")).rows[0]?.count ?? 0)
    const previous = process.env.OPTIMIZE_GLOBAL_QUEUE_LIMIT
    process.env.OPTIMIZE_GLOBAL_QUEUE_LIMIT = String(Math.max(1, queued))
    try {
      await expect(store.admitJob(input({ owner_key: `license:capacity-rejected-${randomUUID()}` }))).rejects.toMatchObject({
        code: 'global_queue_capacity_exceeded',
        status: 429,
      })
    } finally {
      if (previous === undefined) delete process.env.OPTIMIZE_GLOBAL_QUEUE_LIMIT
      else process.env.OPTIMIZE_GLOBAL_QUEUE_LIMIT = previous
    }
  })

  it('filters and cleans old terminal records while retaining active jobs and the seven-day boundary', async () => {
    const store = createPostgresOptimizeJobStore()
    const profileId = await seedProfile()
    const nowMs = Date.now()
    const cutoff = new Date(nowMs - 7 * 24 * 60 * 60_000).toISOString()
    const old = new Date(Date.parse(cutoff) - 1).toISOString()
    const retainedIds: string[] = []
    for (const status of ['queued', 'running', 'succeeded', 'failed', 'cancelled', 'dead_lettered'] as const) {
      const job = await store.createJob(input({ profile_id: profileId }))
      await query('update optimize_jobs set status = $2, created_at = $3, finished_at = $4, updated_at = $3 where id = $1', [
        job.id, status, old, status === 'queued' || status === 'running' ? null : old,
      ])
      if (status === 'queued' || status === 'running') retainedIds.push(job.id)
    }
    const boundary = await store.createJob(input({ profile_id: profileId }))
    await query("update optimize_jobs set status = 'succeeded', finished_at = $2, updated_at = $3 where id = $1", [boundary.id, cutoff, old])
    retainedIds.push(boundary.id)
    vi.spyOn(Date, 'now').mockReturnValue(nowMs)
    try {
      expect((await store.listJobsByProfile(profileId)).map(({ job }) => job.id).sort()).toEqual([...retainedIds].sort())
      await store.cleanupOldJobs(cutoff)
      const remaining = await query<{ id: string }>('select id from optimize_jobs where profile_id = $1', [profileId])
      expect(remaining.rows.map(({ id }) => id).sort()).toEqual([...retainedIds].sort())
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('cleans terminal jobs together with submission and idempotency metadata', async () => {
    const store = createPostgresOptimizeJobStore()
    const admitted = await store.admitJob(input({ priority: 200_000 }))
    const claimed = await store.claimNextJob('cleanup-worker', 'cleanup-lock', new Date(Date.now() + 60_000).toISOString(), 2, 10)
    expect(claimed?.id).toBe(admitted.job.id)
    await store.failAttempt(claimed!.id, claimed!.attempt_count, 'cleanup-worker', 'cleanup-lock', 'cleanup test')
    await query('update optimize_jobs set finished_at = $2, updated_at = $2 where id = $1', [admitted.job.id, '2020-01-01T00:00:00.000Z'])
    await query('update optimization_idempotency set updated_at = $2 where job_id = $1', [admitted.job.id, '2020-01-01T00:00:00.000Z'])
    await query('update optimization_submissions set created_at = $2 where owner_key = $1', [admitted.job.owner_key, '2020-01-01T00:00:00.000Z'])

    await store.cleanupOldJobs('2021-01-01T00:00:00.000Z')
    expect(await store.getJob(admitted.job.id)).toBeNull()
    expect((await query<{ count: string }>('select count(*)::text as count from optimization_idempotency where job_id = $1', [admitted.job.id])).rows[0]?.count).toBe('0')
    expect((await query<{ count: string }>('select count(*)::text as count from optimization_submissions where owner_key = $1', [admitted.job.owner_key])).rows[0]?.count).toBe('0')
  })

  it('reserves metered points atomically, settles success, and releases terminal failure', async () => {
    const store = createPostgresOptimizeJobStore()
    const { userId, profileId } = await seedMeteredProfile()
    await adjustBalance({
      userId, kind: 'admin_credit', amount: '2400.00', referenceType: 'admin_adjustment',
      referenceId: randomUUID(), idempotencyKey: `fund:${userId}`, adminUsername: 'root', reason: 'metered test',
    })
    const first = await store.admitJob(input({
      priority: 500_000, owner_key: `profile:${profileId}`, profile_id: profileId,
      permission: 'metered_advanced', billing: await meteredBillingConfirmation(userId, profileId),
    }))
    expect(first.job.billing_json).toMatchObject({ status: 'reserved', charge: '1000.00' })
    expect(await getBalanceSummary(userId)).toMatchObject({ available: '1400.00', reserved: '1000.00' })
    const claimed = await store.claimNextJob('billing-success-worker', randomUUID(), new Date(Date.now() + 60_000).toISOString(), 2, 100)
    expect(claimed?.id).toBe(first.job.id)
    await store.completeAttempt(claimed!.id, claimed!.attempt_count, claimed!.worker_id!, claimed!.lock_token!, { ok: true })
    expect((await store.getJob(first.job.id))?.billing_json?.status).toBe('settled')
    expect(await getBalanceSummary(userId)).toMatchObject({ available: '1400.00', reserved: '0.00' })

    const second = await store.admitJob(input({
      priority: 500_001, owner_key: `profile:${profileId}`, profile_id: profileId,
      permission: 'metered_advanced', billing: await meteredBillingConfirmation(userId, profileId),
    }))
    const failedClaim = await store.claimNextJob('billing-failure-worker', randomUUID(), new Date(Date.now() + 60_000).toISOString(), 2, 100)
    expect(failedClaim?.id).toBe(second.job.id)
    await store.failAttempt(failedClaim!.id, failedClaim!.attempt_count, failedClaim!.worker_id!, failedClaim!.lock_token!, 'expected failure')
    expect((await store.getJob(second.job.id))?.billing_json?.status).toBe('released')
    expect(await getBalanceSummary(userId)).toMatchObject({ available: '1400.00', reserved: '0.00' })
    expect((await query<{ count: string }>("select count(*)::text as count from user_balance_transactions where user_id = $1 and kind = 'schedule_debit'", [userId])).rows[0]?.count).toBe('1')

    const pending = await store.admitJob(input({
      priority: 500_002, owner_key: `profile:${profileId}`, profile_id: profileId,
      permission: 'metered_advanced', billing: await meteredBillingConfirmation(userId, profileId),
    }))
    await query("update optimize_jobs set status = 'failed', updated_at = now() - interval '2 days' where id = $1", [pending.job.id])
    await store.cleanupOldJobs(new Date(Date.now() - 24 * 60 * 60_000).toISOString())
    expect(await store.getJob(pending.job.id)).not.toBeNull()
    expect((await query<{ status: string }>('select status from user_balance_reservations where job_id = $1', [pending.job.id])).rows[0]?.status).toBe('reserved')
    await store.reconcileBilling?.()
    await query("update optimize_jobs set finished_at = now() - interval '2 days', updated_at = now() - interval '2 days' where id = $1", [pending.job.id])
    await store.cleanupOldJobs(new Date(Date.now() - 24 * 60 * 60_000).toISOString())
    expect(await store.getJob(pending.job.id)).toBeNull()
  })

  it('quotes commercial billing from net qualification points and free balance', async () => {
    const { userId, profileId } = await seedMeteredProfile()
    await query(
      `update user_game_accounts
          set kind = 'metered_commercial', record_json = record_json || '{"kind":"metered_commercial"}'::jsonb
        where id = $1`,
      [profileId],
    )
    await query(
      `insert into user_balance_accounts
        (user_id, available, reserved, lifetime_credited, qualification_reversed, debt, updated_at)
       values ($1, 1000, 250, 100000, 90000, 0, now())
       on conflict (user_id) do update
         set available = excluded.available,
             reserved = excluded.reserved,
             lifetime_credited = excluded.lifetime_credited,
             qualification_reversed = excluded.qualification_reversed,
             debt = excluded.debt,
             updated_at = excluded.updated_at`,
      [userId],
    )

    const quote = await issueMeteredScheduleQuote(userId, profileId)

    expect(quote).toMatchObject({
      billing_kind: 'metered_commercial',
      tier: 1,
      charge: '1350.00',
      available: '750.00',
      sufficient: false,
    })
  })

  it('rejects a confirmed commercial price after a qualification reversal raises the charge', async () => {
    const { userId, profileId } = await seedMeteredProfile()
    await query(
      `update user_game_accounts
          set kind = 'metered_commercial', record_json = record_json || '{"kind":"metered_commercial"}'::jsonb
        where id = $1`,
      [profileId],
    )
    const credit = await adjustBalance({
      userId,
      kind: 'admin_credit',
      amount: '30000.00',
      referenceType: 'admin_adjustment',
      referenceId: randomUUID(),
      idempotencyKey: `commercial-price-fund:${userId}`,
      adminUsername: 'operator',
      approvedBy: 'root',
      reason: 'commercial price revalidation test',
    })
    const billing = await meteredBillingConfirmation(userId, profileId)
    expect(billing.confirmation.acceptedMaxPoints).toBe('1250.00')
    await reverseQualificationCredit({
      userId,
      originalTransactionId: credit.transaction.id,
      amount: '20000.00',
      reason: 'qualification correction after quote',
      idempotencyKey: `commercial-price-reversal:${userId}`,
      adminUsername: 'operator',
      approvedBy: 'root',
    })

    await expect(createPostgresOptimizeJobStore().admitJob(input({
      priority: 500_005,
      owner_key: `profile:${profileId}`,
      profile_id: profileId,
      permission: 'metered_advanced',
      billing,
    }))).rejects.toMatchObject({ code: 'pricing_changed', status: 409 })
    expect((await query<{ count: string }>(
      'select count(*)::text as count from user_balance_reservations where profile_id = $1',
      [profileId],
    )).rows[0]?.count).toBe('0')
  })

  it('rejects reused and expired billing quote ids without creating another reservation', async () => {
    const store = createPostgresOptimizeJobStore()
    const used = await seedMeteredProfile()
    await adjustBalance({
      userId: used.userId,
      kind: 'admin_credit',
      amount: '1200.00',
      referenceType: 'admin_adjustment',
      referenceId: randomUUID(),
      idempotencyKey: `used-quote-fund:${used.userId}`,
      adminUsername: 'operator',
      approvedBy: 'root',
      reason: 'used quote test',
    })
    const usedBilling = await meteredBillingConfirmation(used.userId, used.profileId)
    await Promise.all([cleanupRetainedDetails(), store.admitJob(input({
      priority: 500_006,
      owner_key: `profile:${used.profileId}`,
      profile_id: used.profileId,
      permission: 'metered_advanced',
      billing: usedBilling,
    }))])
    await expect(store.admitJob(input({
      priority: 500_007,
      owner_key: `profile:${used.profileId}`,
      profile_id: used.profileId,
      permission: 'metered_advanced',
      billing: usedBilling,
    }))).rejects.toMatchObject({ code: 'quote_already_used', status: 409 })
    expect((await query<{ count: string }>(
      'select count(*)::text as count from user_balance_reservations where profile_id = $1',
      [used.profileId],
    )).rows[0]?.count).toBe('1')

    const expired = await seedMeteredProfile()
    await adjustBalance({
      userId: expired.userId,
      kind: 'admin_credit',
      amount: '1200.00',
      referenceType: 'admin_adjustment',
      referenceId: randomUUID(),
      idempotencyKey: `expired-quote-fund:${expired.userId}`,
      adminUsername: 'operator',
      approvedBy: 'root',
      reason: 'expired quote test',
    })
    const expiredBilling = await meteredBillingConfirmation(expired.userId, expired.profileId)
    await query('update metered_billing_quotes set expires_at = now() - interval \'1 second\' where id = $1', [
      expiredBilling.confirmation.quoteId,
    ])
    await expect(store.admitJob(input({
      priority: 500_008,
      owner_key: `profile:${expired.profileId}`,
      profile_id: expired.profileId,
      permission: 'metered_advanced',
      billing: expiredBilling,
    }))).rejects.toMatchObject({ code: 'pricing_changed', status: 409 })
    expect((await query<{ count: string }>(
      'select count(*)::text as count from user_balance_reservations where profile_id = $1',
      [expired.profileId],
    )).rows[0]?.count).toBe('0')
  })

  it('revalidates a commercial suspension inside the admission transaction', async () => {
    const { userId, profileId } = await seedMeteredProfile()
    await query(
      `update user_game_accounts
          set kind = 'metered_commercial', record_json = record_json || '{"kind":"metered_commercial"}'::jsonb
        where id = $1`,
      [profileId],
    )
    await adjustBalance({
      userId,
      kind: 'admin_credit',
      amount: '10000.00',
      referenceType: 'admin_adjustment',
      referenceId: randomUUID(),
      idempotencyKey: `commercial-fund:${userId}`,
      adminUsername: 'operator',
      approvedBy: 'root',
      reason: 'commercial admission race test',
    })
    const billing = await meteredBillingConfirmation(userId, profileId)
    await query(
      `insert into commercial_account_limits
        (user_id, active_profile_limit, total_profile_limit, suspended_at, suspension_reason, updated_at)
       values ($1, 100, 1000, now(), 'concurrent review', now())
       on conflict (user_id) do update
         set suspended_at = excluded.suspended_at,
             suspension_reason = excluded.suspension_reason,
             revision = commercial_account_limits.revision + 1,
             updated_at = excluded.updated_at`,
      [userId],
    )

    await expect(createPostgresOptimizeJobStore().admitJob(input({
      priority: 500_010,
      owner_key: `profile:${profileId}`,
      profile_id: profileId,
      permission: 'metered_advanced',
      billing,
    }))).rejects.toMatchObject({ code: 'commercial_suspended', status: 409 })
    expect((await query<{ count: string }>(
      'select count(*)::text as count from user_balance_reservations where profile_id = $1',
      [profileId],
    )).rows[0]?.count).toBe('0')
  })

  it('repairs balance projections and quarantines ambiguous billing mismatches', async () => {
    const { userId, profileId } = await seedMeteredProfile()
    await adjustBalance({
      userId,
      kind: 'admin_credit',
      amount: '1200.00',
      referenceType: 'admin_adjustment',
      referenceId: randomUUID(),
      idempotencyKey: `reconciliation-fund:${userId}`,
      adminUsername: 'operator',
      approvedBy: 'root',
      reason: 'billing reconciliation test',
    })
    const store = createPostgresOptimizeJobStore()
    const admitted = await store.admitJob(input({
      priority: 500_020,
      owner_key: `profile:${profileId}`,
      profile_id: profileId,
      permission: 'metered_advanced',
      billing: await meteredBillingConfirmation(userId, profileId),
    }))
    await query('update user_balance_accounts set reserved = 700 where user_id = $1', [userId])

    const repaired = await store.reconcileBilling?.()

    expect(repaired?.repaired).toBeGreaterThanOrEqual(1)
    expect((await query<{ reserved: string }>(
      'select reserved::text from user_balance_accounts where user_id = $1',
      [userId],
    )).rows[0]?.reserved).toBe('1000.00')
    expect((await query<{ status: string }>(
      "select status from billing_reconciliation_cases where kind = 'account_projection_mismatch' and user_id = $1 order by last_seen_at desc limit 1",
      [userId],
    )).rows[0]?.status).toBe('resolved')

    await query("update user_balance_reservations set status = 'consumed', settled_at = now() where job_id = $1", [admitted.job.id])
    await query('update user_balance_accounts set reserved = 0 where user_id = $1', [userId])
    await query("update optimize_jobs set status = 'failed', finished_at = now(), updated_at = now() where id = $1", [admitted.job.id])

    const quarantined = await store.reconcileBilling?.()

    expect(quarantined?.quarantined).toBeGreaterThanOrEqual(1)
    expect((await query<{ status: string }>(
      "select status from billing_reconciliation_cases where kind = 'reservation_job_mismatch' and job_id = $1",
      [admitted.job.id],
    )).rows[0]?.status).toBe('pending_review')
    const auth = vi.spyOn(adminAuth, 'authenticateAdminRequest').mockResolvedValue({ ok: true, username: 'operator', role: 'security_admin', capabilities: [], authenticated_at: new Date().toISOString() })
    const root = vi.spyOn(adminAuth, 'requireRootAdminPassword').mockResolvedValue({ ok: true, username: 'root' })
    onTestFinished(() => { auth.mockRestore(); root.mockRestore() })
    const url = 'http://localhost/api/admin/billing-reconciliation'
    const { cases } = await (await adminBillingReconciliation(new Request(url))).json()
    const entry = cases.find((row: { job_id: string }) => row.job_id === admitted.job.id)
    expect(entry).toMatchObject({ job_status: 'failed', reservation_status: 'consumed', amount: '1000.00' })
    expect(auth).toHaveBeenCalledWith(expect.any(Request), 'sensitive_data_view')
    const close = (at = entry.last_seen_at) => adminBillingReconciliation(new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: entry.id, expected_last_seen_at: at, reason: '已核对原订单与人工处理记录', root_password: 'fixture' }) }))
    root.mockResolvedValueOnce({ ok: false, response: new Response(null, { status: 403 }) })
    expect((await close()).status).toBe(403)
    expect(auth).toHaveBeenCalledWith(expect.any(Request), { capability: 'user_manage', requireRecentLogin: true })
    expect((await close('2020-01-01T00:00:00Z')).status).toBe(409)
    expect((await close()).status).toBe(200)
    expect((await close()).status).toBe(409)
    await store.reconcileBilling?.()
    const checked = await (await adminBillingReconciliation(new Request(`${url}?id=${entry.id}`))).json()
    expect(checked.cases).toMatchObject([{ status: 'resolved' }])
    expect((await query("select 1 from admin_operation_audit where target_id=$1 and action='billing.case.resolve'", [entry.id])).rowCount).toBe(1)
    expect((await query<{ status: string }>(
      'select status from user_balance_reservations where job_id = $1',
      [admitted.job.id],
    )).rows[0]?.status).toBe('consumed')
  })

  it('retains old jobs with outstanding items or entitlements and the reservation behind a dead letter', async () => {
    const store = createPostgresOptimizeJobStore()
    const { userId, profileId } = await seedMeteredProfile()
    await grantItem({ userId, itemCode: 'priority_compute_coupon', quantity: 1, expiry: { mode: 'never' },
      sourceType: 'regression', sourceId: randomUUID(), recipientRole: 'user' })
    const { job } = await store.admitJob(input({ profile_id: profileId, use_priority_coupon: true, reward_user_id: userId }))
    const entitlement = await store.createJob(input({ profile_id: profileId }))
    const letter = await store.createJob(input({ profile_id: profileId }))
    await query(`insert into entitlement_ledger (id, profile_id, entitlement_type, status, reference_type, reference_id, created_at)
      values ($1, $2, 'free_schedule', 'reserved', 'optimization_job', $1, now())`, [entitlement.id, profileId])
    await query(`insert into optimization_dead_letters
      (id, job_id, owner_key, source, failure_kind, public_error_code, internal_error_message, attempt_count, status, created_at, updated_at)
      values ($1, $1, $2, 'account_profile', 'application_error', 'application_error', 'test', 1, 'discarded', now(), now())`, [letter.id, letter.owner_key])
    await query(`insert into user_balance_reservations
        (id, job_id, user_id, profile_id, billing_kind, pricing_version, list_price, discount_bps, amount, status, created_at)
      values ($1, $1, $2, $3, 'metered_personal', 'legacy', 10, 0, 10, 'released', '2020-01-01')`, [letter.id, userId, profileId])
    await query(`update optimize_jobs set status = 'failed', finished_at = '2020-01-01' where profile_id = $1`, [profileId])
    await store.cleanupOldJobs('2021-01-01')
    expect(await store.getJob(job.id)).not.toBeNull()
    expect(await store.getJob(entitlement.id)).not.toBeNull()
    expect((await query('select * from user_balance_reservations where job_id = $1', [letter.id])).rowCount).toBe(1)
  })

  it('keeps historical mismatch evidence across cleanup and reaches cases beyond the first 100', async () => {
    const { userId, profileId } = await seedMeteredProfile()
    const store = createPostgresOptimizeJobStore()
    await query(`with jobs as (
      insert into optimize_jobs (id, owner_key, profile_id, status, priority, source, payload_json, created_at, updated_at)
      select $1 || n, $1, $2, case when n % 2 = 0 then 'succeeded' else 'failed' end,
             1, 'account_profile', '{}', '2020-01-01', '2020-01-01' from generate_series(1, 101) n
      returning id, status)
      insert into user_balance_reservations
        (id, job_id, user_id, profile_id, billing_kind, pricing_version, list_price, discount_bps, amount, status, created_at)
      select id, id, $1, $2, 'metered_personal', 'legacy', 10, 0, 10,
             case when status = 'failed' then 'consumed' else 'released' end, '2020-01-01' from jobs`, [userId, profileId])
    await store.reconcileBilling!()
    await store.cleanupOldJobs('2021-01-01')
    await store.reconcileBilling!()
    const evidence = await query(`select r.id from user_balance_reservations r join optimize_jobs j on j.id = r.job_id
      join billing_reconciliation_cases c on c.reservation_id = r.id where r.user_id = $1 and c.status = 'pending_review'`, [userId])
    expect(evidence.rowCount).toBe(101)
    await query(`update user_balance_reservations set status = case when status = 'consumed' then 'released' else 'consumed' end
      where user_id = $1`, [userId])
    await store.cleanupOldJobs('2021-01-01')
    expect((await query('select id from user_balance_reservations where user_id = $1', [userId])).rowCount).toBe(101)
  })

  it('preserves both concurrent workspace updates under the profile lock', async () => {
    const profileId = await seedProfile()
    await saveWorkspace(emptyWorkspace(profileId))
    await Promise.all([
      updateProfileWorkspaceAtomically(profileId, (workspace) => ({
        ...(workspace ?? emptyWorkspace(profileId)),
        elite_overrides: { ...(workspace?.elite_overrides ?? {}), alpha: 1 },
        updated_at: new Date().toISOString(),
      })),
      updateProfileWorkspaceAtomically(profileId, (workspace) => ({
        ...(workspace ?? emptyWorkspace(profileId)),
        elite_overrides: { ...(workspace?.elite_overrides ?? {}), beta: 2 },
        updated_at: new Date().toISOString(),
      })),
    ])

    await expect(getWorkspace(profileId)).resolves.toMatchObject({ elite_overrides: { alpha: 1, beta: 2 } })
  })

  it('moves past 25 failing effects, resumes an expired claim and preserves review evidence', async () => {
    const profileId = await seedProfile()
    const ids = Array.from({ length: 26 }, () => randomUUID())
    const good = ids[25]!
    const warnings = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      await query(`insert into optimize_jobs (id,status,priority,owner_key,source,payload_json,created_at,updated_at,finished_at)
        select id,'failed',1,id,'account_profile',case when id=$2 then $3::jsonb else '{}' end,now(),now(),now()
        from unnest($1::text[]) id`, [ids, good, JSON.stringify(formalSchedulePayload(profileId))])
      await query(`insert into optimization_job_effects (job_id,effect_type,metadata_json,applied_at)
        select id,'execution_usage',case when id=$2 then '{"claim":"lost","retry_at":"2000-01-01"}'::jsonb
          when id=$3 then '{"attempts":7}'::jsonb else '{}'::jsonb end,
          now() - interval '10 years' + ordinal * interval '1 second' from unnest($1::text[]) with ordinality as t(id,ordinal)`, [ids, good, ids[0]])
      await processPendingOptimizationJobEffects()
      const state = async () => (await query(`select metadata_json->>'status' as status,count(*)::int as count from optimization_job_effects
        where job_id=any($1) group by 1 order by 1`, [ids])).rows
      expect(await state()).toEqual([{ status: 'needs_review', count: 1 }, { status: 'pending', count: 24 }, { status: null, count: 1 }])
      await Promise.all([processPendingOptimizationJobEffects(), processPendingOptimizationJobEffects(good)])
      expect(await state()).toEqual([{ status: 'applied', count: 1 }, { status: 'needs_review', count: 1 }, { status: 'pending', count: 24 }])
      await query(`update optimization_job_effects set metadata_json='{"status":"pending","claim":"active","retry_at":"2099-01-01"}' where job_id=$1`, [good])
      expect(await processPendingOptimizationJobEffects(good)).toBe(0)
      await query(`update optimization_job_effects set metadata_json='{}' where job_id=$1`, [good])
      const late = vi.spyOn(entitlements, 'applyScheduleGenerateEffects').mockImplementationOnce(async () => {
        await query(`update optimization_job_effects set metadata_json=metadata_json || '{"status":"applied"}' where job_id=$1`, [good])
        throw new Error('late failure')
      })
      try {
        expect(await processPendingOptimizationJobEffects(good)).toBe(0)
        expect(late).toHaveBeenCalledOnce()
        expect((await state())[0]).toEqual({ status: 'applied', count: 1 })
      } finally { late.mockRestore() }
    } finally {
      warnings.mockRestore()
      await query('delete from optimize_jobs where id=any($1)', [ids])
    }
  })

  it.each(['succeeded', 'dead_lettered', 'failed'])('only reports schedule usage after retry ends in %s', async outcome => {
    const profileId = await seedProfile()
    const store = createPostgresOptimizeJobStore()
    const { job } = await store.admitJob(input({
      priority: 2_100_000_000, owner_key: `profile:${profileId}`, profile_id: profileId,
      source: 'account_profile', payload_json: formalSchedulePayload(profileId),
    }))
    const claim = (lock: string) => store.claimNextJob('usage-worker', lock, new Date(Date.now() + 60_000).toISOString(), 2, 100)
    const firstLock = randomUUID()
    const secondLock = randomUUID()
    const first = (await claim(firstLock))!
    expect(first.id).toBe(job.id)
    await expect(store.retryFailedAttempt(job.id, first.attempt_count, 'usage-worker', firstLock, 'transient_error', 'retry', 2)).resolves.toBe('queued')
    await expect(processPendingOptimizationJobEffects(job.id)).resolves.toBe(0)
    await query("update optimize_jobs set next_attempt_at = now() - interval '1 second' where id = $1", [job.id])
    const second = (await claim(secondLock))!
    expect(second.id).toBe(job.id)
    const attempt = [job.id, second.attempt_count, 'usage-worker', secondLock] as const
    if (outcome === 'succeeded') await store.completeAttempt(...attempt, formalScheduleResult('retry'))
    else if (outcome === 'failed') await store.failAttempt(...attempt, 'failed')
    else await store.retryFailedAttempt(...attempt, 'transient_error', 'exhausted', 2)
    vi.stubEnv('BEHAVIOR_RISK_HMAC_SECRET', 'a'.repeat(64))
    onTestFinished(() => { vi.unstubAllEnvs() })
    await expect(processPendingOptimizationJobEffects(job.id)).resolves.toBe(1)
    await expect(processPendingOptimizationJobEffects(job.id)).resolves.toBe(0)
    const events = await query(`select record_json->>'status' as status from usage_events
      where event = 'schedule_generate' and profile_id = $1`, [profileId])
    expect(events.rows).toEqual([{ status: outcome === 'succeeded' ? 'success' : 'failure' }])
  })

  it('records one final tool outcome after retries and records queued cancellation separately', async () => {
    const profileId = await seedProfile()
    const store = createPostgresOptimizeJobStore()
    const payload = formalSchedulePayload(profileId)
    const admitted = await store.admitJob(input({ priority: 2_100_000_000, owner_key: `profile:${profileId}`, profile_id: profileId,
      payload_json: { ...payload, request: { ...payload.request, manual_schedule: formalScheduleResult('retry-baseline') } },
    }))
    const first = (await store.claimNextJob('metrics-worker', 'metrics-lock', new Date(Date.now() + 60_000).toISOString(), 2, 100, 0, true))!
    expect(first.id).toBe(admitted.job.id)
    await store.retryFailedAttempt(first.id, first.attempt_count, 'metrics-worker', 'metrics-lock', 'worker_crash', 'fixture', 2)
    expect((await query('select * from usage_events where key = $1', [`events/tool-job/${first.id}`])).rows).toHaveLength(0)
    await query("update optimize_jobs set next_attempt_at = now() - interval '1 second' where id = $1", [first.id])
    const second = (await store.claimNextJob('metrics-worker', 'metrics-lock-2', new Date(Date.now() + 60_000).toISOString(), 2, 100, 0, true))!
    await store.retryFailedAttempt(second.id, second.attempt_count, 'metrics-worker', 'metrics-lock-2', 'worker_crash', 'fixture', 2)
    const records = await query<{ record_json: Record<string, unknown> }>('select record_json from usage_events where key = $1', [`events/tool-job/${first.id}`])
    expect(records.rows).toHaveLength(1)
    expect(records.rows[0].record_json).toMatchObject({ tool: 'manual_simulation', tool_outcome: 'failure', duration_ms: expect.any(Number) })
    const cancelled = await store.admitJob(input({ owner_key: `profile:${profileId}`, profile_id: profileId, payload_json: payload }))
    await store.requestCancel(cancelled.job.id)
    expect((await query<{ record_json: unknown }>('select record_json from usage_events where key = $1', [`events/tool-job/${cancelled.job.id}`])).rows[0].record_json)
      .toMatchObject({ tool: 'schedule_generate', tool_outcome: 'cancelled' })
  })

  it('persists a manual simulation with provenance without sending a QQ notification', async () => {
    const profileId = await seedProfile()
    await query(
      `insert into qqbot_account_bindings (id, user_id, qq_number, notifications_enabled, created_at)
       select 'manual-binding', user_id, '123459997', true, now() from user_game_accounts where id = $1`,
      [profileId],
    )
    const payload = formalSchedulePayload(profileId)
    const store = createPostgresOptimizeJobStore()
    const admitted = await store.admitJob(input({
      priority: 2_100_000_000,
      owner_key: `profile:${profileId}`, profile_id: profileId, source: 'account_profile',
      payload_json: { ...payload, request: { ...payload.request, manual_schedule: formalScheduleResult('baseline') } },
    }))
    const claimed = await store.claimNextJob('manual-worker', 'manual-lock', new Date(Date.now() + 60_000).toISOString(), 2, 100, 0, true)
    expect(claimed?.id).toBe(admitted.job.id)
    const result = {
      ...formalScheduleResult('manual-result'),
      mood_simulation: { valid: false, daily_loop_stable: false, iterations: 12, degrading_operators: [] },
    }
    await expect(store.completeAttempt(claimed!.id, claimed!.attempt_count, 'manual-worker', 'manual-lock', result)).resolves.toBe(true)
    const metrics = await query<{ record_json: unknown; user_id: string }>('select record_json, user_id from usage_events where key = $1', [`events/tool-job/${admitted.job.id}`])
    expect(metrics.rows[0]).toMatchObject({ user_id: expect.any(String), record_json: { tool: 'manual_simulation', tool_outcome: 'success', duration_ms: expect.any(Number) } })
    await expect(getLatestProfileOptimizationResult(profileId)).resolves.toMatchObject({
      id: admitted.job.id, source: 'manual', name: expect.stringContaining('手动排班'),
      result: { schedule_source: 'manual', mood_simulation: { daily_loop_stable: false } },
    })
    await expect(listProfileOptimizationResults(profileId, 'active')).resolves.toMatchObject({
      items: [{ source: 'manual' }],
    })
    await expect(store.getJob(admitted.job.id)).resolves.toMatchObject({
      result_json: { schedule_source: 'manual' },
    })
    expect((await query('select result_id from qqbot_schedule_notifications where result_id = $1', [admitted.job.id])).rows).toEqual([])
    await query('delete from optimize_jobs where id = $1', [admitted.job.id])
    expect((await getProfileOptimizationResult(profileId, admitted.job.id))?.result).toMatchObject({ schedule_source: 'manual' })
  })

  it('keeps comparison results in the job without modifying history, workspace or completion notifications', async () => {
    const profileId = await seedProfile()
    await saveWorkspace({ ...emptyWorkspace(profileId), operators: formalOperators(), config: formalConfig() })
    await withTransaction(async (client) => {
      for (let index = 0; index < 5; index += 1) {
        await insertProfileOptimizationResultInTransaction(client, profileId, {
          id: `comparison-baseline-${index}`, name: `Baseline ${index}`, created_at: new Date().toISOString(),
          config: formalConfig(), result: formalScheduleResult(`baseline-${index}`), operator_count: 1, source: 'generated',
        }, 5)
      }
    })
    const beforeHistory = await listProfileOptimizationResults(profileId, 'active')
    const beforeWorkspace = await getWorkspace(profileId)
    await query(
      `insert into qqbot_account_bindings (id, user_id, qq_number, notifications_enabled, created_at)
       select 'comparison-binding', user_id, '123459998', true, now() from user_game_accounts where id = $1`,
      [profileId],
    )
    const payload = formalSchedulePayload(profileId)
    const store = createPostgresOptimizeJobStore()
    const admitted = await store.admitJob(input({
      priority: 2_100_000_000, owner_key: `profile:${profileId}`, profile_id: profileId, source: 'account_profile',
      payload_json: { ...payload, request: { ...payload.request, manual_schedule: formalScheduleResult('comparison'), manual_schedule_purpose: 'comparison' } },
    }))
    const claimed = await store.claimNextJob('comparison-worker', 'comparison-lock', new Date(Date.now() + 60_000).toISOString(), 2, 100, 0, true)
    expect(claimed?.id).toBe(admitted.job.id)
    await expect(store.completeAttempt(claimed!.id, claimed!.attempt_count, 'comparison-worker', 'comparison-lock', formalScheduleResult('comparison-result'))).resolves.toBe(true)
    await expect(store.getJob(admitted.job.id)).resolves.toMatchObject({ status: 'succeeded', result_json: { title: 'comparison-result', schedule_source: 'manual' } })
    await expect(listProfileOptimizationResults(profileId, 'active')).resolves.toEqual(beforeHistory)
    await expect(getWorkspace(profileId)).resolves.toEqual(beforeWorkspace)
    expect((await query('select job_id from optimization_job_effects where job_id = $1', [admitted.job.id])).rows).toEqual([])
    expect((await query('select result_id from qqbot_schedule_notifications where result_id = $1', [admitted.job.id])).rows).toEqual([])
    expect((await store.listJobsByProfile(profileId))[0].historyResultId).toBeNull()
    const metrics = await query<{ record_json: unknown }>('select record_json from usage_events where key = $1', [`events/tool-job/${admitted.job.id}`])
    expect(metrics.rows[0].record_json).toMatchObject({ tool: 'schedule_comparison', tool_outcome: 'success' })
  })

  it('persists a successful schedule into rolling workspace history and a durable effect outbox', async () => {
    const profileId = await seedProfile()
    await query(
      `insert into qqbot_account_bindings (id, user_id, qq_number, notifications_enabled, created_at)
       select 'completion-binding', user_id, '123459999', true, now() from user_game_accounts where id = $1`,
      [profileId],
    )
    const existingHistory = Array.from({ length: 6 }, (_, index) => ({
      id: `history-${index}`,
      name: `History ${index}`,
      created_at: new Date(Date.parse('2026-07-01T00:00:00.000Z') - index * 1_000).toISOString(),
      config: formalConfig(),
      result: formalScheduleResult(`old-${index}`),
      operator_count: 1,
      source: 'generated' as const,
    }))
    await saveWorkspace({
      ...emptyWorkspace(profileId),
      operators: formalOperators(),
      config: formalConfig(),
    })
    await withTransaction(async (client) => {
      for (const item of [...existingHistory].reverse()) {
        await insertProfileOptimizationResultInTransaction(client, profileId, item, 6)
      }
    })
    await query(
      `insert into profile_entitlement_balances (profile_id, entitlement_type, units, updated_at)
       values ($1, 'history_slots', 1, now())`,
      [profileId],
    )
    const store = createPostgresOptimizeJobStore()
    const admitted = await store.admitJob(input({
      priority: 2_100_000_000,
      owner_key: `profile:${profileId}`,
      profile_id: profileId,
      source: 'account_profile',
      payload_json: formalSchedulePayload(profileId),
    }))
    const claimed = await store.claimNextJob('schedule-success-worker', 'schedule-success-lock', new Date(Date.now() + 60_000).toISOString(), 2, 100)
    expect(claimed?.id).toBe(admitted.job.id)
    const edited = { ...formalConfig(), desc: 'edited while running' }
    await updateProfileWorkspaceAtomically(profileId, current => ({
      ...current!, config: edited, operators: null,
      saved_configs: [{ id: 'used', name: 'before', config: formalConfig(), created_at: existingHistory[0].created_at,
        updated_at: existingHistory[0].created_at, last_used_at: null }],
    }))
    await expect(store.completeAttempt(claimed!.id, claimed!.attempt_count, 'schedule-success-worker', 'stale', formalScheduleResult('stale'))).resolves.toBe(false)
    await expect(getWorkspace(profileId)).resolves.toMatchObject({ saved_configs: [{ last_used_at: null }] })

    await expect(store.completeAttempt(
      claimed!.id,
      claimed!.attempt_count,
      'schedule-success-worker',
      'schedule-success-lock',
      formalScheduleResult('new-result'),
    )).resolves.toBe(true)

    const history = await listProfileOptimizationResults(profileId, 'active', { limit: 50 })
    expect(history.items).toHaveLength(6)
    expect(history.items.map((item) => item.id)).toEqual([
      admitted.job.id,
      'history-0',
      'history-1',
      'history-2',
      'history-3',
      'history-4',
    ])
    expect(history.items[0]).toMatchObject({
      id: admitted.job.id,
      job_id: admitted.job.id,
    })
    const saved = await getLatestProfileOptimizationResult(profileId)
    expect(saved).toMatchObject({ id: admitted.job.id, operator_digest: expect.stringMatching(/^[a-f0-9]{64}$/), result: { title: 'new-result' } })
    expect(saved?.result).not.toHaveProperty('operator_digest')
    expect(saved?.config).toEqual(formalConfig())
    await expect(getWorkspace(profileId)).resolves.toMatchObject({
      operators: null, config: edited, saved_configs: [{ id: 'used', last_used_at: expect.any(String) }],
    })
    const storage = () => query('select result_in_history, result_json from optimize_jobs where id = $1', [admitted.job.id])
    expect((await storage()).rows[0]).toEqual({ result_in_history: true, result_json: null })
    expect((await store.getJobForPoll!(admitted.job.id))?.result_json).toEqual(saved?.result)
    expect((await store.getJob(admitted.job.id))?.result_json).toEqual(saved?.result)
    await withTransaction(async client => {
      await client.query('savepoint eviction')
      await client.query('delete from optimization_result_history where profile_id = $1 and id = $2', [profileId, admitted.job.id])
      const restored = await client.query('select result_in_history, result_json from optimize_jobs where id = $1', [admitted.job.id])
      expect(restored.rows[0]).toEqual({ result_in_history: false, result_json: saved?.result })
      await client.query('rollback to eviction')
    })
    await query("update optimization_result_history set result_json = result_json - 'operator_digest' where id = $1", [admitted.job.id])
    const legacy = await getProfileOptimizationResult(profileId, admitted.job.id)
    expect(legacy?.operator_digest).toBe(saved?.operator_digest)
    const matching = (permission: string, includeSuggestions: boolean) => getProfileOptimizationResult(
      profileId, admitted.job.id, { permission, includeSuggestions },
    )
    expect((await matching('growth', false))?.operator_digest).toBe(saved?.operator_digest)
    expect((await matching('advanced', false))?.operator_digest).toBeUndefined()
    expect((await matching('growth', true))?.operator_digest).toBeUndefined()
    expect(legacy).not.toHaveProperty('original_operators')
    expect((await query<{ effect_type: string; status: string | null }>(
      `select effect_type, metadata_json->>'status' as status
       from optimization_job_effects where job_id = $1 order by effect_type`,
      [admitted.job.id],
    )).rows).toEqual([
      { effect_type: 'schedule_completion', status: 'pending' },
      { effect_type: 'workspace_schedule_result', status: 'applied' },
    ])
    await expect(store.completeAttempt(
      claimed!.id,
      claimed!.attempt_count,
      'schedule-success-worker',
      'schedule-success-lock',
      formalScheduleResult('duplicate'),
    )).resolves.toBe(false)
    expect((await listProfileOptimizationResults(profileId, 'active', { limit: 50 })).items).toHaveLength(6)
    expect((await query<{ count: string }>(
      'select count(*)::text as count from qqbot_schedule_notifications where result_id = $1 and binding_id = $2',
      [admitted.job.id, 'completion-binding'],
    )).rows[0].count).toBe('1')
    expect((await store.listJobsByProfile(profileId))[0].historyResultId).toBe(admitted.job.id)
    await query('update optimization_result_history set archived_at = now() where profile_id = $1 and id = $2', [profileId, admitted.job.id])
    expect((await store.listJobsByProfile(profileId))[0].historyResultId).toBe(admitted.job.id)
    const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60_000).toISOString()
    await query("update optimize_jobs set finished_at = now() - interval '8 days' where id = $1", [admitted.job.id])
    await query("update optimization_idempotency set updated_at = now() - interval '8 days' where job_id = $1", [admitted.job.id])
    await store.cleanupOldJobs(cutoff)
    expect(await store.getJob(admitted.job.id)).not.toBeNull()
    vi.stubEnv('BEHAVIOR_RISK_HMAC_SECRET', 'a'.repeat(64))
    onTestFinished(() => vi.unstubAllEnvs())
    expect(await processPendingOptimizationJobEffects(admitted.job.id)).toBe(1)
    await store.cleanupOldJobs(cutoff)
    expect(await store.getJob(admitted.job.id)).toBeNull()
    expect((await query('select 1 from optimization_idempotency where job_id = $1', [admitted.job.id])).rowCount).toBe(0)
    expect((await getProfileOptimizationResult(profileId, admitted.job.id))?.result).toEqual(saved?.result)
  })

  it.each([
    { ok: true },
    { ...formalScheduleResult('unstable'), mood_simulation: { valid: true, daily_loop_stable: false, iterations: 12, degrading_operators: [] } },
    { ...formalScheduleResult('counts'), upgrade_suggestions_evaluated_count: 8, upgrade_suggestions_candidate_count: 7 },
    { ...formalScheduleResult('mislabelled'), schedule_source: 'manual' },
    { ...formalScheduleResult('incomplete'), upgrade_suggestions_status: 'completed', upgrade_suggestions_evaluated_count: 6, upgrade_suggestions_candidate_count: 7 },
  ])('rejects an invalid formal optimizer result without charging or persisting success effects: %j', async (result) => {
    const { userId, profileId } = await seedMeteredProfile()
    await adjustBalance({
      userId,
      kind: 'admin_credit',
      amount: '1200.00',
      referenceType: 'admin_adjustment',
      referenceId: randomUUID(),
      idempotencyKey: `invalid-result-fund:${userId}`,
      adminUsername: 'root',
      reason: 'invalid result test',
    })
    await grantItem({ userId, itemCode: 'priority_compute_coupon', quantity: 1, expiry: { mode: 'never' },
      sourceType: 'regression', sourceId: randomUUID(), recipientRole: 'user' })
    const store = createPostgresOptimizeJobStore()
    const admitted = await store.admitJob(input({
      priority: 2_120_000_000,
      reward_user_id: userId, use_priority_coupon: true,
      owner_key: `profile:${profileId}`,
      profile_id: profileId,
      permission: 'metered_advanced',
      source: 'account_profile',
      payload_json: formalSchedulePayload(profileId),
      billing: await meteredBillingConfirmation(userId, profileId),
    }))
    const lock = randomUUID()
    const claimed = await store.claimNextJob('invalid-result-worker', lock, new Date(Date.now() + 60_000).toISOString(), 2, 100)
    expect(claimed?.id).toBe(admitted.job.id)

    const attempt = [claimed!.id, claimed!.attempt_count, 'invalid-result-worker', lock] as const
    await expect(store.completeAttempt(...attempt, result)).resolves.toBe(false)
    await expect(store.completeAttempt(...attempt, formalScheduleResult('late success'))).resolves.toBe(false)
    expect((await query('select status from reward_consumptions where optimization_job_id = $1', [claimed!.id])).rows)
      .toEqual([{ status: 'refunded' }])

    await expect(store.getJob(admitted.job.id)).resolves.toMatchObject({
      status: 'failed',
      failure_kind: 'validation_error',
      public_error_code: 'invalid_optimizer_result',
      billing_json: { status: 'released' },
    })
    expect(await getOptimizationFailureFeedback(userId, admitted.job.id)).toEqual({ id: null, can_submit: true })
    await createOptimizationFailureFeedback(userId, admitted.job.id)
    expect((await getFeedbackDetail(admitted.job.id, userId)).feedback).toMatchObject({ category: 'schedule', context: { profile_id: profileId, job_id: admitted.job.id } })
    expect(await getBalanceSummary(userId)).toMatchObject({ available: '1200.00', reserved: '0.00' })
    expect((await query<{ count: string }>(
      "select count(*)::text as count from user_balance_transactions where user_id = $1 and kind = 'schedule_debit'",
      [userId],
    )).rows[0]?.count).toBe('0')
    expect((await query<{ count: string }>(
      'select count(*)::text as count from optimization_job_effects where job_id = $1',
      [admitted.job.id],
    )).rows[0]?.count).toBe('0')
    expect((await listProfileOptimizationResults(profileId, 'active')).items).toHaveLength(0)
  })

  it.each(['standard', 'quick'].flatMap(calculation_mode => [
    { calculation_mode, expected: 'committed', review: { upgrade_suggestions_status: 'failed' } },
    { calculation_mode, expected: 'committed', review: { upgrade_suggestions_status: 'partial', upgrade_suggestions_evaluated_count: 0, upgrade_suggestions_candidate_count: 17 } },
    { calculation_mode, expected: 'committed', review: { upgrade_suggestions_status: 'completed', upgrade_suggestions_evaluated_count: 0, upgrade_suggestions_candidate_count: 0 } },
    { calculation_mode, expected: 'refunded', review: { upgrade_suggestions_evaluated_count: 0, upgrade_suggestions: [{ type: 'single', name: 'Operator', current: 1, target: 2, gain: 1 }] } },
  ]))('settles one diagnosis coupon after retry: $calculation_mode $expected $review', async ({ calculation_mode, expected, review }) => {
    const store = createPostgresOptimizeJobStore()
    const profileId = await seedProfile()
    const userId = (await query('select user_id from user_game_accounts where id = $1', [profileId])).rows[0].user_id
    await grantItem({ userId, itemCode: 'training_diagnosis_coupon', quantity: 1, expiry: { mode: 'never' },
      sourceType: 'regression', sourceId: randomUUID(), recipientRole: 'user' })
    const payload = { ...formalSchedulePayload(profileId), effectiveConfig: { ...formalConfig(), calculation_mode },
      request: { include_upgrade_suggestions: true, upgrade_suggestions_allowed: true } }
    const { job } = await store.admitJob(input({ profile_id: profileId, owner_key: `profile:${profileId}`,
      permission: 'recommended', priority: 2_000_000_000, source: 'account_profile',
      payload_json: payload, reward_user_id: userId, reward_item_codes: ['training_diagnosis_coupon'] }))
    const claim = async () => {
      const attempt = await store.claimNextJob('diagnosis-retry', randomUUID(), new Date(Date.now() + 60_000).toISOString(), 100, 100)
      expect(attempt?.id).toBe(job.id)
      return [job.id, attempt!.attempt_count, attempt!.worker_id!, attempt!.lock_token!] as const
    }
    const consumption = async () => (await query('select status from reward_consumptions where optimization_job_id = $1', [job.id])).rows
    const first = await claim()
    expect(await store.retryFailedAttempt(...first, 'worker_crash', 'retry', 2)).toBe('queued')
    expect(await consumption()).toEqual([{ status: 'reserved' }])
    await query("update optimize_jobs set next_attempt_at = now() - interval '1 second' where id = $1", [job.id])
    const second = await claim()
    const result = { ...formalScheduleResult('diagnosis'), calculation_mode, upgrade_suggestions: [], ...review,
      plans: [{ name: 'Shift', rooms: { trading: [{ operators: ['Operator'] }] } }] }
    const success = expected === 'committed'
    const lateResult = { ...formalScheduleResult('late success'), calculation_mode }
    expect(await store.completeAttempt(...first, lateResult)).toBe(false)
    expect(await store.completeAttempt(...second, result)).toBe(success)
    expect(await store.completeAttempt(...second, lateResult)).toBe(false)
    expect(await consumption()).toEqual([{ status: expected }])
    expect((await query(`select event_type from inventory_ledger where reference_type = 'optimization_job'
      and reference_id = $1 and item_code = 'training_diagnosis_coupon' order by event_type`, [job.id])).rows)
      .toEqual([{ event_type: success ? 'consume' : 'refund' }, { event_type: 'reserve' }])
    expect(await getItemBalance(userId, 'training_diagnosis_coupon')).toBe(success ? 0 : 1)
    expect((await listProfileOptimizationResults(profileId, 'active')).items).toHaveLength(success ? 1 : 0)
    expect(await store.getJob(job.id)).toMatchObject(success
      ? { status: 'succeeded', result_json: { calculation_mode, ...review } }
      : { status: 'failed', public_error_code: 'invalid_optimizer_result', result_json: null })
  })

  it.each(['cdk', 'free_preview'] as const)('retains purchased diagnosis through %s completion, GET, replay and history', async (kind) => {
    const store = createPostgresOptimizeJobStore()
    const profileId = await seedProfile()
    const userId = (await query('select user_id from user_game_accounts where id = $1', [profileId])).rows[0].user_id
    const now = new Date().toISOString()
    await query(`update user_accounts set record_json = record_json || $2::jsonb where id = $1`,
      [userId, JSON.stringify({ status: 'active', permission: 'recommended', email: `${userId}@example.test`,
        created_at: now, updated_at: now, email_verified_at: now })])
    const profile = { version: 1, id: profileId, user_id: userId, kind, permission: 'recommended', status: 'active',
      authorization_source: 'admin_grant', cdk_key: null, cdk_code_hash: null, cdk_order_hash: null,
      display_name: 'diagnosis', note: '', created_at: now, updated_at: now }
    await query(`update user_game_accounts set kind = $2, permission = 'recommended', record_json = $3::jsonb where id = $1`,
      [profileId, kind, JSON.stringify(profile)])
    await grantItem({ userId, itemCode: 'training_diagnosis_coupon', quantity: 1, expiry: { mode: 'never' },
      sourceType: 'regression', sourceId: randomUUID(), recipientRole: 'user' })
    const payload = { ...formalSchedulePayload(profileId), isPreviewProfile: kind === 'free_preview',
      request: { include_upgrade_suggestions: true, upgrade_suggestions_allowed: true } }
    const replayBody = JSON.stringify({ identity: { type: 'profile', profileId } })
    const replayKey = randomUUID()
    const admitted = await store.admitJob(input({ profile_id: profileId, owner_key: `profile:${profileId}`,
      permission: 'recommended', priority: 2_000_000_000, source: kind === 'free_preview' ? 'free_preview' : 'account_profile',
      payload_json: payload, reward_user_id: userId, reward_item_codes: ['training_diagnosis_coupon'],
      idempotency_key: replayKey, request_hash: createHash('sha256').update(replayBody).digest('hex') }))
    const claimed = await store.claimNextJob(`diagnosis-${randomUUID()}`, randomUUID(), new Date(Date.now() + 60_000).toISOString(), 100, 100)
    expect(claimed?.id).toBe(admitted.job.id)
    const result = { ...formalScheduleResult('diagnosis'), total_efficiency: 100,
      raw_results: [{ total_efficiency: 100, assignment_detail: [] }],
      upgrade_suggestions: [{ type: 'single' as const, name: 'Operator', current: 1, target: 2, gain: 1 }] }
    expect(await store.completeAttempt(claimed!.id, claimed!.attempt_count, claimed!.worker_id!, claimed!.lock_token!, result)).toBe(true)
    expect((await query('select status from reward_consumptions where optimization_job_id = $1', [claimed!.id])).rows[0].status).toBe('committed')
    expect((await store.getJob(claimed!.id))?.result_json).toMatchObject({ upgrade_suggestions: result.upgrade_suggestions })
    const token = randomUUID().replaceAll('-', '') + 'a'.repeat(11)
    await saveUserSession({ version: 1, id: randomUUID(), user_id: userId,
      token_hash: createHash('sha256').update(token).digest('hex'), created_at: now, last_seen_at: now,
      expires_at: new Date(Date.now() + 60_000).toISOString() })
    const headers = { Cookie: `maa_session=${token}` }
    const read = await getOptimizationJob(new Request('http://localhost/api/optimization/jobs/' + claimed!.id, { headers }), claimed!.id)
    const replay = await submitOptimizationJob(new Request('http://localhost/api/optimization/jobs', {
      method: 'POST', headers: { ...headers, 'Idempotency-Key': replayKey }, body: replayBody }))
    const history = await userResultsHandler(new Request(`http://localhost/api/user/results/${claimed!.id}?profile_id=${profileId}`, { headers }))
    expect([read.status, replay.status, history.status]).toEqual([200, 202, 200])
    for (const response of [read, replay, history]) {
      const body = await response.json()
      const projected = body.item?.result ?? body.job?.result ?? body.result
      expect(projected.upgrade_suggestions).toHaveLength(1)
      expect(projected.raw_results).toEqual([])
      if (kind === 'cdk') expect(projected).not.toHaveProperty('total_efficiency')
    }
  })

  it.each(['backoff', 'owner_busy'])('claims ready paid work when fairness candidates are ineligible (%s)', async (mode) => {
    const store = createPostgresOptimizeJobStore()
    const owner = `fairness-${randomUUID()}`
    let busy: Awaited<ReturnType<typeof store.getJob>> = null
    if (mode === 'owner_busy') {
      const existing = await store.createJob(input({ owner_key: owner, priority: 2_000_000_000 }))
      busy = await store.claimNextJob('fairness', randomUUID(), new Date(Date.now() + 60_000).toISOString(), 100, 100)
      expect(busy?.id).toBe(existing.id)
    }
    const analysis = await store.createJob(input({ owner_key: owner, priority: 5, source: 'scenario_comparison' }))
    if (mode === 'backoff') await query('update optimize_jobs set next_attempt_at = now() + interval \'1 minute\' where id = $1', [analysis.id])
    const paid = await store.createJob(input({ priority: 2_000_000_000 }))
    await query('update optimize_dispatch_state set prioritized_streak = 3 where id = true')
    const next = await store.claimNextJob('fairness', randomUUID(), new Date(Date.now() + 60_000).toISOString(), 100, 100)
    expect(next?.id).toBe(paid.id)
    await store.requestCancel(analysis.id)
    if (busy) {
      await store.releaseInterruptedAttempt(busy.id, busy.attempt_count, busy.worker_id!, busy.lock_token!)
      await store.requestCancel(busy.id)
    }
    await store.failAttempt(next!.id, next!.attempt_count, next!.worker_id!, next!.lock_token!, 'fixture complete')
  })

  it.each(['expired', 'interrupted', 'legacy_queued', 'complete', 'fail', 'retry'])('settles cancellation and refunds reserved items during %s recovery', async (mode) => {
    const store = createPostgresOptimizeJobStore()
    const profileId = await seedProfile()
    const userId = (await query('select user_id from user_game_accounts where id = $1', [profileId])).rows[0].user_id
    await grantItem({ userId, itemCode: 'priority_compute_coupon', quantity: 1, expiry: { mode: 'never' },
      sourceType: 'cancel-regression', sourceId: randomUUID(), recipientRole: 'user' })
    const admitted = await store.admitJob(input({ profile_id: profileId, priority: 2_000_000_000,
      reward_user_id: userId, use_priority_coupon: true }))
    const claimed = await store.claimNextJob('cancel-recovery', randomUUID(), new Date(Date.now() + 60_000).toISOString(), 100, 100)
    expect(claimed?.id).toBe(admitted.job.id)
    const attempt = [claimed!.id, claimed!.attempt_count, claimed!.worker_id!, claimed!.lock_token!] as const
    await withTransaction(async reader => {
      expect((await reader.query('select cancel_requested_at from optimize_jobs where id=$1', [claimed!.id])).rows[0].cancel_requested_at).toBeNull()
      await store.requestCancel(claimed!.id)
    })
    expect(await store.failAttempt(claimed!.id, claimed!.attempt_count, claimed!.worker_id!, 'old-token', 'stale')).toBe(false)
    expect((await store.getJob(claimed!.id))?.status).toBe('running')
    if (mode === 'complete') expect(await store.completeAttempt(...attempt, formalScheduleResult('cancelled'))).toBe(false)
    else if (mode === 'fail') expect(await store.failAttempt(...attempt, 'cancelled')).toBe(false)
    else if (mode === 'retry') expect(await store.retryFailedAttempt(...attempt, 'transient_error', 'cancelled', 2)).toBeNull()
    else if (mode === 'interrupted') await store.releaseInterruptedAttempt(...attempt)
    else {
      if (mode === 'legacy_queued') await query("update optimize_jobs set status = 'queued' where id = $1", [claimed!.id])
      if (mode === 'expired') await query('update optimize_jobs set lock_expires_at=clock_timestamp() where id=$1', [claimed!.id])
      await store.recoverExpiredAttempts(new Date().toISOString(), 100)
    }
    await expect(store.getJob(claimed!.id)).resolves.toMatchObject({ status: 'cancelled', worker_id: null })
    expect(await store.cancelAttempt(...attempt)).toBe(false)
    expect((await query("select id from inventory_ledger where reference_id=$1 and event_type='refund'", [claimed!.id])).rows).toHaveLength(1)
    expect((await query('select status from reward_consumptions where optimization_job_id = $1', [claimed!.id])).rows[0].status).toBe('refunded')
  })

  it('pages tied dead letters past a resolved anchor while new failures arrive', async () => {
    const prefix = randomUUID()
    await query(`insert into optimize_jobs(id,status,priority,owner_key,source,payload_json,created_at,updated_at)
      select $1||i,'dead_lettered',0,$1||i,'free_preview','{}',now(),now() from generate_series(1,120) i`, [prefix])
    await query(`insert into optimization_dead_letters(id,job_id,owner_key,source,failure_kind,public_error_code,internal_error_message,diagnostic_json,attempt_count,status,created_at,updated_at)
      select 'l'||id,id,owner_key,source,'worker_crash','test','test','{}',2,'pending_review','2000-01-01',now() from optimize_jobs where id like $1`, [prefix + '%'])
    const list = (after = '', id = '') => listOptimizationDeadLetters(50, 'pending_review', { oldest: true, after, id })
    const first = await list()
    expect(first.dead_letters).toHaveLength(50)
    await discardOptimizationDeadLetter(first.next_cursor!, { actorUsername: 'ops', reason: 'test', requestId: randomUUID() })
    const incoming = await createPostgresOptimizeJobStore().createJob(input())
    await query(`insert into optimization_dead_letters(id,job_id,owner_key,source,failure_kind,public_error_code,internal_error_message,diagnostic_json,attempt_count,status,created_at,updated_at)
      values ($1,$2,$3,'account_profile','worker_crash','test','test','{}',2,'pending_review',now(),now())`, [randomUUID(), incoming.id, incoming.owner_key])
    await createPostgresOptimizeJobStore().requestCancel(incoming.id)
    const second = await list(first.next_cursor)
    const third = await list(second.next_cursor)
    const ids = [...first.dead_letters, ...second.dead_letters, ...third.dead_letters].map(row => row.id)
    expect(new Set(ids.filter(id => id.startsWith('l' + prefix))).size).toBe(120)
    expect((await list('', prefix + '80')).dead_letters.map(row => row.id)).toEqual(['l' + prefix + '80'])
  })

  it.each(['coupon', 'expired', 'version', 'billing', 'active', 'ready'])('checks complimentary replay before enqueueing: %s', async mode => {
    const profileId = await seedSklandBoundProfile()
    const userId = (await query('select user_id from user_game_accounts where id=$1', [profileId])).rows[0].user_id
    const store = createPostgresOptimizeJobStore()
    await query(`update user_game_accounts set record_json=record_json||jsonb_build_object('kind',kind,'permission',permission,'status',status) where id=$1`, [profileId])
    const payload = { ...formalSchedulePayload(profileId), isPreviewProfile: true, configPermission: 'free_preview' }
    const params = input({ owner_key: `profile:${profileId}`, profile_id: profileId, source: 'free_preview', permission: 'free_preview', priority: 0, payload_json: payload })
    const job = await store.createJob(params)
    if (mode === 'coupon') {
      await grantItem({ userId, itemCode: 'training_diagnosis_coupon', quantity: 1, expiry: { mode: 'never' }, sourceType: 'test', sourceId: job.id, recipientRole: 'user' })
      await withTransaction(async client => {
        await reserveItemsInTransaction(client, userId, ['training_diagnosis_coupon'], 'optimization_job', job.id, profileId)
        await refundReservedItemsInTransaction(client, 'optimization_job', job.id)
      })
    }
    await query(`update optimize_jobs set status='dead_lettered',finished_at=now() where id=$1`, [job.id])
    const letter = randomUUID()
    await query(`insert into optimization_dead_letters(id,job_id,owner_key,profile_id,source,failure_kind,public_error_code,internal_error_message,diagnostic_json,attempt_count,status,created_at,updated_at)
      values($1,$2,$3,$4,'free_preview','worker_crash','execution_retries_exhausted','test','{}',2,'pending_review',now(),now())`, [letter, job.id, job.owner_key, profileId])
    if (mode === 'expired') await query(`update user_game_accounts set record_json=record_json||'{"expires_at":"2000-01-01T00:00:00Z"}' where id=$1`, [profileId])
    if (mode === 'version') await query(`update optimize_jobs set payload_json='{"version":999}' where id=$1`, [job.id])
    if (mode === 'billing') await query(`update optimize_jobs set billing_json='{"status":"released"}' where id=$1`, [job.id])
    const other = mode === 'active' ? await store.createJob({ ...params, id: randomUUID() }) : null
    const replay = () => replayOptimizationDeadLetter(letter, { actorUsername: 'root', reason: 'test', requestId: randomUUID() })
    if (mode === 'ready') {
      const [results] = await Promise.all([Promise.all([replay(), replay()]), cleanupRetainedDetails()])
      expect(results.filter(Boolean)).toHaveLength(1)
      const created = results.find(Boolean)!
      expect(created).toMatchObject({ status: 'queued', priority: 0, payload_json: { cdkUsageRef: null } })
      await query(`update optimize_jobs set finished_at=now()-interval '40 days' where id=$1`, [job.id])
      await query(`update optimization_dead_letters set resolved_at=now()-interval '31 days' where id=$1`, [letter])
      await cleanupRetainedDetails()
      expect((await store.getJob(job.id))?.payload_json).toMatchObject(payload)
      await store.requestCancel(created.id)
      await cleanupRetainedDetails()
      expect((await store.getJob(job.id))?.payload_json).toEqual({})
      expect((await query('select replayed_job_id,resolution_reason from optimization_dead_letters where id=$1', [letter])).rows[0]).toEqual({ replayed_job_id: created.id, resolution_reason: 'test' })
    } else {
      await expect(replay()).rejects.toMatchObject({ code: mode === 'active' ? 'active_job_exists' : 'replay_unavailable', status: 409 })
      expect((await query('select status from optimization_dead_letters where id=$1', [letter])).rows[0].status).toBe('pending_review')
      if (other) await store.requestCancel(other.id)
    }
    expect((await query(`select event_type from inventory_ledger where user_id=$1 and event_type in ('reserve','consume','refund') order by event_type`, [userId])).rows)
      .toEqual(mode === 'coupon' ? [{ event_type: 'refund' }, { event_type: 'reserve' }] : [])
  })

  it('commits and rolls back workspace and operator fingerprint updates together', async () => {
    const profileId = await seedProfile()
    const codeHash = randomUUID().replaceAll('-', '')
    const key = `cdk/${codeHash}.json`
    const now = new Date().toISOString()
    const record = {
      version: 1 as const,
      code_hash: codeHash,
      permission: 'advanced' as const,
      status: 'used' as const,
      created_at: now,
      used_at: now,
      order_note: null,
      license_order_hash: randomUUID(),
      operator_count: null,
      config_desc: null,
    }
    const fingerprint = {
      hash: 'f'.repeat(64),
      owned_count: 1,
      operators: { alpha: { name: '测试干员', own: true, elite: 1, rarity: 5 } },
    }
    await saveWorkspace(emptyWorkspace(profileId))
    await query(
      `insert into cdk_records
        (key, code_hash, status, permission, license_order_hash, record_json, created_at, updated_at)
       values ($1, $2, 'used', 'advanced', $3, $4::jsonb, $5, $5)`,
      [key, codeHash, record.license_order_hash, JSON.stringify(record), now],
    )

    await expect(withTransaction(async (client) => {
      await updateProfileWorkspaceInTransaction(client, profileId, (workspace) => ({
        ...(workspace ?? emptyWorkspace(profileId)),
        elite_overrides: { alpha: 1 },
        updated_at: now,
      }))
      await recordOperatorFingerprintInTransaction(client, record, fingerprint)
      throw new Error('injected transaction failure')
    })).rejects.toThrow('injected transaction failure')

    await expect(getWorkspace(profileId)).resolves.toMatchObject({ elite_overrides: {} })
    expect((await query<{ record_json: typeof record & { latest_operator_fingerprint?: unknown } }>(
      'select record_json from cdk_records where key = $1',
      [key],
    )).rows[0]?.record_json.latest_operator_fingerprint).toBeUndefined()

    await withTransaction(async (client) => {
      await updateProfileWorkspaceInTransaction(client, profileId, (workspace) => ({
        ...(workspace ?? emptyWorkspace(profileId)),
        elite_overrides: { alpha: 1 },
        updated_at: now,
      }))
      await recordOperatorFingerprintInTransaction(client, record, fingerprint)
    })

    await expect(getWorkspace(profileId)).resolves.toMatchObject({ elite_overrides: { alpha: 1 } })
    expect((await query<{ record_json: { latest_operator_fingerprint?: { hash: string } } }>(
      'select record_json from cdk_records where key = $1',
      [key],
    )).rows[0]?.record_json.latest_operator_fingerprint?.hash).toBe(fingerprint.hash)
  })
})

describe('PostgreSQL attempt heartbeat atomicity', () => {
  async function runningJob() {
    const store = createPostgresOptimizeJobStore()
    const job = await store.createJob(input())
    const workerId = `heartbeat-${randomUUID()}`
    const lockToken = randomUUID()
    await query(
      `update optimize_jobs set status = 'running', attempt_count = 1, worker_id = $2, lock_token = $3,
         heartbeat_at = now(), lock_expires_at = now()+interval '1 minute', started_at = now()
       where id = $1`,
      [job.id, workerId, lockToken],
    )
    await query(
      `insert into optimize_job_attempts (job_id, attempt_no, worker_id, lock_token, status, started_at, heartbeat_at)
       values ($1, 1, $2, $3, 'running', '2026-01-01', '2026-01-01')`,
      [job.id, workerId, lockToken],
    )
    return { store, id: job.id, workerId, lockToken }
  }

  async function records(id: string) {
    return (await query(
      `select to_jsonb(job) as job, to_jsonb(attempt) as attempt
       from optimize_jobs job join optimize_job_attempts attempt on attempt.job_id = job.id
       where job.id = $1`,
      [id],
    )).rows
  }

  it.each(['attempt', 'worker', 'token', 'cancelled', 'finished'] as const)(
    'leaves both records unchanged for a %s heartbeat', async (condition) => {
      const { store, id, workerId, lockToken } = await runningJob()
      try {
        if (condition === 'cancelled') await query('update optimize_jobs set cancel_requested_at = now() where id = $1', [id])
        if (condition === 'finished') await query("update optimize_jobs set status = 'succeeded' where id = $1", [id])
        const before = await records(id)
        await expect(store.heartbeatAttempt(
          id, condition === 'attempt' ? 2 : 1,
          condition === 'worker' ? 'stale-worker' : workerId,
          condition === 'token' ? 'stale-token' : lockToken,
          new Date(Date.now() + 60_000).toISOString(),
        )).resolves.toBe(false)
        expect(await records(id)).toEqual(before)
      } finally {
        await query('delete from optimize_jobs where id = $1', [id])
      }
    },
  )

  it('fences expired results and renewals before recovery and preserves the new attempt', async () => {
    const { store, id, workerId, lockToken } = await runningJob()
    const attempt = [id, 1, workerId, lockToken] as const
    const lease = new Date(Date.now() + 60_000).toISOString()
    await store.recoverExpiredAttempts('2100-01-01T00:00:00Z', 3)
    expect(await store.ownsAttempt(...attempt)).toBe(true)
    await query('update optimize_jobs set lock_expires_at=clock_timestamp(), priority=2100000000 where id=$1', [id])
    expect(await store.ownsAttempt(...attempt)).toBe(false)
    expect(await store.completeAttempt(...attempt, formalScheduleResult('late'))).toBe(false)
    expect(await store.failAttempt(...attempt, 'late')).toBe(false)
    expect(await store.retryFailedAttempt(...attempt, 'worker_crash', 'late', 3)).toBeNull()
    const [renewed] = await Promise.all([store.heartbeatAttempt(...attempt, lease), store.recoverExpiredAttempts('2000-01-01T00:00:00Z', 3)])
    expect(renewed).toBe(false)
    await query(`update optimize_jobs set next_attempt_at=null where id=$1`, [id])
    expect(await store.claimNextJob('new-owner', 'new-lock', lease, 3, 100)).toMatchObject({ id, attempt_count: 2 })
    expect(await store.completeAttempt(...attempt, formalScheduleResult('stale'))).toBe(false)
    expect(await store.releaseInterruptedAttempt(id, 2, 'new-owner', 'new-lock')).toBe(true)
    await query(`update optimize_jobs set started_at=now()-interval '1 day' where id=$1`, [id])
    expect((await store.claimNextJob('new-owner', 'third-lock', lease, 3, 100))?.id).not.toBe(id)
    await store.recoverExpiredAttempts(new Date().toISOString(), 3)
    expect(await store.getJob(id)).toMatchObject({ status: 'dead_lettered', failure_kind: 'timed_out', attempt_count: 2 })
  })

  it('rolls back the job renewal when the attempt heartbeat cannot be written', async () => {
    const { store, id, workerId, lockToken } = await runningJob()
    const before = await records(id)
    await query(`alter table optimize_job_attempts add constraint test_heartbeat_rollback check (job_id <> '${id}') not valid`)
    try {
      await expect(store.heartbeatAttempt(
        id, 1, workerId, lockToken, new Date(Date.now() + 60_000).toISOString(),
      )).rejects.toMatchObject({ code: '23514', constraint: 'test_heartbeat_rollback' })
      expect(await records(id)).toEqual(before)
    } finally {
      await query('alter table optimize_job_attempts drop constraint test_heartbeat_rollback')
      await query('delete from optimize_jobs where id = $1', [id])
    }
  })
})

function input(overrides: Partial<Parameters<ReturnType<typeof createPostgresOptimizeJobStore>['admitJob']>[0]> = {}) {
  return {
    id: randomUUID(),
    priority: 10,
    owner_key: `license:${randomUUID()}`,
    permission: 'growth',
    source: 'account_profile',
    payload_json: { test: true },
    idempotency_key: randomUUID(),
    request_hash: randomUUID(),
    ...overrides,
  }
}

async function seedProfile(): Promise<string> {
  const userId = randomUUID()
  const profileId = randomUUID()
  await query(
    `insert into user_accounts (id, email, password_hash, salt, iterations, permission, status, record_json, created_at, updated_at)
     values ($1, $2, 'hash', 'salt', 1, 'free_preview', 'active', $3::jsonb, now(), now())`,
    [userId, `${userId}@example.test`, JSON.stringify({ id: userId })],
  )
  await query(
    `insert into user_game_accounts (id, user_id, permission, status, display_name, note, kind, record_json, created_at, updated_at)
     values ($1, $2, 'growth', 'active', 'Free', '', 'free_preview', $3::jsonb, now(), now())`,
    [profileId, userId, JSON.stringify({ id: profileId, user_id: userId })],
  )
  return profileId
}

async function seedSklandBoundProfile(): Promise<string> {
  const profileId = await seedProfile()
  await bindProfileToSkland(profileId)
  return profileId
}

async function bindProfileToSkland(profileId: string): Promise<void> {
  const now = new Date().toISOString()
  await query(
    `update user_game_accounts
        set record_json = jsonb_set(record_json, '{skland_binding}', $2::jsonb, true), updated_at = $3
      where id = $1`,
    [profileId, JSON.stringify({
      uid: profileId,
      nickname: 'Invitee',
      channel_name: 'official',
      bound_at: now,
      last_imported_at: now,
      encrypted_cred: 'test-credential',
      credential_status: 'available',
      credential_invalid_at: null,
      credential_invalid_reason: null,
    }), now],
  )
}

function formalOperators() {
  return [{ id: 'op-1', name: 'Operator', own: true, elite: 2, rarity: 6 }]
}

function formalConfig() {
  return {
    layout: '243', desc: 'test', schedule_mode: 'maa', trading_stations_count: 2,
    manufacturing_stations_count: 4,
    product_requirements: { trading_stations: { lmd: 2 }, manufacturing_stations: { pure_gold: 4 } },
  }
}

function formalSchedulePayload(profileId: string) {
  return {
    version: 3,
    submittedAt: Date.now(),
    operators: formalOperators(),
    effectiveConfig: formalConfig(),
    scheduleUsageBase: { profile_id: profileId, permission: 'growth', source: 'optimize' },
    activeProfileId: profileId,
    isPreviewProfile: false,
    isPreviewTrial: false,
    freeScheduleDecision: null,
    estimate: { estimated_duration_ms: 2_000, estimate_bucket: 'maa_plain', estimate_source: 'fallback_p95', estimate_sample_count: 0 },
    request: { include_upgrade_suggestions: false, upgrade_suggestions_allowed: false, history_source: 'generated' },
    configPermission: 'growth',
    cdkUsageRef: null,
  }
}

function formalScheduleResult(title: string) {
  return { author: 'test', title, description: title, buildingType: 2, planTimes: '8h', plans: [], raw_results: [] }
}

async function seedMeteredProfile(): Promise<{ userId: string; profileId: string }> {
  const userId = randomUUID()
  const profileId = randomUUID()
  await query(
    `insert into user_accounts (id, email, password_hash, salt, iterations, permission, status, record_json, created_at, updated_at)
     values ($1, $2, 'hash', 'salt', 1, 'growth', 'active', $3::jsonb, now(), now())`,
    [userId, `${userId}@example.test`, JSON.stringify({ id: userId })],
  )
  const profile = {
    version: 1, id: profileId, user_id: userId, kind: 'metered_personal', permission: 'metered_advanced',
    status: 'active', display_name: 'Metered', note: '', cdk_key: null, cdk_code_hash: null,
    cdk_order_hash: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  }
  await query(
    `insert into user_game_accounts
      (id, user_id, permission, status, display_name, note, kind, record_json, created_at, updated_at)
     values ($1, $2, 'metered_advanced', 'active', 'Metered', '', 'metered_personal', $3::jsonb, now(), now())`,
    [profileId, userId, JSON.stringify(profile)],
  )
  return { userId, profileId }
}

async function meteredBillingConfirmation(userId: string, profileId: string) {
  const quote = await issueMeteredScheduleQuote(userId, profileId)
  return {
    userId,
    operation: 'main_schedule' as const,
    billingKind: quote.billing_kind,
    confirmation: {
      quoteId: quote.quote_id,
      pricingVersion: quote.pricing_version,
      acceptedMaxPoints: quote.charge,
    },
  }
}

describe('worker claim priority (postgres)', () => {
  async function resetPriorityWorkers(): Promise<void> {
    await query(`delete from optimize_worker_registry where worker_id like 'hz-%' or worker_id like 'resident-%'`)
  }

  it('excludes a standby from wait estimates and replaces free work on the saturated primary', async () => {
    await resetPriorityWorkers()
    // Other suites in this database leave live jobs with higher dispatch priority.
    await query("delete from optimize_jobs where status in ('queued','running')")
    const store = createPostgresOptimizeJobStore()
    const workerId = `hz-${randomUUID()}`
    const fallback = `resident-${randomUUID()}`
    const lockExpiresAt = new Date(Date.now() + 60_000).toISOString()
    await query(`insert into optimize_worker_registry
      (worker_id, concurrency, heartbeat_interval_ms, stale_after_ms, capabilities, started_at, heartbeat_at, draining)
      values ($1, 1, 10000, 30000, '{worker-claim-priority:10}', now(), now(), false),
             ($2, 1, 10000, 30000, '{worker-claim-priority:0}', now(), now(), false)`, [workerId, fallback])
    const free = await store.createJob(input({ priority: 0, source: 'free_preview' }))
    expect((await store.claimNextJob(workerId, randomUUID(), lockExpiresAt, 2, 3, 10))?.id).toBe(free.id)
    const paid = await store.createJob(input({ priority: 10, source: 'account_profile' }))
    await query(`update optimize_jobs set created_at=now()-interval '20 seconds', next_attempt_at=null where id=$1`, [paid.id])
    expect((await getAdminOptimizationQueueSnapshot()).capacity.worker_concurrency).toBe(1)
    expect((await store.getQueueEstimate(paid.id)).estimatedWaitMs).toBeGreaterThan(0)
    const lockToken = randomUUID()
    const [low, high] = await Promise.all([
      store.claimNextJob(fallback, randomUUID(), lockExpiresAt, 2, 3, 0),
      store.preemptFreeJobForPaid({ workerId, lockToken, lockExpiresAt, candidateJobIds: [free.id], maxFailures: 2, maxGlobalRunning: 3, claimPriority: 10, graceMs: 15000 }),
    ])
    expect(low).toBeNull()
    expect(high).toMatchObject({ interruptedJobId: free.id, job: { id: paid.id } })
    await store.failAttempt(paid.id, high!.job.attempt_count, workerId, lockToken, 'cleanup')
    await store.requestCancel(free.id)
    await resetPriorityWorkers()
  })

  it('leaves manual work untouched on ordinary and replacement claims without capability', async () => {
    const store = createPostgresOptimizeJobStore()
    const lockExpiresAt = new Date(Date.now() + 60_000).toISOString()
    const manual = await store.createJob(input({ priority: 20, payload_json: { request: { manual_schedule: {} } } }))
    const regular = await store.createJob(input({ priority: 0, source: 'free_preview' }))
    await query(`update optimize_jobs set created_at=now()-interval '1 minute', next_attempt_at=null where id=$1`, [manual.id])
    expect((await store.claimNextJob('legacy', 'lock', lockExpiresAt, 2))?.id).toBe(regular.id)
    const replace = { workerId: 'legacy', lockToken: 'other', lockExpiresAt, candidateJobIds: [regular.id], maxFailures: 2, maxGlobalRunning: 1, claimPriority: 0, graceMs: 15000 }
    expect(await store.preemptFreeJobForPaid(replace)).toBeNull()
    expect(await store.getJob(manual.id)).toMatchObject({ status: 'queued', attempt_count: 0, failure_count: 0 })
    expect((await store.claimNextJob('supported', 'new', lockExpiresAt, 2, 3, 0, true))?.id).toBe(manual.id)
    await store.failAttempt(manual.id, 1, 'supported', 'new', 'cleanup')
    await store.failAttempt(regular.id, 1, 'legacy', 'lock', 'cleanup')
  })

  it('prefers a live higher-priority worker over the resident fallback', async () => {
    await resetPriorityWorkers()
    const store = createPostgresOptimizeJobStore()
    const highWorker = `hz-${randomUUID()}`
    const lowWorker = `resident-${randomUUID()}`
    await query(
      `insert into optimize_worker_registry
         (worker_id, concurrency, heartbeat_interval_ms, stale_after_ms, capabilities, build_sha, started_at, heartbeat_at, draining)
       values ($1, 1, 10000, 30000, $2::text[], 'test-sha', now(), now(), false)`,
      [highWorker, ['optimize_jobs', 'worker-claim-priority:10']],
    )
    const admitted = await store.admitJob(input({ priority: 2_000_000_000 }))
    await expect(
      store.claimNextJob(lowWorker, randomUUID(), new Date(Date.now() + 60_000).toISOString(), 2, 10, 0),
    ).resolves.toBeNull()
    await expect(
      store.claimNextJob(highWorker, randomUUID(), new Date(Date.now() + 60_000).toISOString(), 2, 10, 10),
    ).resolves.toMatchObject({ id: admitted.job.id })
    const next = await store.admitJob(input({ priority: 2_000_000_000 }))
    await query('update optimize_worker_registry set draining=true where worker_id=$1', [highWorker])
    await expect(store.claimNextJob(lowWorker, randomUUID(), new Date(Date.now() + 60_000).toISOString(), 2, 10, 0))
      .resolves.toMatchObject({ id: next.job.id })
    expect(await store.getJob(admitted.job.id)).toMatchObject({ status: 'running', failure_count: 0 })
  })

  it('lets the resident fallback claim when the higher-priority worker is stale or draining', async () => {
    await resetPriorityWorkers()
    const store = createPostgresOptimizeJobStore()
    const lowWorker = `resident-${randomUUID()}`
    const cases = [
      { label: 'stale', heartbeatAgoMs: 60_000, draining: false },
      { label: 'draining', heartbeatAgoMs: 0, draining: true },
    ]
    for (const testCase of cases) {
      const highWorker = `hz-${testCase.label}-${randomUUID()}`
      const heartbeatAt = new Date(Date.now() - testCase.heartbeatAgoMs).toISOString()
      await query(
        `insert into optimize_worker_registry
           (worker_id, concurrency, heartbeat_interval_ms, stale_after_ms, capabilities, build_sha, started_at, heartbeat_at, draining)
         values ($1, 1, 10000, 30000, $2::text[], 'test-sha', $3, $3, $4)`,
        [highWorker, ['optimize_jobs', 'worker-claim-priority:10'], heartbeatAt, testCase.draining],
      )
      const admitted = await store.admitJob(input({ priority: 2_000_000_000 }))
      await expect(
        store.claimNextJob(lowWorker, randomUUID(), new Date(Date.now() + 60_000).toISOString(), 2, 10, 0),
      ).resolves.toMatchObject({ id: admitted.job.id })
    }
  })
})
