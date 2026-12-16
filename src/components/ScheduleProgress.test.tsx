// @vitest-environment jsdom

import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ScheduleProgress, { type ScheduleProgressState } from './ScheduleProgress'
import { copy } from '../copy'

const NOW = new Date('2026-07-19T10:00:00.000Z').getTime()

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('ScheduleProgress motion', () => {
  it.each(['failed', 'cancelled'] as const)('freezes the displayed percentage when %s', async (estimatePhase) => {
    const progress = createProgress({ queueStatus: 'running', observedRunning: true, startedAt: NOW - 5_000 })
    const { rerender } = render(<ScheduleProgress progress={progress} />)
    const before = screen.getByRole('progressbar').getAttribute('aria-valuenow')
    rerender(<ScheduleProgress progress={{ ...progress, estimatePhase, lastUpdatedAt: NOW }} />)
    await act(async () => vi.advanceTimersByTimeAsync(10_000))
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', before)
  })

  it.each([
    { connectionStatus: 'reconnecting' as const },
    { executionPhase: 'retry_wait' as const },
    { cancellationRequested: true },
  ])('pauses activity feedback together with the meter for %j', async (patch) => {
    const progress = createProgress({ queueStatus: 'running', observedRunning: true, startedAt: NOW - 5_000 })
    const { rerender } = render(<ScheduleProgress progress={progress} />)
    const panel = screen.getByRole('region', { name: '排班生成任务状态' })
    const before = screen.getByRole('progressbar').getAttribute('aria-valuenow')
    expect(panel).toHaveAttribute('data-animating', 'true')

    rerender(<ScheduleProgress progress={{ ...progress, ...patch, lastUpdatedAt: NOW }} />)
    await act(async () => vi.advanceTimersByTimeAsync(5_000))
    expect(panel).toHaveAttribute('data-animating', 'false')
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', before)

    rerender(<ScheduleProgress progress={progress} />)
    expect(panel).toHaveAttribute('data-animating', 'true')
  })

  it('matches the V2 state symbol and active step to real lifecycle updates', () => {
    const progress = createProgress({ queueStatus: 'queued', estimatePhase: 'queued' })
    const view = render(<ScheduleProgress progress={progress} stageMotion />)
    const symbol = () => view.container.querySelector('.schedule-progress-symbol')!
    expect(symbol()).toHaveAttribute('data-state', 'queued')
    view.rerender(<ScheduleProgress progress={{ ...progress, queueStatus: 'running', calculationStage: 'generating_schedule' }} stageMotion />)
    expect(symbol()).toHaveAttribute('data-state', 'running')
    expect(screen.getByText(copy.common.components_ScheduleProgress_012).closest('li')).toHaveAttribute('data-state', 'active')
    view.rerender(<ScheduleProgress progress={{ ...progress, connectionStatus: 'reconnecting' }} stageMotion />)
    expect(symbol()).toHaveAttribute('data-state', 'reconnecting')
    for (const estimatePhase of ['failed', 'cancelled', 'completed'] as const) {
      view.rerender(<ScheduleProgress progress={{ ...progress, estimatePhase }} stageMotion />)
      expect(symbol()).toHaveAttribute('data-state', estimatePhase)
      if (estimatePhase === 'completed') expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100')
    }
  })

  it('reaches 100 and shows completion when only the completed phase arrives', async () => {
    const progress = createProgress({ observedRunning: true, estimatedRemainingMs: 0 })
    const { rerender } = render(<ScheduleProgress progress={progress} />)
    rerender(<ScheduleProgress progress={{ ...progress, estimatePhase: 'completed' }} />)
    await act(async () => vi.advanceTimersByTimeAsync(1_000))
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100')
    expect(screen.getByRole('status')).toHaveTextContent('排班方案已就绪')
    expect(screen.getByRole('region', { name: '排班生成任务状态' })).toHaveAttribute('data-animating', 'false')
  })

  it('resets the meter for a different job', () => {
    const { rerender } = render(<ScheduleProgress progress={createProgress({ jobId: 'first', percentFloor: 90 })} />)
    rerender(<ScheduleProgress progress={createProgress({ jobId: 'second' })} />)
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0')
  })

  it.each([
    ['start', 0, { startedAt: NOW, estimatedDurationMs: 10_000 }],
    ['running', 39, { startedAt: NOW - 5_000, estimatedDurationMs: 10_000, queueStatus: 'running', observedRunning: true }],
    ['complete', 100, { startedAt: NOW - 10_000, completedAt: NOW - 500, estimatedDurationMs: 10_000, estimatePhase: 'completed' }],
  ] as const)('reports a stable %s progress value', (_label, expected, patch) => {
    render(<ScheduleProgress progress={createProgress(patch)} />)

    const progressbar = screen.getByRole('progressbar')
    expect(progressbar).toHaveAttribute('aria-valuenow', String(expected))
    expect(progressbar.firstElementChild).toHaveClass('origin-left')
  })

  it('keeps submission at zero before the job is accepted', async () => {
    render(<ScheduleProgress progress={createProgress({ startedAt: NOW, estimatedDurationMs: 10_000 })} />)

    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0')

    await act(async () => vi.advanceTimersByTimeAsync(1_000))

    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0')
  })

  it('keeps the visible estimate and progressbar in sync from queue through failure', () => {
    const queued = createProgress({ queueStatus: 'queued', queuePosition: 3, estimatedRemainingMs: null })
    const { rerender } = render(<ScheduleProgress progress={queued} />)
    const bar = screen.getByRole('progressbar')
    expect(screen.getByText('前方还有 2 个任务，正在估算剩余时间。')).toBeInTheDocument()
    expect(bar).toHaveAttribute('aria-valuetext', expect.stringContaining('正在估算剩余时间'))

    rerender(<ScheduleProgress progress={{ ...queued, estimatedRemainingMs: 15_000 }} />)
    expect(screen.getByText('前方还有 2 个任务，排队和计算还需约 15 秒。')).toBeInTheDocument()
    expect(bar).toHaveAttribute('aria-valuetext', expect.stringContaining('排队和计算还需约 15 秒'))

    const running = createProgress({ queueStatus: 'running', observedRunning: true, estimatedRemainingMs: null })
    rerender(<ScheduleProgress progress={running} />)
    expect(screen.getByText('任务已开始执行，正在估算剩余时间。')).toBeInTheDocument()
    rerender(<ScheduleProgress progress={{ ...running, estimatePhase: 'failed' }} />)
    expect(screen.getByText('已结束')).toBeInTheDocument()
    expect(screen.queryByText('已取消')).not.toBeInTheDocument()
    expect(bar).toHaveAttribute('aria-valuetext', expect.stringContaining('任务未完成'))
    expect(bar.getAttribute('aria-valuetext')).not.toMatch(/已取消|估算中|正在估算/)
  })

  it('shows a cancelled queued task as a terminal state', () => {
    render(<ScheduleProgress progress={createProgress({
      startedAt: NOW - 5_000,
      jobId: 'cancelled-job',
      queueStatus: 'queued',
      queuePosition: null,
      observedRunning: false,
      estimatedRemainingMs: null,
      estimatedTotalMs: null,
      estimatePhase: 'cancelled',
      cancellationRequested: true,
      executionPhase: 'terminal',
    })} />)

    const panel = screen.getByLabelText('排班生成任务状态')
    expect(panel).toHaveAttribute('data-status', 'cancelled')
    expect(screen.getByText('任务已取消')).toBeInTheDocument()
    expect(screen.getByText('任务已在开始计算前取消，不会继续执行。')).toBeInTheDocument()
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuetext', expect.stringContaining('已取消'))
    expect(screen.getByText('已停止')).toBeInTheDocument()
    expect(screen.queryByText('正在取消任务')).not.toBeInTheDocument()
    expect(panel?.querySelector('[aria-current="step"]')).toBeNull()
  })

  it('keeps legacy billing snapshots out of visible task progress', () => {
    const billing = {
      billing_kind: 'metered_personal' as const,
      pricing_version: '2026-08-09-v4',
      list_price: '1000.00',
      tier: null,
      discount_bps: 0,
      charge: '1000.00',
    }
    const { rerender } = render(<ScheduleProgress progress={createProgress({ billing: { ...billing, status: 'reserved' } })} />)
    expect(screen.queryByText(/积分/)).not.toBeInTheDocument()

    rerender(<ScheduleProgress progress={createProgress({ completedAt: NOW, estimatePhase: 'completed', billing: { ...billing, status: 'settled' } })} />)
    expect(screen.queryByText(/积分/)).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('排班方案已就绪')

    rerender(<ScheduleProgress progress={createProgress({ estimatePhase: 'failed', billing: { ...billing, status: 'released' } })} />)
    expect(screen.queryByText(/积分/)).not.toBeInTheDocument()
    expect(screen.getByText('任务未完成')).toBeInTheDocument()
  })

  it('keeps the real suggestion stage visible even when the ETA percentage is above 92%', () => {
    render(<ScheduleProgress progress={createProgress({
      startedAt: NOW - 20_000,
      jobId: 'merged-job',
      queueStatus: 'running',
      observedRunning: true,
      estimatedRemainingMs: 0,
      estimatedTotalMs: 10_000,
      estimatePhase: 'overdue',
      estimateUpdatedAt: new Date(NOW).toISOString(),
      calculationStage: 'simulating_upgrades',
      calculationStageUpdatedAt: new Date(NOW - 10_000).toISOString(),
      upgradeSuggestionsRequested: true,
      upgradeSuggestionsAllowed: true,
    })} />)

    expect(screen.getByText('正在模拟优化建议')).toBeInTheDocument()
    expect(screen.getByText('计算优化建议')).toBeInTheDocument()
    expect(screen.getAllByRole('listitem')).toHaveLength(5)
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '66')
    expect(screen.queryByText('即将完成')).not.toBeInTheDocument()
  })

  it('advances within MAA baseline simulation instead of sticking at 91%', async () => {
    render(<ScheduleProgress progress={createProgress({
      startedAt: NOW - 60_000,
      jobId: 'merged-job',
      queueStatus: 'running',
      observedRunning: true,
      estimatedRemainingMs: 0,
      estimatedTotalMs: 10_000,
      estimatePhase: 'overdue',
      estimateUpdatedAt: new Date(NOW).toISOString(),
      calculationStage: 'simulating_maa_baseline',
      calculationStageUpdatedAt: new Date(NOW).toISOString(),
      upgradeSuggestionsRequested: true,
      upgradeSuggestionsAllowed: true,
    })} />)

    expect(screen.getByText('正在计算 MAA 对比基准')).toBeInTheDocument()
    expect(screen.getByText('计算优化建议').closest('[data-state]')).toHaveAttribute('data-state', 'active')
    expect(screen.getByText('保存结果').closest('[data-state]')).toHaveAttribute('data-state', 'pending')
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '86')

    await act(async () => vi.advanceTimersByTimeAsync(10_000))
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '88')

    await act(async () => vi.advanceTimersByTimeAsync(10_000))
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '89')
  })

  it('changes speed without jumping to the next stage percentage', async () => {
    const simulating = createProgress({
      startedAt: NOW - 20_000,
      jobId: 'buffered-job',
      queueStatus: 'running',
      observedRunning: true,
      estimatedRemainingMs: 0,
      estimatedTotalMs: 10_000,
      estimatePhase: 'overdue',
      estimateUpdatedAt: new Date(NOW).toISOString(),
      calculationStage: 'simulating_upgrades',
      calculationStageUpdatedAt: new Date(NOW - 10_000).toISOString(),
      upgradeSuggestionsRequested: true,
      upgradeSuggestionsAllowed: true,
    })
    const { rerender } = render(<ScheduleProgress progress={simulating} />)
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '66')

    rerender(<ScheduleProgress progress={{
      ...simulating,
      calculationStage: 'enriching_training_costs',
      calculationStageUpdatedAt: new Date(NOW).toISOString(),
    }} />)

    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '66')

    await act(async () => vi.advanceTimersByTimeAsync(1_000))
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '78')
  })

  it('waits at zero through an outage and recovery until the job actually starts', async () => {
    const queued = createProgress({
      jobId: 'queued-job', queueStatus: 'queued', queuePosition: 1, estimatePhase: 'queued',
      executionPhase: 'initial_queue', serviceUnavailable: true, estimatedRemainingMs: null, percentFloor: 7,
    })
    const { rerender } = render(<ScheduleProgress progress={queued} />)
    const bar = screen.getByRole('progressbar')
    expect(bar).toHaveAttribute('aria-valuenow', '0')
    await act(async () => vi.advanceTimersByTimeAsync(88_000))
    expect(bar).toHaveAttribute('aria-valuenow', '0')
    expect(bar).toHaveAttribute('aria-valuetext', expect.stringContaining('计算服务暂不可用'))
    expect(screen.getByText(/尚未开始计算.*无需重新提交.*可离开.*后台计算/)).toBeInTheDocument()
    expect(screen.getByText('暂无法估计')).toBeInTheDocument()
    expect(screen.queryByText(/即将开始|排队和计算还需/)).toBeNull()
    const recovered = { ...queued, serviceUnavailable: false, estimatedRemainingMs: 15_000 }
    rerender(<ScheduleProgress progress={recovered} />)
    expect(screen.getByText('当前排在第 1 位，排队和计算还需约 15 秒。')).toBeInTheDocument()
    expect(bar).toHaveAttribute('aria-valuenow', '0')
    rerender(<ScheduleProgress progress={{ ...recovered, queueStatus: 'running', observedRunning: true,
      estimatePhase: 'running', executionPhase: 'executing', calculationStage: 'starting' }} />)
    await act(async () => vi.advanceTimersByTimeAsync(1_000))
    expect(bar).toHaveAttribute('aria-valuenow', '8')
  })

  it('omits the suggestion step when the merged job only computes a schedule', () => {
    render(<ScheduleProgress progress={createProgress({
      startedAt: NOW - 5_000,
      queueStatus: 'running',
      observedRunning: true,
      estimatePhase: 'running',
      calculationStage: 'formatting_result',
      upgradeSuggestionsRequested: false,
      upgradeSuggestionsAllowed: false,
    })} />)

    expect(screen.getByText('正在整理计算结果')).toBeInTheDocument()
    expect(screen.queryByText('计算优化建议')).not.toBeInTheDocument()
    expect(screen.getAllByRole('listitem')).toHaveLength(4)
  })

  it('marks only the suggestion step as failed when the main schedule still succeeds', () => {
    render(<ScheduleProgress progress={createProgress({
      startedAt: NOW - 10_000,
      completedAt: NOW - 500,
      estimatedDurationMs: 10_000,
      estimatePhase: 'completed',
      calculationStage: 'completed',
      upgradeSuggestionsRequested: true,
      upgradeSuggestionsAllowed: true,
      upgradeSuggestionsStatus: 'failed',
    })} />)

    expect(screen.getByText('排班方案已就绪')).toBeInTheDocument()
    expect(screen.getByText('计算优化建议').closest('[data-state]')).toHaveAttribute('data-state', 'failed')
    expect(screen.getByText('保存结果').closest('[data-state]')).toHaveAttribute('data-state', 'done')
  })

  it('marks a partial suggestion stage as completed because verified results were preserved', () => {
    render(<ScheduleProgress progress={createProgress({
      startedAt: NOW - 10_000,
      completedAt: NOW - 500,
      estimatedDurationMs: 10_000,
      estimatePhase: 'completed',
      calculationStage: 'completed',
      upgradeSuggestionsRequested: true,
      upgradeSuggestionsAllowed: true,
      upgradeSuggestionsStatus: 'partial',
    })} />)

    expect(screen.getByText('计算优化建议').closest('[data-state]')).toHaveAttribute('data-state', 'done')
    expect(screen.getByText('保存结果').closest('[data-state]')).toHaveAttribute('data-state', 'done')
  })
})

function createProgress(patch: Partial<ScheduleProgressState>): ScheduleProgressState {
  return {
    mode: 'generate',
    startedAt: NOW,
    connectionStatus: 'connected',
    ...patch,
  }
}
