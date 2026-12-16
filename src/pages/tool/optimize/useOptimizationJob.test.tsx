// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CreateOptimizationJobRequest, OptimizationJobSnapshot } from '../../../lib/optimization-contracts'
import type { OptimizeJobAccepted, OptimizeResult } from '../../../lib/types'
import { ApiError } from '../../../lib/api-client'
import { buildOptimizeJobStorageKey, readActiveOptimizeJob, writeActiveOptimizeJob } from './job-progress'
import type { ScheduleProgressState } from '../../../components/ScheduleProgress'
import { useOptimizationJob } from './useOptimizationJob'
import { toLegacyJobView } from './optimization-api'
import { publishLegacyOptimizationJobUpdate } from './optimization-job-events'

const mocks = vi.hoisted(() => ({
  fetchOptimizationJob: vi.fn(),
  submitOptimizationJob: vi.fn(),
  listener: null as ((event: {
    profileId: string
    jobId: string
    status: string
    kind: string
    at: number
  }) => void) | null,
}))

vi.mock('./optimization-api', async original => ({
  ...await original<typeof import('./optimization-api')>(),
  fetchOptimizationJobSnapshot: (...args: unknown[]) => mocks.fetchOptimizationJob(...args),
  submitOptimizationJob: (...args: unknown[]) => mocks.submitOptimizationJob(...args),
}))

vi.mock('./optimization-job-events', () => ({
  publishLegacyOptimizationJobUpdate: vi.fn(),
  subscribeOptimizationJobUpdates: (listener: typeof mocks.listener) => {
    mocks.listener = listener
    return () => { mocks.listener = null }
  },
  withOptimizationSubmissionLock: async (_profileId: string, operation: () => Promise<unknown>) => await operation(),
}))

const accepted: OptimizeJobAccepted = {
  job_id: 'job-cancelled',
  status: 'queued',
  priority: 'standard',
  priority_label: '普通队列',
  queue_position: 5,
  submitted_at: '2026-07-10T00:00:00.000Z',
  poll_after_ms: 10_000,
  estimated_duration_ms: 10_000,
  estimate_bucket: 'maa_plain',
  estimate_source: 'fallback_p95',
  estimate_sample_count: 0,
  estimated_remaining_ms: 50_000,
  estimated_total_ms: 50_000,
  estimate_phase: 'queued',
  estimate_updated_at: '2026-07-10T00:00:00.000Z',
  calculation_stage: null,
  calculation_stage_updated_at: null,
  upgrade_suggestions_requested: false,
  upgrade_suggestions_allowed: false,
}

const running = {
  id: accepted.job_id, kind: 'schedule', source: 'account_profile', status: 'running',
  priority: { kind: 'standard', label: '普通队列' }, queuePosition: null, pollAfterMs: 1500,
  timestamps: { submittedAt: accepted.submitted_at },
  estimate: { durationMs: 10000, bucket: 'maa_plain', source: 'fallback_p95', sampleCount: 0,
    remainingMs: 10000, totalMs: 10000, phase: 'running', updatedAt: accepted.submitted_at },
  executionPhase: 'executing', calculationStage: null, upgradeSuggestions: { requested: false, allowed: false },
  attemptCount: 1, failureCount: 0, cancellationRequested: false, canCancel: true, canRetry: false,
} satisfies OptimizationJobSnapshot

const cancelled = {
  ...running, status: 'cancelled', cancellationRequested: true, executionPhase: 'terminal',
  estimate: { ...running.estimate, phase: 'cancelled', remainingMs: null, totalMs: null },
  error: { message: '任务已由用户取消。', code: 'cancelled_by_user', retryable: true, recoveryAction: 'retry',
    attemptCount: 1, supportReference: 'OPT-CANCEL' },
} satisfies OptimizationJobSnapshot

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-07-10T00:00:00.000Z'))
  window.sessionStorage.clear()
  mocks.fetchOptimizationJob.mockReset().mockResolvedValue(cancelled)
  mocks.submitOptimizationJob.mockReset()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.clearAllMocks()
  vi.restoreAllMocks()
  mocks.listener = null
})

describe('useOptimizationJob connection recovery', () => {
  it('backs off unchanged versions and immediately restores the server interval for a new stage', async () => {
    mocks.fetchOptimizationJob.mockResolvedValueOnce(running).mockResolvedValueOnce(running)
      .mockResolvedValueOnce({ ...running, calculationStage: 'formatting_result' })
    const { result } = renderHook(() => useOptimizationJob({
      profileId: 'profile-1', orderHash: 'order-1', progressRef: { current: null }, setProgress: vi.fn(),
    }))
    const completion = expect(result.current.pollOptimizationJob(toLegacyJobView(running), 'active', 'generate', '同步失败')).rejects.toMatchObject({ status: 'cancelled' })
    await act(async () => { await vi.advanceTimersByTimeAsync(5999) })
    expect(mocks.fetchOptimizationJob).toHaveBeenCalledTimes(2)
    expect(publishLegacyOptimizationJobUpdate).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(1501) })
    await completion
    expect(mocks.fetchOptimizationJob).toHaveBeenCalledTimes(4)
  })

  it('continues retry backoff and keeps the poll token across a restored session', async () => {
    const restored = { ...accepted, poll_after_ms: 500, poll_token: 'test-poll' }
    writeActiveOptimizeJob('active', restored, {
      jobId: restored.job_id, mode: 'generate', startedAt: Date.now(), connectionStatus: 'reconnecting', consecutivePollFailures: 2,
    } as ScheduleProgressState)
    mocks.fetchOptimizationJob.mockRejectedValueOnce(new TypeError('offline'))
    const { result } = renderHook(() => useOptimizationJob({
      profileId: 'profile-1', orderHash: 'order-1', progressRef: { current: null }, setProgress: vi.fn(),
    }))
    const completion = expect(result.current.pollOptimizationJob(restored, 'active', 'generate', '同步失败')).rejects.toMatchObject({ status: 'cancelled' })
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
    expect(readActiveOptimizeJob('active')?.progress?.consecutivePollFailures).toBe(3)
    await act(async () => { await vi.advanceTimersByTimeAsync(6000) })
    await completion
    expect(mocks.fetchOptimizationJob).toHaveBeenLastCalledWith(restored.job_id, '同步失败', 'test-poll', expect.any(AbortSignal))
  })

  it.each(['succeeded', 'failed'] as const)('keeps the active progress through transient failures until the job %s', async (status) => {
    const active = { ...running, pollAfterMs: 500, calculationStage: 'generating_schedule' }
    const generated = { upgrade_suggestions: [] } as unknown as OptimizeResult
    const terminal = status === 'succeeded'
      ? { ...active, status, estimate: { ...active.estimate, phase: 'completed' }, result: generated }
      : { ...cancelled, status, estimate: { ...active.estimate, phase: 'failed' }, error: { ...cancelled.error, message: '计算失败', code: 'OPTIMIZATION_FAILED' } }
    const failures = [
      new ApiError('Network request failed.', 0, { code: 'network_error' }, ''),
      new ApiError('Request timed out.', 0, { code: 'request_timeout' }, ''),
      new ApiError('Request was cancelled.', 0, { code: 'request_aborted' }, ''),
      new ApiError('Expected a JSON response.', 200, { code: 'invalid_response' }, ''),
      new ApiError('Service unavailable.', 503, null, ''),
    ]
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    mocks.submitOptimizationJob.mockResolvedValue({ ...accepted, poll_after_ms: 500 })
    mocks.fetchOptimizationJob.mockReset().mockResolvedValueOnce(active)
    for (const error of failures) mocks.fetchOptimizationJob.mockRejectedValueOnce(error)
    mocks.fetchOptimizationJob.mockResolvedValueOnce(active).mockResolvedValueOnce(terminal)
    const progressRef = { current: null as ScheduleProgressState | null }
    const { result } = renderHook(() => useOptimizationJob({
      profileId: 'profile-1', orderHash: 'order-1', progressRef, setProgress: vi.fn(),
    }))
    const storageKey = buildOptimizeJobStorageKey('profile-1', 'order-1', 'signature-1', 'generate')
    let polling!: Promise<OptimizeResult>
    let settled = false
    await act(async () => {
      polling = result.current.runOptimizationJob({} as CreateOptimizationJobRequest, 'generate', '同步任务失败', 'signature-1')
      void polling.then(() => { settled = true }, () => { settled = true })
    })
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
    const lastSuccessfulSyncAt = progressRef.current?.lastSuccessfulSyncAt
    for (const [index, delay] of [500, 1_000, 2_000, 4_000, 8_000].entries()) {
      await act(async () => { await vi.advanceTimersByTimeAsync(delay) })
      expect(settled).toBe(false)
      expect(progressRef.current).toMatchObject({
        jobId: accepted.job_id, queueStatus: 'running', calculationStage: 'generating_schedule',
        connectionStatus: 'reconnecting', consecutivePollFailures: index + 1, lastSuccessfulSyncAt,
      })
      expect(readActiveOptimizeJob(storageKey)?.progress).toMatchObject({ connectionStatus: 'reconnecting' })
    }
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(progressRef.current).toMatchObject({ connectionStatus: 'connected', consecutivePollFailures: 0 })
    expect(progressRef.current!.lastSuccessfulSyncAt).toBeGreaterThan(lastSuccessfulSyncAt!)
    const completion = status === 'succeeded'
      ? expect(polling).resolves.toBe(generated)
      : expect(polling).rejects.toMatchObject({ status: 'failed', code: 'OPTIMIZATION_FAILED' })
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
    await completion
    expect(mocks.submitOptimizationJob).toHaveBeenCalledOnce()
    expect(readActiveOptimizeJob(storageKey)).toBeNull()
    expect(mocks.listener).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('useOptimizationJob cancellation synchronization', () => {
  it.each(['unmount', 'switch profile'])('stops a new job polling loop on %s while retaining the resumable job', async (action) => {
    mocks.submitOptimizationJob.mockResolvedValue(accepted)
    const progressRef = { current: null as ScheduleProgressState | null }
    const { result, unmount, rerender } = renderHook(({ profileId }) => useOptimizationJob({
      profileId, orderHash: 'order-1', progressRef, setProgress: vi.fn(),
    }), { initialProps: { profileId: 'profile-1' } })
    let polling!: Promise<unknown>
    await act(async () => {
      polling = result.current.runOptimizationJob({} as CreateOptimizationJobRequest, 'generate', '同步任务失败', 'signature-1')
      await Promise.resolve()
    })
    const rejected = expect(polling).rejects.toMatchObject({ name: 'OptimizeJobPollCancelledError' })
    expect(mocks.listener).not.toBeNull()

    if (action === 'unmount') unmount()
    else rerender({ profileId: 'profile-2' })
    await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    await rejected

    expect(mocks.fetchOptimizationJob).not.toHaveBeenCalled()
    expect(mocks.listener).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
    expect(readActiveOptimizeJob(buildOptimizeJobStorageKey('profile-1', 'order-1', 'signature-1', 'generate'))?.job.job_id).toBe(accepted.job_id)
  })

  it('persists a submission accepted after unmount without starting another polling loop', async () => {
    let accept!: (job: OptimizeJobAccepted) => void
    mocks.submitOptimizationJob.mockImplementation(() => new Promise<OptimizeJobAccepted>((resolve) => { accept = resolve }))
    const { result, unmount } = renderHook(() => useOptimizationJob({
      profileId: 'profile-1', orderHash: 'order-1',
      progressRef: { current: null }, setProgress: vi.fn(),
    }))
    const running = result.current.runOptimizationJob({} as CreateOptimizationJobRequest, 'generate', '同步任务失败', 'signature-1')
    const rejected = expect(running).rejects.toMatchObject({ name: 'OptimizeJobPollCancelledError' })
    unmount()
    accept(accepted)
    await rejected
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })

    expect(readActiveOptimizeJob(buildOptimizeJobStorageKey('profile-1', 'order-1', 'signature-1', 'generate'))?.job.job_id).toBe(accepted.job_id)
    expect(mocks.listener).toBeNull()
    expect(mocks.fetchOptimizationJob).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('aborts an in-flight poll request and releases its subscription on unmount', async () => {
    let signal!: AbortSignal
    mocks.fetchOptimizationJob.mockImplementation((_id, _message, _token, requestSignal: AbortSignal) => {
      signal = requestSignal
      return new Promise((_resolve, reject) => {
        requestSignal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
      })
    })
    const { result, unmount } = renderHook(() => useOptimizationJob({
      profileId: 'profile-1', orderHash: 'order-1',
      progressRef: { current: null }, setProgress: vi.fn(),
    }))
    const polling = result.current.pollOptimizationJob({ ...accepted, poll_after_ms: 500 }, 'active-job-key', 'generate', '同步任务失败')
    const rejected = expect(polling).rejects.toMatchObject({ name: 'OptimizeJobPollCancelledError' })
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
    expect(signal.aborted).toBe(false)
    unmount()
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    await rejected

    expect(signal.aborted).toBe(true)
    expect(mocks.listener).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('wakes polling and exposes cancelled progress after a task-center broadcast', async () => {
    const progressRef = { current: null as ScheduleProgressState | null }
    const setProgress = vi.fn()
    const { result } = renderHook(() => useOptimizationJob({
      profileId: 'profile-1',
      orderHash: 'order-1',
      progressRef,
      setProgress,
    }))

    let polling!: Promise<unknown>
    act(() => {
      polling = result.current.pollOptimizationJob(
        accepted,
        'active-job-key',
        'generate',
        '同步任务失败',
      )
    })
    const rejected = expect(polling).rejects.toMatchObject({ status: 'cancelled' })

    expect(mocks.fetchOptimizationJob).not.toHaveBeenCalled()
    act(() => {
      mocks.listener?.({
        profileId: 'profile-1',
        jobId: accepted.job_id,
        status: 'cancelled',
        kind: 'schedule',
        at: Date.now(),
      })
      vi.advanceTimersByTime(250)
    })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    await rejected
    expect(mocks.fetchOptimizationJob).toHaveBeenCalledTimes(1)
    expect(progressRef.current).toMatchObject({
      jobId: accepted.job_id,
      estimatePhase: 'cancelled',
      cancellationRequested: true,
      executionPhase: 'terminal',
    })
    expect(setProgress).toHaveBeenLastCalledWith(expect.objectContaining({ estimatePhase: 'cancelled' }))
    expect(mocks.listener).toBeNull()
  })
})
