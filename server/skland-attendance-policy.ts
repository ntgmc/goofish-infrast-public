import { createHash } from 'node:crypto'
import { z } from 'zod'
import { attendanceDay, attendanceDayStart, type AttendanceAward } from '../src/lib/skland-attendance'
import { computeEffectiveSiteFeatures, computeFeatureAccess, sklandAttendanceChannelFeature } from '../shared/site-features'
import { hasCapability } from '../src/lib/product-catalog'
import { resolveProfileAuthorization } from './handlers/profile-authorization'
import { SklandClientError } from './handlers/skland-client'
import { getSiteFeatureSettings } from './storage/feature-settings-store'
import type { UserGameAccountRecord } from './storage/user-store'

export class AttendanceError extends Error {
  constructor(message: string, readonly status = 409) { super(message); this.name = 'AttendanceError' }
}
export async function attendanceEligibility(profile: UserGameAccountRecord): Promise<{ eligible: boolean; reason: string | null; confirm: boolean }> {
  if (profile.status !== 'active' || profile.archived_at || profile.merged_into_profile_id) return { eligible: false, reason: '执行档案不可用，恢复后请重新开启。', confirm: true }
  const authorization = await resolveProfileAuthorization(profile)
  if (!authorization.ok) return { eligible: false, reason: authorization.message, confirm: true }
  const eligible = (profile.kind ?? 'cdk') === 'cdk' && authorization.subject.kind === 'cdk'
    && hasCapability(authorization.subject, 'skland_auto_attendance')
  return { eligible, reason: eligible ? null : '自动签到需要有效的维护卡权益，续期后可恢复。', confirm: false }
}
export async function attendanceAccess(profile: UserGameAccountRecord): Promise<boolean> {
  const access = computeFeatureAccess(await getSiteFeatureSettings(), profile.user_id)
  const channel = sklandAttendanceChannelFeature(profile.skland_binding?.channel_name)
  return access.v2 && access.skland_attendance && (!channel || access[channel])
}
export async function attendanceAvailability(profile: UserGameAccountRecord): Promise<{ available: boolean; reason: string | null }> {
  const settings = await getSiteFeatureSettings()
  const features = computeEffectiveSiteFeatures(settings, profile.user_id)
  if (!computeFeatureAccess(settings, profile.user_id).v2) return { available: false, reason: '该功能当前未向此账号开放。' }
  if (!features.skland_attendance) return { available: false, reason: settings.pause_notices?.skland_attendance ?? '签到服务暂未开放，请稍后查看。' }
  const channel = sklandAttendanceChannelFeature(profile.skland_binding?.channel_name)
  if (!channel) return { available: false, reason: '尚未核实游戏渠道，请重新授权森空岛后再试。' }
  const allowed = features[channel]
  return { available: allowed, reason: allowed ? null : '该渠道签到尚未开放，请稍后查看。' }
}
export function attendanceScheduledAt(userId: string, uid: string, day: string, scheduledTime?: string | null): number {
  if (scheduledTime) return Date.parse(`${day}T${scheduledTime}:00+08:00`)
  const offset = createHash('sha256').update(`${userId}:${uid}`).digest().readUInt32BE(0) % (2 * 3600_000)
  return attendanceDayStart(day) + 3600_000 + offset
}
export function attendanceRetryAt(firstFailure: number, attempts: number, now: number, upstreamDelay = 0): string | null {
  const offsets = [5 * 60_000, 30 * 60_000, 2 * 3600_000]
  const offset = offsets[attempts - 1]
  if (offset === undefined) return null
  const retry = Math.max(firstFailure + offset, now + Math.max(60_000, upstreamDelay))
  return attendanceDay(new Date(retry)) === attendanceDay(new Date(now)) ? new Date(retry).toISOString() : null
}
const attendanceStatusSchema = z.object({
  records: z.array(z.object({ ts: z.union([z.number(), z.string()]).transform(Number).pipe(z.number().finite().nonnegative().max(8.64e12 - 28800)), resourceId: z.string().optional().catch(undefined), count: z.number().finite().nonnegative().optional().catch(undefined) })),
  resourceInfoMap: z.record(z.string(), z.object({ name: z.string().trim().min(1).max(200) })).optional().catch(undefined),
})
export function readAttendanceStatus(value: unknown, day: string): { already: boolean; awards: AttendanceAward[] | null } {
  const parsed = attendanceStatusSchema.safeParse(value)
  if (!parsed.success) throw new SklandClientError('request_failed', '签到状态暂时无法确认，请稍后重试。')
  const records = parsed.data.records.filter((record) => attendanceDay(new Date(record.ts * 1000)) === day)
  const awards = records.flatMap((record) => {
    const name = record.resourceId ? parsed.data.resourceInfoMap?.[record.resourceId]?.name : undefined
    return name && record.count !== undefined ? [{ name, count: record.count }] : []
  })
  return { already: records.length > 0, awards: records.length && awards.length === records.length ? awards : null }
}
export function readEndfieldAttendanceStatus(value: unknown): { already: boolean; awards: AttendanceAward[] | null } {
  const parsed = z.object({ hasToday: z.boolean() }).safeParse(value)
  if (!parsed.success) throw new SklandClientError('request_failed', '终末地签到状态暂时无法确认，请稍后重试。')
  return { already: parsed.data.hasToday, awards: null }
}
export function readEndfieldAttendanceResult(value: unknown): { already: boolean; awards: AttendanceAward[] | null } {
  const parsed = z.object({ already: z.boolean().optional(), awardIds: z.array(z.object({ id: z.string() })).optional(), resourceInfoMap: z.record(z.string(), z.object({ name: z.string().trim().min(1).max(200), count: z.number().finite().nonnegative() })).optional().catch(undefined) }).safeParse(value)
  if (!parsed.success || !parsed.data.already && !parsed.data.awardIds) throw new SklandClientError('request_failed', '终末地签到结果暂时无法确认，请刷新记录。')
  const awards = parsed.data.awardIds?.map(({ id }) => parsed.data.resourceInfoMap?.[id])
  return { already: parsed.data.already === true, awards: awards?.every((award) => !!award) ? awards.map((award) => ({ name: award!.name, count: award!.count })) : null }
}
const attendanceResultSchema = z.object({ already: z.boolean().optional(), awards: z.array(z.object({ resource: z.object({ name: z.string().trim().min(1).max(200) }), count: z.number().finite().nonnegative() })).optional().catch(undefined) })
export function readAttendanceResult(value: unknown): { already: boolean; awards: AttendanceAward[] | null } {
  const parsed = attendanceResultSchema.safeParse(value)
  if (!parsed.success) throw new SklandClientError('request_failed', '签到结果暂时无法确认，请在可再次请求后继续签到。')
  return { already: parsed.data.already === true, awards: parsed.data.awards?.map((award) => ({ name: award.resource.name, count: award.count })) ?? null }
}
