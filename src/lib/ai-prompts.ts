import { z } from 'zod'
import { AI_CREDIT_SERVICES, aiAcceptedPointsSchema, type AiCreditService } from './ai-credits'
import { workspaceAssistantRequestSchema, type WorkspaceAssistantReply } from './workspace-assistant'
import type { ScheduleExplanationState } from './schedule-explanation'
import type { AiUsageRecord } from './ai-usage'

export const AI_PROMPT_TASKS = AI_CREDIT_SERVICES
export const aiPromptTaskSchema = z.enum(AI_PROMPT_TASKS)
export const aiPromptTextSchema = z.string().trim().min(1).max(12000)
export const DEFAULT_AI_PROMPT_OVERRIDES = { schedule_explanation: null, comparison: null, cultivation: null, changes: null }
export const aiPromptOverridesSchema = z.strictObject({
  schedule_explanation: aiPromptTextSchema.nullable().default(null), comparison: aiPromptTextSchema.nullable().default(null),
  cultivation: aiPromptTextSchema.nullable().default(null), changes: aiPromptTextSchema.nullable().default(null),
}).default(DEFAULT_AI_PROMPT_OVERRIDES)
export type AiPromptTask = AiCreditService
export interface AdminAiPrompts {
  prompts: Record<AiPromptTask, string>
  defaults: Record<AiPromptTask, string>
  revision: number
  updated_at: string | null
}
export const adminAiPromptUpdateSchema = z.strictObject({
  task: aiPromptTaskSchema, prompt: aiPromptTextSchema.nullable(), expected_revision: z.number().int().nonnegative(),
  reason: z.string().trim().min(2).max(500),
})
const id = z.string().trim().min(1).max(128)
export const aiPromptSampleSchema = z.union([
  z.strictObject({ task: z.literal('schedule_explanation'), profile_id: id, result_id: id }),
  workspaceAssistantRequestSchema,
])
export type AiPromptSample = z.infer<typeof aiPromptSampleSchema>
export const aiPromptTrialRequestSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('prepare'), sample: aiPromptSampleSchema }),
  z.strictObject({ action: z.literal('run'), sample: aiPromptSampleSchema, prompt: aiPromptTextSchema,
    request_id: z.uuid(), input_hash: z.string().regex(/^[a-f0-9]{64}$/), accepted_points: aiAcceptedPointsSchema }),
])
export interface AiGenerationContext {
  task: AiPromptTask
  prompt_hash: string
  input_hash: string
  settings_revision: number
  trial: boolean
  max_input_tokens: number
  max_output_tokens: number
  timeout_ms: number
}
export interface AiPromptTrial {
  request_id: string
  task: AiPromptTask
  profile_id: string
  result_id: string | null
  text: string | null
  reply: WorkspaceAssistantReply | null
  item: AiUsageRecord
}
export interface AiPromptPreparedSample {
  user_id: string
  sample: AiPromptSample
  content: string
  input_hash: string
  state: ScheduleExplanationState
}
export interface AiPromptTrialAccount {
  user: { id: string; email: string }
  profiles: Array<{ id: string; name: string }>
  results: Array<{ id: string; name: string; source: string }>
}
