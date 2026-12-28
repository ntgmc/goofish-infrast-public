import { randomUUID } from 'node:crypto'
import { requestSchemas } from '../security/request-policy'
import { getValidatedJson } from '../security/request-validation'
import { recordAdminOperationAuditInTransaction } from '../storage/admin-operation-audit-store'
import { withTransaction, type QueryClient } from '../storage/postgres'
import { authenticateAdminRequest } from './admin-auth'
import { jsonResponse } from './license-utils'

const targets = {
  quote: `select q.retention_managed, null::timestamptz as details_cleared_at,
    case when confirmed_at is null and admitted_job_id is null then expires_at + interval '168 hours' end as due_at
    from metered_billing_quotes q where q.id=$1`,
  event: `select retention_managed, details_cleared_at, processed_at + interval '2160 hours' as due_at
    from inbox_profile_events where id=$1`,
  letter: `select j.retention_managed, l.details_cleared_at,
    case when l.status in ('discarded','resolved','replayed') then l.resolved_at + interval '720 hours' end as due_at
    from optimization_dead_letters l join optimize_jobs j on j.id=l.job_id where l.id=$1`,
}
type Kind = keyof typeof targets
function validId(kind: Kind, id: string) {
  return kind === 'event' ? /^[1-9]\d{0,18}$/.test(id) && BigInt(id) <= 9223372036854775807n : id.length > 0 && id.length <= 128
}
function holdTarget(kind: Kind, id: string) {
  return [kind === 'quote' ? id : null, kind === 'event' ? id : null, kind === 'letter' ? id : null]
}
async function lookup(client: QueryClient, kind: Kind, id: string, lock: boolean) {
  const target = (await client.query<{ retention_managed: boolean | null; details_cleared_at: Date | null; due_at: Date | null }>(
    targets[kind] + (lock ? ' for update' : ''), [id])).rows[0]
  if (!target) return null
  const holds = await client.query<{ id: string }>(
    'select id from detail_retention_holds where quote_id=$1 or event_id=$2 or letter_id=$3 order by id', holdTarget(kind, id))
  return { kind, id, managed: target.retention_managed === true, due_at: target.retention_managed ? target.due_at : null,
    details_cleared_at: target.details_cleared_at, holds: holds.rows.map(row => row.id) }
}

export default async function adminDetailRetention(req: Request) {
  const auth = await authenticateAdminRequest(req, req.method === 'GET' ? 'sensitive_data_view' : { capability: 'admin_manage', requireRecentLogin: true })
  if (!auth.ok) return auth.response
  const headers = { 'Cache-Control': 'no-store' }
  if (req.method !== 'GET' && req.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405)
  const body = req.method === 'POST' ? await getValidatedJson(req, requestSchemas.adminDetailRetention, true) : null
  return withTransaction(async client => {
    const control = (await client.query<{ enabled: boolean; revision: number }>(
      `select enabled, revision from detail_retention_control where singleton for ${body ? 'update' : 'share'}`)).rows[0]
    if (!control) return jsonResponse({ error: '清理设置不可用，请检查数据库迁移。' }, 503, headers)
    if (!body) {
      const params = new URL(req.url).searchParams
      const kind = params.get('kind')
      const id = params.get('id') ?? ''
      if (!kind && !id) return jsonResponse(control, 200, headers)
      if ((kind !== 'quote' && kind !== 'event' && kind !== 'letter') || !validId(kind, id)) return jsonResponse({ error: '请提供正确的记录类型和编号。' }, 400, headers)
      const target = await lookup(client, kind, id, false)
      return target ? jsonResponse(target, 200, headers) : jsonResponse({ error: '未找到该记录。' }, 404, headers)
    }
    const audit = { actorUsername: auth.username, action: `detail_retention.${body.action}`, reason: body.reason, requestId: randomUUID() }
    const conflict = () => jsonResponse({ error: '记录、争议或设置已变化，请重新核对。' }, 409, headers)
    if (body.action === 'configure') {
      if (control.revision !== body.expected_revision) return conflict()
      const updated = await client.query('update detail_retention_control set enabled=$1, revision=revision+1 where singleton returning enabled, revision', [body.enabled])
      await recordAdminOperationAuditInTransaction(client, { ...audit, targetType: 'detail_retention', targetId: 'global', before: control, after: updated.rows[0] })
      return jsonResponse(updated.rows[0], 200, headers)
    }
    const { kind, id, hold_id } = body
    if (!validId(kind, id)) return jsonResponse({ error: '记录编号无效。' }, 400, headers)
    const target = await lookup(client, kind, id, true)
    if (!target?.managed || target.details_cleared_at) return conflict()
    const values = [...holdTarget(kind, id), hold_id]
    const changed = body.action === 'hold'
      ? await client.query(`insert into detail_retention_holds(quote_id,event_id,letter_id,id)
          values ($1,$2,$3,$4) on conflict do nothing`, values)
      : await client.query(`update detail_retention_holds set quote_id=null,event_id=null,letter_id=null,released_at=clock_timestamp()
          where id=$4 and (quote_id=$1 or event_id=$2 or letter_id=$3)`, values)
    if (!changed.rowCount) return conflict()
    const after = await lookup(client, kind, id, false)
    await recordAdminOperationAuditInTransaction(client, { ...audit, targetType: `retention_${kind}`, targetId: id, before: target, after })
    return jsonResponse(after, 200, headers)
  })
}
