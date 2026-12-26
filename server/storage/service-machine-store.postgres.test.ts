import { randomUUID } from 'node:crypto'
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { closePool, query } from './postgres'
import { createPostgresOptimizeJobStore, getAdminOptimizationQueueSnapshot } from './optimize-job-store'
import { initializeOptimizeWorkerRegistration, stopOptimizeWorkerRegistration, waitForOptimizeWorkerRegistrationIdle } from '../optimize-worker-registration'

let runtime = 'runtime:first'
vi.mock('../optimize-job-runner', () => ({ getOptimizeJobProcessingState: () => ({ workerId: runtime }) }))
import { ensureDatabaseSchema } from './schema'
import { changeServiceMachine, decryptMachineSecret, listServiceMachines, touchServiceMachine } from './service-machine-store'

let container: StartedPostgreSqlContainer
beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start()
  vi.stubEnv('DATABASE_URL', container.getConnectionUri())
  vi.stubEnv('SERVICE_MACHINE_SECRET', 'synthetic-machine-test-key')
  await ensureDatabaseSchema()
})
afterAll(async () => {
  stopOptimizeWorkerRegistration()
  await waitForOptimizeWorkerRegistrationIdle()
  await closePool()
  await container?.stop()
  vi.unstubAllEnvs()
})

const audit = { actorUsername: 'test', reason: 'configuration change', requestId: 'test' }
const create = { action: 'create_skland_connector', operation_id: randomUUID(), display_name: 'primary',
  region: 'guangzhou', endpoint_url: 'https://test.invalid', token: randomUUID() } as const

it('serializes creation, edits and deletion while heartbeats leave revisions unchanged', async () => {
  const machine_id = `skland-${create.operation_id}`
  const saves = await Promise.all([changeServiceMachine(create, audit), changeServiceMachine(create, audit)])
  expect(saves).toEqual(expect.arrayContaining([{ machine_id, replayed: false }, { machine_id, replayed: true }]))
  expect(await changeServiceMachine({ ...create, token: randomUUID() }, audit)).toBe('conflict')
  await touchServiceMachine(machine_id, 1, true, new Date().toISOString())
  expect(await listServiceMachines()).toMatchObject([{ machine_id, healthy: true, revision: 1 }])
  const remove = { action: 'delete', machine_id, expected_revision: 1 } as const
  expect(await changeServiceMachine(remove, audit)).toBe('disable_first')
  const changes = await Promise.all(['A', 'B'].map(display_name => changeServiceMachine({ action: 'update', machine_id,
    display_name, expected_revision: 1, enabled: false }, { ...audit, actorUsername: display_name })))
  expect(changes.filter(result => result === 'conflict')).toHaveLength(1)
  const encrypted = (await query('select encrypted_token from service_machine_registry where machine_id = $1', [machine_id])).rows[0].encrypted_token
  expect(decryptMachineSecret(encrypted)).toBe(create.token)
  expect(await changeServiceMachine(remove, audit)).toBe('conflict')
  await expect(changeServiceMachine({ ...remove, expected_revision: 2 }, { ...audit, reason: '' })).rejects.toThrow(/audit reason/)
  expect(await listServiceMachines()).toMatchObject([{ machine_id, enabled: false, revision: 2 }])
  await changeServiceMachine({ ...remove, expected_revision: 2 }, audit)
  expect(await changeServiceMachine(create, audit)).toEqual({ machine_id, replayed: true })
  expect(await listServiceMachines()).toEqual([])
  const rows = (await query('select action, before_json, after_json from admin_operation_audit where target_id = $1 order by action', [machine_id])).rows
  expect(rows).toMatchObject([{ after_json: { revision: 1 } }, { before_json: { revision: 2, enabled: false }, after_json: null },
    { before_json: { revision: 1 }, after_json: { revision: 2 } }])
  expect(JSON.stringify(rows)).not.toContain(encrypted)
  expect(JSON.stringify(rows)).not.toContain(create.token)
})

it('rolls back both the creation receipt and configuration when the audit fails', async () => {
  const input = { ...create, operation_id: randomUUID() }
  await expect(changeServiceMachine(input, { ...audit, reason: '' })).rejects.toThrow(/audit reason/)
  expect(await listServiceMachines()).toEqual([])
  expect(await changeServiceMachine(input, audit)).toMatchObject({ replayed: false })
})

it('blocks new claims across restarts without interrupting an owned attempt or another machine', async () => {
  const store = createPostgresOptimizeJobStore()
  vi.stubEnv('OPTIMIZE_WORKER_MACHINE_ID', 'first')
  const machine_id = 'worker-first'
  const makeJob = () => store.createJob({ id: randomUUID(), owner_key: randomUUID(), priority: 10,
    permission: 'advanced', source: 'account_profile', payload_json: {} })
  const lease = new Date(Date.now() + 60_000).toISOString()
  const claim = (id: string) => store.claimNextJob(id, `lock-${id}`, lease, 2)
  const job = await makeJob()
  expect(await claim(runtime)).toBeNull()
  await initializeOptimizeWorkerRegistration()
  expect((await claim(runtime))?.id).toBe(job.id)
  const next = await makeJob()
  await changeServiceMachine({ action: 'update', machine_id, expected_revision: 1, enabled: false }, audit)
  expect(await claim(runtime)).toBeNull()
  expect(await store.heartbeatAttempt(job.id, 1, runtime, `lock-${runtime}`, lease)).toBe(true)
  expect(await store.completeAttempt(job.id, 1, runtime, `lock-${runtime}`, { ok: true })).toBe(true)
  stopOptimizeWorkerRegistration()
  await waitForOptimizeWorkerRegistrationIdle()
  expect((await listServiceMachines()).find(item => item.machine_id === machine_id)).toMatchObject({ draining: true, healthy: false })
  runtime = 'runtime:restart'
  await initializeOptimizeWorkerRegistration()
  expect(await claim(runtime)).toBeNull()
  expect((await listServiceMachines()).find(item => item.machine_id === machine_id)).toMatchObject({ enabled: false, revision: 2, draining: false })
  await query(`insert into service_machine_registry (machine_id, service_type, display_name, created_at, updated_at)
    values ('worker-second', 'optimization_worker', 'second', now(), now())`)
  await query(`insert into optimize_worker_registry (worker_id, machine_id, concurrency, heartbeat_interval_ms, stale_after_ms, started_at, heartbeat_at)
    values ('runtime:second', 'worker-second', 1, 10000, 30000, now(), now())`)
  expect((await getAdminOptimizationQueueSnapshot()).capacity.worker_instances).toBe(1)
  expect((await claim('runtime:second'))?.id).toBe(next.id)
  await changeServiceMachine({ action: 'update', machine_id, expected_revision: 2, enabled: true }, audit)
  const resumed = await makeJob()
  expect((await claim(runtime))?.id).toBe(resumed.id)
})
