import { randomUUID } from 'node:crypto'
import { requestSchemas } from '../security/request-policy'
import { getValidatedJson } from '../security/request-validation'
import { recordAdminOperationAuditInTransaction } from '../storage/admin-operation-audit-store'
import { query, withTransaction } from '../storage/postgres'
import { authenticateAdminRequest, requireRootAdminPassword } from './admin-auth'
import { jsonResponse } from './license-utils'

// Historical reconciliation remains available independently of new quotes and AI credits.
export default async function adminBillingReconciliation(req: Request): Promise<Response> {
  const auth = await authenticateAdminRequest(req, req.method === 'GET' ? 'sensitive_data_view' : { capability: 'user_manage', requireRecentLogin: true })
  if (!auth.ok) return auth.response
  if (req.method === 'GET') {
    const id = new URL(req.url).searchParams.get('id')
    const cases = await query(`select c.id,c.kind,c.status,c.job_id,c.reservation_id,to_json(c.last_seen_at)#>>'{}' as last_seen_at,c.resolved_at,
        j.status as job_status,r.status as reservation_status,r.amount::text
      from billing_reconciliation_cases c left join optimize_jobs j on j.id=c.job_id
      left join user_balance_reservations r on r.id=c.reservation_id
      where ($1::text is null and c.status='pending_review') or c.id=$1
      order by c.first_seen_at,c.id limit 50`, [id])
    return jsonResponse({ cases: cases.rows }, 200, { 'Cache-Control': 'no-store' })
  }
  if (req.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405)
  const body = await getValidatedJson(req, requestSchemas.adminBillingReconciliation)
  const approval = await requireRootAdminPassword(req, body.root_password)
  if (!approval.ok) return approval.response
  const resolution = { actor: auth.username, approved_by: approval.username, reason: body.reason }
  const closed = await withTransaction(async client => {
    const updated = await client.query(`update billing_reconciliation_cases c set status='resolved',resolved_at=now(),resolution_json=$3
      where id=$1 and last_seen_at=$2 and status='pending_review' and kind='reservation_job_mismatch'
        and exists (select 1 from optimize_jobs j join user_balance_reservations r on r.job_id=j.id
          where j.id=c.job_id and r.id=c.reservation_id and j.status in ('succeeded','failed','cancelled','dead_lettered')
            and r.status in ('consumed','released') and j.status=c.detail_json->>'job_status'
            and r.status=c.detail_json->>'reservation_status' for share of j,r)`, [body.id, body.expected_last_seen_at, resolution])
    if (!updated.rowCount) return false
    await recordAdminOperationAuditInTransaction(client, { actorUsername: auth.username, action: 'billing.case.resolve', targetType: 'billing_case',
      targetId: body.id, requestId: randomUUID(), reason: body.reason, before: { status: 'pending_review' }, after: { status: 'resolved', approved_by: approval.username } })
    return true
  })
  return closed ? jsonResponse({ status: 'resolved' }) : jsonResponse({ error: '案件或账务状态已变化，请重新核对。' }, 409)
}
