import { randomUUID } from 'node:crypto'
import { adminAiPromptUpdateSchema } from '../../src/lib/ai-prompts'
import { getValidatedJson, RequestInputError } from '../security/request-validation'
import { getAdminAiPrompts, saveAdminAiPrompt } from '../storage/ai-settings-store'
import { SettingsConflictError } from '../storage/settings-conflict'
import { authenticateAdminRequest } from './admin-auth'
import { jsonResponse } from './user-auth'

export default async function adminAiPromptsHandler(req: Request): Promise<Response> {
  const auth = await authenticateAdminRequest(req, 'admin_manage')
  if (!auth.ok) return auth.response
  try {
    if (req.method === 'PUT') {
      const update = await getValidatedJson(req, adminAiPromptUpdateSchema, true)
      await saveAdminAiPrompt(update, auth.username, req.headers.get('x-request-id')?.trim() || randomUUID())
    } else if (req.method !== 'GET') return jsonResponse({ error: '方法不允许。' }, 405)
    return jsonResponse(await getAdminAiPrompts(), 200, { 'Cache-Control': 'no-store' })
  } catch (error) {
    if (error instanceof SettingsConflictError) return jsonResponse({ error: 'AI 配置已更新，请重新载入后发布。', code: 'settings_conflict' }, 409)
    if (error instanceof RequestInputError) return jsonResponse({ error: '请填写提示词和修改原因，提示词最多 12000 字。', code: error.code }, error.status)
    return jsonResponse({ error: '提示词读取或发布失败，请稍后重试。' }, 503)
  }
}
