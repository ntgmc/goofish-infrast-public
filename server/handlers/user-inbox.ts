import { inboxUserRequestSchema } from '../../src/lib/inbox-contracts'
import { claimInboxReminder, getInboxState, InboxError, recordInboxClick, saveInboxPreferences, snoozeInboxProfile, updateInboxMessage } from '../storage/inbox-store'
import { getValidatedJson } from '../security/request-validation'
import { withTransaction } from '../storage/postgres'
import { jsonResponse, requireUserSession } from './user-auth'

export default async function userInboxHandler(req: Request): Promise<Response> {
  try {
    const auth = await requireUserSession(req)
    if (!auth) return jsonResponse({ error: '请先登录。' }, 401)
    if (req.method === 'GET') return jsonResponse(await getInboxState(auth.user.id), 200, { 'Cache-Control': 'no-store' })
    if (req.method !== 'POST') return jsonResponse({ error: '不支持的请求方式。' }, 405)
    const body = await getValidatedJson(req, inboxUserRequestSchema)
    if (body.action === 'preferences') await saveInboxPreferences(auth.user.id, body.preferences)
    else if (body.action === 'archive' || body.action === 'restore') await updateInboxMessage(auth.user.id, body.id, body.action === 'archive')
    else if (body.action === 'click') return jsonResponse({ href: await recordInboxClick(auth.user.id, body.id, body.index) }, 200, { 'Cache-Control': 'no-store' })
    else if (body.action === 'snooze') await withTransaction((client) => snoozeInboxProfile(client, auth.user.id, body.profile_id, body.cycle, new Date().toISOString()))
    else if (body.action === 'reminder_seen') {
      const claimed = await claimInboxReminder(auth.user.id, body.profile_id, body.cycle, body.stage)
      return jsonResponse({ ...await getInboxState(auth.user.id), claimed }, 200, { 'Cache-Control': 'no-store' })
    }
    return jsonResponse(await getInboxState(auth.user.id), 200, { 'Cache-Control': 'no-store' })
  } catch (error) {
    if (error instanceof InboxError) return jsonResponse({ error: error.message }, error.status)
    console.error('inbox action failed', error instanceof Error ? error.name : 'unknown')
    return jsonResponse({ error: '消息更新失败，请重试。' }, 500)
  }
}
