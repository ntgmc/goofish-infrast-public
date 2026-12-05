import { randomUUID } from 'node:crypto'
import { attendanceAdminRequestSchema, attendanceDay, type AttendanceAdminPage } from '../../src/lib/skland-attendance'
import { getValidatedJson } from '../security/request-validation'
import { executeAttendance } from '../skland-attendance'
import { AttendanceError } from '../skland-attendance-policy'
import { readAttendanceDays, readAttendanceSettings } from '../storage/skland-attendance-store'
import { query, withTransaction } from '../storage/postgres'
import { recordAdminOperationAuditInTransaction } from '../storage/admin-operation-audit-store'
import { ensureDatabaseSchema } from '../storage/schema'
import { authenticateAdminRequest } from './admin-auth'
import { jsonResponse } from './license-utils'

export default async function adminAttendanceHandler(req: Request): Promise<Response> {
  const auth = await authenticateAdminRequest(req, 'admin_manage')
  if (!auth.ok) return auth.response
  try {
    await ensureDatabaseSchema()
    if (req.method === 'POST') {
      const body = await getValidatedJson(req, attendanceAdminRequestSchema)
      const settings = await readAttendanceSettings(body.user_id, body.uid)
      if (!settings?.enabled || !settings.profile_id) throw new AttendanceError('用户未开启自动签到。')
      const games = settings.endfield_enabled ? ['arknights', 'endfield'] as const : ['arknights'] as const
      const results = await Promise.all(games.map((game) => readAttendanceDays(body.user_id, body.uid, new Date(), game)))
      const today = results.flat().find((row) => row.day === attendanceDay() && ['failed', 'retrying', 'unknown'].includes(row.state))
      if (!today) throw new AttendanceError('只能重试今天的临时失败。')
      await withTransaction((client) => recordAdminOperationAuditInTransaction(client, { actorUsername: auth.username, action: 'skland_attendance.retry', targetType: 'skland_attendance', targetId: `${body.user_id}:${body.uid}`, requestId: randomUUID(), reason: body.reason, after: { day: today.day } }))
      await executeAttendance(body.user_id, settings.profile_id, 'admin')
      return jsonResponse({ ok: true }, 200, { 'Cache-Control': 'no-store' })
    }
    if (req.method !== 'GET') return jsonResponse({ error: '不支持的请求方式。' }, 405)
    const url = new URL(req.url)
    const page = Number(url.searchParams.get('page') ?? 1)
    const search = (url.searchParams.get('search') ?? '').trim()
    if (!Number.isInteger(page) || page < 1 || search.length > 320) throw new AttendanceError('查询条件无效。', 400)
    const filter = '($1=\'\' or s.uid=$1 or s.user_id=$1 or u.email ilike \'%\' || $1 || \'%\')'
    const [rows, count, summary] = await Promise.all([
      query<AttendanceAdminPage['rows'][number]>(`select s.user_id,u.email,s.uid,s.enabled,s.endfield_enabled,s.profile_id,s.pause_reason,
        (select to_jsonb(e) - 'awards_json' - 'roles_json' - 'diagnostic_json' || jsonb_build_object('day',e.day::text,'awards',e.awards_json,'roles',e.roles_json,'diagnostic',e.diagnostic_json) from skland_attendance_days e where e.user_id=s.user_id and e.uid=s.uid and e.day=$2 and e.game='endfield') as endfield_day,
        case when d.day is null then null else jsonb_build_object('day',d.day::text,'state',d.state,'attempted_at',d.attempted_at,'finished_at',d.finished_at,'auto_attempts',d.auto_attempts,'retry_at',d.retry_at,'error',d.error,'awards',d.awards_json,'game',d.game,'roles',d.roles_json,'diagnostic',d.diagnostic_json) end as day
        from skland_attendance_settings s join user_accounts u on u.id=s.user_id left join skland_attendance_days d on d.user_id=s.user_id and d.uid=s.uid and d.day=$2 and d.game='arknights'
        where ${filter} order by d.attempted_at desc nulls last,s.user_id,s.uid limit 25 offset $3`, [search, attendanceDay(), (page - 1) * 25]),
      query<{ total: number }>(`select count(*)::integer as total from skland_attendance_settings s join user_accounts u on u.id=s.user_id where ${filter}`, [search]),
      query<AttendanceAdminPage['summary']>(`select count(*) filter(where d.state in ('success','already') and (not s.endfield_enabled or e.state in ('success','already','skipped')))::integer as completed,
        count(*) filter(where d.state in ('failed','missed','needs_action','unknown') or s.endfield_enabled and e.state in ('failed','missed','needs_action','unknown') or s.enabled and s.requires_confirmation)::integer as failed,
        count(*) filter(where s.enabled and not s.requires_confirmation and (d.day is null or d.state in ('pending','running','retrying') or s.endfield_enabled and (e.day is null or e.state in ('pending','running','retrying'))))::integer as pending,to_json(greatest(max(d.attempted_at),max(e.attempted_at)))#>>'{}' as latest
        from skland_attendance_settings s left join skland_attendance_days d on d.user_id=s.user_id and d.uid=s.uid and d.day=$1 and d.game='arknights'
        left join skland_attendance_days e on e.user_id=s.user_id and e.uid=s.uid and e.day=$1 and e.game='endfield'`, [attendanceDay()]),
    ])
    return jsonResponse({ rows: rows.rows, total: count.rows[0]!.total, page, summary: summary.rows[0]! } satisfies AttendanceAdminPage, 200, { 'Cache-Control': 'no-store' })
  } catch (error) {
    if (error instanceof AttendanceError) return jsonResponse({ error: error.message }, error.status)
    console.error('admin attendance failed', error instanceof Error ? error.name : 'unknown')
    return jsonResponse({ error: '签到管理操作失败，请重试。' }, 500)
  }
}
