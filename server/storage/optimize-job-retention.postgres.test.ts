import { randomUUID } from 'node:crypto'
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createPostgresOptimizeJobStore } from './optimize-job-store'
import { closePool, getPool, query } from './postgres'
import { ensureDatabaseSchema } from './schema'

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

it('skips the locked dispatcher on idle polls and claims a newly due retry on the next poll', async () => {
  const store = createPostgresOptimizeJobStore()
  const claim = () => store.claimNextJob('idle-test', randomUUID(), new Date(Date.now() + 60_000).toISOString(), 3, 1)
  const id = randomUUID()
  const client = await getPool().connect()
  try {
    await client.query('begin')
    await client.query('select 1 from optimize_dispatch_state where id for update')
    expect(await claim()).toBeNull()
    await query(`insert into optimize_jobs(id,status,priority,owner_key,source,payload_json,created_at,updated_at,next_attempt_at)
      values ($1,'queued',0,$1,'web','{}',now(),now(),now()+interval '1 day')`, [id])
    expect(await claim()).toBeNull()
    await client.query('commit')
    await query('update optimize_jobs set next_attempt_at=now() where id=$1', [id])
    expect((await claim())?.id).toBe(id)
  } finally {
    await client.query('rollback')
    client.release()
    await query('delete from optimize_jobs where id=$1', [id])
  }
})

it('retains every dead-letter reference while cleaning expired terminal jobs', async () => {
  const store = createPostgresOptimizeJobStore()
  const old = '2020-01-01T00:00:00.000Z'
  const cutoff = '2021-01-01T00:00:00.000Z'
  const retainedIds: string[] = []
  const terminalStatuses = ['succeeded', 'failed', 'cancelled', 'dead_lettered']

  for (const status of terminalStatuses) {
    for (const letterStatus of [null, 'pending_review', 'replayed', 'resolved', 'discarded']) {
      const job = await store.createJob({
        id: randomUUID(),
        priority: 10,
        owner_key: `license:${randomUUID()}`,
        permission: 'growth',
        source: 'account_profile',
        payload_json: { test: true },
        created_at: old,
      })
      await query(
        'update optimize_jobs set status = $2, finished_at = $3, updated_at = $3 where id = $1',
        [job.id, status, old],
      )
      if (letterStatus === null) continue
      retainedIds.push(job.id)
      await query(
        `insert into optimization_dead_letters
         (id, job_id, owner_key, source, failure_kind, public_error_code,
          internal_error_message, attempt_count, status, created_at, updated_at)
         values ($1, $2, $3, $4, 'application_error', 'application_error',
                 'retention regression', 3, $5, $6, $6)`,
        [randomUUID(), job.id, job.owner_key, job.source, letterStatus, old],
      )
    }
  }

  await expect(store.cleanupOldJobs(cutoff)).resolves.toBeUndefined()
  await expect(store.cleanupOldJobs(cutoff)).resolves.toBeUndefined()
  const remaining = await query<{ id: string }>('select id from optimize_jobs')
  expect(remaining.rows.map(({ id }) => id).sort()).toEqual([...retainedIds].sort())
  const letters = await query<{ job_id: string }>('select job_id from optimization_dead_letters')
  expect(letters.rows.map(({ job_id }) => job_id).sort()).toEqual([...retainedIds].sort())

  await query('delete from optimization_dead_letters')
  await store.cleanupOldJobs(cutoff)
  expect((await query('select id from optimize_jobs')).rows).toEqual([])
})

it('keeps request keys with live jobs, unresolved quotas and queued effects, including legacy metadata', async () => {
  const store = createPostgresOptimizeJobStore()
  const old = '2020-01-01T00:00:00Z'
  const cutoff = '2021-01-01T00:00:00Z'
  for (const [status, type, metadata, keep] of [
    ['running', null, {}, true], ['queued', null, {}, true],
    ['succeeded', 'cdk_scenario_quota', { status: 'reserved' }, true],
    ['failed', 'cdk_schedule_quota', {}, true], ['failed', 'execution_usage', {}, true],
    ['succeeded', 'schedule_completion', { status: 'pending' }, true],
    ['succeeded', 'cdk_schedule_generate', {}, false], ['succeeded', 'workspace_schedule_result', {}, false],
    ['succeeded', 'cdk_scenario_quota', { status: 'applied' }, false],
    ['cancelled', 'cdk_schedule_quota', { status: 'released' }, false],
  ] as const) {
    const request = { id: randomUUID(), owner_key: randomUUID(), priority: 10, source: 'account_profile',
      permission: 'advanced', payload_json: {}, idempotency_key: randomUUID(), request_hash: randomUUID(), created_at: old }
    const { job } = await store.admitJob(request)
    await query('update optimize_jobs set status = $2 where id = $1', [job.id, status])
    if (type) await query(`insert into optimization_job_effects (job_id, effect_type, metadata_json, applied_at)
      values ($1, $2, $3, now())`, [job.id, type, metadata])
    await store.cleanupOldJobs(cutoff)
    expect(Boolean(await store.getJob(job.id)), type ?? status).toBe(keep)
    const replay = await store.findIdempotentJob(request.owner_key, request.idempotency_key, request.request_hash)
    expect(replay?.id, type ?? status).toBe(keep ? job.id : undefined)
  }
})

it('bounds cleanup and advances past retained jobs over successive batches', async () => {
  const store = createPostgresOptimizeJobStore()
  await query(`insert into optimize_jobs (id, owner_key, status, priority, source, payload_json, created_at, updated_at)
    select 'batch-' || n, 'batch', 'failed', 1, 'account_profile', '{}', '2020-01-01', '2020-01-01' from generate_series(1, 101) n`)
  const remaining = async () => (await query("select id from optimize_jobs where owner_key = 'batch'")).rowCount
  await store.cleanupOldJobs('2021-01-01')
  expect(await remaining()).toBe(1)
  await store.cleanupOldJobs('2021-01-01')
  expect(await remaining()).toBe(0)
})
