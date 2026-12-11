import { attendanceComplete, attendanceDay } from '../src/lib/skland-attendance'
import { attendanceAvailability, attendanceScheduledAt } from './skland-attendance-policy'
import { executeAttendance, reconcileAttendance } from './skland-attendance'
import { attendanceProfile, notifyAttendance, readAttendanceDays, readAttendanceSettings } from './storage/skland-attendance-store'
import { query, withPostgresAdvisoryLock, withTransaction } from './storage/postgres'
import { ensureDatabaseSchema } from './storage/schema'

let timer: ReturnType<typeof setInterval> | null = null
let running: Promise<void> | null = null
export function initializeAttendanceMaintenance(): void {
  if (timer) return
  timer = setInterval(() => void runSafely(), 60_000)
  timer.unref?.()
  void runSafely()
}
export async function shutdownAttendanceMaintenance(): Promise<void> {
  if (timer) clearInterval(timer)
  timer = null
  await running
}
async function runSafely(): Promise<void> {
  if (running) return running
  running = runAttendanceMaintenance().catch(() => { console.warn('[skland-attendance] processing failed') }).finally(() => { running = null })
  return running
}
export async function runAttendanceMaintenance(now = new Date()): Promise<void> {
  await ensureDatabaseSchema()
  await withPostgresAdvisoryLock('skland-attendance-maintenance', async () => {
    const day = attendanceDay(now)
    await query('delete from skland_attendance_days where day < $1::date-9', [day])
    await query(`insert into skland_attendance_days(user_id,uid,day,game,state,error)
      select s.user_id,s.uid,d::date,g.game,'missed','当天未完成签到。' from skland_attendance_settings s
      cross join lateral (select 'arknights' as game,s.enabled_at as since union all select 'endfield',s.endfield_enabled_at where s.endfield_enabled) g
      cross join lateral generate_series(greatest((g.since at time zone 'Asia/Shanghai')::date,$1::date-9),$1::date-1,interval '1 day') d
      where s.enabled and s.enabled_at is not null on conflict do nothing`, [day])
    const settings = await query<{ user_id: string; uid: string; profile_id: string | null }>('select user_id,uid,profile_id from skland_attendance_settings where enabled order by last_request_at nulls first,user_id,uid')
    for (const entry of settings.rows) {
      try {
        if (!entry.profile_id) continue
        const profile = await attendanceProfile(entry.user_id, entry.profile_id)
        if (!profile) continue
        const availability = await attendanceAvailability(profile)
        if (!availability.available) {
          await withTransaction(async (client) => {
            const paused = await client.query<{ service_paused_at: string }>('update skland_attendance_settings set service_paused_at=$3 where user_id=$1 and uid=$2 and enabled and service_paused_at is null returning service_paused_at::text', [entry.user_id, entry.uid, now.toISOString()])
            if (paused.rowCount) await notifyAttendance(client, entry.user_id, entry.uid, `service:${paused.rows[0]!.service_paused_at}`, '签到服务已暂停', availability.reason!, now.toISOString())
          })
          continue
        }
        const resumed = await query('update skland_attendance_settings set service_paused_at=null where user_id=$1 and uid=$2 and service_paused_at is not null returning uid', [entry.user_id, entry.uid])
        if (!await reconcileAttendance(entry.user_id, entry.uid)) continue
        const current = await readAttendanceSettings(entry.user_id, entry.uid)
        const games = current?.endfield_enabled ? ['arknights', 'endfield'] as const : ['arknights'] as const
        const today = await Promise.all(games.map(async (game) => (await readAttendanceDays(entry.user_id, entry.uid, now, game)).find((row) => row.day === day)))
        const pending = today.filter((result) => !attendanceComplete(result) && (result?.auto_attempts ?? 0) < 4)
        if (!pending.length || pending.some((result) => result?.state === 'running' && result.attempted_at && Date.parse(result.attempted_at) > now.getTime() - 120_000)) continue
        const resume = current && attendanceDay(new Date(current.updated_at)) === day && (!current.last_request_at || Date.parse(current.updated_at) > Date.parse(current.last_request_at))
        const scheduled = Math.min(...pending.map((result) => result?.retry_at ? Date.parse(result.retry_at) : attendanceScheduledAt(entry.user_id, entry.uid, day, current?.scheduled_time)))
        if (now.getTime() < scheduled && (current?.scheduled_time || !resumed.rowCount && !resume)) continue
        await query("update skland_attendance_days set state='retrying' where user_id=$1 and uid=$2 and day=$3 and state='running'", [entry.user_id, entry.uid, day])
        await executeAttendance(entry.user_id, entry.profile_id, 'automatic', now, true)
      } catch {
        // One unavailable account must not prevent the remaining accounts from being checked.
        console.warn('[skland-attendance] account processing deferred')
      }
    }
    await query("update skland_attendance_days set state=case when diagnostic_json->>'uncertain'='true' then 'unknown' else 'missed' end,retry_at=null,error=case when diagnostic_json->>'uncertain'='true' then '当天签到状态未确认。' else '当天未完成签到。' end where day<$1 and state in ('pending','running','retrying')", [day])
  })
}
