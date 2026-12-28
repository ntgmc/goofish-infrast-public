import { randomUUID } from 'node:crypto'
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { DEFAULT_AI_SETTINGS } from '../../src/lib/ai-settings'
import { AI_CREDIT_SERVICES } from '../../src/lib/ai-credits'
import { adjustBalance, getBalanceSummary, getPublicBalancePage, reverseQualificationCredit } from './balance-store'
import { createPostgresOptimizeJobStore } from './optimize-job-store'
import type { AiGenerationResult } from '../../src/lib/ai-usage'
import { getAiUsage, listAiUsage } from './ai-usage-store'
import { closePool, query, withTransaction } from './postgres'
import { insertProfileOptimizationResultInTransaction } from './optimization-result-store'
import { migrateDatabaseSchema } from './schema'
import { initializeBusinessMaintenance, stopBusinessMaintenance } from '../business-maintenance'
import { readScheduleExplanation, recoverInterruptedAiRequests, reserveScheduleExplanation, settleScheduleExplanation, AiPromptTrialConflictError } from './schedule-explanation-store'
import { readAiPromptTrial } from './ai-prompt-trial-store'
import { readWorkspaceAssistantRequest } from './workspace-assistant-store'
import { AiWorkspaceRequestConflictError } from './schedule-explanation-store'
import { CONFIG_PRESETS } from '../../src/lib/config'
import type { WorkspaceAssistantReply, WorkspaceAssistantRequest } from '../../src/lib/workspace-assistant'

let container: StartedPostgreSqlContainer
beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start()
  process.env.DATABASE_URL = container.getConnectionUri()
  await migrateDatabaseSchema()
})
afterAll(async () => { await closePool(); if (container) await container.stop() })

const config = { ...DEFAULT_AI_SETTINGS, settingsRevision: 0, featureRevision: 0, enabled: true, creditsEnabled: true, apiKey: 'test', baseURL: 'https://example.test/v1',
  model: 'chat', provider: '测试', inputPrice: 1, outputPrice: 2, reservation: 9600, dailyBudget: 10e6, monthlyBudget: 200e6,
  creditPrices: { schedule_explanation: '1.00', comparison: '2.00', cultivation: '3.00', changes: '4.00' } }

it.each(['model', 'features'])('rejects stale %s preparation before reserving credits', async kind => {
  const input = await fixture()
  const before = await getBalanceSummary(input.userId)
  try {
    if (kind === 'model') await query(`insert into ai_settings (key, settings, revision, updated_at) values ('global', $1, 1, now())`,
      [{ ...DEFAULT_AI_SETTINGS, provider: '新服务商' }])
    else await query(`insert into feature_settings (key, record_json, revision, updated_at) values ('global', $1, 1, now())`,
      [{ features: { ai_schedule_explanation: false } }])
    expect(await reserveScheduleExplanation(input)).toMatchObject({ attemptId: null, state: { available: false, reason: 'pricing_changed' } })
    expect(await getBalanceSummary(input.userId)).toEqual(before)
    expect((await query('select 1 from ai_schedule_usage where user_id=$1', [input.userId])).rowCount).toBe(0)
  } finally {
    await query(kind === 'model' ? "delete from ai_settings where key='global'" : "delete from feature_settings where key='global'")
  }
})

function accounted(text: string | null, cost: number): AiGenerationResult & { durationMs: number } {
  return { text, outputText: text, cost, costBasis: text ? 'usage' : 'reserved', usage: text ? { input_tokens: 500, output_tokens: 50,
    cached_input_tokens: 0, cache_write_tokens: 0, cache_write_5m_tokens: 0, cache_write_1h_tokens: 0 } : null,
  breakdown: text ? { input: 500, cached_input: 0, cache_write_5m: 0, cache_write_1h: 0, output: cost - 500 } : null,
  providerRequestId: 'req-test', errorCode: text ? null : 'provider_error', durationMs: 1250 }
}

async function fixture(balance = '20.00') {
  const userId = randomUUID(), profileId = randomUUID(), resultId = randomUUID()
  await query(`insert into user_accounts (id, email, password_hash, salt, iterations, permission, status, record_json, created_at, updated_at)
    values ($1, $2, 'hash', 'salt', 1, 'recommended', 'active', '{}'::jsonb, now(), now())`, [userId, `${userId}@example.test`])
  await query(`insert into user_game_accounts (id, user_id, permission, status, display_name, note, record_json, created_at, updated_at, kind)
    values ($1, $2, 'recommended', 'active', '测试', '', '{}'::jsonb, now(), now(), 'cdk')`, [profileId, userId])
  await query(`insert into optimization_result_history (profile_id, id, name, created_at, result_json, source)
    values ($1, $2, '测试', now()::text, '{}'::jsonb, 'generated')`, [profileId, resultId])
  await adjustBalance({ userId, kind: 'admin_credit', amount: balance, referenceType: 'test', referenceId: randomUUID() })
  return { userId, profileId, resultId, cacheKey: randomUUID(), acceptedPoints: '4.00', diagnostics: { system: '测试系统提示词', input: '{"layout":243}' }, config: { ...config, creditPrices: { ...config.creditPrices } } }
}

async function workspaceFixture() {
  const base = await fixture()
  const request: WorkspaceAssistantRequest = { task: 'comparison', profile_id: base.profileId, request_id: randomUUID(),
    question: '比较无人机策略', config: CONFIG_PRESETS['243']!, context: { layout: '2-4-3', schedule: 'maa' } }
  return { ...base, resultId: null, service: 'comparison' as const,
    workspace: { requestId: request.request_id!, requestHash: 'same-input', request } }
}

it('persists a formal assistant answer with one debit across concurrent requests, replay and repeated settlement', async () => {
  const input = await workspaceFixture()
  const requests = await Promise.all([reserveScheduleExplanation(input), reserveScheduleExplanation(input)])
  expect(requests.filter((request) => request.attemptId)).toHaveLength(1)
  const attemptId = requests.find((request) => request.attemptId)!.attemptId!
  const reply: WorkspaceAssistantReply = { status: 'ready', answer: '比较两个策略', plans: ['current'], schedules: ['8x3'], drones: ['off', 'lmd'], goal: { metrics: ['lmd'], priority: 'lmd' } }
  await settleScheduleExplanation(input, attemptId, { ...accounted('有效交付', 700), workspaceReply: reply })
  await settleScheduleExplanation(input, attemptId, accounted('重复结算', 700))
  expect(await reserveScheduleExplanation(input)).toMatchObject({ attemptId: null })
  expect(await readWorkspaceAssistantRequest(input.userId, input.profileId, 'comparison', input.workspace.requestId)).toMatchObject({
    request_id: input.workspace.requestId, request: input.workspace.request, reply, status: 'succeeded',
  })
  expect((await getBalanceSummary(input.userId)).available).toBe('18.00')
  await expect(reserveScheduleExplanation({ ...input, workspace: { ...input.workspace, requestHash: 'changed' } })).rejects.toBeInstanceOf(AiWorkspaceRequestConflictError)
})

it('restores an uncharged clarification, protects ownership and cascades stored questions when deleting a profile', async () => {
  const input = await workspaceFixture()
  const attempt = await reserveScheduleExplanation(input)
  const reply = { status: 'clarify' as const, reason: '请补充比较条件。' }
  await settleScheduleExplanation(input, attempt.attemptId!, { ...accounted(null, 700), errorCode: 'no_actionable_result', workspaceReply: reply })
  expect(await readWorkspaceAssistantRequest(input.userId, input.profileId, 'comparison')).toMatchObject({ reply, status: 'failed' })
  expect(await readWorkspaceAssistantRequest(randomUUID(), input.profileId, 'comparison', input.workspace.requestId)).toBeNull()
  expect(await readWorkspaceAssistantRequest(input.userId, randomUUID(), 'comparison', input.workspace.requestId)).toBeNull()
  expect(await readWorkspaceAssistantRequest(input.userId, input.profileId, 'cultivation', input.workspace.requestId)).toBeNull()
  expect((await getBalanceSummary(input.userId)).available).toBe('20.00')
  expect((await query('select cost_micro_cny from ai_schedule_usage where id = $1', [attempt.attemptId])).rows[0].cost_micro_cny).toBe('700')
  await query('delete from user_game_accounts where id = $1', [input.profileId])
  expect(await readWorkspaceAssistantRequest(input.userId, input.profileId, 'comparison')).toBeNull()
})

it('recovers an interrupted formal request without rerunning or charging a late answer', async () => {
  const input = await workspaceFixture()
  const attempt = await reserveScheduleExplanation(input)
  await query("update ai_schedule_usage set created_at = now() - interval '3 minutes' where id = $1", [attempt.attemptId])
  expect(await readWorkspaceAssistantRequest(input.userId, input.profileId, 'comparison')).toMatchObject({ status: 'pending' })
  await initializeBusinessMaintenance()
  await stopBusinessMaintenance()
  expect(await readWorkspaceAssistantRequest(input.userId, input.profileId, 'comparison')).toMatchObject({ status: 'failed', error_code: 'interrupted' })
  expect(await getBalanceSummary(input.userId)).toMatchObject({ available: '20.00', reserved: '0.00' })
  expect(await reserveScheduleExplanation(input)).toMatchObject({ attemptId: null })
  await settleScheduleExplanation(input, attempt.attemptId!, { ...accounted('迟到的答案', 700), workspaceReply: { status: 'clarify', reason: '迟到' } })
  expect((await getBalanceSummary(input.userId)).available).toBe('20.00')
  expect(await readWorkspaceAssistantRequest(input.userId, input.profileId, 'comparison')).toMatchObject({ status: 'failed', reply: null })
})

it('charges one trial for concurrent duplicate requests and replays its output without replacing the formal explanation', async () => {
  const base = await fixture()
  const formal = await reserveScheduleExplanation(base)
  await settleScheduleExplanation(base, formal.attemptId!, accounted('正式解读', 600))
  const requestId = randomUUID()
  const input = { ...base, cacheKey: `trial:${requestId}`, trial: { requestId, requestHash: 'same-input-and-prompt' } }
  const requests = await Promise.all([reserveScheduleExplanation(input), reserveScheduleExplanation(input)])
  expect(requests.filter((request) => request.attemptId)).toHaveLength(1)
  const attemptId = requests.find((request) => request.attemptId)!.attemptId!
  await settleScheduleExplanation(input, attemptId, accounted('试运行回答', 700))
  expect(await reserveScheduleExplanation(input)).toMatchObject({ attemptId: null })
  expect(await readAiPromptTrial(input.userId, requestId)).toMatchObject({ text: '试运行回答', item: { status: 'succeeded' } })
  expect(await readScheduleExplanation(base)).toMatchObject({ explanation: { text: '正式解读' } })
  expect((await getBalanceSummary(input.userId)).available).toBe('18.00')
  expect((await query('select * from ai_schedule_usage where user_id = $1', [input.userId])).rows).toHaveLength(2)
  await expect(reserveScheduleExplanation({ ...input, trial: { ...input.trial, requestHash: 'changed-input' } })).rejects.toBeInstanceOf(AiPromptTrialConflictError)
})

it('creates a fresh paid trial only for a new request ID and preserves successful output after the next failure', async () => {
  const base = await fixture()
  const firstId = randomUUID(), secondId = randomUUID()
  const first = { ...base, cacheKey: firstId, trial: { requestId: firstId, requestHash: 'same-content' } }
  const a = await reserveScheduleExplanation(first)
  await settleScheduleExplanation(first, a.attemptId!, accounted('上一轮成功', 600))
  const second = { ...base, cacheKey: secondId, trial: { requestId: secondId, requestHash: 'same-content' } }
  const b = await reserveScheduleExplanation(second)
  expect(b.attemptId).not.toBeNull()
  await settleScheduleExplanation(second, b.attemptId!, accounted(null, 700))
  expect(await readAiPromptTrial(base.userId, firstId)).toMatchObject({ text: '上一轮成功' })
  expect(await readAiPromptTrial(base.userId, secondId)).toMatchObject({ text: null, item: { status: 'failed', cost_micro_cny: 700 } })
  expect((await getBalanceSummary(base.userId)).available).toBe('19.00')
  await query('delete from optimization_result_history where profile_id = $1 and id = $2', [base.profileId, base.resultId])
  expect(await readAiPromptTrial(base.userId, firstId)).toBeNull()
  expect((await query('select * from ai_prompt_trials where user_id = $1', [base.userId])).rows).toHaveLength(0)
  expect((await query('select id from ai_schedule_usage where user_id = $1', [base.userId])).rows).toHaveLength(2)
})

it.each(AI_CREDIT_SERVICES)('charges the configured price for %s once and preserves pending AI funds during reconciliation', async (service) => {
  const input = { ...await fixture(), service }
  const amount = input.config.creditPrices[service]
  const request = await reserveScheduleExplanation(input)
  expect(request.attemptId).not.toBeNull()
  expect(await getBalanceSummary(input.userId)).toMatchObject({ available: (20 - Number(amount)).toFixed(2), reserved: amount })
  await createPostgresOptimizeJobStore().reconcileBilling()
  expect((await getBalanceSummary(input.userId)).reserved).toBe(amount)
  await settleScheduleExplanation(input, request.attemptId!, accounted('完成', 600))
  await settleScheduleExplanation(input, request.attemptId!, accounted('重复结算', 600))
  const page = await getPublicBalancePage(input.userId)
  expect(page.balance).toMatchObject({ available: (20 - Number(amount)).toFixed(2), reserved: '0.00' })
  expect(page.transactions.filter((row) => row.kind === 'ai_debit')).toMatchObject([{ service, amount: `-${amount}` }])
  expect((await query('select credit_service, points_amount::text from ai_schedule_usage where id = $1', [request.attemptId])).rows[0])
    .toMatchObject({ credit_service: service, points_amount: amount })
})

it('requires points and consent on the first call and leaves unconfigured or disabled services closed', async () => {
  const input = await fixture()
  expect(await reserveScheduleExplanation({ ...input, acceptedPoints: undefined })).toMatchObject({ attemptId: null, state: { reason: 'pricing_changed' } })
  expect(await getBalanceSummary(input.userId)).toMatchObject({ available: '20.00', reserved: '0.00' })
  expect(await readScheduleExplanation(input)).toMatchObject({ available: true, credits: { charge: '1.00' } })
  expect(await reserveScheduleExplanation({ ...input, config: { ...input.config, creditsEnabled: false } })).toMatchObject({ attemptId: null, state: { reason: 'disabled' } })
  expect(await reserveScheduleExplanation({ ...input, config: { ...input.config, creditPrices: { ...input.config.creditPrices, schedule_explanation: null } } }))
    .toMatchObject({ attemptId: null, state: { reason: 'unpriced' } })
  await query('update user_balance_accounts set available = 0 where user_id = $1', [input.userId])
  expect(await reserveScheduleExplanation(input)).toMatchObject({ attemptId: null, state: { reason: 'balance' } })
  expect((await query('select id from ai_schedule_usage where user_id = $1', [input.userId])).rows).toHaveLength(0)
})

it('rejects a higher price without consent and settles the reserved price after a settings change', async () => {
  const input = await fixture()
  expect(await reserveScheduleExplanation({ ...input, acceptedPoints: '0.50' })).toMatchObject({ attemptId: null, state: { reason: 'pricing_changed' } })
  expect((await getBalanceSummary(input.userId)).reserved).toBe('0.00')
  const request = await reserveScheduleExplanation(input)
  await settleScheduleExplanation({ ...input, config: { ...input.config, creditPrices: { ...input.config.creditPrices, schedule_explanation: '9.00' } } },
    request.attemptId!, accounted('完成', 600))
  expect((await getBalanceSummary(input.userId)).available).toBe('19.00')
})

async function reservedBeforeReversal(price = '80.00', other = false) {
  const input = await fixture('100.00')
  input.config.concurrencyLimit = 2
  input.config.creditPrices.schedule_explanation = input.acceptedPoints = price
  const id = (await reserveScheduleExplanation(input)).attemptId!
  expect(id).toBeTruthy()
  if (other) {
    const second = { ...input, cacheKey: randomUUID(), acceptedPoints: '50.00', config: { ...input.config,
      creditPrices: { ...input.config.creditPrices, schedule_explanation: '50.00' } } }
    expect((await reserveScheduleExplanation(second)).attemptId).toBeTruthy()
  }
  const userId = input.userId
  const originalTransactionId = (await query("select id from user_balance_transactions where user_id=$1 and kind='admin_credit'", [userId])).rows[0].id
  const reversal = await reverseQualificationCredit({ userId, originalTransactionId, amount: '60.00', reason: 'correction',
    idempotencyKey: randomUUID(), adminUsername: 'operator', approvedBy: 'root' })
  expect(reversal.balance).toMatchObject({ reserved: '80.00', available: '0.00', debt: '40.00' })
  return { input, userId, id, repayments: async () => (await query(`select reference_type, reference_id, amount::text, balance_after::text
    from user_balance_transactions where user_id=$1 and kind='debt_repayment'`, [userId])).rows }
}

it.each(['failure', 'lost target', 'recovery', 'late result', 'next reservation', 'success'])(
  'repays debt once only from released AI credits on %s', async scenario => {
    const { input, id, userId, repayments } = await reservedBeforeReversal()
    if (scenario === 'lost target') await query('delete from optimization_result_history where profile_id=$1', [input.profileId])
    if (['recovery', 'late result', 'next reservation'].includes(scenario)) {
      await query("update ai_schedule_usage set created_at=now()-interval '3 minutes' where id=$1", [id])
      if (scenario === 'recovery') await Promise.all([recoverInterruptedAiRequests(), recoverInterruptedAiRequests()])
      if (scenario === 'next reservation') expect((await reserveScheduleExplanation(input)).state.reason).toBe('balance')
    }
    const settle = () => settleScheduleExplanation(input, id, accounted(scenario === 'failure' ? null : 'ok', 700))
    const success = scenario === 'success'
    expect((await Promise.all([settle(), settle()])).filter(Boolean)).toHaveLength(success ? 1 : 0)
    expect(await getBalanceSummary(userId)).toMatchObject({ available: success ? '0.00' : '40.00', reserved: '0.00',
      debt: success ? '40.00' : '0.00', qualification_reversed: '60.00', lifetime_credited: '40.00' })
    expect(await repayments()).toEqual(success ? [] : [{ reference_type: 'ai_release', reference_id: id, amount: '-40.00', balance_after: '40.00' }])
    expect((await query("select amount::text from user_balance_transactions where user_id=$1 and kind='admin_credit_reversal'", [userId])).rows).toEqual([{ amount: '-60.00' }])
  })

it('rolls back a failed repayment receipt and keeps other reservations and remaining debt intact', async () => {
  const { input, id, userId, repayments } = await reservedBeforeReversal('30.00', true)
  // Simulate pre-existing unreserved funds. Only the current release may be used.
  await query('update user_balance_accounts set available=available+5 where user_id=$1', [userId])
  const blocker = await adjustBalance({ userId, kind: 'admin_debit', amount: '1.00', referenceType: 'ai_release', referenceId: id })
  const release = () => settleScheduleExplanation(input, id, accounted(null, 700))
  await expect(release()).rejects.toMatchObject({ code: '23505' })
  expect(await getBalanceSummary(userId)).toMatchObject({ available: '4.00', reserved: '80.00', debt: '40.00' })
  expect((await query('select status from ai_schedule_usage where id=$1', [id])).rows[0].status).toBe('pending')
  await query("update user_balance_transactions set reference_type='fixture' where id=$1", [blocker.transaction.id])
  await Promise.all([release(), release()])
  expect(await getBalanceSummary(userId)).toMatchObject({ available: '4.00', reserved: '50.00', debt: '10.00' })
  expect(await repayments()).toEqual([{ reference_type: 'ai_release', reference_id: id, amount: '-30.00', balance_after: '54.00' }])
})

it('returns points after failure and interruption, and rejects a late success after interruption', async () => {
  const input = await fixture('1.00')
  const failed = await reserveScheduleExplanation(input)
  await settleScheduleExplanation(input, failed.attemptId!, accounted(null, config.reservation))
  expect(await getBalanceSummary(input.userId)).toMatchObject({ available: '1.00', reserved: '0.00' })
  const crashed = await reserveScheduleExplanation(input)
  await query("update ai_schedule_usage set created_at = now() - interval '3 minutes' where id = $1", [crashed.attemptId])
  expect(await readScheduleExplanation(input)).toMatchObject({ available: false, pending: true, credits: { available: '0.00' } })
  const retry = await reserveScheduleExplanation(input)
  expect(retry.attemptId).not.toBeNull()
  await settleScheduleExplanation(input, crashed.attemptId!, accounted('迟到的成功', 600))
  expect(await getAiUsage(crashed.attemptId!)).toMatchObject({ item: { status: 'failed', error_code: 'interrupted' }, diagnostics: { ...input.diagnostics, output: null } })
  expect((await getPublicBalancePage(input.userId)).transactions.map(row => row.kind)).toEqual(['admin_credit'])
  await settleScheduleExplanation(input, retry.attemptId!, accounted('完成', 600))
  expect(await getBalanceSummary(input.userId)).toMatchObject({ available: '0.00', reserved: '0.00' })
})

it('recovers bounded batches with AI disabled and fences late results even before the next scan', async () => {
  const expired = await fixture('1.00')
  const live = await fixture('1.00')
  const late = await fixture('1.00')
  const a = await reserveScheduleExplanation(expired)
  const b = await reserveScheduleExplanation(live)
  const c = await reserveScheduleExplanation(late)
  await query(`update ai_schedule_usage set created_at=now()-interval '3 minutes' where id=any($1)`, [[a.attemptId, c.attemptId]])
  expect(await settleScheduleExplanation(late, c.attemptId!, accounted('迟到', 700))).toBe(false)
  expect(await getBalanceSummary(late.userId)).toMatchObject({ available: '1.00', reserved: '0.00' })
  await query(`insert into ai_schedule_usage(id, cache_key, status, cost_micro_cny, created_at)
    select 'crash-'||i, 'crash-'||i, 'pending', 1, now()-interval '4 minutes' from generate_series(1,100) i`)
  expired.config.enabled = false
  expect(await recoverInterruptedAiRequests()).toBe(true)
  expect((await query(`select count(*)::int as n from ai_schedule_usage
    where id like 'crash-%' and status='failed' and error_code='interrupted'`)).rows[0].n).toBe(100)
  expect((await getBalanceSummary(expired.userId)).reserved).toBe('1.00')
  await Promise.all([recoverInterruptedAiRequests(), recoverInterruptedAiRequests(), settleScheduleExplanation(expired, a.attemptId!, accounted('迟到', 700))])
  expect(await getAiUsage(a.attemptId!)).toMatchObject({ item: { status: 'failed', error_code: 'interrupted', cost_micro_cny: config.reservation } })
  expect(await readScheduleExplanation(expired)).toMatchObject({ reason: 'disabled', pending: false, credits: { available: '1.00' } })
  expect(await getBalanceSummary(expired.userId)).toMatchObject({ available: '1.00', reserved: '0.00' })
  expect((await getBalanceSummary(live.userId)).reserved).toBe('1.00')
  expect(await settleScheduleExplanation(live, b.attemptId!, accounted('正常', 700))).toBe(true)
})

it('prevents two concurrent requests from spending the same points and blocks debt without spending', async () => {
  const input = await fixture('1.00')
  input.config.concurrencyLimit = 2
  const requests = await Promise.all([reserveScheduleExplanation(input), reserveScheduleExplanation({ ...input, cacheKey: randomUUID() })])
  expect(requests.filter((row) => row.attemptId)).toHaveLength(1)
  expect(requests.find((row) => !row.attemptId)?.state.reason).toBe('balance')
  await settleScheduleExplanation(input, requests.find((row) => row.attemptId)!.attemptId!, accounted(null, config.reservation))
  await query('update user_balance_accounts set debt = 1 where user_id = $1', [input.userId])
  expect(await reserveScheduleExplanation(input)).toMatchObject({ attemptId: null, state: { reason: 'debt' } })
})

it('deduplicates simultaneous requests and reuses a saved answer even when generation is disabled', async () => {
  const input = await fixture()
  const requests = await Promise.all(Array.from({ length: 8 }, () => reserveScheduleExplanation(input)))
  const successful = requests.filter((request) => request.attemptId)
  expect(successful).toHaveLength(1)
  expect(requests.filter((request) => !request.attemptId).every((request) => request.state.pending)).toBe(true)
  await settleScheduleExplanation(input, successful[0].attemptId!, accounted('解读正文', 600))
  const state = await readScheduleExplanation({ ...input, config: { ...config, enabled: false } })
  expect(state).toMatchObject({ explanation: { text: '解读正文' }, pending: false, reason: null, credits: { charge: '0.00' } })
  expect((await reserveScheduleExplanation(input)).attemptId).toBeNull()
  expect((await query('select * from ai_schedule_usage where user_id = $1', [input.userId])).rows).toHaveLength(1)
})

it('shares the same points balance across profiles and stops when it is exhausted', async () => {
  const first = await fixture('3.00')
  const other = await fixture()
  await query('update user_game_accounts set user_id = $1 where id = $2', [first.userId, other.profileId])
  const second = { ...other, userId: first.userId }
  for (let index = 0; index < 3; index++) {
    const input = { ...(index % 2 ? first : second), cacheKey: randomUUID() }
    const reserved = await reserveScheduleExplanation(input)
    expect(reserved.attemptId).not.toBeNull()
    await settleScheduleExplanation(input, reserved.attemptId!, accounted('已完成', 600))
  }
  expect(await readScheduleExplanation({ ...first, cacheKey: randomUUID() })).toMatchObject({ reason: 'balance', credits: { available: '0.00' } })
  expect((await reserveScheduleExplanation({ ...second, cacheKey: randomUUID() })).attemptId).toBeNull()
})

it.each(['delete', 'evict', 'trial', 'workspace'] as const)('refunds a valid response when %s removes its target during generation', async kind => {
  const base = kind === 'workspace' ? await workspaceFixture() : await fixture()
  const input = kind === 'trial' ? { ...base, trial: { requestId: randomUUID(), requestHash: 'trial' } } : base
  const { attemptId } = await reserveScheduleExplanation(input)
  const model = Promise.withResolvers<string>()
  const completion = model.promise.then(text => settleScheduleExplanation(input, attemptId!, {
    ...accounted(text, 700), workspaceReply: { status: 'ready', answer: '建议', plans: ['current'], schedules: ['8x3'], drones: ['off'], goal: { metrics: ['lmd'], priority: 'lmd' } },
  }))
  await withTransaction(async client => {
    if (kind === 'workspace') await client.query('delete from user_game_accounts where id = $1', [input.profileId])
    else if (kind === 'evict') await insertProfileOptimizationResultInTransaction(client, input.profileId, {
      id: randomUUID(), name: '新报告', result: {} as never, operator_count: 0, created_at: new Date().toISOString(), config: null, source: 'generated',
    }, 1)
    else await client.query('delete from optimization_result_history where profile_id = $1 and id = $2', [input.profileId, input.resultId])
    model.resolve('有效的解读')
  })
  await expect(completion).resolves.toBe(false)
  await settleScheduleExplanation(input, attemptId!, accounted('迟到', 900))
  expect(await getAiUsage(attemptId!)).toMatchObject({ item: { status: 'failed', error_code: 'delivery_failed', cost_micro_cny: 700 }, diagnostics: null })
  expect(await getBalanceSummary(input.userId)).toMatchObject({ reserved: '0.00', available: '20.00' })
  expect((await getPublicBalancePage(input.userId)).transactions.filter(row => row.kind === 'ai_debit')).toHaveLength(0)
})

it('refunds an attempt without any durable destination', async () => {
  const report = await fixture()
  const input = { ...report, resultId: null, cacheKey: randomUUID() }
  const [first, duplicate] = await Promise.all([reserveScheduleExplanation(input), reserveScheduleExplanation(input)])
  const accepted = first.attemptId ? first : duplicate
  expect([first, duplicate].filter((row) => row.attemptId)).toHaveLength(1)
  await settleScheduleExplanation(input, accepted.attemptId!, accounted('{"keys":["candidate-1"]}', 600))
  expect(await getAiUsage(accepted.attemptId!)).toMatchObject({ item: { profile_id: input.profileId, result_id: null, status: 'failed', cost_micro_cny: 600 }, explanation: null })
  expect(await readScheduleExplanation(report)).toMatchObject({ explanation: null, credits: { available: '20.00', charge: '1.00' } })
})

it('stores actual failed input and rejected output only in admin details, with idempotent refund and cleanup after success', async () => {
  const input = await workspaceFixture()
  const failed = await reserveScheduleExplanation(input)
  const result = { ...accounted(null, 700), outputText: '{"keys":["unknown"]}', errorCode: 'incomplete_output' as const }
  await settleScheduleExplanation(input, failed.attemptId!, result)
  await settleScheduleExplanation(input, failed.attemptId!, { ...result, outputText: '重复结算不应覆盖' })
  expect(await getAiUsage(failed.attemptId!)).toMatchObject({ item: { profile_id: input.profileId, result_id: null, status: 'failed', cost_micro_cny: 700 },
    diagnostics: { ...input.diagnostics, output: result.outputText } })
  expect(JSON.stringify(await listAiUsage(1, 25, { user_id: input.userId }))).not.toContain('unknown')
  expect(await getBalanceSummary(input.userId)).toMatchObject({ available: '20.00', reserved: '0.00' })
  const retry = { ...input, workspace: { ...input.workspace, requestId: randomUUID() } }
  const success = await reserveScheduleExplanation(retry)
  await settleScheduleExplanation(retry, success.attemptId!, { ...accounted('有效回答', 600), workspaceReply: {
    status: 'ready', answer: '建议', plans: ['current'], schedules: ['8x3'], drones: ['off'], goal: { metrics: ['lmd'], priority: 'lmd' },
  } })
  expect((await query('select attempt_id from ai_call_diagnostics where attempt_id = $1', [success.attemptId])).rows).toHaveLength(0)
  expect(await getAiUsage(success.attemptId!)).toMatchObject({ diagnostics: null })
})

it.each(['report', 'profile', 'account'] as const)('deletes failed diagnostics with its %s while preserving expenses and surviving identifiers', async (target) => {
  const input = await fixture()
  const failed = await reserveScheduleExplanation(input)
  await settleScheduleExplanation(input, failed.attemptId!, { ...accounted(null, 700), outputText: '未完成的回答' })
  if (target === 'report') await query('delete from optimization_result_history where profile_id = $1 and id = $2', [input.profileId, input.resultId])
  else if (target === 'profile') await query('delete from user_game_accounts where id = $1', [input.profileId])
  else await query('delete from user_accounts where id = $1', [input.userId])
  expect(await getAiUsage(failed.attemptId!)).toMatchObject({ diagnostics: null, item: { status: 'failed', cost_micro_cny: 700,
    user_id: target === 'account' ? null : input.userId, profile_id: target === 'report' ? input.profileId : null, result_id: null } })
  expect((await query('select attempt_id from ai_call_diagnostics where attempt_id = $1', [failed.attemptId])).rows).toHaveLength(0)
})

it('clears the identifier and diagnostics of a workspace call when its profile is deleted', async () => {
  const input = { ...await fixture(), resultId: null }
  const failed = await reserveScheduleExplanation(input)
  await settleScheduleExplanation(input, failed.attemptId!, { ...accounted(null, 700), outputText: '未完成的回答' })
  await query('delete from user_game_accounts where id = $1', [input.profileId])
  expect(await getAiUsage(failed.attemptId!)).toMatchObject({ diagnostics: null, item: { profile_id: null, user_id: input.userId, cost_micro_cny: 700 } })
})

it('returns points after failure or a crashed request while keeping uncertain expenses in the budget', async () => {
  const input = await fixture()
  const first = await reserveScheduleExplanation(input)
  await settleScheduleExplanation(input, first.attemptId!, accounted(null, config.reservation))
  expect(await readScheduleExplanation(input)).toMatchObject({ available: true, credits: { available: '20.00' } })
  const crashed = await reserveScheduleExplanation(input)
  await query("update ai_schedule_usage set created_at = now() - interval '3 minutes' where id = $1", [crashed.attemptId])
  const retry = await reserveScheduleExplanation(input)
  expect(retry.attemptId).not.toBeNull()
  const rows = await query<{ status: string; cost_micro_cny: string }>('select status, cost_micro_cny from ai_schedule_usage where user_id = $1', [input.userId])
  expect(rows.rows.filter((row) => row.status === 'failed')).toHaveLength(2)
  expect(rows.rows.every((row) => Number(row.cost_micro_cny) === config.reservation)).toBe(true)
  await settleScheduleExplanation(input, retry.attemptId!, accounted('成功', 500))
})

it('serializes reservations from different users against the same global budget', async () => {
  const inputs = await Promise.all(Array.from({ length: 6 }, () => fixture()))
  const expense = await query<{ total: string }>(`select coalesce(sum(cost_micro_cny),0)::text as total from ai_schedule_usage
    where created_at >= date_trunc('day', now() at time zone 'Asia/Shanghai') at time zone 'Asia/Shanghai'`)
  const dailyBudget = Number(expense.rows[0].total) + config.reservation
  const requests = await Promise.all(inputs.map((input) => reserveScheduleExplanation({ ...input, config: { ...config, dailyBudget } })))
  expect(requests.filter((request) => request.attemptId)).toHaveLength(1)
  expect(requests.filter((request) => request.state.reason === 'budget')).toHaveLength(5)
  for (const [index, request] of requests.entries()) if (request.attemptId) await settleScheduleExplanation(inputs[index], request.attemptId, accounted(null, config.reservation))
})

it('honors administrator changes to concurrency, daily attempts and availability', async () => {
  const input = await fixture()
  const policy = { ...config, concurrencyLimit: 2, dailyAttemptLimit: 2 }
  const first = await reserveScheduleExplanation({ ...input, config: policy })
  const secondInput = { ...input, cacheKey: randomUUID(), config: policy }
  const second = await reserveScheduleExplanation(secondInput)
  expect(first.attemptId).not.toBeNull()
  expect(second.attemptId).not.toBeNull()
  const thirdInput = { ...input, cacheKey: randomUUID(), config: policy }
  expect((await reserveScheduleExplanation(thirdInput)).state.reason).toBe('busy')
  await settleScheduleExplanation(input, first.attemptId!, accounted('完成', 600))
  await settleScheduleExplanation(secondInput, second.attemptId!, accounted(null, policy.reservation))
  expect((await reserveScheduleExplanation(thirdInput)).state.reason).toBe('daily_limit')
  expect((await readScheduleExplanation({ ...thirdInput, config: { ...policy, enabled: false } }))).toMatchObject({
    reason: 'disabled', available: false,
  })
})

it('counts failed attempts toward the account daily request limit', async () => {
  const input = await fixture()
  await query(`insert into ai_schedule_usage (id, user_id, cache_key, status, cost_micro_cny, created_at)
    select $1 || item::text, $2, $1 || item::text, 'failed', 1, now() from generate_series(1,20) item`, [randomUUID(), input.userId])
  const request = await reserveScheduleExplanation(input)
  expect(request.attemptId).toBeNull()
  expect(request.state).toMatchObject({ reason: 'daily_limit' })
})

it('preserves pricing and token details, summarizes filtered records, and keeps incomplete historical rows visible', async () => {
  const input = await fixture()
  input.config = { ...config, cachedInputPrice: 0.1 }
  const first = await reserveScheduleExplanation(input)
  expect(await getAiUsage(first.attemptId!)).toMatchObject({ item: { cost_basis: 'reserved', usage: null,
    pricing: { model: 'chat', cachedInputPrice: 0.1 }, reserved_micro_cny: 9600, profile_id: input.profileId } })
  const answer = { ...accounted('已保存的分析', 380), usage: { input_tokens: 1000, output_tokens: 50,
    cached_input_tokens: 800, cache_write_tokens: 0, cache_write_5m_tokens: 0, cache_write_1h_tokens: 0 },
  breakdown: { input: 200, cached_input: 80, cache_write_5m: 0, cache_write_1h: 0, output: 100 } }
  await settleScheduleExplanation(input, first.attemptId!, answer)
  await settleScheduleExplanation(input, first.attemptId!, accounted(null, 9600))
  input.config = { ...config, inputPrice: 99, cachedInputPrice: 9 }
  const detail = await getAiUsage(first.attemptId!)
  expect(detail).toMatchObject({ item: { status: 'succeeded', cost_micro_cny: 380, duration_ms: 1250,
    pricing: { inputPrice: 1, cachedInputPrice: 0.1 }, usage: { input_tokens: 1000, cached_input_tokens: 800 },
    breakdown: { cached_input: 80 }, provider_request_id: 'req-test' }, explanation: { text: '已保存的分析' } })
  expect(JSON.stringify(detail)).not.toMatch(/apiKey|api_key|cache_key|example.test/)
  const secondInput = { ...input, cacheKey: randomUUID() }
  const second = await reserveScheduleExplanation(secondInput)
  await settleScheduleExplanation(secondInput, second.attemptId!, { ...accounted(null, 640), costBasis: 'estimated',
    usage: { input_tokens: 500, output_tokens: 70, cached_input_tokens: null, cache_write_tokens: 0, cache_write_5m_tokens: 0, cache_write_1h_tokens: 0 } })
  await query("update ai_schedule_usage set created_at = '2026-11-16T15:59:59Z' where id = $1", [first.attemptId])
  await query("update ai_schedule_usage set created_at = '2026-11-16T16:00:00Z' where id = $1", [second.attemptId])
  const legacyId = randomUUID()
  await query(`insert into ai_schedule_usage (id, user_id, cache_key, status, cost_micro_cny, created_at)
    values ($1, $2, $1, 'failed', 900, '2026-11-16T16:00:00Z')`, [legacyId, input.userId])
  const filters = { user_id: input.userId, from: '2026-11-16T00:00:00Z', to: '2026-11-17T00:00:00Z' }
  const result = await listAiUsage(999, 25, filters)
  expect(result.pagination).toMatchObject({ page: 1, total: 3 })
  expect(result.totals).toMatchObject({ requests: 3, succeeded: 1, failed: 2, metered_requests: 2, cache_reported_requests: 1,
    input_tokens: 1500, output_tokens: 120, cached_input_tokens: 800, cost_micro_cny: 1920,
    usage_cost_micro_cny: 380, estimated_cost_micro_cny: 640, reserved_cost_micro_cny: 900,
    input_cost_micro_cny: 200, cached_input_cost_micro_cny: 80, cache_write_cost_micro_cny: 0, output_cost_micro_cny: 100 })
  expect(result.daily).toMatchObject([{ day: '2026-11-17', requests: 2, cost_micro_cny: 1540 }, { day: '2026-11-16', requests: 1, cost_micro_cny: 380 }])
  expect(result.models).toHaveLength(2)
  expect((await getAiUsage(legacyId))?.item).toMatchObject({ usage: null, pricing: null, cost_basis: 'legacy', breakdown: null })
  expect((await listAiUsage(1, 25, { ...filters, status: 'succeeded', provider: '测试', model: 'chat' })).totals.requests).toBe(1)
  expect((await listAiUsage(1, 25, { ...filters, model: "chat' OR true --" })).totals).toMatchObject({ requests: 0, cached_input_cost_micro_cny: null, cache_write_cost_micro_cny: null })
  expect(await getAiUsage(randomUUID())).toBeNull()
  await query('delete from optimization_result_history where profile_id = $1', [input.profileId])
  expect(await getAiUsage(first.attemptId!)).toMatchObject({ item: { profile_id: input.profileId, result_id: null, cost_micro_cny: 380 }, explanation: null })
  await query('delete from user_accounts where id = $1', [input.userId])
  expect(await getAiUsage(first.attemptId!)).toMatchObject({ item: { user_id: null, usage: { cached_input_tokens: 800 }, cost_micro_cny: 380 } })
})

it('enforces both budgets before spending, and deleting an account removes explanations without erasing expenses', async () => {
  const input = await fixture()
  const expense = await query<{ daily: string; monthly: string }>(`select
    coalesce(sum(cost_micro_cny) filter (where created_at >= date_trunc('day', now() at time zone 'Asia/Shanghai') at time zone 'Asia/Shanghai'),0)::text as daily,
    coalesce(sum(cost_micro_cny) filter (where created_at >= date_trunc('month', now() at time zone 'Asia/Shanghai') at time zone 'Asia/Shanghai'),0)::text as monthly
    from ai_schedule_usage`)
  for (const restriction of [{ dailyBudget: Number(expense.rows[0].daily) + config.reservation - 1 },
    { monthlyBudget: Number(expense.rows[0].monthly) + config.reservation - 1 }]) {
    expect((await reserveScheduleExplanation({ ...input, config: { ...config, ...restriction } })).state).toMatchObject({ reason: 'budget' })
  }
  const reserved = await reserveScheduleExplanation(input)
  await settleScheduleExplanation(input, reserved.attemptId!, accounted('私人的解读', 600))
  await query('delete from user_accounts where id = $1', [input.userId])
  expect((await query('select * from ai_schedule_explanations where cache_key = $1', [input.cacheKey])).rows).toHaveLength(0)
  expect((await query('select user_id, cost_micro_cny from ai_schedule_usage where id = $1', [reserved.attemptId])).rows[0]).toMatchObject({ user_id: null, cost_micro_cny: '600' })
})
