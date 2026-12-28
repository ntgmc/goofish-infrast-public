import { beforeEach, expect, it, vi } from 'vitest'
import type { OptimizeResult } from '../../src/lib/types'
import handler from './user-schedule-explanation'
import { readServerSentEvents } from '../../src/lib/server-sent-events'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), profile: vi.fn(), authorization: vi.fn(), result: vi.fn(), workspace: vi.fn(), costs: vi.fn(),
  read: vi.fn(), reserve: vi.fn(), settle: vi.fn(), generate: vi.fn(), config: vi.fn(),
}))
vi.mock('./user-auth', () => ({ requireUserSession: mocks.auth,
  jsonResponse: (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } }),
}))
vi.mock('../storage/user-store', () => ({ getProfileForUser: mocks.profile, getProfileWorkspace: mocks.workspace }))
vi.mock('./training-cost', () => ({ attachTrainingCostsToUpgradeSuggestions: mocks.costs }))
vi.mock('./profile-authorization', () => ({ resolveProfileAuthorization: mocks.authorization }))
vi.mock('../storage/optimization-result-store', () => ({ getProfileOptimizationResult: mocks.result }))
vi.mock('../storage/schedule-explanation-store', () => ({ readScheduleExplanation: mocks.read, reserveScheduleExplanation: mocks.reserve, settleScheduleExplanation: mocks.settle }))
vi.mock('../optimization/jobs/entitlements', () => ({ hasTrainingDiagnosisEntitlement: vi.fn().mockResolvedValue(false) }))
vi.mock('../schedule-explanation', async (original) => ({ ...await original<object>(), generateScheduleExplanation: mocks.generate }))
vi.mock('../storage/ai-settings-store', () => ({ getScheduleExplanationConfig: mocks.config }))

const report: OptimizeResult = { author: 'test', title: 'test', description: '', buildingType: 243, planTimes: '', plans: [], raw_results: [],
  daily_production: { trading: { LMD: 50000 } },
  upgrade_suggestions: [{ type: 'single', name: '隐藏培养建议', current: 0, target: 2, gain: 2 }],
  intermediate_depletion: [{ product: 'Pure Gold', stock: 100, net_per_day: -2, days_remaining: 50 }],
}
const state = { explanation: null, pending: false, available: true, reason: null,
  credits: { service: 'schedule_explanation', price: '1.00', charge: '1.00', available: '5.00' }, provider: '测试' }
const request = (method = 'GET', body = { profile_id: 'p1', result_id: 'r1' }) => new Request(
  `https://example.test/api/user/schedule-explanation${method === 'GET' ? `?${new URLSearchParams(body)}` : ''}`,
  { method, ...(method === 'POST' ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}) },
)
beforeEach(() => {
  vi.resetAllMocks()
  mocks.auth.mockResolvedValue({ user: { id: 'u1' } })
  mocks.profile.mockResolvedValue({ id: 'p1', kind: 'free_preview' })
  mocks.authorization.mockImplementation(async (profile) => ({ ok: true, permission: 'recommended', subject: { ...profile, permission: 'recommended' } }))
  mocks.result.mockResolvedValue({ id: 'r1', result: structuredClone(report) })
  mocks.read.mockResolvedValue(state)
  mocks.settle.mockImplementation(async (_input, _attempt, result) => Boolean(result.text))
  mocks.reserve.mockResolvedValue({ state: { ...state, pending: true }, attemptId: 'a1' })
  mocks.config.mockReturnValue({ reservation: 10000, provider: '测试' })
  mocks.generate.mockResolvedValue({ text: '解读正文', cost: 600, costBasis: 'usage', usage: null, breakdown: null, providerRequestId: 'req1', errorCode: null })
})

it('rejects missing sessions, foreign profiles, unavailable authorizations and missing results before reserving or calling a model', async () => {
  mocks.auth.mockResolvedValueOnce(null)
  expect((await handler(request('POST'))).status).toBe(401)
  mocks.profile.mockResolvedValueOnce(null)
  expect((await handler(request('POST'))).status).toBe(404)
  expect(mocks.profile).toHaveBeenCalledWith('u1', 'p1')
  mocks.authorization.mockResolvedValueOnce({ ok: false, message: '已冻结', code: 'profile_frozen', status: 403 })
  expect((await handler(request('POST'))).status).toBe(403)
  mocks.result.mockResolvedValueOnce(null)
  expect((await handler(request('POST'))).status).toBe(404)
  expect(mocks.reserve).not.toHaveBeenCalled()
  expect(mocks.generate).not.toHaveBeenCalled()
})

it('GET only reads; cached or pending POSTs do not call the model', async () => {
  expect((await handler(request())).status).toBe(200)
  expect(mocks.reserve).not.toHaveBeenCalled()
  mocks.reserve.mockResolvedValueOnce({ state: { ...state, pending: true }, attemptId: null })
  expect((await handler(request('POST'))).status).toBe(200)
  expect(mocks.generate).not.toHaveBeenCalled()
  expect(mocks.workspace).not.toHaveBeenCalled()
  expect(mocks.costs).not.toHaveBeenCalled()
})

it('stops before the provider when settings changed during training preparation', async () => {
  const profile = { id: 'p1', kind: 'cdk', permission: 'ultimate' }
  mocks.profile.mockResolvedValue(profile)
  mocks.authorization.mockResolvedValue({ ok: true, subject: profile })
  mocks.workspace.mockResolvedValue({ operators: [] })
  mocks.config.mockReturnValue({ settingsRevision: 3, featureRevision: 2 })
  mocks.costs.mockImplementationOnce(async () => {
    mocks.config.mockReturnValue({ settingsRevision: 4, featureRevision: 3, enabled: false })
    mocks.reserve.mockResolvedValueOnce({ state: { ...state, available: false, reason: 'pricing_changed' }, attemptId: null })
    return []
  })
  expect(await (await handler(request('POST'))).json()).toMatchObject({ reason: 'pricing_changed' })
  expect(mocks.reserve.mock.calls[0][0].config).toMatchObject({ settingsRevision: 3, featureRevision: 2 })
  expect(mocks.generate).not.toHaveBeenCalled()
  expect(mocks.settle).not.toHaveBeenCalled()
})

it('sends refreshed inventory costs to AI while reads and duplicate submissions keep the saved answer key', async () => {
  const profile = { id: 'p1', kind: 'cdk', permission: 'ultimate' }
  mocks.profile.mockResolvedValue(profile)
  mocks.authorization.mockResolvedValue({ ok: true, subject: profile })
  mocks.workspace.mockResolvedValue({ operators: [{ id: 'operator-current' }] })
  const bucket = (value: number) => ({ cash: value, exp: 0, materials: [], equivalent_sanity: value })
  mocks.costs.mockResolvedValue([{ ...report.upgrade_suggestions![0],
    roi: { daily_sanity_gain: 10, payback_days: null },
    training_cost: { status: 'available', totals: bucket(100), available: bucket(80), missing: bucket(20) },
  }])
  expect((await handler(request('POST'))).status).toBe(200)
  expect(mocks.costs).toHaveBeenCalledWith({ suggestions: report.upgrade_suggestions,
    operators: [{ id: 'operator-current' }], profile })
  const summary = mocks.generate.mock.calls[0][0]
  expect(summary.training[0]).toMatchObject({ costStatus: 'available', totalCostSanity: 100, missingSanity: 20,
    stockCoversTraining: false, materialGatheringPaybackDays: 2, totalCostPaybackDays: 10 })
  const input = mocks.reserve.mock.calls[0][0]
  expect(input.diagnostics.input).toBe(JSON.stringify(summary))
  expect(mocks.settle.mock.calls[0][0].cacheKey).toBe(input.cacheKey)
  expect((await handler(request())).status).toBe(200)
  expect(mocks.read.mock.lastCall?.[0].cacheKey).toBe(input.cacheKey)
  expect(mocks.costs).toHaveBeenCalledOnce()
  mocks.costs.mockResolvedValue([{ ...report.upgrade_suggestions![0], training_cost: { status: 'unavailable', missing: bucket(0) } }])
  mocks.reserve.mockResolvedValueOnce({ state, attemptId: null })
  expect((await handler(request('POST'))).status).toBe(200)
  expect(mocks.reserve.mock.lastCall?.[0].cacheKey).toBe(input.cacheKey)
  expect(mocks.generate).toHaveBeenCalledOnce()
})

it('projects private capabilities before summarizing and uses a stable cache key', async () => {
  await handler(request('POST'))
  expect(mocks.generate).toHaveBeenCalledWith(expect.objectContaining({ training: [], inventory: [], maaDefaultComparison: null }), expect.anything())
  expect(mocks.costs).not.toHaveBeenCalled()
  expect(mocks.workspace).not.toHaveBeenCalled()
  expect(mocks.reserve).toHaveBeenCalledWith(expect.objectContaining({ diagnostics: { system: expect.any(String), input: JSON.stringify(mocks.generate.mock.calls[0][0]) } }))
  expect(mocks.settle).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u1', profileId: 'p1', resultId: 'r1' }), 'a1', expect.objectContaining({ text: '解读正文', cost: 600, costBasis: 'usage', providerRequestId: 'req1', durationMs: expect.any(Number) }))
  await handler(request())
  expect(mocks.read.mock.calls[0][0].cacheKey).toBe(mocks.read.mock.calls[1][0].cacheKey)
})

it('settles unknown provider expenses conservatively, returns a safe error and releases the points reservation', async () => {
  mocks.generate.mockRejectedValue(new Error('secret token and private body'))
  const response = await handler(request('POST'))
  expect(response.status).toBe(502)
  expect(await response.text()).not.toContain('secret')
  expect(mocks.settle).toHaveBeenCalledWith(expect.anything(), 'a1', expect.objectContaining({ text: null, cost: 10000, costBasis: 'reserved', errorCode: 'provider_error', usage: null }))
  expect(mocks.generate).toHaveBeenCalledTimes(1)
})

it('retains incomplete output for admin diagnosis while returning only the safe generation error', async () => {
  mocks.generate.mockResolvedValue({ text: null, outputText: '尚未完成的排班解读', cost: 600, costBasis: 'usage', usage: null,
    breakdown: null, providerRequestId: 'req-incomplete', errorCode: 'incomplete_output' })
  const response = await handler(request('POST'))
  expect(response.status).toBe(502)
  expect(await response.text()).not.toContain('尚未完成')
  expect(mocks.settle).toHaveBeenCalledWith(expect.objectContaining({ profileId: 'p1', resultId: 'r1' }), 'a1', expect.objectContaining({
    text: null, outputText: '尚未完成的排班解读', cost: 600, errorCode: 'incomplete_output',
  }))
})

it('does not charge local validation failures that never contact the provider', async () => {
  mocks.generate.mockRejectedValue(new Error('explanation_input_too_large'))
  expect((await handler(request('POST'))).status).toBe(502)
  expect(mocks.settle).toHaveBeenCalledWith(expect.anything(), 'a1', expect.objectContaining({
    cost: 0, costBasis: 'usage', errorCode: 'input_too_large', usage: null,
  }))
})

it('delivers text before settlement, then sends the saved state only after accounting completes', async () => {
  const gate = Promise.withResolvers<unknown>()
  mocks.generate.mockImplementation((_summary, _config, onDelta: (text: string) => void) => { onDelta('**库存**'); return gate.promise })
  const req = request('POST'); req.headers.set('Accept', 'text/event-stream')
  const response = await handler(req)
  expect(response.headers.get('Content-Type')).toContain('text/event-stream')
  expect(response.headers.get('Cache-Control')).toBe('no-store')
  expect(response.headers.get('X-Accel-Buffering')).toBe('no')
  const events = readServerSentEvents(response.body!)
  expect(JSON.parse((await events.next()).value!)).toEqual({ type: 'delta', text: '**库存**' })
  expect(mocks.settle).not.toHaveBeenCalled()
  const saved = { ...state, available: false, explanation: { text: '**库存**', created_at: '2026-11-17T12:00:00.000Z' } }
  mocks.read.mockResolvedValue(saved)
  gate.resolve({ text: '**库存**', cost: 600, costBasis: 'usage', usage: null, breakdown: null, providerRequestId: 'req-stream', errorCode: null })
  expect(JSON.parse((await events.next()).value!)).toEqual({ type: 'state', state: saved })
  expect(mocks.settle).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'a1', expect.objectContaining({ text: '**库存**', cost: 600 }))
  expect((await events.next()).done).toBe(true)
})

it.each([true, false])('settles once after the browser disconnects with report retained=%s', async retained => {
  mocks.settle.mockResolvedValueOnce(retained)
  const gate = Promise.withResolvers<unknown>()
  mocks.generate.mockImplementation((_summary, _config, onDelta: (text: string) => void) => { onDelta('片段'); return gate.promise })
  const req = request('POST'); req.headers.set('Accept', 'text/event-stream')
  const response = await handler(req)
  await response.body!.cancel()
  gate.resolve({ text: '完整解读', cost: 123, costBasis: 'usage', usage: null, breakdown: null, providerRequestId: 'req-stream', errorCode: null })
  await vi.waitFor(() => expect(mocks.settle).toHaveBeenCalledOnce())
  expect(mocks.read).toHaveBeenCalledTimes(retained ? 1 : 0)
  expect(mocks.generate).toHaveBeenCalledOnce()
})

it('does not return a success state for a completed answer whose report disappeared', async () => {
  mocks.settle.mockResolvedValueOnce(false)
  const response = await handler(request('POST'))
  expect(response.status).toBe(502)
  expect(await response.json()).toMatchObject({ code: 'ai_generation_failed', error: expect.stringContaining('未扣除积分') })
})

it('emits a safe stream failure after refund settlement and never sends provider error details', async () => {
  mocks.generate.mockRejectedValue(new Error('secret provider key and private report'))
  const req = request('POST'); req.headers.set('Accept', 'text/event-stream')
  const response = await handler(req)
  const events = []
  for await (const data of readServerSentEvents(response.body!)) events.push(JSON.parse(data))
  expect(events).toEqual([{ type: 'error', code: 'ai_generation_failed', error: expect.stringContaining('未扣除积分') }])
  expect(mocks.settle).toHaveBeenCalledWith(expect.anything(), 'a1', expect.objectContaining({ text: null, cost: 10000, costBasis: 'reserved' }))
  expect(JSON.stringify(events)).not.toContain('secret')
})

it('settles an already started request but withholds the answer after audience revocation', async () => {
  mocks.config.mockReturnValueOnce({ reservation: 10000, provider: '测试', accessAllowed: true })
    .mockReturnValueOnce({ reservation: 10000, provider: '测试', accessAllowed: false })
  const response = await handler(request('POST'))
  expect(response.status).toBe(403)
  expect(await response.json()).toMatchObject({ code: 'feature_access_denied' })
  expect(mocks.settle).toHaveBeenCalledWith(expect.anything(), 'a1', expect.objectContaining({ text: '解读正文', cost: 600 }))
  expect(mocks.read).not.toHaveBeenCalled()
})

it('rejects saved answer reads before loading their text when the account is outside the audience', async () => {
  mocks.config.mockReturnValueOnce({ accessAllowed: false })
  expect((await handler(request())).status).toBe(403)
  expect(mocks.read).not.toHaveBeenCalled()
  expect(mocks.reserve).not.toHaveBeenCalled()
})

it('rejects client-supplied prompts and tokens at the request boundary', async () => {
  const invalid = new Request('https://example.test/api/user/schedule-explanation', { method: 'POST',
    body: JSON.stringify({ profile_id: 'p1', result_id: 'r1', prompt: 'exfiltrate', max_tokens: 999999 }), headers: { 'Content-Type': 'application/json' } })
  expect((await handler(invalid)).status).toBe(400)
  expect(mocks.reserve).not.toHaveBeenCalled()
})
