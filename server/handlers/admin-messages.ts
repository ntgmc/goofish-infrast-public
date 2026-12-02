import { adminMessageRequestSchema, MessageVariableError } from '../../src/lib/inbox-contracts'
import { getValidatedJson } from '../security/request-validation'
import { createInboxCampaign, listInboxCampaigns, listInboxDeliveries, listInboxTemplates, mutateInboxCampaign, previewInboxCampaign, saveInboxTemplate } from '../storage/inbox-admin-store'
import { InboxError } from '../storage/inbox-store'
import { authenticateAdminRequest } from './admin-auth'
import { jsonResponse } from './license-utils'

export default async function adminMessagesHandler(req: Request): Promise<Response> {
  const auth = await authenticateAdminRequest(req, 'admin_manage')
  if (!auth.ok) return auth.response
  try {
    if (req.method === 'GET') {
      const url = new URL(req.url)
      const page = Number(url.searchParams.get('page') ?? 1)
      if (!Number.isInteger(page) || page < 1) throw new InboxError('页码无效。')
      const id = url.searchParams.get('id')
      return jsonResponse(id ? await listInboxDeliveries(id, page) : { templates: await listInboxTemplates(), ...await listInboxCampaigns(page) }, 200, { 'Cache-Control': 'no-store' })
    }
    if (req.method !== 'POST') return jsonResponse({ error: '不支持的请求方式。' }, 405)
    const body = await getValidatedJson(req, adminMessageRequestSchema)
    if (body.action === 'preview') return jsonResponse(await previewInboxCampaign(auth.username, body.content, body.audience), 200, { 'Cache-Control': 'no-store' })
    if (body.action === 'template') await saveInboxTemplate(auth.username, body)
    else if (body.action === 'send') return jsonResponse({ id: await createInboxCampaign(auth.username, body) }, 200, { 'Cache-Control': 'no-store' })
    else await mutateInboxCampaign(auth.username, body.id, body.action)
    return jsonResponse({ ok: true }, 200, { 'Cache-Control': 'no-store' })
  } catch (error) {
    if (error instanceof MessageVariableError) return jsonResponse({ error: error.message }, 400)
    if (error instanceof InboxError) return jsonResponse({ error: error.message }, error.status)
    console.error('admin messages failed', error instanceof Error ? error.name : 'unknown')
    return jsonResponse({ error: '消息操作失败，请检查内容后重试。' }, 500)
  }
}
