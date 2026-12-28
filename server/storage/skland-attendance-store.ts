import type { AttendanceDay, AttendanceSettings, AttendanceGame } from '../../src/lib/skland-attendance'
import { attendanceDay } from '../../src/lib/skland-attendance'
import { query, type QueryClient } from './postgres'
import { ensureDatabaseSchema } from './schema'
import type { UserGameAccountRecord } from './user-store'
import { canReceiveMessage, insertInboxMessage } from './inbox-store'

const settingsColumns = `user_id,uid,profile_id,enabled,scheduled_time,endfield_enabled,requires_confirmation,pause_reason,to_json(issue_since)#>>'{}' as issue_since,to_json(last_request_at)#>>'{}' as last_request_at,to_json(retry_after)#>>'{}' as retry_after,to_json(enabled_at)#>>'{}' as enabled_at,to_json(updated_at)#>>'{}' as updated_at`
const dayColumns = `game,roles_json as roles,day::text,state,to_json(attempted_at)#>>'{}' as attempted_at,to_json(finished_at)#>>'{}' as finished_at,auto_attempts,to_json(retry_at)#>>'{}' as retry_at,error,awards_json as awards,diagnostic_json as diagnostic`
export async function readAttendanceSettings(userId: string, uid: string): Promise<AttendanceSettings | null> {
  await ensureDatabaseSchema()
  return (await query<AttendanceSettings>(`select ${settingsColumns} from skland_attendance_settings where user_id=$1 and uid=$2`, [userId, uid])).rows[0] ?? null
}
export async function readAttendanceDays(userId: string, uid: string, now = new Date(), game: AttendanceGame = 'arknights'): Promise<AttendanceDay[]> {
  await ensureDatabaseSchema()
  return (await query<AttendanceDay>(`select ${dayColumns} from skland_attendance_days where user_id=$1 and uid=$2 and day >= $3::date-9 and game=$4 order by day desc limit 10`, [userId, uid, attendanceDay(now), game])).rows
}
export async function ensureAttendanceSettings(userId: string, uid: string): Promise<void> {
  await ensureDatabaseSchema()
  await query('insert into skland_attendance_settings(user_id,uid) values($1,$2) on conflict do nothing', [userId, uid])
}
export async function attendanceProfile(userId: string, profileId: string): Promise<UserGameAccountRecord | null> {
  return (await query<{ record_json: UserGameAccountRecord }>('select record_json from user_game_accounts where user_id=$1 and id=$2', [userId, profileId])).rows[0]?.record_json ?? null
}
export async function pauseAttendance(userId: string, uid: string, reason: string, confirm = false): Promise<void> {
  await query(`update skland_attendance_settings set pause_reason=$3,requires_confirmation=requires_confirmation or $4,issue_since=coalesce(issue_since,now()),updated_at=now()
    where user_id=$1 and uid=$2 and enabled and (pause_reason is distinct from $3 or ($4 and not requires_confirmation))`, [userId, uid, reason, confirm])
}
export async function notifyAttendance(client: QueryClient, userId: string, uid: string, sourceId: string, title: string, body: string, now: string): Promise<void> {
  const ctas = [{ label: '查看签到与授权', href: '/v2?section=skland' }]
  const content = { title, body, category: 'system' as const, important: true, ctas }
  if (!await canReceiveMessage(client, userId, content, true)) return
  await insertInboxMessage(client, { userId, profileId: null, sourceType: 'skland_attendance', sourceId: `${uid}:${sourceId}`, content: { title, body, category: 'system', important: true, ctas },
    payload: { kind: 'inbox', event: 'manual', facts: null, cycle: null, test: false, ctas }, transactional: true, now })
}
export async function exportAttendance(userId: string, read = query): Promise<{ settings: AttendanceSettings[]; days: Array<AttendanceDay & { uid: string }> }> {
  const [settings, days] = await Promise.all([
    read<AttendanceSettings>(`select ${settingsColumns} from skland_attendance_settings where user_id=$1 order by uid`, [userId]),
    read<AttendanceDay & { uid: string }>(`select uid,${dayColumns} from skland_attendance_days where user_id=$1 and day >= $2::date-9 order by uid,day desc`, [userId, attendanceDay()]),
  ])
  return { settings: settings.rows, days: days.rows }
}
