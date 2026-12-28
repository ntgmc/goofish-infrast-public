import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  getOptimizeJobProcessingState,
  initializeOptimizeJobProcessing,
  shutdownOptimizeJobProcessing,
} from './optimize-job-runner'
import { shutdownOptimizeQueueMaintenance, waitForOptimizeQueueMaintenanceIdle } from './optimize-queue-maintenance'
import { requestOptimizeJobProcessing } from './optimize-job-signals'
import {
  OPTIMIZER_PORT_VERSION,
  registerOptimizerPort,
  type OptimizeExecutionContext,
  type OptimizerPort,
} from './optimization/jobs/optimizer-port'
import { createMemoryOptimizeJobStore } from './storage/optimize-job-store'
import { getPerformanceContext } from './performance-observation'

let executeSchedule: (context: OptimizeExecutionContext) => Promise<unknown> = async (context) => scheduleResult(context.jobId)
let unregisterOptimizerPort: (() => void) | null = null

afterAll(async () => {
  await shutdownOptimizeJobProcessing(1_000)
  shutdownOptimizeQueueMaintenance()
  unregisterOptimizerPort?.()
  globalThis.__maaOptimizeJobStoreForTesting = undefined
  delete process.env.APP_ROLE
})

describe('optimization dispatcher startup recovery', () => {
  it.each([false, true])('releases a claim that arrives after shutdown without starting execution (threads=%s)', async (threads) => {
    await shutdownOptimizeJobProcessing(0)
    const store = createMemoryOptimizeJobStore()
    globalThis.__maaOptimizeJobStoreForTesting = store
    unregisterOptimizerPort?.()
    unregisterOptimizerPort = registerOptimizerPort(fakePort())
    if (threads) {
      process.env.OPTIMIZE_FORCE_WORKER_THREADS_FOR_TESTING = '1'
      process.env.OPTIMIZE_WORKER_ENTRY_FOR_TESTING = resolve('server/test-fixtures/optimize-busy-worker.mjs')
    }
    await initializeOptimizeJobProcessing()
    const job = await store.createJob(input())
    const original = store.claimNextJob
    let claimed!: () => void
    let release!: () => void
    let done!: () => void
    const claimStarted = new Promise<void>((resolve) => { claimed = resolve })
    const gate = new Promise<void>((resolve) => { release = resolve })
    const settled = new Promise<void>((resolve) => { done = resolve })
    store.claimNextJob = async (...args) => {
      const result = await original(...args)
      claimed()
      await gate
      return result
    }
    const releaseOriginal = store.releaseInterruptedAttempt
    store.releaseInterruptedAttempt = async (...args) => {
      const result = await releaseOriginal(...args)
      done()
      return result
    }
    try {
      requestOptimizeJobProcessing()
      await claimStarted
      await shutdownOptimizeJobProcessing(0)
      release()
      await settled
      expect(getOptimizeJobProcessingState()).toMatchObject({ initialized: false, accepting: false, activeAttempts: 0 })
      await expect(store.getJob(job.id)).resolves.toMatchObject({ status: 'queued', worker_id: null })
    } finally {
      release()
      await shutdownOptimizeJobProcessing(0)
      unregisterOptimizerPort?.()
      unregisterOptimizerPort = null
      shutdownOptimizeQueueMaintenance()
      await waitForOptimizeQueueMaintenanceIdle()
      delete process.env.OPTIMIZE_FORCE_WORKER_THREADS_FOR_TESTING
      delete process.env.OPTIMIZE_WORKER_ENTRY_FOR_TESTING
    }
  })

  it('fails before initialization when no optimizer implementation is registered', async () => {
    await expect(initializeOptimizeJobProcessing()).rejects.toThrow('OptimizerPort is not registered')
    expect(getOptimizeJobProcessingState()).toMatchObject({ initialized: false, accepting: false })
  })

  it('recovers an expired attempt and consumes queued jobs without an HTTP kick', async () => {
    process.env.OPTIMIZE_RETRY_BASE_MS = '100'
    const store = createMemoryOptimizeJobStore()
    globalThis.__maaOptimizeJobStoreForTesting = store
    unregisterOptimizerPort = registerOptimizerPort(fakePort())
    executeSchedule = async (context) => scheduleResult(context.jobId)

    const expired = await store.createJob(input('00000000-0000-4000-8000-000000000001'))
    const queued = await store.createJob(input('ffffffff-ffff-4fff-bfff-ffffffffffff'))
    await store.claimNextJob(
      'old-worker',
      'old-lock',
      new Date(Date.now() - 1_000).toISOString(),
      2,
    )

    try {
      await initializeOptimizeJobProcessing()

      await waitFor(async () => (await store.getJob(expired.id))?.status === 'succeeded')

      await expect(store.getJob(expired.id)).resolves.toMatchObject({
        status: 'succeeded',
        attempt_count: 2,
        failure_count: 1,
        result_json: { completedJobId: expired.id },
      })
      await expect(store.getJob(queued.id)).resolves.toMatchObject({
        status: 'succeeded',
        attempt_count: 1,
        failure_count: 0,
        result_json: { completedJobId: queued.id },
      })
    } finally {
      delete process.env.OPTIMIZE_RETRY_BASE_MS
    }
  })

  it('enforces the hard timeout for inline execution', async () => {
    const store = createMemoryOptimizeJobStore()
    globalThis.__maaOptimizeJobStoreForTesting = store
    process.env.OPTIMIZE_JOB_HARD_TIMEOUT_MS = '25'
    process.env.OPTIMIZE_JOB_MAX_ATTEMPTS = '2'
    executeSchedule = async () => new Promise<never>(() => undefined)
    const job = await store.createJob(input())

    const startedAt = Date.now()
    try {
      requestOptimizeJobProcessing()
      await waitFor(async () => (await store.getJob(job.id))?.status === 'dead_lettered')

      expect(Date.now() - startedAt).toBeLessThan(750)
      await expect(store.getJob(job.id)).resolves.toMatchObject({
        status: 'dead_lettered',
        attempt_count: 1,
        failure_count: 1,
        failure_kind: 'timed_out',
        public_error_code: 'execution_retries_exhausted',
      })
    } finally {
      executeSchedule = async (context) => scheduleResult(context.jobId)
      delete process.env.OPTIMIZE_JOB_HARD_TIMEOUT_MS
      delete process.env.OPTIMIZE_JOB_MAX_ATTEMPTS
    }
  })

  it('terminates a CPU-blocked worker at the parent wall-clock deadline', async () => {
    const store = globalThis.__maaOptimizeJobStoreForTesting!
    process.env.OPTIMIZE_FORCE_WORKER_THREADS_FOR_TESTING = '1'
    process.env.OPTIMIZE_WORKER_ENTRY_FOR_TESTING = resolve('server/test-fixtures/optimize-busy-worker.mjs')
    process.env.OPTIMIZE_JOB_HARD_TIMEOUT_MS = '25'
    process.env.OPTIMIZE_JOB_MAX_ATTEMPTS = '1'
    const job = await store.createJob({ ...input(), payload_json: { busyMs: 1_000 } })

    const startedAt = Date.now()
    requestOptimizeJobProcessing()
    await waitFor(async () => (await store.getJob(job.id))?.status === 'dead_lettered')

    expect(Date.now() - startedAt).toBeLessThan(750)
    await expect(store.getJob(job.id)).resolves.toMatchObject({
      status: 'dead_lettered',
      failure_count: 1,
      public_error_code: 'execution_retries_exhausted',
    })

    delete process.env.OPTIMIZE_FORCE_WORKER_THREADS_FOR_TESTING
    delete process.env.OPTIMIZE_WORKER_ENTRY_FOR_TESTING
    delete process.env.OPTIMIZE_JOB_HARD_TIMEOUT_MS
    delete process.env.OPTIMIZE_JOB_MAX_ATTEMPTS
  })

  it('uses only the remaining calculation budget after a retry', async () => {
    const store = createMemoryOptimizeJobStore()
    globalThis.__maaOptimizeJobStoreForTesting = store
    process.env.OPTIMIZE_FORCE_WORKER_THREADS_FOR_TESTING = '1'
    process.env.OPTIMIZE_WORKER_ENTRY_FOR_TESTING = resolve('server/test-fixtures/optimize-busy-worker.mjs')
    process.env.OPTIMIZE_JOB_HARD_TIMEOUT_MS = '1000'
    process.env.OPTIMIZE_JOB_MAX_ATTEMPTS = '1'
    const job = await store.createJob({ ...input(), payload_json: { busyMs: 2_000 } })
    store.records.get(job.id)!.started_at = new Date(Date.now() - 900).toISOString()

    const startedAt = Date.now()
    try {
      requestOptimizeJobProcessing()
      await waitFor(async () => (await store.getJob(job.id))?.status === 'dead_lettered')

      expect(Date.now() - startedAt).toBeLessThan(750)
      await expect(store.getJob(job.id)).resolves.toMatchObject({
        status: 'dead_lettered',
        attempt_count: 1,
        failure_kind: 'timed_out',
      })
    } finally {
      delete process.env.OPTIMIZE_FORCE_WORKER_THREADS_FOR_TESTING
      delete process.env.OPTIMIZE_WORKER_ENTRY_FOR_TESTING
      delete process.env.OPTIMIZE_JOB_HARD_TIMEOUT_MS
      delete process.env.OPTIMIZE_JOB_MAX_ATTEMPTS
    }
  })

  it.each(['read', 'before commit', 'after commit', 'cancel', 'handoff', 'offline'])('rechecks ownership after settlement disconnect: %s', async fault => {
    const store = createMemoryOptimizeJobStore()
    globalThis.__maaOptimizeJobStoreForTesting = store
    process.env.OPTIMIZE_FORCE_WORKER_THREADS_FOR_TESTING = '1'
    process.env.OPTIMIZE_WORKER_ENTRY_FOR_TESTING = resolve('server/test-fixtures/optimize-progress-worker.mjs')
    const job = await store.createJob(input())
    const read = store.getJob
    const complete = store.completeAttempt
    let writes = 0, reads = 0
    const disconnect = () => { throw Object.assign(new Error('test disconnect'), { code: 'ECONNRESET' }) }
    store.getJob = async id => {
      if (++reads === 1 && fault === 'read') disconnect()
      return read(id)
    }
    store.completeAttempt = async (...args) => {
      writes++
      if (writes === 1 && fault === 'after commit') await complete(...args)
      if (writes === 1 && fault === 'cancel') await store.requestCancel(job.id)
      if (writes === 1 && fault === 'handoff') {
        await store.releaseInterruptedAttempt(args[0], args[1], args[2], args[3])
        await store.claimNextJob('other', 'new-token', new Date(Date.now() + 60000).toISOString(), 2)
      }
      if (fault === 'offline' || (writes === 1 && fault !== 'read')) disconnect()
      return complete(...args)
    }
    try {
      requestOptimizeJobProcessing()
      await waitFor(async () => reads >= (fault === 'offline' ? 3 : 2) && writes >= 1)
      await waitFor(async () => (await read(job.id))?.status === (fault === 'cancel' ? 'cancelled' : ['handoff','offline'].includes(fault) ? 'running' : 'succeeded'))
      expect(writes).toBe(fault === 'offline' ? 3 : fault === 'before commit' ? 2 : 1)
      expect((await read(job.id))?.attempt_count).toBe(fault === 'handoff' ? 2 : 1)
    } finally {
      delete process.env.OPTIMIZE_FORCE_WORKER_THREADS_FOR_TESTING
      delete process.env.OPTIMIZE_WORKER_ENTRY_FOR_TESTING
    }
  })

  it('persists worker-thread progress messages before completing the attempt', async () => {
    const store = createMemoryOptimizeJobStore()
    globalThis.__maaOptimizeJobStoreForTesting = store
    process.env.OPTIMIZE_FORCE_WORKER_THREADS_FOR_TESTING = '1'
    process.env.OPTIMIZE_WORKER_ENTRY_FOR_TESTING = resolve('server/test-fixtures/optimize-progress-worker.mjs')
    const job = await store.createJob(input())
    const observedContexts: Array<ReturnType<typeof getPerformanceContext>> = []
    const updateStage = store.updateAttemptStage
    const complete = store.completeAttempt
    store.updateAttemptStage = (...args) => {
      observedContexts.push(getPerformanceContext())
      return updateStage(...args)
    }
    store.completeAttempt = (...args) => {
      observedContexts.push(getPerformanceContext())
      return complete(...args)
    }

    requestOptimizeJobProcessing()
    await waitFor(async () => (await store.getJob(job.id))?.execution_stage === 'simulating_upgrades')
    await waitFor(async () => (await store.getJob(job.id))?.status === 'succeeded')

    await expect(store.getJob(job.id)).resolves.toMatchObject({
      status: 'succeeded',
      execution_stage: 'completed',
      result_json: { title: 'result' },
    })
    expect(observedContexts.length).toBeGreaterThanOrEqual(2)
    expect(observedContexts.every((context) => context.job_id === job.id && context.attempt_no === 1)).toBe(true)

    delete process.env.OPTIMIZE_FORCE_WORKER_THREADS_FOR_TESTING
    delete process.env.OPTIMIZE_WORKER_ENTRY_FOR_TESTING
  })

  it('applies the configured worker heap limit to spawned worker threads', async () => {
    const store = createMemoryOptimizeJobStore()
    globalThis.__maaOptimizeJobStoreForTesting = store
    process.env.OPTIMIZE_FORCE_WORKER_THREADS_FOR_TESTING = '1'
    process.env.OPTIMIZE_WORKER_ENTRY_FOR_TESTING = resolve('server/test-fixtures/optimize-heap-probe-worker.mjs')
    process.env.OPTIMIZE_WORKER_MAX_OLD_SPACE_MB = '512'
    const job = await store.createJob(input())
    try {
      requestOptimizeJobProcessing()
      await waitFor(async () => (await store.getJob(job.id))?.status === 'succeeded')
      const probe = JSON.parse(readFileSync('/tmp/optimize-heap-probe-result.json', 'utf8'))
      const heapLimitMb = Number(probe.heapLimitMb)
      expect(heapLimitMb).toBeGreaterThan(500)
      expect(heapLimitMb).toBeLessThan(900)
    } finally {
      delete process.env.OPTIMIZE_FORCE_WORKER_THREADS_FOR_TESTING
      delete process.env.OPTIMIZE_WORKER_ENTRY_FOR_TESTING
      delete process.env.OPTIMIZE_WORKER_MAX_OLD_SPACE_MB
    }
  })

  it('terminates and requeues unfinished work after the shutdown grace period', async () => {
    const store = globalThis.__maaOptimizeJobStoreForTesting!
    process.env.OPTIMIZE_FORCE_WORKER_THREADS_FOR_TESTING = '1'
    process.env.OPTIMIZE_WORKER_ENTRY_FOR_TESTING = resolve('server/test-fixtures/optimize-busy-worker.mjs')
    process.env.OPTIMIZE_JOB_HARD_TIMEOUT_MS = '1000'
    const job = await store.createJob({ ...input(), payload_json: { busyMs: 1_000 } })

    requestOptimizeJobProcessing()
    await waitFor(async () => (await store.getJob(job.id))?.status === 'running')
    await shutdownOptimizeJobProcessing(25)

    await expect(store.getJob(job.id)).resolves.toMatchObject({
      status: 'queued',
      failure_count: 0,
      worker_id: null,
      lock_token: null,
    })

    delete process.env.OPTIMIZE_FORCE_WORKER_THREADS_FOR_TESTING
    delete process.env.OPTIMIZE_WORKER_ENTRY_FOR_TESTING
    delete process.env.OPTIMIZE_JOB_HARD_TIMEOUT_MS
  })

  it('uses configured shared concurrency and preempts the youngest free attempts for all waiting paid work', async () => {
    await shutdownOptimizeJobProcessing(1_000)
    const store = createMemoryOptimizeJobStore()
    globalThis.__maaOptimizeJobStoreForTesting = store
    process.env.OPTIMIZE_FORCE_WORKER_THREADS_FOR_TESTING = '1'
    process.env.OPTIMIZE_WORKER_ENTRY_FOR_TESTING = resolve('server/test-fixtures/optimize-busy-worker.mjs')
    process.env.OPTIMIZE_WORKER_CONCURRENCY = '3'
    process.env.OPTIMIZE_GLOBAL_WORKER_CONCURRENCY = '3'
    process.env.OPTIMIZE_PAID_PREEMPT_GRACE_MS = '0'
    process.env.OPTIMIZE_JOB_HARD_TIMEOUT_MS = '10000'
    const olderFree = await store.createJob({ ...input(), priority: 0, source: 'free_preview', payload_json: { busyMs: 5_000 } })
    try {
      await initializeOptimizeJobProcessing()
      requestOptimizeJobProcessing()
      await waitFor(async () => (await store.getJob(olderFree.id))?.status === 'running')

      const newerFree = await store.createJob({ ...input(), priority: 0, source: 'free_preview', payload_json: { busyMs: 5_000 } })
      requestOptimizeJobProcessing()
      await waitFor(async () => (await store.getJob(newerFree.id))?.status === 'running')
      const newestFree = await store.createJob({ ...input(), priority: 0, source: 'free_preview', payload_json: { busyMs: 5_000 } })
      requestOptimizeJobProcessing()
      await waitFor(async () => (await store.getJob(newestFree.id))?.status === 'running')
      store.records.get(olderFree.id)!.started_at = '2026-08-29T00:00:00.000Z'
      store.records.get(newerFree.id)!.started_at = '2026-08-29T00:00:01.000Z'
      store.records.get(newestFree.id)!.started_at = '2026-08-29T00:00:02.000Z'

      const firstPaid = await store.createJob({ ...input(), priority: 10, source: 'account_profile', payload_json: { busyMs: 5_000 } })
      const secondPaid = await store.createJob({ ...input(), priority: 10, source: 'account_profile', payload_json: { busyMs: 5_000 } })
      requestOptimizeJobProcessing()
      await waitFor(async () => (await store.getJob(firstPaid.id))?.status === 'running'
        && (await store.getJob(secondPaid.id))?.status === 'running')

      await expect(store.getJob(olderFree.id)).resolves.toMatchObject({ status: 'running' })
      await expect(store.getJob(newerFree.id)).resolves.toMatchObject({ status: 'queued', failure_count: 0, started_at: null })
      await expect(store.getJob(newestFree.id)).resolves.toMatchObject({ status: 'queued', failure_count: 0, started_at: null })
      expect(getOptimizeJobProcessingState().activeAttempts).toBe(3)
    } finally {
      await shutdownOptimizeJobProcessing(0)
      delete process.env.OPTIMIZE_FORCE_WORKER_THREADS_FOR_TESTING
      delete process.env.OPTIMIZE_WORKER_ENTRY_FOR_TESTING
      delete process.env.OPTIMIZE_WORKER_CONCURRENCY
      delete process.env.OPTIMIZE_GLOBAL_WORKER_CONCURRENCY
      delete process.env.OPTIMIZE_PAID_PREEMPT_GRACE_MS
      delete process.env.OPTIMIZE_JOB_HARD_TIMEOUT_MS
    }
  })
})

function input(id = randomUUID()) {
  return {
    id,
    priority: 10,
    owner_key: `license:${randomUUID()}`,
    permission: 'growth',
    source: 'account_profile',
    payload_json: {
      version: 3,
      submittedAt: 1,
      operators: [{ id: 'op-1', name: 'Operator', own: true, elite: 2, rarity: 6 }],
      effectiveConfig: {
        layout: '243',
        desc: 'test',
        schedule_mode: 'maa',
        trading_stations_count: 2,
        manufacturing_stations_count: 4,
        product_requirements: {
          trading_stations: { lmd: 2 },
          manufacturing_stations: { pure_gold: 4 },
        },
      },
      scheduleUsageBase: {},
      activeProfileId: null,
      isPreviewProfile: false,
      isPreviewTrial: false,
      freeScheduleDecision: null,
      estimate: {
        estimated_duration_ms: 2_000,
        estimate_bucket: 'maa_plain',
        estimate_source: 'fallback_p95',
        estimate_sample_count: 0,
      },
      request: {
        include_upgrade_suggestions: false,
        upgrade_suggestions_allowed: false,
      },
      configPermission: 'growth',
      cdkUsageRef: null,
    },
  }
}

function scheduleResult(completedJobId: string) {
  return {
    author: 'test',
    title: 'result',
    description: 'result',
    buildingType: 2,
    planTimes: '8h',
    plans: [],
    raw_results: [],
    completedJobId,
  }
}

function fakePort(): OptimizerPort {
  return {
    version: OPTIMIZER_PORT_VERSION,
    executeSchedule: async (_payload, context) => executeSchedule(context) as Promise<never>,
    executeScenarioComparison: async () => ({} as never),
  }
}

async function waitFor(predicate: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 2_000
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise((resolveWait) => setTimeout(resolveWait, 10))
  }
  throw new Error('Timed out waiting for optimization job state.')
}
