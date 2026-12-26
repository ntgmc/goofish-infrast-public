import { parsePublicContentDraft } from '../../src/lib/public-content'
import { requestSchemas } from '../security/request-policy'
import { getValidatedJson } from '../security/request-validation'
import { getPublicContentSettings, savePublicContentSettings } from '../storage/public-content-settings-store'
import { SettingsConflictError, UnreadablePublicContentError } from '../storage/settings-conflict'
import { randomUUID } from 'node:crypto'
import { getRequestClientIp } from '../security/client-ip'
import { authenticateAdminRequest } from './admin-auth'
import { jsonResponse } from './user-auth'

export default async function adminPublicContentHandler(req: Request): Promise<Response> {
  const authentication = await authenticateAdminRequest(req, 'admin_manage')
  if (!authentication.ok) return authentication.response
  try {
    if (req.method === 'GET') return settingsResponse(await getPublicContentSettings())
    if (req.method !== 'PUT') return jsonResponse({ error: 'Method not allowed' }, 405)
    const parsed = requestSchemas.adminPublicContent.safeParse(
      await getValidatedJson(req, requestSchemas.adminPublicContent),
    )
    if (!parsed.success) return invalidSettingsResponse(parsed.error.issues)
    const { expected_revision: expectedRevision, ...draft } = parsed.data
    return settingsResponse(await savePublicContentSettings(parsePublicContentDraft(draft), expectedRevision, {
      actorUsername: authentication.username, requestId: req.headers.get('x-request-id')?.trim() || randomUUID(),
      clientIp: getRequestClientIp(req),
    }))
  } catch (error) {
    if (error instanceof SettingsConflictError) return settingsConflictResponse()
    if (error instanceof UnreadablePublicContentError) {
      return jsonResponse({ error: error.message, code: 'public_content_incompatible' }, 503, { 'Cache-Control': 'no-store' })
    }
    throw error
  }
}

function settingsResponse(settings: Awaited<ReturnType<typeof getPublicContentSettings>>): Response {
  return jsonResponse({ settings }, 200, { 'Cache-Control': 'no-store' })
}

function invalidSettingsResponse(issues: ReadonlyArray<{ path: PropertyKey[]; code: string }>): Response {
  return jsonResponse({
    error: 'Request body does not match the expected schema.',
    code: 'invalid_request',
    issues: issues.slice(0, 10).map((issue) => ({ path: issue.path.map(String).join('.'), code: issue.code })),
  }, 400)
}

function settingsConflictResponse(): Response {
  return jsonResponse({
    error: '配置已被其他管理员更新，请重新加载后再保存。',
    code: 'settings_conflict',
  }, 409)
}
