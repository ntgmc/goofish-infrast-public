import { attendanceComplete, attendanceDay, attendanceDayStart, type AttendanceStatus } from '../src/lib/skland-attendance'
import { resolveProfileAuthorization } from './handlers/profile-authorization'
import { decryptSklandCredential, SklandClient, SklandClientError } from './handlers/skland-client'
import { AttendanceError, attendanceAvailability, attendanceEligibility, attendanceRetryAt, attendanceScheduledAt, readAttendanceResult, readAttendanceStatus } from './skland-attendance-policy'
import { attendanceProfile, ensureAttendanceSettings, notifyAttendance, pauseAttendance, readAttendanceDays, readAttendanceSettings } from './storage/skland-attendance-store'
import { query, withPostgresAdvisoryLock, withTransaction } from './storage/postgres'
import { ensureDatabaseSchema } from './storage/schema'
import type { UserGameAccountRecord } from './storage/user-store'

type Source = 'automatic' | 'manual' | 'admin'
export async function getAttendanceStatus(userId: string, profileId: string, now = new Date()): Promise<AttendanceStatus> {
  await ensureDatabaseSchema()
  const profile = await attendanceProfile(userId, profileId)
  const uid = profile?.skland_binding?.uid
  if (!profile || !uid) throw new AttendanceError('请先为当前档案绑定森空岛角色。', 400)
  const [settings, history, eligibility, availability] = await Promise.all([readAttendanceSettings(userId, uid), readAttendanceDays(userId, uid, now), attendanceEligibility(profile), attendanceAvailability(profile)])
  const today = history.find((row) => row.day === attendanceDay(now)) ?? null
  const execution = settings?.profile_id ? await attendanceProfile(userId, settings.profile_id) : null
  const executionEligibility = execution ? await attendanceEligibility(execution) : null
  const blocked = settings?.requires_confirmation || executionEligibility?.eligible === false || execution?.skland_binding?.credential_status === 'invalid'
  const nextDay = attendanceDay(new Date(attendanceDayStart(attendanceDay(now)) + 86400_000))
  const resume = settings && attendanceDay(new Date(settings.updated_at)) === attendanceDay(now) && (!settings.last_request_at || Date.parse(settings.updated_at) > Date.parse(settings.last_request_at))
  const next = attendanceComplete(today) || today?.auto_attempts === 4 ? attendanceScheduledAt(userId, uid, nextDay)
    : today?.retry_at ? Date.parse(today.retry_at) : resume ? now.getTime() : attendanceScheduledAt(userId, uid, attendanceDay(now))
  return { uid, settings, today, history, eligible: eligibility.eligible, available: availability.available,
    reason: availability.reason ?? (settings?.enabled ? settings.pause_reason ?? executionEligibility?.reason : null) ?? eligibility.reason,
    execution_profile: execution ? { id: execution.id, name: execution.display_name } : null,
    next_at: settings?.enabled && availability.available && !blocked ? new Date(Math.max(now.getTime(), next)).toISOString() : null,
    retry_after: settings?.retry_after ?? null }
}
export async function configureAttendance(userId: string, profileId: string, enabled: boolean): Promise<void> {
  await ensureDatabaseSchema()
  const profile = await attendanceProfile(userId, profileId)
  const uid = profile?.skland_binding?.uid
  if (!profile || !uid) throw new AttendanceError('请先绑定森空岛角色。', 400)
  if (enabled) {
    await validateExecution(userId, profileId, uid, 'manual')
    const eligibility = await attendanceEligibility(profile)
    if (!eligibility.eligible) throw new AttendanceError(eligibility.reason!)
  }
  await withTransaction(async (client) => {
    const current = (await client.query<{ record_json: UserGameAccountRecord }>('select record_json from user_game_accounts where user_id=$1 and id=$2 for update', [userId, profileId])).rows[0]?.record_json
    if (!current || current.skland_binding?.uid !== uid || enabled && (current.status !== 'active' || !!current.archived_at)) throw new AttendanceError('档案状态已变化，请刷新后重试。')
    await client.query(`insert into skland_attendance_settings(user_id,uid,profile_id,enabled,enabled_at) values($1,$2,$3,$4,case when $4 then now() end)
      on conflict(user_id,uid) do update set profile_id=case when $4 then $3 else skland_attendance_settings.profile_id end,enabled=$4,
      requires_confirmation=false,pause_reason=null,issue_since=null,enabled_at=case when $4 then now() else skland_attendance_settings.enabled_at end,updated_at=now()`, [userId, uid, profileId, enabled])
    if (!enabled) await client.query("update skland_attendance_days set state='failed',retry_at=null,error='自动签到已关闭，可手动重试。' where user_id=$1 and uid=$2 and day=$3 and state='retrying'", [userId, uid, attendanceDay()])
  })
}
export async function executeAttendance(userId: string, profileId: string, source: Source, now = new Date()): Promise<void> {
  await ensureDatabaseSchema()
  const profile = await attendanceProfile(userId, profileId)
  const uid = profile?.skland_binding?.uid
  if (!profile || !uid) throw new AttendanceError('请先绑定森空岛角色。', 400)
  await ensureAttendanceSettings(userId, uid)
  await withPostgresAdvisoryLock(`skland-attendance:${userId}:${uid}`, async () => {
    const current = await validateExecution(userId, profileId, uid, source)
    const day = attendanceDay(now)
    const previous = (await readAttendanceDays(userId, uid, now)).find((row) => row.day === day)
    if (attendanceComplete(previous)) return
    const settings = await readAttendanceSettings(userId, uid)
    if (settings?.retry_after && Date.parse(settings.retry_after) > now.getTime()) {
      if (source === 'automatic') return
      throw new AttendanceError('请求过于频繁，请在页面显示的时间后重试。', 429)
    }
    if (source === 'automatic' && ((previous?.auto_attempts ?? 0) >= 4 || previous?.retry_at && Date.parse(previous.retry_at) > now.getTime())) return
    await query(`insert into skland_attendance_days(user_id,uid,day,state,attempted_at,auto_attempts) values($1,$2,$3,'running',$4,$5)
      on conflict(user_id,uid,day) do update set state='running',attempted_at=$4,retry_at=case when $5>0 then null else skland_attendance_days.retry_at end,auto_attempts=skland_attendance_days.auto_attempts+$5`, [userId, uid, day, now.toISOString(), source === 'automatic' ? 1 : 0])
    await query("update skland_attendance_settings set last_request_at=$3,retry_after=$3::timestamptz+interval '60 seconds' where user_id=$1 and uid=$2", [userId, uid, now.toISOString()])
    try {
      const client = new SklandClient(decryptSklandCredential(current.skland_binding!.encrypted_cred), current.skland_binding!.region)
      let result = readAttendanceStatus(await client.getAttendance(uid), day)
      if (attendanceDay() !== day) throw new AttendanceError('签到日期已变化，将按新一天处理。')
      if (!result.already) {
        const latest = await validateExecution(userId, profileId, uid, source)
        if (latest.skland_binding!.encrypted_cred !== current.skland_binding!.encrypted_cred) throw new AttendanceError('授权已更新，请稍后重试。')
        result = readAttendanceResult(await client.attend(uid))
      }
      await query(`update skland_attendance_days set state=$4,finished_at=now(),retry_at=null,error=null,awards_json=$5::jsonb where user_id=$1 and uid=$2 and day=$3`, [userId, uid, day, result.already ? 'already' : 'success', result.awards ? JSON.stringify(result.awards) : null])
      await query('update skland_attendance_settings set pause_reason=null,issue_since=null where user_id=$1 and uid=$2 and profile_id=$3 and enabled and not requires_confirmation', [userId, uid, profileId])
    } catch (error) {
      await recordFailure(userId, uid, day, current, source, error, now)
    }
  })
}
async function validateExecution(userId: string, profileId: string, uid: string, source: Source): Promise<UserGameAccountRecord> {
  const profile = await attendanceProfile(userId, profileId)
  const user = (await query<{ status: string }>('select status from user_accounts where id=$1', [userId])).rows[0]
  if (!user || user.status !== 'active' || !profile || profile.status !== 'active' || profile.archived_at || profile.merged_into_profile_id) throw new AttendanceError('账号或档案不可用，请恢复后重试。')
  const binding = profile.skland_binding
  if (binding?.uid !== uid || !binding.encrypted_cred || binding.credential_status === 'invalid') throw new AttendanceError('森空岛授权不可用，请重新授权。')
  const authorization = await resolveProfileAuthorization(profile)
  if (!authorization.ok) throw new AttendanceError(authorization.message)
  const availability = await attendanceAvailability(profile)
  if (!availability.available) throw new AttendanceError(availability.reason!)
  if (source !== 'manual') {
    const settings = await readAttendanceSettings(userId, uid)
    if (!settings?.enabled || settings.requires_confirmation || settings.profile_id !== profileId) throw new AttendanceError('自动签到未开启，请确认当前执行档案。')
    const eligibility = await attendanceEligibility(profile)
    if (!eligibility.eligible) throw new AttendanceError(eligibility.reason!)
  }
  return profile
}
async function recordFailure(userId: string, uid: string, day: string, profile: UserGameAccountRecord, source: Source, error: unknown, now: Date): Promise<void> {
  if (error instanceof AttendanceError) {
    await query(`update skland_attendance_days set state=$4,retry_at=null,error=$5,auto_attempts=greatest(0,auto_attempts-$6) where user_id=$1 and uid=$2 and day=$3`, [userId, uid, day, attendanceDay() === day ? 'pending' : 'missed', error.message, source === 'automatic' ? 1 : 0])
    return
  }
  const invalid = error instanceof SklandClientError && ['credential_invalid', 'credential_format_invalid'].includes(error.code)
  const actionRequired = invalid || error instanceof SklandClientError && (error.code === 'account_action_required' || !!error.httpStatus && error.httpStatus >= 400 && error.httpStatus < 500 && error.httpStatus !== 429)
  const message = invalid ? '森空岛授权已失效，请重新授权。' : actionRequired ? error instanceof Error ? error.message : '签到需要处理，请检查授权。' : '签到暂未完成，将在可用时重试。'
  const delay = error instanceof SklandClientError ? error.retryAfterMs ?? 0 : 0
  await withTransaction(async (client) => {
    const row = (await client.query<{ auto_attempts: number; first_failure_at: string | null; retry_at: string | null }>('select auto_attempts,first_failure_at::text,retry_at::text from skland_attendance_days where user_id=$1 and uid=$2 and day=$3 for update', [userId, uid, day])).rows[0]!
    const first = row.first_failure_at ? Date.parse(row.first_failure_at) : now.getTime()
    const retry = actionRequired ? null : source === 'automatic' ? attendanceRetryAt(first, row.auto_attempts, now.getTime(), delay) : row.retry_at
    const state = attendanceDay() !== day ? 'missed' : actionRequired ? 'needs_action' : retry ? 'retrying' : 'failed'
    const detail = actionRequired ? message : retry ? '签到暂未完成，将在当天继续重试。' : source === 'automatic' ? '今日自动重试已结束，可稍后手动重试。' : '本次签到未完成，请稍后手动重试。'
    await client.query(`update skland_attendance_days set state=$4,error=$5,retry_at=$6,first_failure_at=case when $7 then coalesce(first_failure_at,$8) else first_failure_at end where user_id=$1 and uid=$2 and day=$3`, [userId, uid, day, state, detail, retry, source === 'automatic', now.toISOString()])
    await client.query('update skland_attendance_settings set retry_after=$3 where user_id=$1 and uid=$2', [userId, uid, new Date(now.getTime() + Math.max(60_000, delay)).toISOString()])
    if (invalid) await client.query(`update user_game_accounts set record_json=jsonb_set(record_json,'{skland_binding}',(record_json->'skland_binding') || $3::jsonb),updated_at=now()
      where user_id=$1 and id=$2 and record_json->'skland_binding'->>'encrypted_cred'=$4`, [userId, profile.id, JSON.stringify({ credential_status: 'invalid', credential_invalid_at: now.toISOString(), credential_invalid_reason: 'expired_or_revoked' }), profile.skland_binding!.encrypted_cred])
    const settings = (await client.query<{ enabled: boolean; profile_id: string | null; issue_since: string | null }>(`select enabled,profile_id,to_json(issue_since)#>>'{}' as issue_since from skland_attendance_settings where user_id=$1 and uid=$2 for update`, [userId, uid])).rows[0]
    if (!settings?.enabled || actionRequired && settings.profile_id !== profile.id) return
    if (actionRequired) {
      await client.query('update skland_attendance_settings set pause_reason=$3,issue_since=coalesce(issue_since,$4),requires_confirmation=requires_confirmation or $5 where user_id=$1 and uid=$2', [userId, uid, message, now.toISOString(), !invalid])
      await notifyAttendance(client, userId, uid, `action:${settings.issue_since ?? now.toISOString()}`, '自动签到需要处理', `UID ${uid}：${message}`, now.toISOString())
    } else if (source === 'automatic' && !retry) await notifyAttendance(client, userId, uid, `failed:${day}`, '今日自动签到未完成', `UID ${uid} 今日自动重试已结束，可前往森空岛数据页检查或手动重试。`, now.toISOString())
  })
}
export async function reconcileAttendance(userId: string, uid: string): Promise<boolean> {
  const settings = await readAttendanceSettings(userId, uid)
  if (!settings?.enabled || !settings.profile_id) return false
  const profile = await attendanceProfile(userId, settings.profile_id)
  if (!profile || profile.skland_binding?.uid !== uid) return false
  const eligibility = await attendanceEligibility(profile)
  const user = (await query<{ status: string }>('select status from user_accounts where id=$1', [userId])).rows[0]
  const reason = user?.status !== 'active' ? '账号不可用，恢复后请重新开启。' : !eligibility.eligible ? eligibility.reason : profile.skland_binding.credential_status === 'invalid' ? '森空岛授权已失效，请重新授权。' : null
  if (reason) {
    await pauseAttendance(userId, uid, reason, user?.status !== 'active' || eligibility.confirm)
    const paused = await readAttendanceSettings(userId, uid)
    if (paused?.requires_confirmation || profile.skland_binding.credential_status === 'invalid') await withTransaction((client) => notifyAttendance(client, userId, uid, `action:${paused?.issue_since}`, '自动签到已暂停', `UID ${uid}：${reason}`, new Date().toISOString()))
    return false
  }
  if (settings.requires_confirmation) return false
  if (settings.pause_reason) await query('update skland_attendance_settings set pause_reason=null,issue_since=null,updated_at=now() where user_id=$1 and uid=$2 and not requires_confirmation', [userId, uid])
  return true
}
