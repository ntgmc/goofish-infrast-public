import { z } from 'zod'

export const attendanceStates = ['pending', 'running', 'success', 'already', 'retrying', 'failed', 'missed', 'needs_action'] as const
export type AttendanceState = typeof attendanceStates[number]
const nullableText = z.string().nullable()
const awardSchema = z.object({ name: z.string(), count: z.number().finite().nonnegative() })
const daySchema = z.object({
  day: z.string(), state: z.enum(attendanceStates), attempted_at: nullableText, finished_at: nullableText,
  auto_attempts: z.number().int().min(0).max(4), retry_at: nullableText, error: nullableText, awards: z.array(awardSchema).nullable(),
})
const settingsSchema = z.object({
  user_id: z.string(), uid: z.string(), profile_id: nullableText, enabled: z.boolean(), requires_confirmation: z.boolean(),
  pause_reason: nullableText, issue_since: nullableText, last_request_at: nullableText, retry_after: nullableText,
  enabled_at: nullableText, updated_at: z.string(),
})
export const attendanceStatusSchema = z.object({
  uid: z.string(), settings: settingsSchema.nullable(), today: daySchema.nullable(), history: z.array(daySchema),
  eligible: z.boolean(), available: z.boolean(), reason: nullableText,
  execution_profile: z.object({ id: z.string(), name: z.string() }).nullable(), next_at: nullableText, retry_after: nullableText,
})
export type AttendanceAward = z.infer<typeof awardSchema>
export type AttendanceDay = z.infer<typeof daySchema>
export type AttendanceSettings = z.infer<typeof settingsSchema>
export type AttendanceStatus = z.infer<typeof attendanceStatusSchema>
export const attendanceRequestSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('enable'), profile_id: z.string().min(1).max(128), consent: z.literal(true) }),
  z.strictObject({ action: z.literal('disable'), profile_id: z.string().min(1).max(128) }),
  z.strictObject({ action: z.literal('sign'), profile_id: z.string().min(1).max(128), consent: z.literal(true) }),
])
export const attendanceAdminRequestSchema = z.strictObject({ action: z.literal('retry'), user_id: z.string().min(1).max(128), uid: z.string().min(1).max(128), reason: z.string().trim().min(1).max(280) })
export type AttendanceAdminPage = {
  rows: Array<{ user_id: string; email: string; uid: string; enabled: boolean; profile_id: string | null; pause_reason: string | null; day: AttendanceDay | null }>;
  total: number; page: number; summary: { completed: number; failed: number; pending: number; latest: string | null };
}
export function attendanceDay(now = new Date()): string {
  return new Date(now.getTime() + 8 * 3600_000).toISOString().slice(0, 10)
}
export function attendanceDayStart(day: string): number { return Date.parse(`${day}T00:00:00+08:00`) }
export function attendanceComplete(day: AttendanceDay | null | undefined): boolean { return day?.state === 'success' || day?.state === 'already' }
