import { randomUUID } from 'node:crypto'
import type { ScheduleExplanationState } from '../../src/lib/schedule-explanation'
import type { AiCallDiagnostics, AiGenerationResult, AiPriceSnapshot } from '../../src/lib/ai-usage'
import type { ScheduleExplanationConfig } from './ai-settings-store'
import { query, withTransaction, type QueryClient } from './postgres'
import type { AiCreditService } from '../../src/lib/ai-credits'
import { normalizeStoredPoints, pointsToMinor } from '../../src/lib/balance-contracts'
import { reserveAiCredits, settleAiCredits } from './ai-credit-store'
import type { AiGenerationContext } from '../../src/lib/ai-prompts'
import type { WorkspaceAssistantReply, WorkspaceAssistantRequest } from '../../src/lib/workspace-assistant'

export class AiPromptTrialConflictError extends Error {}
export class AiWorkspaceRequestConflictError extends Error {}

interface ExplanationInput {
  userId: string
  profileId: string
  resultId: string | null
  cacheKey: string
  config: ScheduleExplanationConfig
  service?: AiCreditService
  acceptedPoints?: string
  generationContext?: AiGenerationContext
  diagnostics?: Pick<AiCallDiagnostics, 'system' | 'input'>
  trial?: { requestId: string; requestHash: string }
  workspace?: { requestId: string; requestHash: string; request: WorkspaceAssistantRequest }
}

export async function readScheduleExplanation(input: ExplanationInput) {
  return readState({ query }, input)
}

export async function reserveScheduleExplanation(input: ExplanationInput) {
  return withTransaction(async (client) => {
    await client.query("select pg_advisory_xact_lock(hashtext('schedule-explanation-budget'))")
    // Keep supplier expenses after a crash, but return unused credits.
    await releaseInterruptedRequests(client, input.userId)
    const state = await readState(client, input)
    if (input.trial) {
      const previous = await client.query<{ request_hash: string }>('select request_hash from ai_prompt_trials where user_id = $1 and request_id = $2::uuid',
        [input.userId, input.trial.requestId])
      if (previous.rows[0]) {
        if (previous.rows[0].request_hash !== input.trial.requestHash) throw new AiPromptTrialConflictError()
        return { state, attemptId: null }
      }
    }
    if (input.workspace) {
      const previous = await client.query<{ request_hash: string }>('select request_hash from ai_workspace_requests where user_id = $1 and request_id = $2::uuid',
        [input.userId, input.workspace.requestId])
      if (previous.rows[0]) {
        if (previous.rows[0].request_hash !== input.workspace.requestHash) throw new AiWorkspaceRequestConflictError()
        return { state, attemptId: null }
      }
    }
    if (!state.available) return { state, attemptId: null }
    const charge = state.credits.charge
    // Model, feature and rollout writers all hold the exclusive lock until commit.
    await client.query("select pg_advisory_xact_lock_shared(hashtext('ai-settings'))")
    const revisions = await client.query<{ model: number; features: number }>(`select
      coalesce((select revision from ai_settings where key='global'), 0) as model,
      coalesce((select revision from feature_settings where key='global'), 0) as features`)
    const current = revisions.rows[0]
    if (current.model !== input.config.settingsRevision || current.features !== input.config.featureRevision
      || pointsToMinor(charge) > pointsToMinor(input.acceptedPoints ?? '0.00')) {
      return { state: { ...state, available: false, reason: 'pricing_changed' as const }, attemptId: null }
    }
    await reserveAiCredits(client, input.userId, charge)
    const attemptId = randomUUID()
    const { provider, protocol, model, inputPrice, outputPrice, cachedInputPrice, cacheWritePrice, cacheWrite1hPrice } = input.config
    const pricing: AiPriceSnapshot = { provider, protocol, model, inputPrice, outputPrice, cachedInputPrice, cacheWritePrice, cacheWrite1hPrice }
    await client.query(`insert into ai_schedule_usage (id, user_id, cache_key, status, cost_micro_cny, created_at,
      profile_id, result_id, pricing, cost_basis, reserved_micro_cny, credit_service, points_amount, generation_context)
      values ($1, $2, $3, 'pending', $4, now(), $5, $6, $7::jsonb, 'reserved', $4, $8, $9::numeric, $10::jsonb)`,
    [attemptId, input.userId, input.cacheKey, input.config.reservation,
      input.profileId, input.resultId, JSON.stringify(pricing), input.service ?? 'schedule_explanation', charge,
      input.generationContext ? JSON.stringify(input.generationContext) : null])
    if (input.diagnostics) await client.query(`insert into ai_call_diagnostics (attempt_id, user_id, profile_id, result_id, system, input)
      values ($1, $2, $3, $4, $5, $6)`, [attemptId, input.userId, input.profileId, input.resultId, input.diagnostics.system, input.diagnostics.input])
    if (input.workspace) await client.query(`insert into ai_workspace_requests (attempt_id, request_id, user_id, profile_id, task, request_hash, request_json)
      values ($1, $2::uuid, $3, $4, $5, $6, $7::jsonb)`,
    [attemptId, input.workspace.requestId, input.userId, input.profileId, input.service, input.workspace.requestHash, JSON.stringify(input.workspace.request)])
    if (input.trial) await client.query(`insert into ai_prompt_trials (attempt_id, request_id, user_id, profile_id, result_id, task, request_hash)
      values ($1, $2::uuid, $3, $4, $5, $6, $7)`,
    [attemptId, input.trial.requestId, input.userId, input.profileId, input.resultId, input.service ?? 'schedule_explanation', input.trial.requestHash])
    return { state: { ...state, available: false, pending: true }, attemptId }
  })
}

export async function settleScheduleExplanation(input: ExplanationInput, attemptId: string, result: AiGenerationResult & { durationMs: number; trialReply?: WorkspaceAssistantReply | null; workspaceReply?: WorkspaceAssistantReply | null }) {
  const { text, cost, costBasis, usage, breakdown, providerRequestId, errorCode, durationMs } = result
  return withTransaction(async (client) => {
    // Lock parents before the usage row, matching cascading deletion and history eviction.
    const owner = await client.query('select 1 from user_accounts where id = $1 for key share', [input.userId])
    const profile = owner.rowCount && (await client.query('select 1 from user_game_accounts where id = $1 and user_id = $2 for share', [input.profileId, input.userId])).rowCount
    const target = profile && (!input.resultId || (await client.query(
      'select 1 from optimization_result_history where profile_id = $1 and id = $2 for key share', [input.profileId, input.resultId],
    )).rowCount)
    await client.query("select pg_advisory_xact_lock(hashtext('schedule-explanation-budget'))")
    const attempt = (await client.query<{ user_id: string | null; profile_id: string | null; result_id: string | null; credit_service: AiCreditService; points_amount: string; expired: boolean }>(
      `select user_id, profile_id, result_id, credit_service, points_amount::text,
         created_at <= clock_timestamp() - interval '2 minutes' as expired from ai_schedule_usage
       where id = $1 and status = 'pending' and cache_key = $2 for update`, [attemptId, input.cacheKey],
    )).rows[0]
    if (!attempt) return false
    if (attempt.expired) {
      await releaseInterruptedRequests(client, null, attemptId)
      return false
    }
    let saved = false
    if (target && attempt.user_id === input.userId && attempt.profile_id === input.profileId && attempt.result_id === input.resultId) {
      if (input.trial && text) {
        saved = (await client.query('update ai_prompt_trials set response_json = $2::jsonb where attempt_id = $1',
          [attemptId, JSON.stringify({ text, reply: result.trialReply ?? null })])).rowCount === 1
      } else if (input.workspace && result.workspaceReply) {
        saved = (await client.query('update ai_workspace_requests set reply_json = $2::jsonb where attempt_id = $1',
          [attemptId, JSON.stringify(result.workspaceReply)])).rowCount === 1
      } else if (!input.trial && !input.workspace && input.resultId && text) {
        saved = (await client.query(`insert into ai_schedule_explanations (cache_key, user_id, profile_id, result_id, explanation, created_at)
          values ($1, $2, $3, $4, $5, now()) on conflict (cache_key) do nothing`,
        [input.cacheKey, input.userId, input.profileId, input.resultId, text])).rowCount === 1
      }
    }
    const succeeded = Boolean(text && saved)
    await client.query(`update ai_schedule_usage set status = $2, cost_micro_cny = $3,
      cost_basis = $4, usage = $5::jsonb, cost_breakdown = $6::jsonb, provider_request_id = $7, error_code = $8,
      duration_ms = $9, settled_at = now() where id = $1`, [attemptId, succeeded ? 'succeeded' : 'failed', cost,
      costBasis, usage ? JSON.stringify(usage) : null, breakdown ? JSON.stringify(breakdown) : null, providerRequestId,
      text && !saved ? 'delivery_failed' : errorCode, durationMs])
    if (succeeded) await client.query('delete from ai_call_diagnostics where attempt_id = $1', [attemptId])
    else await client.query('update ai_call_diagnostics set output = $2 where attempt_id = $1', [attemptId, result.outputText])
    await settleAiCredits(client, { attemptId, userId: attempt.user_id, service: attempt.credit_service,
      amount: attempt.points_amount, succeeded })
    return succeeded
  })
}

async function readState(client: QueryClient, input: ExplanationInput): Promise<ScheduleExplanationState> {
  const cached = input.resultId && !input.trial ? await client.query<{ explanation: string; created_at: Date }>(
    'select explanation, created_at from ai_schedule_explanations where cache_key = $1 and user_id = $2 and profile_id = $3 and result_id = $4',
    [input.cacheKey, input.userId, input.profileId, input.resultId],
  ) : { rows: [] }
  const config = input.config
  const stats = await client.query<{
    daily_attempts: number; pending: boolean; running: number
    daily_cost: string; monthly_cost: string
  }>(`select
    count(*) filter (where user_id = $1 and created_at >= date_trunc('day', now() at time zone 'Asia/Shanghai') at time zone 'Asia/Shanghai')::int as daily_attempts,
    coalesce(bool_or(cache_key = $2 and status = 'pending'), false) as pending,
    count(*) filter (where user_id = $1 and status = 'pending')::int as running,
    coalesce(sum(cost_micro_cny) filter (where created_at >= date_trunc('day', now() at time zone 'Asia/Shanghai') at time zone 'Asia/Shanghai'), 0)::text as daily_cost,
    coalesce(sum(cost_micro_cny) filter (where created_at >= date_trunc('month', now() at time zone 'Asia/Shanghai') at time zone 'Asia/Shanghai'), 0)::text as monthly_cost
    from ai_schedule_usage
    where user_id = $1 or created_at >= date_trunc('month', now() at time zone 'Asia/Shanghai') at time zone 'Asia/Shanghai'`,
  [input.userId, input.cacheKey])
  const row = stats.rows[0]
  const explanation = cached.rows[0] ? { text: cached.rows[0].explanation, created_at: cached.rows[0].created_at.toISOString() } : null
  const balance = await client.query<{ available: string; debt: string }>(
    `select (available - reserved)::text as available,
       debt::text from user_balance_accounts where user_id = $1`, [input.userId])
  const available = config.creditsAccessAllowed === false ? '0.00' : normalizeStoredPoints(balance.rows[0]?.available ?? '0')
  const price = config.creditsEnabled ? config.creditPrices[input.service ?? 'schedule_explanation'] : null
  const charge = !explanation && price ? price : '0.00'
  const paymentReason = !price ? 'unpriced'
    : pointsToMinor(normalizeStoredPoints(balance.rows[0]?.debt ?? '0')) > 0n ? 'debt'
      : pointsToMinor(available) < pointsToMinor(charge) ? 'balance' : null
  const reason: ScheduleExplanationState['reason'] = !config.enabled || !config.creditsEnabled ? 'disabled' : row.pending || row.running >= config.concurrencyLimit ? 'busy' : paymentReason
    ? paymentReason : row.daily_attempts >= config.dailyAttemptLimit ? 'daily_limit'
      : Number(row.daily_cost) + config.reservation > config.dailyBudget || Number(row.monthly_cost) + config.reservation > config.monthlyBudget ? 'budget' : null
  return {
    explanation, pending: !explanation && row.pending, available: !explanation && reason === null,
    reason: explanation ? null : reason,
    provider: config.provider || null,
    credits: { service: input.service ?? 'schedule_explanation', price, charge, available },
  }
}

const RECOVERY_BATCH_SIZE = 100

export async function recoverInterruptedAiRequests(): Promise<boolean> {
  return withTransaction(async client => {
    await client.query("select pg_advisory_xact_lock(hashtext('schedule-explanation-budget'))")
    return releaseInterruptedRequests(client)
  })
}

async function releaseInterruptedRequests(client: QueryClient, userId: string | null = null, attemptId: string | null = null) {
  // A nested-loop rescan of a locking subquery can otherwise exceed the batch limit.
  const interrupted = await client.query<{ id: string; user_id: string | null; credit_service: AiCreditService; points_amount: string }>(
    `with candidates as materialized (
       select id from ai_schedule_usage where status = 'pending' and created_at <= statement_timestamp() - interval '2 minutes'
         and ($1::text is null or user_id = $1) and ($2::text is null or id = $2)
       order by created_at, id limit $3 for update skip locked
     ) update ai_schedule_usage set status = 'failed', settled_at = clock_timestamp(), error_code = 'interrupted'
     where status = 'pending' and id in (select id from candidates)
     returning id, user_id, credit_service, points_amount::text`, [userId, attemptId, RECOVERY_BATCH_SIZE])
  for (const attempt of interrupted.rows) {
    await settleAiCredits(client, { attemptId: attempt.id, userId: attempt.user_id, service: attempt.credit_service,
      amount: attempt.points_amount, succeeded: false })
  }
  return interrupted.rows.length === RECOVERY_BATCH_SIZE
}
