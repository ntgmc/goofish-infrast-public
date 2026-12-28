import { attendanceComplete, attendanceDay, attendanceDayStart, type AttendanceStatus, type AttendanceGame, type AttendanceRoleResult, type AttendanceDay } from '../src/lib/skland-attendance'
import { resolveProfileAuthorization } from './handlers/profile-authorization'
import { decryptSklandCredential, SklandClient, SklandClientError } from './handlers/skland-client'
import { AttendanceError, attendanceAccess, attendanceAvailability, attendanceEligibility, attendanceRetryAt, attendanceScheduledAt, readAttendanceResult, readAttendanceStatus, readEndfieldAttendanceResult, readEndfieldAttendanceStatus } from './skland-attendance-policy'
import { attendanceProfile, ensureAttendanceSettings, notifyAttendance, pauseAttendance, readAttendanceDays, readAttendanceSettings } from './storage/skland-attendance-store'
import { query, withPostgresAdvisoryLock, withTransaction } from './storage/postgres'
import { ensureDatabaseSchema } from './storage/schema'
import type { UserGameAccountRecord } from './storage/user-store'
import { AttendanceAttemptError, attendanceMustWait, runAttendanceAttempt } from './skland-attendance-attempt'
import { resolveSklandBindingRegion, SklandConnectorError } from './skland-transport'

type Source = 'automatic' | 'manual' | 'admin' | 'check'
export async function getAttendanceStatus(userId: string, profileId: string, now = new Date()): Promise<AttendanceStatus> {
  await ensureDatabaseSchema()
  const profile = await attendanceProfile(userId, profileId)
  const uid = profile?.skland_binding?.uid
  if (!profile || !uid) throw new AttendanceError('请先为当前档案绑定森空岛角色。', 400)
  if (!await attendanceAccess(profile)) throw new AttendanceError('该功能当前未向此账号开放。', 403)
  const [settings, history, endfieldHistory, eligibility, availability] = await Promise.all([readAttendanceSettings(userId, uid), readAttendanceDays(userId, uid, now), readAttendanceDays(userId, uid, now, 'endfield'), attendanceEligibility(profile), attendanceAvailability(profile)])
  const today = history.find((row) => row.day === attendanceDay(now)) ?? null
  const endfieldToday = endfieldHistory.find((row) => row.day === attendanceDay(now)) ?? null
  const execution = settings?.profile_id ? await attendanceProfile(userId, settings.profile_id) : null
  const executionEligibility = execution ? await attendanceEligibility(execution) : null
  const blocked = settings?.requires_confirmation || executionEligibility?.eligible === false || execution?.skland_binding?.credential_status === 'invalid'
  const nextDay = attendanceDay(new Date(attendanceDayStart(attendanceDay(now)) + 86400_000))
  const resume = settings && !settings.scheduled_time && attendanceDay(new Date(settings.updated_at)) === attendanceDay(now) && (!settings.last_request_at || Date.parse(settings.updated_at) > Date.parse(settings.last_request_at))
  const next = Math.min(...(settings?.endfield_enabled ? [today, endfieldToday] : [today]).map((result) => attendanceComplete(result) || result?.auto_attempts === 4 ? attendanceScheduledAt(userId, uid, nextDay, settings?.scheduled_time)
    : result?.retry_at ? Date.parse(result.retry_at) : resume ? now.getTime() : attendanceScheduledAt(userId, uid, attendanceDay(now), settings?.scheduled_time)))
  return { uid, settings, today, history, endfield: { today: endfieldToday, history: endfieldHistory }, eligible: eligibility.eligible, available: availability.available,
    reason: availability.reason ?? (settings?.enabled ? settings.pause_reason ?? executionEligibility?.reason : null) ?? eligibility.reason,
    execution_profile: execution ? { id: execution.id, name: execution.display_name } : null,
    next_at: settings?.enabled && availability.available && !blocked ? new Date(Math.max(now.getTime(), next)).toISOString() : null,
    retry_after: settings?.retry_after ?? null }
}
export async function configureAttendance(userId: string, profileId: string, enabled: boolean, endfieldEnabled = false, scheduledTime?: string): Promise<void> {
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
    await client.query(`insert into skland_attendance_settings(user_id,uid,profile_id,enabled,enabled_at,endfield_enabled,endfield_enabled_at,scheduled_time) values($1,$2,$3,$4,case when $4 then now() end,$5,case when $5 then now() end,$6)
      on conflict(user_id,uid) do update set profile_id=case when $4 then $3 else skland_attendance_settings.profile_id end,enabled=$4,
      requires_confirmation=false,pause_reason=null,issue_since=null,enabled_at=case when $4 then now() else skland_attendance_settings.enabled_at end,
      endfield_enabled=$5,endfield_enabled_at=case when $5 then coalesce(skland_attendance_settings.endfield_enabled_at,now()) end,
      scheduled_time=coalesce($6,skland_attendance_settings.scheduled_time),updated_at=now()`, [userId, uid, profileId, enabled, enabled && endfieldEnabled, scheduledTime ?? null])
    if (!enabled) await client.query("update skland_attendance_days set state=case when diagnostic_json->>'uncertain'='true' then 'unknown' else 'failed' end,retry_at=null,error='自动签到已关闭，可手动核实或重试。' where user_id=$1 and uid=$2 and day=$3 and state='retrying'", [userId, uid, attendanceDay()])
  })
}
export async function configureAttendanceTime(userId: string, profileId: string, scheduledTime: string): Promise<void> {
  await ensureDatabaseSchema()
  const profile = await attendanceProfile(userId, profileId)
  const uid = profile?.skland_binding?.uid
  if (!profile || !uid) throw new AttendanceError('请先绑定森空岛角色。', 400)
  if (!await attendanceAccess(profile)) throw new AttendanceError('该功能当前未向此账号开放。', 403)
  await withTransaction(async (client) => {
    const current = (await client.query<{ record_json: UserGameAccountRecord }>('select record_json from user_game_accounts where user_id=$1 and id=$2 for update', [userId, profileId])).rows[0]?.record_json
    if (!current || current.skland_binding?.uid !== uid || current.status !== 'active' || current.archived_at) throw new AttendanceError('档案状态已变化，请刷新后重试。')
    await client.query(`insert into skland_attendance_settings(user_id,uid,scheduled_time) values($1,$2,$3)
      on conflict(user_id,uid) do update set scheduled_time=$3,updated_at=now()`, [userId, uid, scheduledTime])
  })
}
export async function configureEndfieldAttendance(userId: string, profileId: string, enabled: boolean): Promise<void> {
  await ensureDatabaseSchema()
  const profile = await attendanceProfile(userId, profileId)
  const uid = profile?.skland_binding?.uid
  if (!uid) throw new AttendanceError('请先绑定森空岛角色。', 400)
  if (enabled) await validateExecution(userId, profileId, uid, 'automatic')
  await withTransaction(async (client) => {
    const changed = await client.query(`update skland_attendance_settings set endfield_enabled=$3,endfield_enabled_at=case when $3 then coalesce(endfield_enabled_at,now()) end,updated_at=now()
      where user_id=$1 and uid=$2 and enabled and (not $3 or profile_id=$4 and not requires_confirmation) returning uid`, [userId, uid, enabled, profileId])
    if (!changed.rowCount) throw new AttendanceError('请先开启当前档案的自动签到。')
    if (!enabled) await client.query("update skland_attendance_days set state=case when diagnostic_json->>'uncertain'='true' then 'unknown' else 'failed' end,retry_at=null,error='终末地自动签到已关闭，可手动核实或重试。' where user_id=$1 and uid=$2 and game='endfield' and day=$3 and state='retrying'", [userId, uid, attendanceDay()])
  })
}
export async function executeAttendance(userId: string, profileId: string, source: Source, now = new Date(), respectSchedule = false): Promise<void> {
  await ensureDatabaseSchema()
  const profile = await attendanceProfile(userId, profileId)
  const uid = profile?.skland_binding?.uid
  if (!profile || !uid) throw new AttendanceError('请先绑定森空岛角色。', 400)
  await ensureAttendanceSettings(userId, uid)
  await withPostgresAdvisoryLock(`skland-attendance:${userId}:${uid}`, async () => {
    const current = await validateExecution(userId, profileId, uid, source)
    const day = attendanceDay(now)
    now = new Date()
    if (attendanceDay(now) !== day) return
    const settings = await readAttendanceSettings(userId, uid)
    const games: AttendanceGame[] = source === 'manual' || source === 'check' || settings?.endfield_enabled ? ['arknights', 'endfield'] : ['arknights']
    const pending: Array<{ game: AttendanceGame; previous: AttendanceDay | undefined }> = []
    const beforeScheduledTime = respectSchedule && settings?.scheduled_time && attendanceScheduledAt(userId, uid, day, settings.scheduled_time) > now.getTime()
    for (const game of games) {
      const previous = (await readAttendanceDays(userId, uid, now, game)).find((row) => row.day === day)
      if (source === 'automatic' && previous?.state === 'running') continue
      if (beforeScheduledTime && !previous?.auto_attempts) continue
      if (!attendanceComplete(previous) && (source !== 'automatic' || (previous?.auto_attempts ?? 0) < 4 && (!previous?.retry_at || Date.parse(previous.retry_at) <= now.getTime()))) pending.push({ game, previous })
    }
    if (!pending.length) return
    if (settings?.retry_after && Date.parse(settings.retry_after) > now.getTime()) {
      if (source === 'automatic') return
      throw new AttendanceError('请求过于频繁，请在页面显示的时间后重试。', 429)
    }
    await query("update skland_attendance_settings set last_request_at=$3,retry_after=$3::timestamptz+interval '60 seconds' where user_id=$1 and uid=$2", [userId, uid, now.toISOString()])
    let client: SklandClient | undefined
    for (const { game, previous } of pending) {
      now = new Date()
      if (attendanceDay(now) !== day) break
      await query(`insert into skland_attendance_days(user_id,uid,day,game,state,attempted_at,auto_attempts) values($1,$2,$3,$6,'running',$4,$5)
        on conflict(user_id,uid,day,game) do update set state='running',attempted_at=$4,retry_at=case when $5>0 then null else skland_attendance_days.retry_at end,auto_attempts=skland_attendance_days.auto_attempts+$5`, [userId, uid, day, now.toISOString(), source === 'automatic' ? 1 : 0, game])
      try {
        await validateExecution(userId, profileId, uid, source, game)
        client ??= new SklandClient(decryptSklandCredential(current.skland_binding!.encrypted_cred), await resolveSklandBindingRegion(current.skland_binding!.region))
        const result = game === 'endfield' ? await executeEndfieldAttendance(client, userId, uid, day, current, source, previous?.roles ?? [])
          : await executeArknightsAttendance(client, userId, uid, day, current, source)
        const checkedUnsigned = source === 'check' && !result.already && !result.skipped
        const state = result.skipped ? 'skipped' : result.already ? 'already' : checkedUnsigned ? previous?.retry_at ? 'retrying' : 'pending' : 'success'
        await query(`update skland_attendance_days set state=$4,finished_at=now(),retry_at=case when $7 then retry_at end,error=$8,awards_json=$5::jsonb,diagnostic_json=$9::jsonb where user_id=$1 and uid=$2 and day=$3 and game=$6`, [userId, uid, day, state, result.awards ? JSON.stringify(result.awards) : null, game, checkedUnsigned, checkedUnsigned ? '森空岛尚无今日签到记录，可点击“立即签到”。' : null, result.diagnostic ? JSON.stringify(result.diagnostic) : null])
        await query('update skland_attendance_settings set pause_reason=null,issue_since=null where user_id=$1 and uid=$2 and profile_id=$3 and enabled and not requires_confirmation', [userId, uid, profileId])
      } catch (error) {
        await recordFailure(userId, uid, day, current, source, error, now, game)
        if (attendanceMustWait(error)) break
      }
    }
  })
}
async function validateBeforePost(userId: string, uid: string, day: string, profile: UserGameAccountRecord, source: Source, game: AttendanceGame): Promise<void> {
  if (attendanceDay() !== day) throw new AttendanceError('签到日期已变化，将按新一天处理。')
  const latest = await validateExecution(userId, profile.id, uid, source, game)
  if (latest.skland_binding!.encrypted_cred !== profile.skland_binding!.encrypted_cred) throw new AttendanceError('授权已更新，请稍后重试。')
}
async function executeArknightsAttendance(client: SklandClient, userId: string, uid: string, day: string, profile: UserGameAccountRecord, source: Source) {
  const result = await runAttendanceAttempt(() => client.getAttendance(uid).then((value) => readAttendanceStatus(value, day)),
    source === 'check' ? null : () => client.attend(uid).then(readAttendanceResult),
    () => validateBeforePost(userId, uid, day, profile, source, 'arknights'), client.region)
  return { ...result, skipped: false }
}
async function executeEndfieldAttendance(client: SklandClient, userId: string, uid: string, day: string, profile: UserGameAccountRecord, source: Source, previous: AttendanceRoleResult[]) {
  const region = client.region
  const roles = await client.getEndfieldRoles().catch((error) => { throw new AttendanceAttemptError(error, 'roles', region, true) })
  const results: AttendanceRoleResult[] = []
  let failure: unknown
  for (const role of roles) {
    const completed = previous.find((entry) => entry.gameId === role.gameId && entry.roleId === role.roleId && entry.serverId === role.serverId && (entry.state === 'success' || entry.state === 'already'))
    if (completed) results.push(completed)
    else {
      try {
        await validateBeforePost(userId, uid, day, profile, source, 'endfield')
        const result = await runAttendanceAttempt(() => client.getEndfieldAttendance(role).then(readEndfieldAttendanceStatus),
          source === 'check' ? null : () => client.attendEndfield(role).then(readEndfieldAttendanceResult),
          () => validateBeforePost(userId, uid, day, profile, source, 'endfield'), region)
        results.push({ ...role, state: result.already ? 'already' : source === 'check' ? 'pending' : 'success', awards: result.awards, error: null, diagnostic: result.diagnostic ?? null })
      } catch (error) {
        failure = error
        results.push({ ...role, state: error instanceof AttendanceAttemptError && error.uncertain ? 'unknown' : 'failed', awards: null, error: error instanceof AttendanceAttemptError || error instanceof AttendanceError ? error.message : '本角色签到状态未确认，请稍后核实。', diagnostic: error instanceof AttendanceAttemptError ? error.diagnostic : null })
      }
    }
    await query("update skland_attendance_days set roles_json=$4::jsonb where user_id=$1 and uid=$2 and day=$3 and game='endfield'", [userId, uid, day, JSON.stringify(results)])
    const cause = failure instanceof AttendanceAttemptError ? failure.retryError : failure
    if (cause instanceof AttendanceError || cause instanceof SklandClientError && cause.code !== 'request_failed' || attendanceMustWait(failure)) break
  }
  if (failure) throw failure
  if (!roles.length) await query("update skland_attendance_days set roles_json='[]'::jsonb where user_id=$1 and uid=$2 and day=$3 and game='endfield'", [userId, uid, day])
  return { skipped: roles.length === 0, already: results.length > 0 && results.every((entry) => entry.state === 'already' || source === 'check' && entry.state === 'success'), awards: results.length && results.every((entry) => entry.awards !== null) ? results.flatMap((entry) => entry.awards!) : null, diagnostic: results.find((entry) => entry.diagnostic)?.diagnostic ?? null }
}
async function validateExecution(userId: string, profileId: string, uid: string, source: Source, game: AttendanceGame = 'arknights'): Promise<UserGameAccountRecord> {
  const profile = await attendanceProfile(userId, profileId)
  const user = (await query<{ status: string }>('select status from user_accounts where id=$1', [userId])).rows[0]
  if (!user || user.status !== 'active' || !profile || profile.status !== 'active' || profile.archived_at || profile.merged_into_profile_id) throw new AttendanceError('账号或档案不可用，请恢复后重试。')
  const binding = profile.skland_binding
  if (binding?.uid !== uid || !binding.encrypted_cred || binding.credential_status === 'invalid') throw new AttendanceError('森空岛授权不可用，请重新授权。')
  const authorization = await resolveProfileAuthorization(profile)
  if (!authorization.ok) throw new AttendanceError(authorization.message)
  const availability = await attendanceAvailability(profile)
  if (!availability.available) throw new AttendanceError(availability.reason!)
  if (source !== 'manual' && source !== 'check') {
    const settings = await readAttendanceSettings(userId, uid)
    if (!settings?.enabled || settings.requires_confirmation || settings.profile_id !== profileId || game === 'endfield' && !settings.endfield_enabled) throw new AttendanceError('自动签到未开启，请确认当前执行档案。')
    const eligibility = await attendanceEligibility(profile)
    if (!eligibility.eligible) throw new AttendanceError(eligibility.reason!)
  }
  return profile
}
async function recordFailure(userId: string, uid: string, day: string, profile: UserGameAccountRecord, source: Source, error: unknown, now: Date, game: AttendanceGame): Promise<void> {
  now = new Date(Math.max(now.getTime(), Date.now()))
  if (error instanceof AttendanceError) {
    await query(`update skland_attendance_days set state=$4,retry_at=null,error=$5,auto_attempts=greatest(0,auto_attempts-$6) where user_id=$1 and uid=$2 and day=$3 and game=$7`, [userId, uid, day, attendanceDay() === day ? 'pending' : 'missed', error.message, source === 'automatic' ? 1 : 0, game])
    return
  }
  const attempt = error instanceof AttendanceAttemptError ? error
    : new AttendanceAttemptError(error, 'prepare', profile.skland_binding!.region ?? null, !(error instanceof SklandConnectorError))
  error = attempt.retryError
  const invalid = error instanceof SklandClientError && ['credential_invalid', 'credential_format_invalid'].includes(error.code)
  const actionRequired = invalid || error instanceof SklandClientError && error.code === 'account_action_required'
  const message = actionRequired ? attempt.message : '签到暂未完成，将在可用时重试。'
  const delay = error instanceof SklandClientError ? error.retryAfterMs ?? 0 : 0
  await withTransaction(async (client) => {
    const row = (await client.query<{ auto_attempts: number; first_failure_at: string | null; retry_at: string | null }>('select auto_attempts,first_failure_at::text,retry_at::text from skland_attendance_days where user_id=$1 and uid=$2 and day=$3 and game=$4 for update', [userId, uid, day, game])).rows[0]!
    const first = row.first_failure_at ? Date.parse(row.first_failure_at) : now.getTime()
    const retry = actionRequired ? null : source === 'automatic' ? attendanceRetryAt(first, row.auto_attempts, now.getTime(), delay) : row.retry_at
    const state = attendanceDay() !== day ? attempt.uncertain ? 'unknown' : 'missed' : actionRequired ? 'needs_action' : retry ? 'retrying' : attempt.uncertain ? 'unknown' : 'failed'
    const detail = `${attempt.message}${actionRequired ? '' : retry ? '将在当天自动重试。' : source === 'automatic' ? '今日自动重试已结束，可手动核实。' : '请稍后核实或重试。'}`
    await client.query(`update skland_attendance_days set state=$4,error=$5,retry_at=$6,diagnostic_json=$10::jsonb,first_failure_at=case when $7 then coalesce(first_failure_at,$8) else first_failure_at end where user_id=$1 and uid=$2 and day=$3 and game=$9`, [userId, uid, day, state, detail, retry, source === 'automatic', now.toISOString(), game, JSON.stringify(attempt.diagnostic)])
    await client.query('update skland_attendance_settings set retry_after=$3 where user_id=$1 and uid=$2', [userId, uid, new Date(now.getTime() + Math.max(60_000, delay)).toISOString()])
    if (invalid) await client.query(`update user_game_accounts set record_json=jsonb_set(record_json,'{skland_binding}',(record_json->'skland_binding') || $3::jsonb),updated_at=now()
      where user_id=$1 and id=$2 and record_json->'skland_binding'->>'encrypted_cred'=$4`, [userId, profile.id, JSON.stringify({ credential_status: 'invalid', credential_invalid_at: now.toISOString(), credential_invalid_reason: 'expired_or_revoked' }), profile.skland_binding!.encrypted_cred])
    const settings = (await client.query<{ enabled: boolean; profile_id: string | null; issue_since: string | null }>(`select enabled,profile_id,to_json(issue_since)#>>'{}' as issue_since from skland_attendance_settings where user_id=$1 and uid=$2 for update`, [userId, uid])).rows[0]
    if (!settings?.enabled || actionRequired && settings.profile_id !== profile.id) return
    if (actionRequired) {
      await client.query('update skland_attendance_settings set pause_reason=$3,issue_since=coalesce(issue_since,$4),requires_confirmation=requires_confirmation or $5 where user_id=$1 and uid=$2', [userId, uid, message, now.toISOString(), !invalid])
      await notifyAttendance(client, userId, uid, `action:${settings.issue_since ?? now.toISOString()}`, '自动签到需要处理', `UID ${uid}：${message}`, now.toISOString())
    } else if (source === 'automatic' && !retry) await notifyAttendance(client, userId, uid, `failed:${day}`, '今日自动签到未完成', `UID ${uid} 今日自动签到未全部完成，可前往森空岛数据页检查或手动重试。`, now.toISOString())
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
