import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createOptimizeWorkerAutoscaler } from './optimize-worker-autoscaler'
import { closePool } from './storage/postgres'
import { ensureDatabaseSchema } from './storage/schema'
import type { AliyunEcsWorkerStatus } from './aliyun-ecs-worker-controller'

let container: StartedPostgreSqlContainer
beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start()
  vi.stubEnv('DATABASE_URL', container.getConnectionUri())
  await ensureDatabaseSchema()
})
afterAll(async () => { await closePool(); await container?.stop(); vi.unstubAllEnvs() })

it('shares idle windows and unconfirmed power operations between successive leaders', async () => {
  let now = 0
  const load = { queued: 1, running: 0, workerInstances: 0 }
  let status: AliyunEcsWorkerStatus = 'stopped'
  const worker = { getStatus: vi.fn(async (): Promise<AliyunEcsWorkerStatus> => status), start: vi.fn(async () => {}), stop: vi.fn(async () => {}) }
  const tick = () => createOptimizeWorkerAutoscaler({ instanceId: 'synthetic', worker, readQueueLoad: async () => load,
    now: () => now, configuration: { scaleUpQueueThreshold: 4, scaleDownQueueThreshold: 1, scaleDownIdleMs: 60000 } }).runOnce()
  worker.start.mockRejectedValueOnce(new Error('lost response'))
  await expect(tick()).rejects.toThrow('lost response')
  await expect(tick()).resolves.toBe('waiting')
  now += 120000
  status = 'starting'
  await expect(tick()).resolves.toBe('waiting')
  status = 'unknown'
  await expect(tick()).resolves.toBe('waiting')
  status = 'stopped'
  worker.getStatus.mockResolvedValueOnce('stopped').mockResolvedValueOnce('starting')
  await expect(tick()).resolves.toBe('waiting')
  await expect(tick()).resolves.toBe('started')
  now += 120000
  await expect(tick()).resolves.toBe('waiting')
  expect(worker.start).toHaveBeenCalledTimes(2)
  status = 'running'
  load.workerInstances = 1
  await tick()
  now += 60000
  load.queued = 3
  await tick()
  load.queued = 0
  await expect(tick()).resolves.toBe('waiting')
  now += 60000
  await expect(tick()).resolves.toBe('stopped')
  await expect(tick()).resolves.toBe('waiting')
  now += 120000
  load.running = 1
  await expect(tick()).resolves.toBe('waiting')
  load.running = 0
  await expect(tick()).resolves.toBe('stopped')
  expect(worker.stop).toHaveBeenCalledTimes(2)
})
