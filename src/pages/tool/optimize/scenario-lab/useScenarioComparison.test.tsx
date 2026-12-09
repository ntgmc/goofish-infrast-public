// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apiJson } from '../../../../lib/api-client'
import type { ScenarioComparisonFactors, ScenarioComparisonResult } from '../../../../lib/scenario-comparison'
import type { LicenseConfig } from '../../../../lib/types'
import { restoreScenarioComparisonJob, useScenarioComparison } from './useScenarioComparison'

vi.mock('../../../../lib/api-client', () => ({ apiJson: vi.fn() }))

const PROFILE_A_FACTORS: ScenarioComparisonFactors = {
  layouts: [{ layout: '153', plans: [{ trading: { lmd: 1, orundum: 0 }, manufacturing: { pureGold: 2, battleRecord: 3, originiumShard: 0 } }] }],
  maaSchedules: ['variable'],
  includeRotation: false,
  droneStrategies: ['lmd'],
}

const PROFILE_B_FACTORS: ScenarioComparisonFactors = {
  layouts: [{ layout: '333', plans: [{ trading: { lmd: 2, orundum: 1 }, manufacturing: { pureGold: 1, battleRecord: 1, originiumShard: 1 } }] }],
  maaSchedules: ['8x3'],
  includeRotation: true,
  droneStrategies: ['auto'],
}

afterEach(() => {
  cleanup()
  window.sessionStorage.clear()
  vi.mocked(apiJson).mockReset()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('useScenarioComparison', () => {
  it('opens historical results while mounted, ignores other profiles and discards superseded responses', async () => {
    const historicalResult: ScenarioComparisonResult = {
      goal: { metrics: ['experience'], priority: 'experience' },
      kind: 'scenario_comparison', scenarioCount: 0, screeningCount: 0, verifiedCount: 0, failedCount: 0,
      rawCombinationCount: 0, skipped: [], points: [], frontierScenarioIds: [], warnings: [],
      frontierBasis: 'fast_top_3_per_actual_operation_cost_then_layout_aware_verification',
      buildMeta: { frontend_version: 'test', backend_version: 'test', data_version: 'test', generated_at: '2026-07-10T00:00:00.000Z', source_summary: '' },
    }
    let finishOlderRequest!: (value: never) => void
    vi.mocked(apiJson).mockImplementationOnce(() => new Promise((resolve) => { finishOlderRequest = resolve }))
      .mockResolvedValueOnce({ id: 'history-newer', status: 'succeeded', result: historicalResult } as never)
    const options = { profileId: 'profile-history', operators: [], config: {} as LicenseConfig }
    const { result, unmount } = renderHook(() => useScenarioComparison(options))

    act(() => restoreScenarioComparisonJob('another-profile', 'unrelated'))
    expect(apiJson).not.toHaveBeenCalled()
    act(() => restoreScenarioComparisonJob(options.profileId, 'history-older'))
    expect(result.current.loading).toBe(true)
    act(() => restoreScenarioComparisonJob(options.profileId, 'history-newer'))
    await waitFor(() => expect(result.current.result).toEqual(historicalResult))
    expect(result.current.loading).toBe(false)
    expect(result.current.resultGoal).toEqual(historicalResult.goal)

    await act(async () => finishOlderRequest({ id: 'history-older', status: 'succeeded', result: { ...historicalResult, warnings: ['older'] } } as never))
    expect(result.current.job?.id).toBe('history-newer')
    expect(result.current.result).toEqual(historicalResult)
    expect(vi.mocked(apiJson).mock.calls.map(([url]) => url)).toEqual([
      '/api/optimization/jobs/history-older', '/api/optimization/jobs/history-newer',
    ])
    unmount()
    const reopened = renderHook(() => useScenarioComparison(options))
    expect(reopened.result.current.result).toEqual(historicalResult)
    expect(apiJson).toHaveBeenCalledTimes(2)
  })

  it('includes the confirmed goal in the durable calculation request', async () => {
    vi.mocked(apiJson).mockRejectedValueOnce(new Error('Connection lost'))
    const { result } = renderHook(() => useScenarioComparison({ profileId: 'goal-profile', operators: [], config: {} as LicenseConfig }))
    const goal = { metrics: ['experience'] as const, priority: 'experience' as const }
    await act(async () => result.current.run(false, null, { ...goal, metrics: [...goal.metrics] }))
    expect(apiJson).toHaveBeenCalledWith('/api/optimization/jobs', expect.objectContaining({ json: expect.objectContaining({ goal }) }))
    const stored = JSON.parse(sessionStorage.getItem('maa:scenario-lab:v2:goal-profile')!)
    expect(JSON.parse(stored.pendingSubmission.requestJson).goal).toEqual(goal)
  })

  it('clears the previous failed task before a new submission is rejected', async () => {
    vi.mocked(apiJson).mockResolvedValueOnce({
      id: 'previous-failure', kind: 'scenario_comparison', status: 'failed', pollAfterMs: 1000,
      timestamps: { submittedAt: '2026-11-16T00:00:00Z' }, estimate: { phase: 'failed' }, priority: { kind: 'analysis' },
      error: { message: '优化计算失败', supportReference: 'OPT-PREVIOUS' },
    } as never).mockRejectedValueOnce(new Error('权限不足，请检查档案权益'))
    const { result } = renderHook(() => useScenarioComparison({ profileId: 'profile-retry', operators: [], config: {} as LicenseConfig }))
    act(() => restoreScenarioComparisonJob('profile-retry', 'previous-failure'))
    await waitFor(() => expect(result.current.error).toBe('优化计算失败 (OPT-PREVIOUS)'))
    expect(result.current.job?.id).toBe('previous-failure')
    await act(async () => result.current.run())
    expect(result.current.error).toBe('权限不足，请检查档案权益')
    expect(result.current.job).toBeNull()
    expect(result.current.loading).toBe(false)
  })

  it.each(['unmount', 'switch profile'])('stops a newly submitted scenario polling loop on %s', async (action) => {
    vi.useFakeTimers()
    const job = { id: 'scenario-new', kind: 'scenario_comparison', status: 'queued', pollAfterMs: 10_000,
      timestamps: { submittedAt: '2026-07-10T00:00:00.000Z' }, estimate: { phase: 'queued' }, priority: { kind: 'analysis' } }
    vi.mocked(apiJson).mockResolvedValueOnce({ job } as never).mockResolvedValue(job as never)
    const removeListener = vi.spyOn(window, 'removeEventListener')
    const { result, unmount, rerender } = renderHook(({ profileId }) => useScenarioComparison({
      profileId, operators: [], config: {} as LicenseConfig,
    }), { initialProps: { profileId: 'profile-new' } })
    let running!: Promise<void>
    await act(async () => {
      running = result.current.run()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    expect(apiJson).toHaveBeenCalledTimes(2)

    if (action === 'unmount') unmount()
    else rerender({ profileId: 'profile-next' })
    await act(async () => { await vi.advanceTimersByTimeAsync(250); await running })

    expect(apiJson).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
    expect(removeListener).toHaveBeenCalledWith('maa:optimization-jobs:v1', expect.any(Function))
    expect(JSON.parse(window.sessionStorage.getItem('maa:scenario-lab:v2:profile-new')!).activeJobId).toBe(job.id)
    if (action === 'switch profile') expect(result.current.progress).toBeNull()
  })

  it('retains a job accepted after unmount without restarting polling', async () => {
    vi.useFakeTimers()
    let accept!: (response: never) => void
    vi.mocked(apiJson).mockImplementationOnce(() => new Promise((resolve) => { accept = resolve }))
    const { result, unmount } = renderHook(() => useScenarioComparison({
      profileId: 'profile-pending', operators: [], config: {} as LicenseConfig,
    }))
    let running!: Promise<void>
    await act(async () => { running = result.current.run(); await Promise.resolve() })
    unmount()
    accept({ job: { id: 'scenario-late', status: 'queued' } } as never)
    await running
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })

    expect(apiJson).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
    expect(JSON.parse(window.sessionStorage.getItem('maa:scenario-lab:v2:profile-pending')!).activeJobId).toBe('scenario-late')
  })

  it('ignores the legacy unversioned session shape', () => {
    window.sessionStorage.setItem('maa:scenario-lab:profile-legacy', JSON.stringify({
      factors: { layouts: [], maaShiftHours: [6], includeRotation: false, droneStrategies: ['off'] },
    }))
    const { result } = renderHook(() => useScenarioComparison({
      profileId: 'profile-legacy',
      operators: [],
      config: {} as LicenseConfig,
    }))
    expect(result.current.factors).toMatchObject({ maaSchedules: ['variable', '8x3'] })
  })

  it('filters the retired two-shift MAA option from stored sessions', () => {
    window.sessionStorage.setItem('maa:scenario-lab:v2:profile-old-two-shift', JSON.stringify({
      factors: { ...PROFILE_A_FACTORS, maaSchedules: ['12x2'] },
    }))

    const { result } = renderHook(() => useScenarioComparison({
      profileId: 'profile-old-two-shift',
      operators: [],
      config: {} as LicenseConfig,
    }))

    expect(result.current.factors).toMatchObject({ maaSchedules: ['variable', '8x3'] })
  })

  it('clears a corrupted deep session shape and restores safe defaults', () => {
    const key = 'maa:scenario-lab:v2:profile-corrupt'
    window.sessionStorage.setItem(key, JSON.stringify({
      factors: { ...PROFILE_A_FACTORS, layouts: 'broken', droneStrategies: { includes: true } },
      activeJobId: 123,
      result: { kind: 'scenario_comparison' },
    }))

    const { result } = renderHook(() => useScenarioComparison({
      profileId: 'profile-corrupt',
      operators: [],
      config: {} as LicenseConfig,
    }))

    expect(result.current.factors).toMatchObject({
      layouts: [{ layout: '243' }],
      maaSchedules: ['variable', '8x3'],
      droneStrategies: ['auto'],
    })
    expect(window.sessionStorage.getItem(key)).toBeNull()
  })

  it.each([
    { stored: ['off'], expected: ['auto'] },
    { stored: ['off', 'auto', 'lmd'], expected: ['auto', 'lmd'] },
    { stored: ['off', 'inventory_balance'], expected: ['inventory_balance'] },
  ])('removes disabled drones from restored and submitted factors: $stored', async ({ stored, expected }) => {
    const key = 'maa:scenario-lab:v2:profile-old-drones'
    window.sessionStorage.setItem(key, JSON.stringify({
      factors: { ...PROFILE_A_FACTORS, droneStrategies: stored },
    }))
    vi.mocked(apiJson).mockRejectedValue(new TypeError('network lost'))
    const { result } = renderHook(() => useScenarioComparison({
      profileId: 'profile-old-drones', operators: [], config: {} as LicenseConfig,
    }))
    const expectedFactors = { ...PROFILE_A_FACTORS, droneStrategies: expected }
    expect(result.current.factors).toEqual(expectedFactors)

    await act(async () => result.current.run())

    expect(apiJson).toHaveBeenCalledWith('/api/optimization/jobs', expect.objectContaining({
      method: 'POST', json: expect.objectContaining({ factors: expectedFactors }),
    }))
    expect(JSON.parse(window.sessionStorage.getItem(key)!).factors).toEqual(expectedFactors)
  })

  it('preserves the previous account session and restores the next account factors', async () => {
    window.sessionStorage.setItem('maa:scenario-lab:v2:profile-a', JSON.stringify({ factors: PROFILE_A_FACTORS }))
    window.sessionStorage.setItem('maa:scenario-lab:v2:profile-b', JSON.stringify({ factors: PROFILE_B_FACTORS }))

    const { result, rerender } = renderHook(
      ({ profileId }) => useScenarioComparison({
        profileId,
        operators: [],
        config: {} as LicenseConfig,
      }),
      { initialProps: { profileId: 'profile-a' } },
    )

    expect(result.current.factors).toEqual(PROFILE_A_FACTORS)
    rerender({ profileId: 'profile-b' })

    await waitFor(() => expect(result.current.factors).toEqual(PROFILE_B_FACTORS))
    expect(window.sessionStorage.getItem('maa:scenario-lab:v2:profile-a')).toContain('"layout":"153"')
  })

  it('keeps cancelled task progress visible without reporting it as an error', async () => {
    window.sessionStorage.setItem('maa:scenario-lab:v2:profile-cancelled', JSON.stringify({
      factors: PROFILE_A_FACTORS,
      activeJobId: 'scenario-cancelled',
    }))
    vi.mocked(apiJson).mockResolvedValue({
      id: 'scenario-cancelled',
      kind: 'scenario_comparison',
      source: 'scenario_comparison',
      status: 'cancelled',
      priority: { kind: 'analysis', label: '高级分析' },
      queuePosition: null,
      pollAfterMs: 1_500,
      timestamps: {
        submittedAt: '2026-07-10T00:00:00.000Z',
        finishedAt: '2026-07-10T00:00:05.000Z',
        nextAttemptAt: null,
        cancelRequestedAt: '2026-07-10T00:00:05.000Z',
      },
      estimate: {
        durationMs: 90_000,
        bucket: 'scenario_comparison',
        source: 'fallback_p95',
        sampleCount: 0,
        remainingMs: null,
        totalMs: null,
        phase: 'cancelled',
        updatedAt: '2026-07-10T00:00:05.000Z',
      },
      executionPhase: 'terminal',
      attemptCount: 0,
      failureCount: 0,
      cancellationRequested: true,
      canCancel: false,
      canRetry: true,
      error: {
        code: 'cancelled_by_user',
        message: '任务已由用户取消。',
        retryable: true,
        recoveryAction: 'retry',
        attemptCount: 0,
        supportReference: 'OPT-CANCEL',
      },
    } as never)

    const { result } = renderHook(() => useScenarioComparison({
      profileId: 'profile-cancelled',
      operators: [],
      config: {} as LicenseConfig,
    }))

    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.error).toBeNull()
    expect(result.current.progress).toMatchObject({
      jobId: 'scenario-cancelled',
      estimatePhase: 'cancelled',
      executionPhase: 'terminal',
      cancellationRequested: true,
    })
  })

  it('reuses the pending idempotency key after an unknown submission outcome', async () => {
    vi.mocked(apiJson).mockRejectedValue(new TypeError('network lost'))
    const { result } = renderHook(() => useScenarioComparison({
      profileId: 'profile-pending',
      operators: [],
      config: {} as LicenseConfig,
    }))

    await act(async () => result.current.run())
    await act(async () => result.current.run())

    const first = new Headers(vi.mocked(apiJson).mock.calls[0]?.[1]?.headers).get('Idempotency-Key')
    const second = new Headers(vi.mocked(apiJson).mock.calls[1]?.[1]?.headers).get('Idempotency-Key')
    expect(first).toBeTruthy()
    expect(second).toBe(first)
  })
})
