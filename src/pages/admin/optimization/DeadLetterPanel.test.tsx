// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '../../../test/private-query-render'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdminOptimizationDeadLetter, AdminOptimizationDeadLetterDetail } from '../contracts'

const { adminApiBlob, adminApiJson, requestAdminOperationReason } = vi.hoisted(() => ({ adminApiBlob: vi.fn(), adminApiJson: vi.fn(), requestAdminOperationReason: vi.fn() }))
vi.mock('../../../lib/admin-api-client', () => ({ adminApiBlob, adminApiJson }))
vi.mock('../../../lib/admin-operation-reason', () => ({ requestAdminOperationReason }))

import DeadLetterPanel from './DeadLetterPanel'

describe('DeadLetterPanel', () => {
  beforeEach(() => {
    adminApiJson.mockReset()
    adminApiBlob.mockReset().mockResolvedValue(new Blob(['{}'], { type: 'application/json' }))
    requestAdminOperationReason.mockReset().mockResolvedValue('已确认批量丢弃')
    adminApiJson.mockImplementation(async (url: string) => {
      if (url.includes('view=dead_letter')) return { dead_letter: detail() }
      return { dead_letters: [record()] }
    })
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('shows the original configuration and operator data on demand while exposing the complete payload as a download', async () => {
    render(<DeadLetterPanel />)

    expect(await screen.findByText(/任务 job-1/)).toBeInTheDocument()
    expect(screen.queryByText('申请的基建配置')).not.toBeInTheDocument()
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:dead-letter')
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    fireEvent.click(screen.getByRole('button', { name: '下载完整任务载荷 JSON' }))
    expect(adminApiBlob).toHaveBeenCalledWith(
      '/api/admin/optimization?view=dead_letter_download&id=letter-1',
      { fallbackMessage: '下载完整任务载荷失败' },
    )
    expect(await screen.findByRole('button', { name: '下载完整任务载荷 JSON' })).toBeEnabled()
    expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob))
    expect(click).toHaveBeenCalledOnce()
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:dead-letter')

    fireEvent.click(screen.getByRole('button', { name: '查看申请配置和干员数据' }))

    expect(await screen.findByText('申请的基建配置')).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: '申请的基建配置' })).getByText(/"controlCenterLevel": 5/)).toBeInTheDocument()
    const operatorSummary = screen.getByText('干员数据（1）')
    expect(operatorSummary).toBeInTheDocument()
    expect(screen.queryByText('完整任务载荷')).not.toBeInTheDocument()
    expect(within(operatorSummary.closest('details')!).getByText(/"name": "能天使"/)).toBeInTheDocument()
    expect(adminApiJson).toHaveBeenCalledWith(
      '/api/admin/optimization?view=dead_letter&id=letter-1',
      { fallbackMessage: '加载死信完整数据失败', signal: expect.any(AbortSignal) },
    )
  })

  it.each([false, true])('evicts removed payloads and ignores late details when late=%s', async (late) => {
    let visible = true
    let resolveDetail!: (value: { dead_letter: AdminOptimizationDeadLetterDetail }) => void
    let detailCalls = 0
    adminApiJson.mockImplementation(async (url: string) => {
      if (!url.includes('view=dead_letter')) return { dead_letters: visible ? [record()] : [] }
      detailCalls += 1
      if (late && detailCalls === 1) return new Promise((resolve) => { resolveDetail = resolve })
      return { dead_letter: detail() }
    })
    render(<DeadLetterPanel />)
    await screen.findByText(/任务 job-1/)
    fireEvent.click(screen.getByRole('button', { name: '查看申请配置和干员数据' }))
    if (!late) await screen.findByText('申请的基建配置')

    visible = false
    fireEvent.click(screen.getByRole('button', { name: '刷新死信' }))
    await screen.findByText('暂无死信任务。')
    if (late) await act(async () => { resolveDetail({ dead_letter: detail() }) })

    visible = true
    fireEvent.click(screen.getByRole('button', { name: '刷新死信' }))
    await screen.findByText(/任务 job-1/)
    fireEvent.click(screen.getByRole('button', { name: '查看申请配置和干员数据' }))
    await screen.findByText('申请的基建配置')
    expect(detailCalls).toBe(2)
  })

  it('removes previously open details after cleanup while retaining the resolution', async () => {
    render(<DeadLetterPanel />)
    fireEvent.click(await screen.findByRole('button', { name: '查看申请配置和干员数据' }))
    await screen.findByText('申请的基建配置')
    adminApiJson.mockResolvedValue({ dead_letters: [record({ status: 'discarded', resolved_by: 'ops', details_cleared_at: new Date().toISOString() })] })
    fireEvent.click(screen.getByRole('button', { name: '刷新死信' }))
    expect(await screen.findByText(/原始请求与结果明细已清理/)).toBeVisible()
    expect(screen.getByText(/处置人 ops/)).toBeVisible()
    expect(screen.queryByText('申请的基建配置')).toBeNull()
    expect(screen.queryByRole('button', { name: /下载完整|查看申请/ })).toBeNull()
  })

  it('shows historical standalone suggestion dead letters as read-only audit records', async () => {
    adminApiJson.mockResolvedValue({ dead_letters: [record({ source: 'optimize_suggestions' })] })

    render(<DeadLetterPanel />)

    const readOnlyNotice = await screen.findByText('历史优化建议任务仅供审计，不可重放')
    const legacyRecord = readOnlyNotice.closest('article')!
    expect(within(legacyRecord).queryByRole('button', { name: '重放' })).not.toBeInTheDocument()
    expect(within(legacyRecord).getByRole('button', { name: '丢弃' })).toBeInTheDocument()
  })

  it('automatically recovers from a transient list failure while the page remains visible', async () => {
    vi.useFakeTimers()
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    adminApiJson
      .mockRejectedValueOnce(new Error('加载优化死信失败'))
      .mockResolvedValue({ dead_letters: [record()] })

    render(<DeadLetterPanel />)
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(screen.getByRole('alert')).toHaveTextContent('加载优化死信失败')

    await act(async () => { await vi.advanceTimersByTimeAsync(15_001) })
    expect(screen.getByText(/任务 job-1/)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('discards every pending dead-letter with one confirmed admin action', async () => {
    adminApiJson.mockImplementation(async (_url: string, options?: { method?: string; json?: { action?: string } }) => {
      if (options?.method === 'POST' && options.json?.action === 'discard_all') return { discarded_count: 1 }
      return { dead_letters: [record()] }
    })

    render(<DeadLetterPanel />)
    await screen.findByText(/任务 job-1/)
    fireEvent.click(screen.getByRole('button', { name: '全部丢弃' }))

    await waitFor(() => expect(adminApiJson).toHaveBeenCalledWith('/api/admin/optimization', expect.objectContaining({
      method: 'POST',
      json: { action: 'discard_all', reason: '已确认批量丢弃' },
      fallbackMessage: '批量丢弃死信失败',
    })))
    expect(requestAdminOperationReason).toHaveBeenCalledWith(expect.objectContaining({ title: '确认丢弃全部待处理死信' }))
    expect(await screen.findByText('已丢弃 1 条待处理死信。')).toBeInTheDocument()
  })
})

function record(overrides: Partial<AdminOptimizationDeadLetter> = {}): AdminOptimizationDeadLetter {
  return {
    id: 'letter-1',
    job_id: 'job-1',
    profile_id: 'profile-1',
    source: 'account_profile',
    failure_kind: 'worker_crash',
    public_error_code: 'execution_retries_exhausted',
    internal_error_message: 'worker exited unexpectedly',
    diagnostic_json: { payload_version: 3 },
    attempt_count: 2,
    status: 'pending_review',
    replay_count: 0,
    replayed_job_id: null,
    replayed_by: null,
    replayed_at: null,
    resolution_reason: null,
    resolved_by: null,
    resolved_at: null,
    created_at: '2026-07-19T10:00:00.000Z',
    updated_at: '2026-07-19T10:00:00.000Z',
    ...overrides,
  }
}

function detail(): AdminOptimizationDeadLetterDetail {
  return {
    ...record(),
    payload_json: {
      version: 3,
      submittedAt: 1_753_002_000_000,
      effectiveConfig: { controlCenterLevel: 5, layout: '243' },
      operators: [{ name: '能天使', elite: 2, level: 90 }],
      request: { include_current: true },
    },
  }
}
