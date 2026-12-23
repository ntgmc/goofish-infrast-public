// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import type { OptimizeJobAccepted, OptimizeJobStatusResponse } from '../../../lib/types'
import { ApiError } from '../../../lib/api-client'
import { buildOptimizeJobStorageKey, clearOptimizeSubmissionKey, getOrCreateOptimizeSubmissionKey, isActiveOptimizeJob, isRetryableOptimizePollError, mergeOptimizeJobProgress, OPTIMIZE_POLL_REQUEST_TIMEOUT_MS, readActiveOptimizeJob, waitForOptimizePoll, writeActiveOptimizeJob } from './job-progress'
import { getOptimizePollRetryDelayMs } from '../../../lib/optimize-poll'

const accepted: OptimizeJobAccepted = {
  job_id: 'job-1',
  status: 'queued',
  priority: 'standard',
  priority_label: '普通队列',
  queue_position: 1,
  submitted_at: '2026-07-10T00:00:00.000Z',
  poll_after_ms: 1_000,
  estimated_duration_ms: 10_000,
  estimate_bucket: 'maa_plain',
  estimate_source: 'fallback_p95',
  estimate_sample_count: 0,
  estimated_remaining_ms: 10_000,
  estimated_total_ms: 10_000,
  estimate_phase: 'queued',
  estimate_updated_at: '2026-07-10T00:00:00.000Z',
  calculation_stage: null,
  calculation_stage_updated_at: null,
  upgrade_suggestions_requested: true,
  upgrade_suggestions_allowed: true,
  billing: {
    status: 'reserved',
    billing_kind: 'metered_personal',
    pricing_version: '2026-08-09-v4',
    list_price: '1000.00',
    tier: null,
    discount_bps: 0,
    charge: '1000.00',
  },
}

describe('optimization job persistence', () => {
  beforeEach(() => window.sessionStorage.clear())

  it('uses the v2 key and restores active jobs', () => {
    const key = buildOptimizeJobStorageKey('profile-1', 'order', 'signature', 'generate')
    expect(key.startsWith('maa-optimize-job-v2:')).toBe(true)
    writeActiveOptimizeJob(key, accepted)
    expect(readActiveOptimizeJob(key)?.job.job_id).toBe('job-1')
  })

  it('ignores malformed and legacy records', () => {
    const key = buildOptimizeJobStorageKey('profile-1', 'order', 'signature', 'generate')
    window.sessionStorage.setItem(key, JSON.stringify(accepted))
    expect(readActiveOptimizeJob(key)).toBeNull()
    window.sessionStorage.setItem(key, '{broken')
    expect(readActiveOptimizeJob(key)).toBeNull()
  })

  it('ignores another job’s progress and refuses to resume a stored terminal job', () => {
    const progress = mergeOptimizeJobProgress(null, accepted, 'generate', Date.now())
    writeActiveOptimizeJob('active', { ...accepted, job_id: 'other' }, progress)
    expect(readActiveOptimizeJob('active')?.progress).toBeUndefined()
    window.sessionStorage.setItem('active', JSON.stringify({ version: 2, job: { ...accepted, status: 'succeeded' } }))
    expect(readActiveOptimizeJob('active')).toBeNull()
  })

  it('removes terminal jobs instead of persisting them', () => {
    const key = buildOptimizeJobStorageKey('profile-1', 'order', 'signature', 'generate')
    writeActiveOptimizeJob(key, accepted)
    writeActiveOptimizeJob(key, { ...accepted, status: 'failed', error: 'failed' } as OptimizeJobStatusResponse)
    expect(window.sessionStorage.getItem(key)).toBeNull()
  })
})

describe('optimization poll errors', () => {
  it.each([
    new ApiError('Network request failed.', 0, { code: 'network_error' }, ''),
    new ApiError('Request timed out.', 0, { code: 'request_timeout' }, ''),
    new ApiError('Request was cancelled.', 0, { code: 'request_aborted' }, ''),
    new ApiError('Expected a JSON response.', 200, { code: 'invalid_response' }, ''),
    new ApiError('Empty response.', 204, { code: 'invalid_response' }, ''),
    ...[408, 425, 429, 500, 502, 503, 504].map((status) => new ApiError('Unavailable', status, null, '')),
    new TypeError('Failed to fetch'),
    new DOMException('Aborted', 'AbortError'),
  ])('retries transient poll failures: %s', (error) => {
    expect(isRetryableOptimizePollError(error)).toBe(true)
  })

  it.each([400, 401, 403, 404, 409, 422])('stops polling on HTTP %s', (status) => {
    expect(isRetryableOptimizePollError(new ApiError('Rejected', status, null, ''))).toBe(false)
  })
})

describe('optimization progress mapping', () => {
  it('preserves stage progress through polling and storage without counting queue time as calculation', () => {
    const now = Date.parse(accepted.submitted_at)
    const queued = mergeOptimizeJobProgress(null, accepted, 'generate', now)
    const queuedLater = mergeOptimizeJobProgress(queued, accepted, 'generate', now + 60_000)
    expect(queuedLater.percentFloor).toBe(0)
    const runningJob = {
      ...accepted,
      status: 'running' as const,
      estimate_phase: 'running' as const,
      calculation_stage: 'generating_schedule' as const,
      calculation_stage_updated_at: new Date(now + 60_000).toISOString(),
    }
    const running = mergeOptimizeJobProgress(queuedLater, runningJob, 'generate', now + 60_000)
    expect(running.estimatedRemainingMs).toBe(10_000)
    const updated = mergeOptimizeJobProgress(running, runningJob, 'generate', now + 90_000)
    expect(updated.percentFloor).toBeGreaterThan(18)
    expect(updated.percentFloor).toBeLessThan(68)
    const key = buildOptimizeJobStorageKey('profile', '', 'signature', 'generate')
    writeActiveOptimizeJob(key, runningJob, updated)
    const restored = readActiveOptimizeJob(key)!
    const resumed = mergeOptimizeJobProgress(restored.progress, runningJob, 'generate', now + 90_000)
    expect(resumed.percentFloor).toBe(updated.percentFloor)
  })

  it('honors retry waits even after an overdue attempt, then resumes with a fresh estimate', () => {
    const now = Date.parse(accepted.submitted_at)
    const running = { ...accepted, status: 'running' as const, started_at: accepted.submitted_at }
    const previous = mergeOptimizeJobProgress(null, { ...running, estimate_phase: 'overdue' }, 'generate', now)
    const waiting = mergeOptimizeJobProgress(previous, {
      ...accepted, execution_phase: 'retry_wait', started_at: accepted.submitted_at, attempt_count: 1,
      service_unavailable: true, estimated_remaining_ms: null, estimated_total_ms: null,
    }, 'generate', now + 30_000)
    expect(waiting).toMatchObject({ queueStatus: 'queued', estimatePhase: 'queued', serviceUnavailable: true,
      estimatedRemainingMs: null, estimatedTotalMs: null, executionPhase: 'retry_wait' })
    const resumed = mergeOptimizeJobProgress(waiting, { ...running, estimate_phase: 'running' }, 'generate', now + 40_000)
    expect(resumed.estimatePhase).toBe('running')
    expect(resumed.estimatedRemainingMs).toBe(10_000)
    expect(resumed.serviceUnavailable).toBeFalsy()
  })

  it('uses a slow-network timeout and bounded retry jitter', () => {
    expect(OPTIMIZE_POLL_REQUEST_TIMEOUT_MS).toBe(20_000)
    expect(getOptimizePollRetryDelayMs(1, () => 0)).toBe(800)
    expect(getOptimizePollRetryDelayMs(1, () => 1)).toBe(1_200)
    expect(getOptimizePollRetryDelayMs(99, () => 0.5)).toBe(10_000)
  })

  it('preserves license poll credentials and every queue priority', () => {
    const key = buildOptimizeJobStorageKey('', 'order', 'signature', 'generate')
    for (const priority of ['priority_coupon', 'paid', 'analysis', 'standard'] as const) {
      writeActiveOptimizeJob(key, { ...accepted, priority, poll_token: 'poll-secret' })
      expect(readActiveOptimizeJob(key)?.job).toMatchObject({ priority, poll_token: 'poll-secret' })
    }
  })

  it('reuses an unknown-outcome submission key until acceptance or request change', () => {
    const key = buildOptimizeJobStorageKey('', 'order', 'signature', 'generate')
    const quick = { config: { calculation_mode: 'quick' }, includeUpgradeSuggestions: false }
    const standard = { ...quick, config: {} }
    const first = getOrCreateOptimizeSubmissionKey(key, quick)
    expect(getOrCreateOptimizeSubmissionKey(key, structuredClone(quick))).toBe(first)
    const changed = getOrCreateOptimizeSubmissionKey(key, standard)
    expect(changed).not.toBe(first)
    const training = { ...standard, includeUpgradeSuggestions: true }
    const withTraining = getOrCreateOptimizeSubmissionKey(key, training)
    expect(withTraining).not.toBe(changed)
    clearOptimizeSubmissionKey(key)
    expect(getOrCreateOptimizeSubmissionKey(key, training)).not.toBe(withTraining)
  })

  it('keeps active state and maps server estimates', () => {
    expect(isActiveOptimizeJob(accepted)).toBe(true)
    const progress = mergeOptimizeJobProgress(null, accepted, 'generate', Date.parse(accepted.submitted_at))
    expect(progress.jobId).toBe('job-1')
    expect(progress.queueStatus).toBe('queued')
    expect(progress.estimatedRemainingMs).toBe(10_000)
    expect(progress.billing).toMatchObject({ status: 'reserved', charge: '1000.00' })
  })

  it('maps the persisted history result id from a successful job', () => {
    const progress = mergeOptimizeJobProgress(null, {
      ...accepted,
      status: 'succeeded',
      history_result_id: 'history-1',
      queue_position: null,
      estimated_remaining_ms: 0,
      estimate_phase: 'completed',
    } as OptimizeJobStatusResponse, 'generate', Date.parse(accepted.submitted_at))

    expect(progress.historyResultId).toBe('history-1')
  })

  it('wakes a long poll when an external terminal update arrives', async () => {
    let shouldRefresh = true
    await expect(waitForOptimizePoll(10_000, undefined, () => {
      const current = shouldRefresh
      shouldRefresh = false
      return current
    })).resolves.toBeUndefined()
  })

  it('maps cancellation over a previously overdue progress state', () => {
    const now = Date.parse('2026-07-10T00:01:00.000Z')
    const overdue = {
      ...mergeOptimizeJobProgress(null, accepted, 'generate', now),
      estimatePhase: 'overdue' as const,
      estimatedRemainingMs: null,
      observedRunning: true,
      queueStatus: 'running' as const,
    }
    const cancelled = mergeOptimizeJobProgress(overdue, {
      ...accepted,
      status: 'cancelled',
      queue_position: null,
      estimated_remaining_ms: null,
      estimated_total_ms: null,
      estimate_phase: 'cancelled',
      cancellation_requested: true,
      execution_phase: 'terminal',
      error: '任务已由用户取消。',
      error_code: 'cancelled_by_user',
      error_retryable: true,
      recovery_action: 'retry',
      support_reference: 'OPT-CANCEL',
    } as OptimizeJobStatusResponse, 'generate', now)

    expect(cancelled).toMatchObject({
      jobId: 'job-1',
      estimatePhase: 'cancelled',
      estimatedRemainingMs: null,
      cancellationRequested: true,
      executionPhase: 'terminal',
    })
  })

  it('maps the persisted calculation stage and suggestion intent', () => {
    const progress = mergeOptimizeJobProgress(null, {
      ...accepted,
      status: 'running',
      estimate_phase: 'running',
      calculation_stage: 'simulating_upgrades',
      calculation_stage_updated_at: '2026-07-10T00:00:03.000Z',
    } as OptimizeJobStatusResponse, 'generate', Date.parse('2026-07-10T00:00:03.000Z'))

    expect(progress).toMatchObject({
      calculationStage: 'simulating_upgrades',
      calculationStageUpdatedAt: '2026-07-10T00:00:03.000Z',
      upgradeSuggestionsRequested: true,
      upgradeSuggestionsAllowed: true,
    })
  })
})
