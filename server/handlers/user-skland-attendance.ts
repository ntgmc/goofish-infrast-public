import { attendanceRequestSchema } from '../../src/lib/skland-attendance'
import { getValidatedJson } from '../security/request-validation'
import { configureAttendance, configureAttendanceTime, configureEndfieldAttendance, executeAttendance, getAttendanceStatus } from '../skland-attendance'
import { AttendanceError } from '../skland-attendance-policy'
import { jsonResponse, requireUserSession } from './user-auth'

export default async function sklandAttendanceHandler(req: Request): Promise<Response> {
  try {
    const auth = await requireUserSession(req)
    if (!auth) return jsonResponse({ error: '请先登录。' }, 401)
    let profileId: string
    if (req.method === 'GET') {
      profileId = new URL(req.url).searchParams.get('profile_id') ?? ''
      if (!profileId || profileId.length > 128) throw new AttendanceError('请选择档案。', 400)
    } else if (req.method === 'POST') {
      const body = await getValidatedJson(req, attendanceRequestSchema)
      profileId = body.profile_id
      if (body.action === 'disable') await configureAttendance(auth.user.id, profileId, false)
      else if (body.action === 'schedule') await configureAttendanceTime(auth.user.id, profileId, body.scheduled_time)
      else if (body.action === 'endfield') await configureEndfieldAttendance(auth.user.id, profileId, body.enabled)
      else {
        if (body.action === 'enable') await configureAttendance(auth.user.id, profileId, true, body.endfield_enabled, body.scheduled_time)
        await executeAttendance(auth.user.id, profileId, body.action === 'enable' ? 'automatic' : body.action === 'check' ? 'check' : 'manual')
      }
    } else return jsonResponse({ error: '不支持的请求方式。' }, 405)
    return jsonResponse(await getAttendanceStatus(auth.user.id, profileId), 200, { 'Cache-Control': 'no-store' })
  } catch (error) {
    if (error instanceof AttendanceError) return jsonResponse({ error: error.message }, error.status, { 'Cache-Control': 'no-store' })
    console.error('skland attendance failed', error instanceof Error ? error.name : 'unknown')
    return jsonResponse({ error: '签到结果尚未确认，请刷新记录后重试。' }, 500)
  }
}
