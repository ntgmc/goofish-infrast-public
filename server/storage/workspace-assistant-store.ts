import { savedWorkspaceAssistantRequestSchema, type WorkspaceAssistantRequest, type SavedWorkspaceAssistantRequest } from '../../src/lib/workspace-assistant'
import { query } from './postgres'

export async function readWorkspaceAssistantRequest(userId: string, profileId: string, task: WorkspaceAssistantRequest['task'], requestId?: string): Promise<SavedWorkspaceAssistantRequest | null> {
  const result = await query<{ request_id: string; request_json: unknown; reply_json: unknown; status: string; error_code: string | null; created_at: Date }>(
    `select request.request_id, request.request_json, request.reply_json, usage.status, usage.error_code, usage.created_at
     from ai_workspace_requests request join ai_schedule_usage usage on usage.id = request.attempt_id
     where request.user_id = $1 and request.profile_id = $2 and request.task = $3 and ($4::uuid is null or request.request_id = $4::uuid)
     order by usage.created_at desc, request.attempt_id desc limit 1`, [userId, profileId, task, requestId ?? null])
  const row = result.rows[0]
  if (!row) return null
  const interrupted = row.status === 'pending' && row.created_at.getTime() <= Date.now() - 120000
  return savedWorkspaceAssistantRequestSchema.parse({ request_id: row.request_id, request: row.request_json, reply: row.reply_json,
    status: interrupted ? 'failed' : row.status, error_code: interrupted ? 'interrupted' : row.error_code, created_at: row.created_at.toISOString() })
}
