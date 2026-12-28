import { beforeEach, describe, expect, it, vi } from 'vitest'

const { authenticateAdminRequest, discardAllDeadLetters, discardDeadLetter, getDeadLetterDetail, getQueueSnapshot, listDeadLetters, recordAudit, replayDeadLetter, requestProcessing } = vi.hoisted(() => ({
  authenticateAdminRequest: vi.fn(),
  discardAllDeadLetters: vi.fn(),
  discardDeadLetter: vi.fn(),
  getDeadLetterDetail: vi.fn(),
  getQueueSnapshot: vi.fn(),
  listDeadLetters: vi.fn(),
  recordAudit: vi.fn(),
  replayDeadLetter: vi.fn(),
  requestProcessing: vi.fn(),
}))

vi.mock('./admin-auth', () => ({ authenticateAdminRequest }))
vi.mock('../storage/optimize-job-store', () => ({
  discardAllOptimizationDeadLetters: discardAllDeadLetters,
  discardOptimizationDeadLetter: discardDeadLetter,
  getAdminOptimizationQueueSnapshot: getQueueSnapshot,
  getOptimizationDeadLetterDetail: getDeadLetterDetail,
  listOptimizationDeadLetters: listDeadLetters,
  replayOptimizationDeadLetter: replayDeadLetter,
  isOptimizeJobAdmissionError: () => false,
}))
vi.mock('../storage/admin-operation-audit-store', () => ({ recordAdminOperationAudit: recordAudit }))
vi.mock('../optimize-job-signals', () => ({ requestOptimizeJobProcessing: requestProcessing }))

import adminOptimizationHandler from './admin-optimization'

describe('admin optimization handler', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authenticateAdminRequest.mockResolvedValue({ ok: true, username: 'ops' })
    recordAudit.mockResolvedValue(undefined)
    getQueueSnapshot.mockResolvedValue({ snapshot_at: '2026-07-19T10:00:00.000Z', queued_jobs: [], running_jobs: [], recent_jobs: [] })
    getDeadLetterDetail.mockResolvedValue(null)
    listDeadLetters.mockResolvedValue({ dead_letters: [] })
    replayDeadLetter.mockResolvedValue(null)
    discardAllDeadLetters.mockResolvedValue(0)
  })

  it('requires an authenticated admin session', async () => {
    authenticateAdminRequest.mockResolvedValue({ ok: false, response: new Response(null, { status: 401 }) })
    const response = await adminOptimizationHandler(new Request('http://localhost/api/admin/optimization?view=queue'))
    expect(response.status).toBe(401)
    expect(getQueueSnapshot).not.toHaveBeenCalled()
  })

  it('returns a no-store queue snapshot using registered worker capacity', async () => {
    const response = await adminOptimizationHandler(new Request('http://localhost/api/admin/optimization?view=queue'))
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(getQueueSnapshot).toHaveBeenCalledWith(undefined, 20, undefined)
    expect(authenticateAdminRequest).toHaveBeenCalledWith(expect.any(Request), 'optimization_view')
    await expect(response.json()).resolves.toMatchObject({ queued_jobs: [], running_jobs: [], recent_jobs: [] })
  })

  it('queries related task history before applying the recent limit and rejects oversized lookups', async () => {
    expect((await adminOptimizationHandler(new Request('http://localhost/api/admin/optimization?view=queue&related=profile-42'))).status).toBe(200)
    expect(getQueueSnapshot).toHaveBeenCalledWith(undefined, 20, 'profile-42')
    expect((await adminOptimizationHandler(new Request(`http://localhost/api/admin/optimization?view=queue&related=${'x'.repeat(255)}`))).status).toBe(400)
  })

  it('returns the original persisted payload for one dead-letter detail', async () => {
    getDeadLetterDetail.mockResolvedValue({
      id: 'letter-1',
      job_id: 'job-1',
      payload_json: {
        effectiveConfig: { controlCenterLevel: 5 },
        operators: [{ name: '能天使', elite: 2 }],
      },
    })

    const response = await adminOptimizationHandler(new Request('http://localhost/api/admin/optimization?view=dead_letter&id=letter-1'))

    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(getDeadLetterDetail).toHaveBeenCalledWith('letter-1')
    expect(authenticateAdminRequest).toHaveBeenCalledWith(expect.any(Request), {
      capability: 'sensitive_data_view',
      requireRecentLogin: false,
    })
    expect(recordAudit).toHaveBeenCalledWith(expect.objectContaining({
      actorUsername: 'ops',
      action: 'optimization_dead_letter.payload_view',
      targetId: 'letter-1',
    }))
    await expect(response.json()).resolves.toMatchObject({
      dead_letter: {
        id: 'letter-1',
        payload_json: {
          effectiveConfig: { controlCenterLevel: 5 },
          operators: [{ name: '能天使', elite: 2 }],
        },
      },
    })
  })

  it.each(['dead_letter', 'dead_letter_download'])('reports cleared details instead of returning an empty %s', async view => {
    getDeadLetterDetail.mockResolvedValue({ details_cleared_at: new Date().toISOString(), payload_json: {} })
    const response = await adminOptimizationHandler(new Request(`http://localhost/api/admin/optimization?view=${view}&id=letter-1`))
    expect(response.status).toBe(410)
    expect(response.headers.get('cache-control')).toContain('no-store')
    expect(recordAudit).not.toHaveBeenCalled()
  })

  it('downloads the complete dead-letter payload as a no-store JSON attachment', async () => {
    const payload = {
      effectiveConfig: { controlCenterLevel: 5 },
      operators: [{ name: '能天使', elite: 2 }],
    }
    getDeadLetterDetail.mockResolvedValue({
      id: 'letter-1',
      job_id: 'job-1',
      payload_json: payload,
    })

    const response = await adminOptimizationHandler(new Request('http://localhost/api/admin/optimization?view=dead_letter_download&id=letter-1'))

    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(response.headers.get('Content-Type')).toBe('application/json; charset=utf-8')
    expect(response.headers.get('Content-Disposition')).toBe('attachment; filename="optimization-dead-letter-letter-1.json"')
    expect(authenticateAdminRequest).toHaveBeenCalledWith(expect.any(Request), {
      capability: 'sensitive_data_view',
      requireRecentLogin: true,
    })
    await expect(response.text()).resolves.toBe(JSON.stringify(payload, null, 2))
  })

  it('validates dead-letter detail IDs and reports missing records', async () => {
    const missingId = await adminOptimizationHandler(new Request('http://localhost/api/admin/optimization?view=dead_letter'))
    expect(missingId.status).toBe(400)

    const missingRecord = await adminOptimizationHandler(new Request('http://localhost/api/admin/optimization?view=dead_letter&id=missing'))
    expect(missingRecord.status).toBe(404)
  })

  it('requests worker processing after replaying a dead-letter job', async () => {
    replayDeadLetter.mockResolvedValue({ id: 'job-replayed' })

    const response = await adminOptimizationHandler(new Request('http://localhost/api/admin/optimization', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'replay', id: 'letter-1', reason: 'verified' }),
    }))

    expect(response.status).toBe(202)
    expect(replayDeadLetter).toHaveBeenCalledWith('letter-1', expect.objectContaining({
      actorUsername: 'ops',
      reason: 'verified',
      requestId: expect.any(String),
    }))
    expect(authenticateAdminRequest).toHaveBeenCalledWith(expect.any(Request), {
      capability: 'optimization_manage',
      requireRecentLogin: true,
    })
    expect(requestProcessing).toHaveBeenCalledOnce()
    await expect(response.json()).resolves.toEqual({ ok: true, replayed_job_id: 'job-replayed' })
  })

  it('persists the actor and reason when discarding a dead-letter job', async () => {
    discardDeadLetter.mockResolvedValue(true)

    const response = await adminOptimizationHandler(new Request('http://localhost/api/admin/optimization', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-request-id': 'request-1' },
      body: JSON.stringify({ action: 'discard', id: 'letter-1', reason: 'invalid legacy payload' }),
    }))

    expect(response.status).toBe(200)
    expect(discardDeadLetter).toHaveBeenCalledWith('letter-1', expect.objectContaining({
      actorUsername: 'ops',
      reason: 'invalid legacy payload',
      requestId: 'request-1',
    }))
  })

  it('discards all pending dead-letters with one audited admin operation', async () => {
    discardAllDeadLetters.mockResolvedValue(3)

    const response = await adminOptimizationHandler(new Request('http://localhost/api/admin/optimization', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-request-id': 'request-all' },
      body: JSON.stringify({ action: 'discard_all', reason: '批量清理已确认的失败任务' }),
    }))

    expect(response.status).toBe(200)
    expect(discardAllDeadLetters).toHaveBeenCalledWith(expect.objectContaining({
      actorUsername: 'ops',
      reason: '批量清理已确认的失败任务',
      requestId: 'request-all',
    }))
    await expect(response.json()).resolves.toEqual({ ok: true, discarded_count: 3 })
  })

  it('rejects unknown views and preserves the default dead-letter response', async () => {
    const invalid = await adminOptimizationHandler(new Request('http://localhost/api/admin/optimization?view=unknown'))
    expect(invalid.status).toBe(400)

    const legacy = await adminOptimizationHandler(new Request('http://localhost/api/admin/optimization?limit=25'))
    expect(legacy.status).toBe(200)
    expect(listDeadLetters).toHaveBeenCalledWith(25, null, { oldest: false, after: '', id: '' })
    await adminOptimizationHandler(new Request('http://localhost/api/admin/optimization?order=oldest&after=anchor&status=pending_review&id=job'))
    expect(listDeadLetters).toHaveBeenLastCalledWith(50, 'pending_review', { oldest: true, after: 'anchor', id: 'job' })
    await expect(legacy.json()).resolves.toEqual({ dead_letters: [] })
  })
})
