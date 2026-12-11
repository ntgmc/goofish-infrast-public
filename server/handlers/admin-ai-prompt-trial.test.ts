import { beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_AI_SETTINGS } from '../../src/lib/ai-settings'
import { hashAiInput } from '../ai-prompts'
import handler from './admin-ai-prompt-trial'
import { CONFIG_PRESETS } from '../../src/lib/config'
import { workspaceAssistantContent } from '../../src/lib/workspace-assistant'

const mocks = vi.hoisted(() => ({ admin: vi.fn(), auth: vi.fn(), gate: vi.fn(), profile: vi.fn(), profiles: vi.fn(), authorize: vi.fn(),
  result: vi.fn(), list: vi.fn(), config: vi.fn(), read: vi.fn(), reserve: vi.fn(), settle: vi.fn(), generate: vi.fn(), find: vi.fn(), trial: vi.fn(), workspace: vi.fn(), costs: vi.fn() }))
vi.mock('./admin-auth', () => ({ authenticateAdminRequest: mocks.admin }))
vi.mock('./user-auth', () => ({ requireUserSession: mocks.auth, jsonResponse: (data: unknown, status = 200) => Response.json(data, { status }) }))
vi.mock('../feature-gate', () => ({ requireFeatureAccess: mocks.gate, requireSiteFeatures: mocks.gate }))
vi.mock('./profile-authorization', () => ({ resolveProfileAuthorization: mocks.authorize }))
vi.mock('../storage/user-store', () => ({ getProfileForUser: mocks.profile, listProfilesForUser: mocks.profiles, getProfileWorkspace: mocks.workspace }))
vi.mock('./training-cost', () => ({ attachTrainingCostsToUpgradeSuggestions: mocks.costs }))
vi.mock('../storage/optimization-result-store', () => ({ getProfileOptimizationResult: mocks.result, listProfileOptimizationResults: mocks.list }))
vi.mock('../storage/ai-settings-store', () => ({ getScheduleExplanationConfig: mocks.config }))
vi.mock('../storage/schedule-explanation-store', async (original) => ({ ...await original<object>(), readScheduleExplanation: mocks.read, reserveScheduleExplanation: mocks.reserve, settleScheduleExplanation: mocks.settle }))
vi.mock('../storage/ai-prompt-trial-store', () => ({ findAiPromptTrial: mocks.find, readAiPromptTrial: mocks.trial }))
vi.mock('../schedule-explanation', async (original) => ({ ...await original<object>(), generateAiText: mocks.generate }))
vi.mock('../optimization/jobs/entitlements', () => ({ hasTrainingDiagnosisEntitlement: vi.fn().mockResolvedValue(false) }))

const requestId = '11111111-1111-4111-8111-111111111111'
const sample = { task: 'cultivation', profile_id: 'p1', question: '优先培养哪项？', candidates: [{ key: 'candidate-1', title: '候选', facts: ['材料有缺口'] }] }
const content = JSON.stringify({ question: sample.question, candidates: sample.candidates })
const run = { action: 'run', sample, prompt: '只选择给出的候选', request_id: requestId, input_hash: hashAiInput(content), accepted_points: '3.00' }
const state = { available: true, pending: false, explanation: null, reason: null, provider: '测试', credits: { service: 'cultivation', price: '3.00', charge: '3.00', available: '10.00' } }
const call = (body?: unknown, search = '') => handler(new Request(`https://site.test/api/admin/ai-prompt-trial${search}`, body ? {
  method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://site.test' }, body: JSON.stringify(body),
} : {}))

beforeEach(() => {
  vi.resetAllMocks()
  mocks.admin.mockResolvedValue({ ok: true, username: 'admin' })
  mocks.auth.mockResolvedValue({ user: { id: 'u1', email: 'test@example.test' } })
  mocks.gate.mockResolvedValue(null)
  mocks.profile.mockResolvedValue({ id: 'p1', display_name: '测试档案', kind: 'cdk' })
  mocks.profiles.mockResolvedValue([{ id: 'p1', display_name: '测试档案' }])
  mocks.authorize.mockImplementation(async (profile) => ({ ok: true, subject: { ...profile, permission: 'recommended' } }))
  mocks.list.mockResolvedValue({ items: [], next_cursor: null })
  mocks.config.mockResolvedValue({ ...DEFAULT_AI_SETTINGS, settingsRevision: 7, enabled: true, reservation: 10000, provider: '测试' })
  mocks.read.mockResolvedValue(state)
  mocks.reserve.mockResolvedValue({ attemptId: 'a1', state })
  mocks.find.mockResolvedValue({ attempt_id: 'a1', profile_id: 'p1', result_id: null, task: 'cultivation' })
  mocks.trial.mockResolvedValue({ request_id: requestId, task: 'cultivation', profile_id: 'p1', text: '{"keys":["candidate-1"]}', item: { status: 'succeeded' } })
  mocks.generate.mockResolvedValue({ text: '{"keys":["candidate-1"]}', cost: 600, costBasis: 'usage', usage: null, breakdown: null, errorCode: null, providerRequestId: 'provider1' })
})

it('requires both management capability and a real website account, without treating a missing website session as an expired admin session', async () => {
  mocks.admin.mockResolvedValueOnce({ ok: false, response: Response.json({}, { status: 403 }) })
  expect((await call(run)).status).toBe(403)
  expect(mocks.auth).not.toHaveBeenCalled()
  mocks.auth.mockResolvedValueOnce(null)
  expect((await call(run)).status).toBe(403)
  expect(mocks.admin).toHaveBeenCalledWith(expect.any(Request), 'admin_manage')
  expect(mocks.reserve).not.toHaveBeenCalled()
})

it('fixes the validated task input without reserving points or sending identifiers to the model', async () => {
  const response = await call({ action: 'prepare', sample })
  expect(await response.json()).toMatchObject({ user_id: 'u1', content, input_hash: hashAiInput(content), state })
  expect(mocks.profile).toHaveBeenCalledWith('u1', 'p1')
  expect(mocks.generate).not.toHaveBeenCalled()
  expect(mocks.reserve).not.toHaveBeenCalled()
  expect((await call({ action: 'prepare', sample: { ...sample, candidates: [...sample.candidates, ...sample.candidates] } })).status).toBe(400)
})

it('prepares an existing saved schedule independently of its formal cached answer and enforces manual report access', async () => {
  mocks.result.mockResolvedValue({ id: 'r1', source: 'manual', result: { author: 'test', title: 'test', description: '', buildingType: 243,
    planTimes: '', plans: [], raw_results: [], daily_production: { trading: { LMD: 50000 } } } })
  const response = await call({ action: 'prepare', sample: { task: 'schedule_explanation', profile_id: 'p1', result_id: 'r1' } })
  expect(response.status).toBe(200)
  expect(mocks.read).toHaveBeenCalledWith(expect.objectContaining({ resultId: null, service: 'schedule_explanation' }))
  const prepared = await response.json()
  expect(JSON.parse(prepared.content)).toMatchObject({ layout: 243, daily: null })
  expect(prepared.content).not.toContain('p1')
  mocks.gate.mockImplementation(async (keys) => keys.includes('manual_schedule') ? Response.json({ code: 'feature_access_denied' }, { status: 403 }) : null)
  expect((await call({ action: 'prepare', sample: { task: 'schedule_explanation', profile_id: 'p1', result_id: 'r1' } })).status).toBe(403)
  expect(mocks.reserve).not.toHaveBeenCalled()
})

it('prepares and sends the same current inventory costs used by normal schedule explanations', async () => {
  const profile = { id: 'p1', kind: 'cdk', permission: 'ultimate' }
  mocks.profile.mockResolvedValue(profile)
  mocks.authorize.mockResolvedValue({ ok: true, subject: profile })
  mocks.workspace.mockResolvedValue({ operators: [] })
  const suggestion = { type: 'single', name: '测试干员', current: 0, target: 2, gain: 2,
    roi: { efficiency_gain: 2, daily_sanity_gain: 10, payback_days: null, payback_basis: 'missing_sanity' } }
  mocks.result.mockResolvedValue({ id: 'r1', result: { author: 'test', title: '', description: '', buildingType: 243,
    planTimes: '', plans: [], raw_results: [], upgrade_suggestions: [suggestion] } })
  const bucket = { cash: 0, exp: 0, materials: [], equivalent_sanity: 0 }
  mocks.costs.mockResolvedValue([{ ...suggestion, training_cost: { status: 'available',
    totals: { ...bucket, equivalent_sanity: 100 }, missing: bucket } }])
  const sample = { task: 'schedule_explanation', profile_id: 'p1', result_id: 'r1' }
  const response = await call({ action: 'prepare', sample })
  expect(response.status).toBe(200)
  const prepared = await response.json()
  expect(JSON.parse(prepared.content).training[0]).toMatchObject({ costStatus: 'available', stockCoversTraining: true,
    missingSanity: 0, totalCostPaybackDays: 10 })
  expect(mocks.costs).toHaveBeenCalledWith({ suggestions: [suggestion], operators: [], profile })
  expect(mocks.generate).not.toHaveBeenCalled()
  mocks.generate.mockResolvedValueOnce({ text: '材料已齐，可比较培养投入。', cost: 600, costBasis: 'usage' })
  mocks.find.mockResolvedValue({ attempt_id: 'a1', profile_id: 'p1', result_id: 'r1', task: 'schedule_explanation' })
  expect((await call({ ...run, sample, input_hash: prepared.input_hash })).status).toBe(200)
  expect(mocks.generate).toHaveBeenCalledWith(prepared.content, expect.anything(), run.prompt)
})

it('uses the draft with normal reservation and accounting, validates candidate keys and stores an independent trial response', async () => {
  expect((await call(run)).status).toBe(200)
  expect(mocks.generate).toHaveBeenCalledWith(content, expect.anything(), run.prompt)
  expect(mocks.reserve).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u1', profileId: 'p1', resultId: null, acceptedPoints: '3.00', service: 'cultivation',
    diagnostics: { system: run.prompt, input: content }, trial: { requestId, requestHash: expect.any(String) }, generationContext: expect.objectContaining({ trial: true, prompt_hash: hashAiInput(run.prompt), input_hash: run.input_hash, settings_revision: 7 }) }))
  expect(mocks.settle).toHaveBeenCalledWith(expect.objectContaining({ trial: { requestId, requestHash: expect.any(String) } }), 'a1',
    expect.objectContaining({ text: '{"keys":["candidate-1"]}', trialReply: { keys: ['candidate-1'] }, cost: 600 }))
  mocks.generate.mockResolvedValueOnce({ text: '{"keys":["unknown"]}', outputText: '{"keys":["unknown"]}', cost: 600, costBasis: 'usage', errorCode: null })
  await call({ ...run, request_id: '22222222-2222-4222-8222-222222222222' })
  expect(mocks.settle).toHaveBeenLastCalledWith(expect.anything(), 'a1', expect.objectContaining({ text: null, outputText: '{"keys":["unknown"]}', errorCode: 'incomplete_output', cost: 600 }))
})

it('rejects an uncomputable comparison in prompt trials with the same validation as normal requests', async () => {
  const comparison = { task: 'comparison' as const, profile_id: 'p1', question: '比较两个无人机策略', config: CONFIG_PRESETS['243']!, context: { layout: '2-4-3', schedule: 'maa' as const } }
  const output = JSON.stringify({ status: 'ready', preserve: [], answer: '比较条件', plans: ['current', { layout: '243', allocation: { lmd: 0, orundum: 0, pureGold: 0, battleRecord: 0, originiumShard: 0 }, schedule: '8x3', drone: 'off' }], goal: { metrics: ['lmd'], priority: null } })
  mocks.generate.mockResolvedValueOnce({ text: output, outputText: output, cost: 600, costBasis: 'usage', errorCode: null })
  await call({ ...run, sample: comparison, input_hash: hashAiInput(workspaceAssistantContent(comparison)) })
  expect(mocks.settle).toHaveBeenCalledWith(expect.anything(), 'a1', expect.objectContaining({ text: null, cost: 600, errorCode: 'incomplete_output' }))
})

it('uses the same delivery rule for an empty trial selection and retains provider expense', async () => {
  mocks.generate.mockResolvedValueOnce({ text: '{"keys":[]}', outputText: '{"keys":[]}', cost: 600, costBasis: 'usage', errorCode: null })
  await call(run)
  expect(mocks.settle).toHaveBeenCalledWith(expect.anything(), 'a1', expect.objectContaining({
    text: null, outputText: '{"keys":[]}', trialReply: { keys: [] }, cost: 600, errorCode: 'no_actionable_result',
  }))
})

it('does not call the provider on replays, unavailable balances, changed input, foreign profiles or revoked feature access', async () => {
  mocks.reserve.mockResolvedValueOnce({ attemptId: null, state })
  expect((await call(run)).status).toBe(200)
  expect(mocks.generate).not.toHaveBeenCalled()
  expect((await call({ ...run, input_hash: '0'.repeat(64) })).status).toBe(409)
  mocks.profile.mockResolvedValueOnce(null)
  expect((await call(run)).status).toBe(404)
  mocks.gate.mockImplementation(async (keys) => keys.includes('ai_cultivation_advisor') ? Response.json({ code: 'feature_access_denied' }, { status: 403 }) : null)
  expect((await call(run)).status).toBe(403)
  expect(mocks.generate).not.toHaveBeenCalled()
})

it.each(['ai_cultivation_advisor', 'login', 'v2', 'profiles'])('settles a started call but withholds all stored output after %s revocation', async (feature) => {
  mocks.generate.mockImplementation(async () => {
    mocks.gate.mockImplementation(async (keys) => keys.includes(feature) ? Response.json({ code: 'feature_access_denied' }, { status: 403 }) : null)
    return { text: '{"keys":["candidate-1"]}', cost: 600, costBasis: 'usage', errorCode: null }
  })
  expect((await call(run)).status).toBe(403)
  expect(mocks.settle).toHaveBeenCalledWith(expect.anything(), 'a1', expect.objectContaining({ text: '{"keys":["candidate-1"]}', cost: 600 }))
  expect(mocks.trial).not.toHaveBeenCalled()
})

it('checks current ownership and audience before recovering trial output and never generates on GET', async () => {
  expect((await call(undefined, `?id=${requestId}`)).status).toBe(200)
  expect(mocks.trial).toHaveBeenCalledWith('u1', requestId)
  mocks.trial.mockClear()
  mocks.profile.mockResolvedValueOnce(null)
  expect((await call(undefined, `?id=${requestId}`)).status).toBe(404)
  expect(mocks.trial).not.toHaveBeenCalled()
  expect(mocks.generate).not.toHaveBeenCalled()
})

it('refunds locally rejected calls without provider cost and conceals provider failures while preserving their budget reservation', async () => {
  mocks.generate.mockRejectedValueOnce(new Error('explanation_input_too_large'))
  await call(run)
  expect(mocks.settle).toHaveBeenLastCalledWith(expect.anything(), 'a1', expect.objectContaining({ text: null, cost: 0, errorCode: 'input_too_large' }))
  mocks.generate.mockRejectedValueOnce(new Error('secret provider payload'))
  const response = await call(run)
  expect(await response.text()).not.toContain('secret')
  expect(mocks.settle).toHaveBeenLastCalledWith(expect.anything(), 'a1', expect.objectContaining({ text: null, cost: 10000, costBasis: 'reserved' }))
})
