import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createPostgresAdminSessionStore } from './admin-session-store'
import { createPostgresAdminUserStore } from './admin-user-store'
import adminDetailRetention from '../handlers/admin-detail-retention'
import { cleanupRetainedDetails } from './detail-retention'
import { createPostgresOptimizeJobStore, discardOptimizationDeadLetter, getOptimizationDeadLetterDetail } from './optimize-job-store'
import { closePool, getPool, query } from './postgres'
import { ensureDatabaseSchema } from './schema'
import { deleteUserAccount } from './user-store'

let container: StartedPostgreSqlContainer
beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start()
  vi.stubEnv('DATABASE_URL', container.getConnectionUri())
  await ensureDatabaseSchema()
  for (const [username, token] of Object.entries(sessions)) {
    const now = new Date().toISOString()
    await createPostgresAdminUserStore().set(username, { username, version: 2, role: username === 'viewer' ? 'risk_viewer' : 'security_admin',
      password_hash: 'fixture', salt: 'fixture', iterations: 1, created_at: now, updated_at: now })
    await createPostgresAdminSessionStore().save({ id: randomUUID(), username, token_hash: createHash('sha256').update(token).digest('hex'),
      created_at: username === 'stale' ? '2020-01-01T00:00:00Z' : now, last_seen_at: now, expires_at: new Date(Date.now() + 3600000).toISOString() })
  }
})
afterAll(async () => {
  await closePool()
  if (container) await container.stop()
  vi.unstubAllEnvs()
})
const sessions = { ops: randomBytes(32).toString('base64url'), viewer: randomBytes(32).toString('base64url'), stale: randomBytes(32).toString('base64url') }

beforeEach(async () => {
  await query(`truncate user_accounts,optimize_jobs,billing_reconciliation_cases cascade;
    update detail_retention_control set enabled=true,revision=1;
    insert into user_accounts(id,email,password_hash,salt,iterations,status,permission,record_json,created_at,updated_at)
      values ('u','retention@example.test','fixture','fixture',1,'active','advanced','{}',now(),now());
    insert into user_game_accounts(id,user_id,kind,display_name,note,status,permission,record_json,created_at,updated_at)
      values ('p','u','cdk','fixture','','active','advanced','{}',now(),now());
    insert into metered_billing_quotes(id,user_id,profile_id,billing_kind,pricing_version,list_price,discount_bps,charge,expires_at,created_at)
      values ('q','u','p','metered_personal','test',1,10000,1,now()-interval '7 days','2020-01-01');
    insert into inbox_profile_events(id,profile_id,user_id,transaction_id,before_json,after_json,processed_at)
      values (1,'p','u',1,'{"old":1}','{"new":2}',now()-interval '90 days');
    insert into optimize_jobs(id,owner_key,profile_id,status,priority,source,payload_json,result_json,created_at,updated_at)
      values ('j','profile:p','p','dead_lettered',0,'web','{"input":1}','{"output":1}','2020-01-01','2020-01-01');
    insert into optimization_dead_letters(id,job_id,owner_key,profile_id,source,failure_kind,public_error_code,internal_error_message,
      attempt_count,status,resolution_reason,resolved_at,created_at,updated_at)
      values ('l','j','profile:p','p','web','worker_crash','error','fixture',3,'discarded','reviewed',now()-interval '30 days','2020-01-01','2020-01-01')`)
})

const url = 'http://localhost/api/admin/detail-retention'
const headers = (token = sessions.ops) => ({ cookie: `maa_admin_session=${token}`, 'content-type': 'application/json' })
const post = (body: object, token = sessions.ops) => adminDetailRetention(new Request(url, { method: 'POST', headers: headers(token),
  body: JSON.stringify({ ...body, reason: '核对争议工单及关联依据' }) }))
const none = { quotes: 0, events: 0, letters: 0 }
const all = { quotes: 1, events: 1, letters: 1 }

it('uses the three original clocks and clears a due batch once under concurrent maintenance', async () => {
  await query(`update metered_billing_quotes set expires_at=expires_at+interval '1 hour';
    update inbox_profile_events set processed_at=processed_at+interval '1 hour';
    update optimization_dead_letters set resolved_at=resolved_at+interval '1 hour'`)
  expect(await cleanupRetainedDetails()).toEqual(none)
  await query(`update metered_billing_quotes set expires_at=expires_at-interval '1 hour';
    update inbox_profile_events set processed_at=processed_at-interval '1 hour';
    update optimization_dead_letters set resolved_at=resolved_at-interval '1 hour';
    insert into optimization_result_history(id,job_id,profile_id,name,source,result_json,created_at)
      values ('j','j','p','archive','generated','{"history":1}','2020-01-01T00:00:00Z');
    update optimize_jobs set result_json=null,result_in_history=true`)
  const batches = await Promise.all([cleanupRetainedDetails(), cleanupRetainedDetails()])
  for (const key of ['quotes','events','letters'] as const) expect(batches.reduce((n, b) => n + Number(b?.[key]), 0)).toBe(1)
  expect(await cleanupRetainedDetails()).toEqual(none)
  expect((await query('select * from metered_billing_quotes')).rowCount).toBe(0)
  expect((await query('select * from inbox_profile_events')).rows[0]).toMatchObject({ transaction_id: '1', kind: 'rights_change', before_json: null, after_json: {}, details_cleared_at: expect.any(Date) })
  expect((await query('select payload_json,optimization_job_result(j) as result from optimize_jobs j')).rows).toEqual([{ payload_json: {}, result: null }])
  expect((await query('select result_json from optimization_result_history')).rows[0].result_json).toEqual({ history: 1 })
  expect(await getOptimizationDeadLetterDetail('l')).toMatchObject({ resolution_reason: 'reviewed', details_cleared_at: expect.any(String), payload_json: {} })
})

it.each([['quote','q'], ['event','1'], ['letter','l']])('enforces independent %s holds through cascades and stale requests', async (kind, id) => {
  const first = { kind, id, hold_id: randomUUID() }
  const second = { kind, id, hold_id: randomUUID() }
  const inspect = async () => (await adminDetailRetention(new Request(`${url}?kind=${kind}&id=${id}`, { headers: headers() }))).json()
  const before = await inspect()
  expect((await adminDetailRetention(new Request(url, { headers: headers(sessions.viewer) }))).status).toBe(403)
  expect(before).toMatchObject({ managed: true, due_at: expect.any(String), holds: [] })
  expect((await post({ ...first, action: 'hold' }, sessions.viewer)).status).toBe(403)
  for (const entry of [first, second]) expect((await post({ ...entry, action: 'hold' })).status).toBe(200)
  await expect(deleteUserAccount('u')).rejects.toMatchObject({ code: '23503' })
  if (kind !== 'letter') await expect(query("delete from user_game_accounts where id='p'")).rejects.toMatchObject({ code: '23503' })
  expect((await post({ ...first, action: 'release' }, sessions.stale)).status).toBe(403)
  expect((await post({ ...first, action: 'release' }, sessions.viewer)).status).toBe(403)
  expect((await post({ ...first, action: 'release' })).status).toBe(200)
  expect((await post({ ...first, action: 'hold' })).status).toBe(409)
  expect(await inspect()).toMatchObject({ due_at: before.due_at, holds: [second.hold_id] })
  const key = kind === 'quote' ? 'quotes' : kind === 'letter' ? 'letters' : 'events'
  expect(await cleanupRetainedDetails()).toEqual({ ...all, [key]: 0 })
  expect((await post({ ...second, action: 'release' })).status).toBe(200)
  expect(await cleanupRetainedDetails()).toEqual({ ...none, [key]: 1 })
  expect((await post({ ...second, hold_id: randomUUID(), action: 'hold' })).status).toBe(409)
  expect((await query('select id from admin_operation_audit where target_id=$1 and target_type=$2', [id, `retention_${kind}`])).rowCount).toBe(4)
})

it('keeps a hold when another target type has the same ID', async () => {
  await query("update metered_billing_quotes set id='1' where id='q'")
  const hold = { kind: 'event', id: '1', hold_id: randomUUID() }
  expect((await post({ ...hold, action: 'hold' })).status).toBe(200)
  expect((await post({ ...hold, kind: 'quote', action: 'release' })).status).toBe(409)
  expect(await cleanupRetainedDetails()).toEqual({ ...all, events: 0 })
})

it('protects a reopened dispute from delayed releases and restarts the deadline only on a new resolution', async () => {
  const first = { kind: 'letter', id: 'l', hold_id: randomUUID() }
  const reopened = { ...first, hold_id: randomUUID() }
  expect((await post({ ...first, action: 'hold' })).status).toBe(200)
  expect((await post({ ...first, action: 'release' })).status).toBe(200)
  expect((await post({ ...reopened, action: 'hold' })).status).toBe(200)
  expect((await post({ ...first, action: 'release' })).status).toBe(409)
  expect((await cleanupRetainedDetails())?.letters).toBe(0)
  await query("update optimization_dead_letters set status='pending_review' where id='l'")
  expect((await post({ ...reopened, action: 'release' })).status).toBe(200)
  expect(await cleanupRetainedDetails()).toEqual(none)
  const resolution = { actorUsername: 'ops', reason: '再次复核完成', requestId: randomUUID() }
  expect(await discardOptimizationDeadLetter('l', resolution)).toBe(true)
  expect(await discardOptimizationDeadLetter('l', resolution)).toBe(false)
  expect(await cleanupRetainedDetails()).toEqual(none)
  await query("update optimization_dead_letters set resolved_at=resolved_at-interval '720 hours'")
  expect(await cleanupRetainedDetails()).toEqual({ ...none, letters: 1 })
})

it('pauses on every process, rejects stale switches and rolls back an audit or batch failure', async () => {
  const pause = { action: 'configure', enabled: false, expected_revision: 1 }
  expect((await post(pause)).status).toBe(200)
  expect((await post(pause)).status).toBe(409)
  expect(await cleanupRetainedDetails()).toBeNull()
  const store = createPostgresOptimizeJobStore()
  await store.cleanupOldJobs(new Date().toISOString())
  expect((await query('select id from metered_billing_quotes')).rowCount).toBe(1)
  expect((await post({ ...pause, enabled: true, expected_revision: 2 })).status).toBe(200)
  await query(`alter table admin_operation_audit add constraint reject_hold check(action <> 'detail_retention.hold') not valid;
    alter table optimization_dead_letters add constraint reject_clear check(details_cleared_at is null)`)
  try {
    await expect(post({ kind: 'event', id: '1', action: 'hold', hold_id: randomUUID() })).rejects.toMatchObject({ code: '23514' })
    await expect(cleanupRetainedDetails()).rejects.toMatchObject({ code: '23514' })
  } finally {
    await query('alter table admin_operation_audit drop constraint reject_hold; alter table optimization_dead_letters drop constraint reject_clear')
  }
  expect((await query('select payload_json from optimize_jobs')).rows[0].payload_json).toEqual({ input: 1 })
  expect(await cleanupRetainedDetails()).toEqual(all)
})

it('excludes legacy sources even when their processing or review finishes after the upgrade', async () => {
  await query(`update metered_billing_quotes set retention_managed=null;
    update inbox_profile_events set retention_managed=null,processed_at=null;
    update optimize_jobs set retention_managed=null;
    update optimization_dead_letters set status='pending_review',resolved_at=null`)
  await query(`update inbox_profile_events set processed_at=now()-interval '91 days';
    update optimization_dead_letters set status='discarded',resolved_at=now()-interval '31 days'`)
  expect((await post({ action: 'hold', kind: 'event', id: '1', hold_id: randomUUID() })).status).toBe(409)
  expect(await cleanupRetainedDetails()).toEqual(none)
  expect((await query('select before_json,after_json from inbox_profile_events')).rows[0]).toEqual({ before_json: { old: 1 }, after_json: { new: 2 } })
  expect((await query('select payload_json,result_json from optimize_jobs')).rows[0]).toEqual({ payload_json: { input: 1 }, result_json: { output: 1 } })
})

it('rereads a committed hold after waiting on the control lock', async () => {
  const client = await getPool().connect()
  const hold_id = randomUUID()
  try {
    await client.query('begin')
    await client.query('select singleton from detail_retention_control for update')
    const pending = cleanupRetainedDetails()
    await vi.waitFor(async () => {
      const blocked = await client.query(`select 1 from pg_locks where not granted
        and pg_backend_pid()=any(pg_blocking_pids(pid)) limit 1`)
      expect(blocked.rowCount).toBe(1)
    })
    await client.query('insert into detail_retention_holds(id,event_id) values ($1,1)', [hold_id])
    await client.query('commit')
    expect(await pending).toEqual({ ...all, events: 0 })
  } finally { await client.query('rollback'); client.release() }
  expect((await post({ action: 'release', kind: 'event', id: '1', hold_id })).status).toBe(200)
  expect(await cleanupRetainedDetails()).toEqual({ ...none, events: 1 })
})

it('skips a confirming transaction, held head and linked or confirmed quotes in bounded batches', async () => {
  await query(`insert into metered_billing_quotes(id,user_id,profile_id,billing_kind,pricing_version,list_price,discount_bps,charge,expires_at,created_at)
    select 'q'||i,'u','p','metered_personal','test',1,10000,1,'2020-01-01','2019-01-01' from generate_series(1,204)i;
    insert into detail_retention_holds(id,quote_id) select gen_random_uuid(),'q'||i from generate_series(1,101)i;
    update metered_billing_quotes set admitted_job_id='j' where id='q102';
    update metered_billing_quotes set confirmed_at=now() where id='q103'`)
  const client = await getPool().connect()
  try {
    await client.query('begin')
    await client.query("update metered_billing_quotes set admitted_job_id='other',confirmed_at=now() where id='q'")
    expect((await cleanupRetainedDetails())?.quotes).toBe(100)
    await client.query('commit')
  } finally { await client.query('rollback'); client.release() }
  expect((await cleanupRetainedDetails())?.quotes).toBe(1)
  expect((await query('select count(*)::int n from metered_billing_quotes')).rows[0].n).toBe(104)
})

it('retains all unsettled replay dependencies and checks holds before the ordinary job purge', async () => {
  const hold = { kind: 'letter', id: 'l', hold_id: randomUUID() }
  const store = createPostgresOptimizeJobStore()
  const maintain = () => store.cleanupOldJobs(new Date().toISOString())
  await query(`insert into optimize_jobs(id,owner_key,status,priority,source,payload_json,created_at,updated_at)
    values ('retry','profile:p','failed',0,'web','{"input":2}','2020-01-01','2020-01-01');
    update optimization_dead_letters set status='replayed',replay_count=1,replayed_job_id='retry';
    insert into optimization_job_effects(job_id,effect_type,metadata_json,applied_at) values ('retry','execution_usage','{}',now())`)
  await maintain()
  expect((await store.getJob('j'))?.payload_json).toEqual({ input: 1 })
  expect((await post({ ...hold, action: 'hold' })).status).toBe(200)
  await query(`update optimization_job_effects set metadata_json='{"status":"applied"}'`)
  await maintain()
  expect((await store.getJob('retry'))?.payload_json).toEqual({ input: 2 })
  expect((await post({ ...hold, action: 'release' })).status).toBe(200)
  await maintain()
  expect((await store.getJob('j'))?.payload_json).toEqual({})
  await maintain()
  expect(await store.getJob('retry')).toBeNull()
})

it('keeps a disputed replay chain, then clears its settled letters from the leaf back to the original', async () => {
  const hold = { kind: 'letter', id: 'l', hold_id: randomUUID() }
  await query(`insert into optimize_jobs(id,owner_key,status,priority,source,payload_json,created_at,updated_at)
    values ('child','profile:p','dead_lettered',0,'web','{"input":2}','2020-01-01','2020-01-01');
    update optimization_dead_letters set status='replayed',replay_count=1,replayed_job_id='child'`)
  expect((await cleanupRetainedDetails())?.letters).toBe(0)
  await query(`insert into optimization_dead_letters(id,job_id,owner_key,source,failure_kind,public_error_code,internal_error_message,
    attempt_count,status,resolved_at,created_at,updated_at)
    values ('child-letter','child','profile:p','web','worker_crash','error','fixture',3,'resolved',now()-interval '31 days','2020-01-01','2020-01-01')`)
  expect((await post({ ...hold, action: 'hold' })).status).toBe(200)
  expect(await cleanupRetainedDetails()).toEqual(none)
  expect((await post({ ...hold, action: 'release' })).status).toBe(200)
  expect((await cleanupRetainedDetails())?.letters).toBe(1)
  expect((await query('select job_id from optimization_dead_letters where details_cleared_at is null')).rows).toEqual([{ job_id: 'j' }])
  expect((await cleanupRetainedDetails())?.letters).toBe(1)
})

it('keeps open events, normal job history, review, outstanding effects, reservations and replay dependencies', async () => {
  await query(`update inbox_profile_events set processed_at=null;
    update optimization_dead_letters set status='pending_review';
    insert into user_balance_reservations(id,job_id,user_id,profile_id,billing_kind,pricing_version,list_price,discount_bps,amount,status,created_at)
      values ('r','j','u','p','metered_personal','test',1,10000,1,'reserved',now());
    insert into billing_reconciliation_cases(id,anomaly_key,kind,status,job_id,detail_json,first_seen_at,last_seen_at)
      values ('case','key','reservation_job_mismatch','pending_review','j','{}',now(),now());
    insert into optimization_job_effects(job_id,effect_type,metadata_json,applied_at) values ('j','execution_usage','{}',now())`)
  expect(await cleanupRetainedDetails()).toEqual({ ...none, quotes: 1 })
  for (const sql of ["update optimization_dead_letters set status='resolved'", "update user_balance_reservations set status='released'",
    "update billing_reconciliation_cases set status='resolved'", `update optimize_jobs set finished_at=now(); update optimization_job_effects set metadata_json='{"status":"applied"}'`,
    "update optimize_jobs set finished_at='2020-01-01'; update optimization_dead_letters set status='replayed',replayed_job_id='missing'"]) {
    await query(sql)
    expect(await cleanupRetainedDetails()).toEqual(none)
  }
  await query("update optimization_dead_letters set status='resolved',replayed_job_id=null")
  await query(`update optimize_jobs set billing_json='{"status":"reserved"}'`)
  expect(await cleanupRetainedDetails()).toEqual(none)
  await query(`update optimize_jobs set billing_json='{"status":"released"}'`)
  expect(await cleanupRetainedDetails()).toEqual({ ...none, letters: 1 })
  expect((await query('select status from user_balance_reservations')).rows).toEqual([{ status: 'released' }])
})
