import { expect, it, vi } from 'vitest'
import { simulateQueue, type OptimizeQueueCapacityJob } from './optimize-queue-schedule'

vi.mock('../optimize-job-config', () => ({ getOptimizeGlobalWorkerConcurrency: () => 3, getOptimizeJobHardTimeoutMs: () => 1_800_000 }))

const queued: OptimizeQueueCapacityJob = {
  id: 'next', owner_key: 'next', status: 'queued', priority: 0, estimated_duration_ms: 60_000,
  started_at: null, created_at: new Date(0), next_attempt_at: null, commercial_user: null, prioritized_streak: 0,
}
const running = ['a', 'b', 'c'].map(id => ({ ...queued, id, owner_key: id, status: 'running' as const, started_at: new Date(0) }))

it.each([1, 3])('keeps admission conservative without displaying a timeout as waiting time (%i slots)', registeredConcurrency => {
  const simulate = (now: number) => simulateQueue([...running, queued], now, { registeredConcurrency })
  expect(simulate(59_999).estimates.get('next')?.estimatedWaitMs).toBe(1_000)
  for (const now of [60_000, 60_001, 120_000]) {
    const { estimates, waitMs } = simulate(now)
    expect(estimates.get('next')).toEqual({ queuePosition: 1, estimatedWaitMs: null })
    expect(waitMs).toBeGreaterThanOrEqual(1_800_000 - now)
  }
})

it('retains an independent free slot but hides waits behind an overdue owner', () => {
  const estimate = (owner_key: string) => simulateQueue([running[0], { ...queued, owner_key }], 60_000).estimates.get('next')
  expect(estimate('other')?.estimatedWaitMs).toBe(0)
  expect(estimate('a')?.estimatedWaitMs).toBeNull()
})
