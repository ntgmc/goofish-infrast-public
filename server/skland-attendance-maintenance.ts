import { attendanceComplete, attendanceDay } from '../src/lib/skland-attendance'
import { attendanceAvailability, attendanceScheduledAt } from './skland-attendance-policy'
import { executeAttendance, reconcileAttendance } from './skland-attendance'
import { attendanceProfile, notifyAttendance, readAttendanceDays, readAttendanceSettings } from './storage/skland-attendance-store'
import { query, withPostgresAdvisoryLock, withTransaction } from './storage/postgres'
import { ensureDatabaseSchema } from './storage/schema'

let timer: ReturnType<typeof setInterval> | null = null
let draining = false
let running: Promise<void> | null = null
let recovering: Promise<void> | null = null
export function initializeAttendanceMaintenance(): void {
  if (timer) return
  draining = false
  timer = setInterval(() => void runSafely(), 60_000)
  timer.unref?.()
  void runSafely()
}
export async function shutdownAttendanceMaintenance(): Promise<void> {
  draining = true
  if (timer) clearInterval(timer)
  timer = null
  await Promise.all([running, recovering])
}
async function runSafely(): Promise<void> {
  // A slow upstream scan must not delay recovery of unrelated manual requests.
  if (running) {
    recovering ??= recoverInterruptedAttendance().catch(() => { console.warn('[skland-attendance] recovery failed') }).finally(() => { recovering = null })
    return running
  }
  running = runAttendanceMaintenance().catch(() => { console.warn('[skland-attendance] processing failed') }).finally(() => { running = null })
  return running
}

async function recoverInterruptedAttendance(): Promise<void> {
  await ensureDatabaseSchema()
  const cutoff = new Date(Date.now() - 120_000).toISOString()
  let cursor: [string, string] | null = null
  while (true) {
    // Transaction locks share the key used by the session lock around the external call.
    const batch = await query<{ user_id: string; uid: string }>(`with candidates as materialized (
      select distinct user_id,uid from skland_attendance_days where state='running'
        and (attempted_at is null or attempted_at <= $1) and ($2::text is null or (user_id,uid)>($2,$3))
      order by user_id,uid limit 200
    ), locked as materialized (
      select * from candidates where pg_try_advisory_xact_lock(hashtextextended('skland-attendance:' || user_id || ':' || uid,0))
    ), recovered as (
      update skland_attendance_days d set state='unknown',error='签到状态未确认，请核实签到记录。'
        from locked l where (d.user_id,d.uid)=(l.user_id,l.uid) and d.state='running'
        and (d.attempted_at is null or d.attempted_at <= $1)
    ) select * from candidates order by user_id desc,uid desc limit 1`, [cutoff, ...(cursor ?? [null, null])])
    const last = batch.rows[0]
    if (!last) break
    cursor = [last.user_id, last.uid]
  }
}

async function* enabledAccounts(day: string) {
  let cursor: [string, string] | null = null
  while (!draining) {
    const settings = await query<{ user_id: string; uid: string; profile_id: string | null; completed: boolean; paused: boolean }>(
      `select user_id,uid,profile_id,service_paused_at is not null as paused,
         (select count(*) from skland_attendance_days d where (d.user_id,d.uid)=(s.user_id,s.uid)
            and d.day=$3 and (d.game='arknights' or s.endfield_enabled)
            and d.state in ('success','already','skipped')) = case when endfield_enabled then 2 else 1 end as completed
       from skland_attendance_settings s where enabled and ($1::text is null or (user_id,uid)>($1,$2))
       order by user_id,uid limit 200`, [...(cursor ?? [null, null]), day])
    const last = settings.rows.at(-1)
    if (!last) break
    cursor = [last.user_id, last.uid]
    yield* settings.rows
  }
}

export async function runAttendanceMaintenance(): Promise<void> {
  await recoverInterruptedAttendance()
  await withPostgresAdvisoryLock('skland-attendance-maintenance', async () => {
    const day = attendanceDay()
    await query('delete from skland_attendance_days where day < $1::date-9', [day])
    await query(`insert into skland_attendance_days(user_id,uid,day,game,state,error)
      select s.user_id,s.uid,d::date,g.game,'missed','当天未完成签到。' from skland_attendance_settings s
      cross join lateral (select 'arknights' as game,s.enabled_at as since union all select 'endfield',s.endfield_enabled_at where s.endfield_enabled) g
      cross join lateral generate_series(greatest((g.since at time zone 'Asia/Shanghai')::date,$1::date-9),$1::date-1,interval '1 day') d
      where s.enabled and s.enabled_at is not null on conflict do nothing`, [day])
    for await (const entry of enabledAccounts(day)) {
      const now = new Date()
      if (draining || attendanceDay(now) !== day) return
      try {
        if (!entry.profile_id) continue
        const profile = await attendanceProfile(entry.user_id, entry.profile_id)
        if (!profile) continue
        const availability = await attendanceAvailability(profile)
        if (!availability.available) {
          if (entry.paused) continue
          await withTransaction(async (client) => {
            const paused = await client.query<{ service_paused_at: string }>('update skland_attendance_settings set service_paused_at=$3 where user_id=$1 and uid=$2 and enabled and service_paused_at is null returning service_paused_at::text', [entry.user_id, entry.uid, now.toISOString()])
            if (paused.rowCount) await notifyAttendance(client, entry.user_id, entry.uid, `service:${paused.rows[0]!.service_paused_at}`, '签到服务已暂停', availability.reason!, now.toISOString())
          })
          continue
        }
        const resumed = entry.paused && await query('update skland_attendance_settings set service_paused_at=null where user_id=$1 and uid=$2 and service_paused_at is not null returning uid', [entry.user_id, entry.uid])
        // Completion only skips scheduling. Service and authorization notices still apply.
        if (!await reconcileAttendance(entry.user_id, entry.uid) || entry.completed) continue
        const current = await readAttendanceSettings(entry.user_id, entry.uid)
        const games = current?.endfield_enabled ? ['arknights', 'endfield'] as const : ['arknights'] as const
        const today = await Promise.all(games.map(async (game) => (await readAttendanceDays(entry.user_id, entry.uid, now, game)).find((row) => row.day === day)))
        const pending = today.filter((result) => !attendanceComplete(result) && (result?.auto_attempts ?? 0) < 4)
        if (!pending.length || pending.some((result) => result?.state === 'running')) continue
        const resume = current && attendanceDay(new Date(current.updated_at)) === day && (!current.last_request_at || Date.parse(current.updated_at) > Date.parse(current.last_request_at))
        const scheduled = Math.min(...pending.map((result) => result?.retry_at ? Date.parse(result.retry_at) : attendanceScheduledAt(entry.user_id, entry.uid, day, current?.scheduled_time)))
        if (now.getTime() < scheduled && (current?.scheduled_time || !(resumed && resumed.rowCount) && !resume)) continue
        if (draining || attendanceDay() !== day) return
        await executeAttendance(entry.user_id, entry.profile_id, 'automatic', new Date(), true)
      } catch {
        // One unavailable account must not prevent the remaining accounts from being checked.
        console.warn('[skland-attendance] account processing deferred')
      }
    }
    await query("update skland_attendance_days set state=case when diagnostic_json->>'uncertain'='true' then 'unknown' else 'missed' end,retry_at=null,error=case when diagnostic_json->>'uncertain'='true' then '当天签到状态未确认。' else '当天未完成签到。' end where day<$1 and state in ('pending','retrying')", [day])
  })
}
