import { Buffer } from 'node:buffer'
import OpenAI from 'openai'
import { z } from 'zod'
import type { CompletionUsage } from 'openai/resources/completions'
import type { ResponseUsage } from 'openai/resources/responses/responses'
import { readServerSentEvents } from '../src/lib/server-sent-events'
import { calculateProductionSanity } from '../src/lib/production-sanity'
import { getUpgradePaybackDays } from '../src/lib/upgrade-suggestion-roi'
import { isUpgradeSuggestionCompleted } from '../src/lib/upgrade-suggestion-completion'
import type { OptimizeResult } from '../src/lib/types'
import type { ScheduleExplanationConfig } from './storage/ai-settings-store'
import { accountAiUsage, normalizeAiUsage } from './ai-usage-accounting'
import { getAiPrompt } from './ai-prompts'
import type { AiGenerationResult } from '../src/lib/ai-usage'
import { getProfileWorkspace, type UserGameAccountRecord } from './storage/user-store'
import { attachTrainingCostsToUpgradeSuggestions } from './handlers/training-cost'

export const SCHEDULE_EXPLANATION_VERSION = 'schedule-explanation-v3'

export async function buildCurrentScheduleExplanationSummary(result: OptimizeResult, profile: UserGameAccountRecord) {
  if (!result.upgrade_suggestions?.length) return buildScheduleExplanationSummary(result)
  const workspace = await getProfileWorkspace(profile.id)
  const suggestions = await attachTrainingCostsToUpgradeSuggestions({
    suggestions: result.upgrade_suggestions.slice(0, 3), operators: workspace?.operators ?? [], profile,
  })
  return buildScheduleExplanationSummary({ ...result, upgrade_suggestions: suggestions.filter((suggestion) => !isUpgradeSuggestionCompleted(suggestion)) })
}

export function buildScheduleExplanationSummary(result: OptimizeResult) {
  const daily = result.daily_production
  const economy = result.orundum_economy
  const dailySanity = daily && !economy ? calculateProductionSanity(daily).value : null
  const baseline = result.maa_default_comparison
  const baselineSanity = baseline && !economy ? calculateProductionSanity(baseline.baseline.daily_production).value : null
  return {
    layout: result.buildingType,
    mode: result.schedule_mode === 'rotation' ? '游戏内轮换' : 'MAA 排班',
    shiftHours: result.shift_hours?.slice(0, 24).map(amount) ?? null,
    planCount: result.plans.length,
    daily: daily ? {
      lmd: amount(daily.trading?.LMD),
      lmdAfterOrundumCost: amount(economy?.daily_lmd_net),
      experience: amount(daily.manufacturing?.['Battle Record'] === undefined ? undefined : daily.manufacturing['Battle Record'] * 1000),
      pureGoldNet: amount(daily.net?.['Pure Gold']),
      orundum: amount(economy?.short_term_orundum ?? daily.trading?.Orundum),
      sustainableOrundum: amount(economy?.sustainable_orundum),
      equivalentSanity: amount(dailySanity),
    } : null,
    maaDefaultComparison: baseline && dailySanity !== null && baselineSanity !== null ? {
      dailySanityDelta: amount(dailySanity - baselineSanity),
      gainPercent: baselineSanity > 0 ? amount((dailySanity - baselineSanity) / baselineSanity * 100) : null,
      warnings: baseline.warnings.slice(0, 2).map((warning) => warning.slice(0, 120)),
    } : null,
    orundumPlan: economy ? {
      bottleneck: economy.bottleneck,
      inventoryDaysRemaining: amount(economy.inventory_depletion_days),
      lmdDaysRemaining: amount(economy.lmd_inventory_depletion_days),
    } : null,
    mood: result.mood_simulation ? { valid: result.mood_simulation.valid, stable: result.mood_simulation.daily_loop_stable } : null,
    inventoryWarnings: result.inventory_warnings?.slice(0, 5).map((item) => ({ product: item.product, daysRemaining: amount(item.days_remaining) })) ?? [],
    inventory: result.intermediate_depletion?.slice(0, 3).map((item) => ({
      product: item.product, stock: amount(item.stock), netPerDay: amount(item.net_per_day), daysRemaining: amount(item.days_remaining),
    })) ?? [],
    training: result.upgrade_suggestions?.slice(0, 3).map((item) => {
      const cost = item.training_cost
      const gain = item.roi?.daily_sanity_gain
      const totalCost = cost?.status === 'available' ? cost.totals.equivalent_sanity : null
      return {
        operators: (item.type === 'single' ? [item.name] : item.ops.map((op) => op.name)).slice(0, 5).map((name) => name.slice(0, 40)),
        dailySanityGain: amount(gain),
        gainPercentOfCurrent: dailySanity !== null && dailySanity > 0 && gain != null ? amount(gain / dailySanity * 100) : null,
        costStatus: cost?.status ?? 'unavailable',
        totalCostSanity: amount(totalCost),
        missingSanity: cost?.status === 'available' ? amount(cost.missing.equivalent_sanity) : null,
        stockCoversTraining: cost?.status === 'available' ? cost.missing.cash === 0 && cost.missing.exp === 0
          && cost.missing.materials.every((material) => material.count === 0) : null,
        materialGatheringPaybackDays: amount(getUpgradePaybackDays(item)),
        totalCostPaybackDays: totalCost != null && gain != null && gain > 0 ? amount(totalCost / gain) : null,
        dailyOrundumGain: amount(item.orundum_roi?.daily_orundum_gain),
        sustainableOrundumGain: amount(item.orundum_roi?.sustainable_orundum_gain),
      }
    }) ?? [],
    trainingSuggestionsStatus: result.upgrade_suggestions_status ?? null,
  }
}

function amount(value: number | null | undefined) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 100) / 100 : null
}

export function generateScheduleExplanation(summary: ReturnType<typeof buildScheduleExplanationSummary>, config: ScheduleExplanationConfig, onDelta?: (text: string) => void) {
  return generateAiText(JSON.stringify(summary), config, getAiPrompt('schedule_explanation', config), onDelta)
}

export async function generateAiText(content: string, config: ScheduleExplanationConfig, system: string, onDelta?: (text: string) => void): Promise<AiGenerationResult> {
  // UTF-8 bytes plus message overhead conservatively bound text tokens for the supported chat models.
  if (!config.enabled) throw new Error('explanation_disabled')
  if (Buffer.byteLength(system + content, 'utf8') + 512 > config.maxInputTokens) throw new Error('explanation_input_too_large')
  let outputText = ''
  try {
    const answer = onDelta ? await requestExplanationStream(content, config, (delta) => {
      outputText += delta
      if (outputText.length > 4000) throw new Error('explanation_output_too_large')
      onDelta(delta)
    }, system) : await requestExplanation(content, config, system)
    const text = answer.text?.trim()
    const validText = answer.complete && text && text.length <= 4000 ? text : null
    return { text: validText, outputText: answer.text ?? null, ...accountAiUsage(answer.usage, config), providerRequestId: answer.providerRequestId,
      errorCode: validText ? null : 'incomplete_output' }
  } catch {
    // Provider exceptions can contain credentials; retain only text already received from the model.
    return { text: null, outputText: outputText || null, ...accountAiUsage(null, config), providerRequestId: null, errorCode: 'provider_error' }
  }
}

async function requestExplanation(content: string, config: ScheduleExplanationConfig, system: string) {
  if (config.protocol === 'anthropic_messages') {
    const response = await fetch(`${config.baseURL.replace(/\/$/, '')}/messages`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(config.timeoutMs),
      headers: { 'content-type': 'application/json', 'x-api-key': config.apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: config.model, max_tokens: config.maxOutputTokens, system, messages: [{ role: 'user', content }] }),
    })
    if (!response.ok) throw new Error('ai_provider_failed')
    const result = anthropicResponse.parse(await response.json())
    return { text: result.content.filter((item) => item.type === 'text').map((item) => item.text ?? '').join('\n'),
      complete: result.stop_reason === 'end_turn', providerRequestId: response.headers.get('request-id')?.slice(0, 200) ?? null,
      usage: normalizeAiUsage({ input: result.usage?.input_tokens, output: result.usage?.output_tokens,
        cached: result.usage?.cache_read_input_tokens, write: result.usage?.cache_creation_input_tokens,
        write5m: result.usage?.cache_creation?.ephemeral_5m_input_tokens,
        write1h: result.usage?.cache_creation?.ephemeral_1h_input_tokens }, config.protocol) }
  }
  const client = new OpenAI({ apiKey: config.apiKey, baseURL: config.baseURL, maxRetries: 0, timeout: config.timeoutMs })
  if (config.protocol === 'openai_responses') {
    const response = await client.responses.create({ model: config.model, max_output_tokens: config.maxOutputTokens,
      instructions: system, input: content, store: false })
    const refusal = response.output?.flatMap((item) => item.type === 'message' ? item.content.flatMap((part) => part.type === 'refusal' ? [part.refusal] : []) : []).join('\n')
    return { text: response.output_text || refusal, complete: response.status === 'completed' && !refusal, providerRequestId: response._request_id?.slice(0, 200) ?? null,
      usage: normalizeAiUsage({ input: response.usage?.input_tokens, output: response.usage?.output_tokens,
        cached: response.usage?.input_tokens_details?.cached_tokens }, config.protocol) }
  }
  const response = await client.chat.completions.create({
    model: config.model, max_tokens: config.maxOutputTokens,
    messages: [{ role: 'system', content: system }, { role: 'user', content }],
  })
  const choice = response.choices[0]
  return { text: choice?.message.content ?? choice?.message.refusal, complete: choice?.finish_reason === 'stop' && !choice.message.refusal, providerRequestId: response._request_id?.slice(0, 200) ?? null,
    usage: normalizeAiUsage({ input: response.usage?.prompt_tokens, output: response.usage?.completion_tokens,
      cached: response.usage?.prompt_tokens_details?.cached_tokens }, config.protocol) }
}

async function requestExplanationStream(content: string, config: ScheduleExplanationConfig, onDelta: (text: string) => void, system: string) {
  const signal = AbortSignal.timeout(config.timeoutMs)
  if (config.protocol === 'anthropic_messages') {
    const response = await fetch(`${config.baseURL.replace(/\/$/, '')}/messages`, {
      method: 'POST', redirect: 'error', signal,
      headers: { 'content-type': 'application/json', 'x-api-key': config.apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: config.model, max_tokens: config.maxOutputTokens, stream: true,
        system, messages: [{ role: 'user', content }] }),
    })
    if (!response.ok || !response.headers.get('content-type')?.includes('text/event-stream') || !response.body) {
      await response.body?.cancel()
      throw new Error('ai_provider_failed')
    }
    let text = '', stop: string | null = null, ended = false
    let usage: z.infer<typeof anthropicResponse>['usage']
    for await (const data of readServerSentEvents(response.body)) {
      const event = anthropicStreamEvent.parse(JSON.parse(data))
      if (event.type === 'error') throw new Error('ai_provider_failed')
      if (event.type === 'message_start') usage = event.message?.usage
      if (event.type === 'message_delta') {
        stop = event.delta?.stop_reason ?? null
        if (usage) usage = { ...usage, ...event.usage }
      }
      const delta = event.type === 'content_block_delta' && event.delta?.type === 'text_delta' ? event.delta.text
        : event.type === 'content_block_start' && event.content_block?.type === 'text' ? event.content_block.text : undefined
      if (delta) { onDelta(delta); text += delta }
      if (event.type === 'message_stop') { ended = true; break }
    }
    return { text, complete: ended && stop === 'end_turn', providerRequestId: response.headers.get('request-id')?.slice(0, 200) ?? null,
      usage: ended ? normalizeAiUsage({ input: usage?.input_tokens, output: usage?.output_tokens,
        cached: usage?.cache_read_input_tokens, write: usage?.cache_creation_input_tokens,
        write5m: usage?.cache_creation?.ephemeral_5m_input_tokens, write1h: usage?.cache_creation?.ephemeral_1h_input_tokens }, config.protocol) : null }
  }
  const client = new OpenAI({ apiKey: config.apiKey, baseURL: config.baseURL, maxRetries: 0, timeout: config.timeoutMs })
  if (config.protocol === 'openai_responses') {
    const { data: stream, request_id } = await client.responses.create({ model: config.model, max_output_tokens: config.maxOutputTokens,
      instructions: system, input: content, store: false, stream: true }, { signal }).withResponse()
    let text = '', complete = false, refused = false
    let usage: ResponseUsage | undefined
    for await (const event of stream) {
      if (event.type === 'response.output_text.delta' || event.type === 'response.refusal.delta') { onDelta(event.delta); text += event.delta }
      if (event.type === 'response.refusal.delta') refused = true
      if (event.type === 'error') throw new Error('ai_provider_failed')
      if (event.type === 'response.completed' || event.type === 'response.incomplete' || event.type === 'response.failed') {
        complete = event.type === 'response.completed' && event.response.status === 'completed'
        usage = event.response.usage
      }
    }
    return { text, complete: complete && !refused, providerRequestId: request_id?.slice(0, 200) ?? null,
      usage: normalizeAiUsage({ input: usage?.input_tokens, output: usage?.output_tokens,
        cached: usage?.input_tokens_details?.cached_tokens }, config.protocol) }
  }
  const { data: stream, request_id } = await client.chat.completions.create({ model: config.model, max_tokens: config.maxOutputTokens,
    messages: [{ role: 'system', content: system }, { role: 'user', content }], stream: true,
    stream_options: { include_usage: true } }, { signal }).withResponse()
  let text = '', finish: string | null = null, refused = false
  let usage: CompletionUsage | null | undefined
  for await (const event of stream) {
    const choice = event.choices.find((item) => item.index === 0)
    const delta = choice?.delta.content ?? choice?.delta.refusal
    if (choice?.delta.refusal) refused = true
    if (delta) { onDelta(delta); text += delta }
    if (choice?.finish_reason) finish = choice.finish_reason
    if (event.usage) usage = event.usage
  }
  return { text, complete: finish === 'stop' && !refused, providerRequestId: request_id?.slice(0, 200) ?? null,
    usage: normalizeAiUsage({ input: usage?.prompt_tokens, output: usage?.completion_tokens,
      cached: usage?.prompt_tokens_details?.cached_tokens }, config.protocol) }
}

const anthropicResponse = z.object({
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
  stop_reason: z.string().nullable(),
  usage: z.object({ input_tokens: z.number().int().nonnegative(), output_tokens: z.number().int().nonnegative(),
    cache_read_input_tokens: z.number().int().nonnegative().optional(),
    cache_creation_input_tokens: z.number().int().nonnegative().optional(),
    cache_creation: z.object({ ephemeral_5m_input_tokens: z.number().int().nonnegative().optional(),
      ephemeral_1h_input_tokens: z.number().int().nonnegative().optional() }).optional(),
  }).optional(),
})

const anthropicStreamEvent = z.object({
  type: z.string(),
  message: z.object({ usage: anthropicResponse.shape.usage }).optional(),
  usage: anthropicResponse.shape.usage.unwrap().partial().optional(),
  delta: z.object({ type: z.string().optional(), text: z.string().optional(), stop_reason: z.string().nullable().optional() }).optional(),
  content_block: z.object({ type: z.string(), text: z.string().optional() }).optional(),
})
