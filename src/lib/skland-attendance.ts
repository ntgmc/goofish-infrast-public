import { z } from 'zod'
import { SKLAND_REGIONS } from './skland-region'

export const attendanceStates = ['pending', 'running', 'success', 'already', 'retrying', 'unknown', 'failed', 'missed', 'needs_action', 'skipped'] as const
export const attendanceGames = ['arknights', 'endfield'] as const
export type AttendanceGame = typeof attendanceGames[number]
export const endfieldRoleSchema = z.object({ gameId: z.number().int().positive(), roleId: z.string().min(1).max(128), serverId: z.string().min(1).max(128), nickname: z.string(), serverName: z.string() })
export type EndfieldRole = z.infer<typeof endfieldRoleSchema>
export type AttendanceState = typeof attendanceStates[number]
const nullableText = z.string().nullable()
const awardSchema = z.object({ name: z.string(), count: z.number().finite().nonnegative() })
const failureSchema = z.object({
  stage: z.enum(['prepare', 'refresh', 'roles', 'status', 'submit']),
  category: z.enum(['credential', 'account', 'rate_limit', 'connector', 'http', 'timeout', 'network', 'response', 'upstream', 'internal']),
  http_status: z.number().nullable(), upstream_code: z.number().nullable(),
})
const diagnosticSchema = failureSchema.extend({
  id: z.string().uuid(), at: z.string(), region: z.enum(SKLAND_REGIONS).nullable(),
  verification: z.enum(['signed', 'not_signed', 'unavailable', 'deferred']).nullable(), uncertain: z.boolean(),
  verification_failure: failureSchema.nullable().default(null),
})
export type AttendanceDiagnostic = z.infer<typeof diagnosticSchema>
const roleResultSchema = endfieldRoleSchema.extend({ state: z.enum(['success', 'already', 'pending', 'unknown', 'failed']), awards: z.array(awardSchema).nullable(), error: z.string().nullable(), diagnostic: diagnosticSchema.nullable().default(null) })
export type AttendanceRoleResult = z.infer<typeof roleResultSchema>
const daySchema = z.object({
  game: z.enum(attendanceGames).default('arknights'), roles: z.array(roleResultSchema).default([]),
  day: z.string(), state: z.enum(attendanceStates), attempted_at: nullableText, finished_at: nullableText,
  auto_attempts: z.number().int().min(0).max(4), retry_at: nullableText, error: nullableText, awards: z.array(awardSchema).nullable(), diagnostic: diagnosticSchema.nullable().default(null),
})
const attendanceTimeSchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)
const settingsSchema = z.object({
  user_id: z.string(), uid: z.string(), profile_id: nullableText, enabled: z.boolean(), scheduled_time: attendanceTimeSchema.nullable().default(null), endfield_enabled: z.boolean().default(false), requires_confirmation: z.boolean(),
  pause_reason: nullableText, issue_since: nullableText, last_request_at: nullableText, retry_after: nullableText,
  enabled_at: nullableText, updated_at: z.string(),
})
export const attendanceStatusSchema = z.object({
  uid: z.string(), settings: settingsSchema.nullable(), today: daySchema.nullable(), history: z.array(daySchema),
  endfield: z.object({ today: daySchema.nullable(), history: z.array(daySchema) }).default({ today: null, history: [] }),
  eligible: z.boolean(), available: z.boolean(), reason: nullableText,
  execution_profile: z.object({ id: z.string(), name: z.string() }).nullable(), next_at: nullableText, retry_after: nullableText,
})
export type AttendanceAward = z.infer<typeof awardSchema>
export type AttendanceDay = z.infer<typeof daySchema>
export type AttendanceSettings = z.infer<typeof settingsSchema>
export type AttendanceStatus = z.infer<typeof attendanceStatusSchema>
export const attendanceRequestSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('enable'), profile_id: z.string().min(1).max(128), consent: z.literal(true), endfield_enabled: z.boolean().default(false), scheduled_time: attendanceTimeSchema.optional() }),
  z.strictObject({ action: z.literal('schedule'), profile_id: z.string().min(1).max(128), scheduled_time: attendanceTimeSchema }),
  z.strictObject({ action: z.literal('endfield'), profile_id: z.string().min(1).max(128), enabled: z.boolean(), consent: z.literal(true) }),
  z.strictObject({ action: z.literal('disable'), profile_id: z.string().min(1).max(128) }),
  z.strictObject({ action: z.literal('sign'), profile_id: z.string().min(1).max(128), consent: z.literal(true) }),
  z.strictObject({ action: z.literal('check'), profile_id: z.string().min(1).max(128) }),
])
export type AttendanceRequest = z.input<typeof attendanceRequestSchema>
export const attendanceAdminRequestSchema = z.strictObject({ action: z.literal('retry'), user_id: z.string().min(1).max(128), uid: z.string().min(1).max(128), reason: z.string().trim().min(1).max(280) })
export type AttendanceAdminPage = {
  rows: Array<{ user_id: string; email: string; uid: string; enabled: boolean; endfield_enabled: boolean; profile_id: string | null; pause_reason: string | null; day: AttendanceDay | null; endfield_day: AttendanceDay | null }>;
  total: number; page: number; summary: { completed: number; failed: number; pending: number; latest: string | null };
}
export function attendanceDay(now = new Date()): string {
  return new Date(now.getTime() + 8 * 3600_000).toISOString().slice(0, 10)
}
export function attendanceDayStart(day: string): number { return Date.parse(`${day}T00:00:00+08:00`) }
export function attendanceComplete(day: AttendanceDay | null | undefined): boolean { return day?.state === 'success' || day?.state === 'already' || day?.state === 'skipped' }
