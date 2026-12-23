// @vitest-environment jsdom

import { lazy, Suspense } from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OptimizeResult } from '../../../lib/types'
import { ResultErrorBoundary, UpgradeSuggestionStatusNotice } from './ResultSection'
import ManualScheduleEditor from '../../../components/result-panel/ManualScheduleEditor'
import { copy } from '../../../copy'
import { disableDebugMode, enableDebugMode, getDebugDiagnosticsSnapshot } from '../../../lib/debug-diagnostics'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  disableDebugMode()
})

describe('UpgradeSuggestionStatusNotice', () => {
  it.each([
    ['partial', 6, 7, 3, '已核实 6/7', undefined],
    ['partial', 0, 14, 0, '暂时无法判断收益', 'simulation_limit'],
    ['completed', 0, 0, 0, '没有可复核', undefined],
    ['completed', 7, 7, 3, '全部核实', undefined],
    ['completed', 7, 7, 0, '未发现有正收益', undefined],
  ] as const)('reports %s with %s/%s verified and %s recommendations', (status, evaluated, candidate, count, message, reason) => {
    render(<UpgradeSuggestionStatusNotice result={{
      calculation_mode: reason ? 'quick' : 'standard', upgrade_suggestions_status: status,
      upgrade_suggestions: Array(count).fill({}), upgrade_suggestions_evaluated_count: evaluated,
      upgrade_suggestions_candidate_count: candidate, upgrade_suggestions_truncated_reason: reason,
    } as OptimizeResult} />)
    expect(screen.getByRole('status')).toHaveTextContent(message)
    expect(screen.getByRole('status')).not.toHaveTextContent(/时间|尚未模拟|次数已用完/)
    if (evaluated === 0) expect(screen.getByRole('status')).not.toHaveTextContent(/未发现正收益/)
  })

  it('labels quick values as references and does not claim all upgrades have been ruled out', () => {
    render(<UpgradeSuggestionStatusNotice result={{
      author: 'test', title: 'quick', description: '', buildingType: 243,
      planTimes: '3 班', plans: [], raw_results: [],
      calculation_mode: 'quick', upgrade_suggestions_status: 'partial',
      upgrade_suggestions: [], upgrade_suggestions_evaluated_count: 4,
      upgrade_suggestions_candidate_count: 16, upgrade_suggestions_truncated_reason: 'simulation_limit',
    } as OptimizeResult} />)
    expect(screen.getByRole('status')).toHaveTextContent('收益和回本数值供参考')
    expect(screen.getByRole('status')).toHaveTextContent('已核实 4/16 项培养项目')
    expect(screen.getByRole('status')).toHaveTextContent('其余项目的收益尚未确定')
    expect(screen.queryByText('排班和优化建议均已完成，本次没有发现可推荐的升级项。')).not.toBeInTheDocument()
  })

  it.each([
    ['completed', '未发现有正收益的培养项目', 'status'],
    ['not_requested', '排班已完成，本次未请求培养建议。', 'status'],
    ['not_allowed', '生成这份排班时没有培养建议权限。', 'status'],
    ['failed', '排班已完成，可正常查看。培养复核失败，暂时无法判断收益。', 'alert'],
  ] as const)('renders the %s terminal state', (status, message, role) => {
    render(<UpgradeSuggestionStatusNotice result={{ upgrade_suggestions_status: status } as OptimizeResult} />)

    expect(screen.getByRole(role)).toHaveTextContent(message)
  })

  it.each([
    ['deadline_budget', '已核实 7/24 项培养项目。本次复核已达到时间上限。'],
    ['simulation_limit', '已核实 24/30 项培养项目。本次复核有数量限制。'],
  ] as const)('renders a partial result for %s', (reason, message) => {
    render(<UpgradeSuggestionStatusNotice result={{
      upgrade_suggestions_status: 'partial',
      upgrade_suggestions_evaluated_count: reason === 'deadline_budget' ? 7 : 24,
      upgrade_suggestions_candidate_count: reason === 'deadline_budget' ? 24 : 30,
      upgrade_suggestions_truncated_reason: reason,
    } as OptimizeResult} />)

    expect(screen.getByRole('status')).toHaveTextContent(message)
    expect(screen.getByRole('status')).toHaveClass('tool-alert--warning')
  })
})

describe('ResultSection compatibility fallback', () => {
  it.each([
    'Failed to fetch dynamically imported module: /assets/ManualScheduleEditor.js',
    'Importing a module script failed.',
    'Unable to preload CSS for /assets/ManualScheduleEditor.css',
  ])('offers reload instead of blaming result data when lazy loading fails: %s', async (message) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const FailedPanel = lazy(() => Promise.reject(new TypeError(message)))
    render(<ResultErrorBoundary resetKey="history:1" diagnosticDownloadBusy={false} onDownloadDiagnostic={vi.fn()}>
      <Suspense fallback={<p>Loading</p>}><FailedPanel /></Suspense>
    </ResultErrorBoundary>)
    expect(await screen.findByRole('alert')).toHaveTextContent(copy.common.pageLoadFailed)
    expect(screen.getByRole('button', { name: copy.common.pageReload })).toBeVisible()
    expect(screen.queryByText(copy.inventory.result_data_incompatible)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '下载完整计算数据' })).not.toBeInTheDocument()
  })

  it('keeps a slow lazy import loading until it succeeds', async () => {
    let finishLoading!: (module: { default: () => React.JSX.Element }) => void
    const SlowPanel = lazy(() => new Promise<{ default: () => React.JSX.Element }>((resolve) => { finishLoading = resolve }))
    render(<ResultErrorBoundary resetKey="history:1" diagnosticDownloadBusy={false}>
      <Suspense fallback={<p role="status">Loading</p>}><SlowPanel /></Suspense>
    </ResultErrorBoundary>)
    expect(screen.getByRole('status')).toHaveTextContent('Loading')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await act(async () => finishLoading({ default: () => <p>Loaded result</p> }))
    expect(screen.getByText('Loaded result')).toBeVisible()
  })

  it('contains malformed history rendering and keeps the diagnostic download action', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(enableDebugMode()).toBe(true)
    const onDownloadFullResult = vi.fn()
    const invalidResult = {
      author: 'test',
      title: '损坏结果',
      description: 'test',
      buildingType: 253,
      planTimes: '1 班',
      plans: null,
      raw_results: [],
    } as unknown as OptimizeResult

    render(
      <ResultErrorBoundary resetKey="history-invalid" diagnosticDownloadBusy={false} onDownloadDiagnostic={onDownloadFullResult}>
        <ManualScheduleEditor source={invalidResult} profileId="history-invalid" operators={[]} />
      </ResultErrorBoundary>,
    )

    expect(await screen.findByRole('alert', undefined, { timeout: 5_000 })).toHaveTextContent(copy.inventory.result_data_incompatible)
    expect(screen.getByRole('button', { name: '下载完整计算数据' })).toBeInTheDocument()
    expect(getDebugDiagnosticsSnapshot().events).toContainEqual(expect.objectContaining({
      type: 'react_error',
      context: 'result_render',
    }))
  })
})
