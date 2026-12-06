import type { AiPromptTask, AiPromptTrial } from '../../src/lib/ai-prompts'
import type { WorkspaceAssistantReply } from '../../src/lib/workspace-assistant'
import { query } from './postgres'
import { getAiUsage } from './ai-usage-store'

export async function findAiPromptTrial(userId: string, requestId: string) {
  const result = await query<{ attempt_id: string; profile_id: string; result_id: string | null; task: AiPromptTask }>(
    'select attempt_id, profile_id, result_id, task from ai_prompt_trials where user_id = $1 and request_id = $2::uuid', [userId, requestId])
  return result.rows[0] ?? null
}

export async function readAiPromptTrial(userId: string, requestId: string): Promise<AiPromptTrial | null> {
  const result = await query<{ attempt_id: string; profile_id: string; result_id: string | null; task: AiPromptTask;
    response_json: { text: string; reply: WorkspaceAssistantReply | null } | null }>(
    'select attempt_id, profile_id, result_id, task, response_json from ai_prompt_trials where user_id = $1 and request_id = $2::uuid', [userId, requestId])
  const trial = result.rows[0]
  if (!trial) return null
  const usage = await getAiUsage(trial.attempt_id)
  if (!usage) return null
  const interrupted = usage.item.status === 'pending' && Date.parse(usage.item.created_at) <= Date.now() - 120000
  return { request_id: requestId, task: trial.task, profile_id: trial.profile_id, result_id: trial.result_id,
    text: trial.response_json?.text ?? null, reply: trial.response_json?.reply ?? null,
    item: interrupted ? { ...usage.item, status: 'failed', error_code: 'interrupted' } : usage.item }
}
