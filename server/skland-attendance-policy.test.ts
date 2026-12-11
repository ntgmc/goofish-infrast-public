import { describe, expect, it } from 'vitest'
import { attendanceDay, attendanceRequestSchema } from '../src/lib/skland-attendance'
import { attendanceRetryAt, attendanceScheduledAt, readAttendanceResult, readAttendanceStatus, readEndfieldAttendanceResult, readEndfieldAttendanceStatus } from './skland-attendance-policy'

describe('attendance upstream day and response boundaries', () => {
  it('uses Beijing midnight independently of the host timezone', () => {
    expect(attendanceDay(new Date('2026-12-01T15:59:59Z'))).toBe('2026-12-01')
    expect(attendanceDay(new Date('2026-12-01T16:00:00Z'))).toBe('2026-12-02')
    expect(readAttendanceStatus({ records: [{ ts: Date.parse('2026-12-01T16:00:00Z') / 1000 }] }, '2026-12-02').already).toBe(true)
    expect(readAttendanceStatus({ records: [{ ts: Date.parse('2026-12-01T15:59:59Z') / 1000 }] }, '2026-12-02').already).toBe(false)
    expect(readAttendanceStatus({ records: [{ ts: String(Date.parse('2026-12-01T16:00:00Z') / 1000), resourceId: '4001', count: 500 }], resourceInfoMap: { '4001': { name: '龙门币' } } }, '2026-12-02')).toEqual({ already: true, awards: [{ name: '龙门币', count: 500 }] })
  })
  it('rejects unknown status rather than signing again or reporting success', () => {
    for (const invalid of [null, {}, { records: [{ ts: 'unknown' }] }, { records: [{ ts: 1e99 }] }]) expect(() => readAttendanceStatus(invalid, '2026-12-02')).toThrow()
    expect(readAttendanceResult({})).toEqual({ already: false, awards: null })
    expect(readAttendanceResult({ awards: [{ resource: { name: '龙门币' }, count: 1000 }] }).awards).toEqual([{ name: '龙门币', count: 1000 }])
    expect(readAttendanceResult({ awards: [{ resource: { name: '龙门币' }, count: -1 }] })).toEqual({ already: false, awards: null })
    expect(readAttendanceStatus({ records: [{ ts: Date.parse('2026-12-02T02:00:00+08:00') / 1000, count: -1 }], resourceInfoMap: null }, '2026-12-02')).toEqual({ already: true, awards: null })
    expect(attendanceRequestSchema.parse({ action: 'check', profile_id: 'profile' })).toEqual({ action: 'check', profile_id: 'profile' })
  })
  it('requires explicit consent for Endfield automation and leaves legacy enables opted out', () => {
    expect(attendanceRequestSchema.parse({ action: 'enable', profile_id: 'profile', consent: true })).toMatchObject({ endfield_enabled: false })
    for (const input of [{ action: 'endfield', profile_id: 'profile', enabled: true }, { action: 'endfield', profile_id: 'profile', enabled: true, consent: false }]) expect(attendanceRequestSchema.safeParse(input).success).toBe(false)
    expect(attendanceRequestSchema.parse({ action: 'endfield', profile_id: 'profile', enabled: true, consent: true })).toMatchObject({ enabled: true })
  })
  it('validates Endfield completion and reads only returned award IDs', () => {
    expect(readEndfieldAttendanceStatus({ hasToday: true })).toEqual({ already: true, awards: null })
    expect(readEndfieldAttendanceStatus({ hasToday: false }).already).toBe(false)
    for (const invalid of [null, {}, { hasToday: 'true' }]) expect(() => readEndfieldAttendanceStatus(invalid)).toThrow()
    expect(readEndfieldAttendanceResult({ awardIds: [{ id: 'today' }], resourceInfoMap: { today: { name: '嵌晶玉', count: 200 }, tomorrow: { name: '折金票', count: 1000 } } })).toEqual({ already: false, awards: [{ name: '嵌晶玉', count: 200 }] })
    expect(readEndfieldAttendanceResult({ already: true })).toEqual({ already: true, awards: null })
    expect(readEndfieldAttendanceResult({ awardIds: [{ id: 'unknown' }] }).awards).toBeNull()
    expect(readEndfieldAttendanceResult({ awardIds: [{ id: 'reward' }], resourceInfoMap: { reward: { name: 'reward', count: -1 } } })).toEqual({ already: false, awards: null })
    for (const invalid of [{}, { awardIds: null }]) expect(() => readEndfieldAttendanceResult(invalid)).toThrow()
  })
  it('spreads a stable UID across the agreed execution window', () => {
    const first = attendanceScheduledAt('user', 'uid', '2026-12-02')
    expect(first).toBeGreaterThanOrEqual(Date.parse('2026-12-02T01:00:00+08:00'))
    expect(first).toBeLessThan(Date.parse('2026-12-02T03:00:00+08:00'))
    expect(first).toBe(attendanceScheduledAt('user', 'uid', '2026-12-02'))
  })
  it('accepts minute-precision Beijing times and rejects malformed or out-of-range requests', () => {
    for (const time of ['00:00', '01:05', '09:35', '12:00', '23:59']) {
      const body = { action: 'schedule', profile_id: 'profile', scheduled_time: time }
      expect(attendanceRequestSchema.parse(body)).toEqual(body)
      expect(attendanceRequestSchema.parse({ ...body, action: 'enable', consent: true })).toMatchObject({ scheduled_time: time })
      expect(attendanceScheduledAt('user', 'uid', '2026-12-02', time)).toBe(Date.parse(`2026-12-02T${time}:00+08:00`))
    }
    for (const time of ['', '9:35', '24:00', '12:60', '09:35:00', '09:35Z', ' 09:35', null, 935]) {
      expect(attendanceRequestSchema.safeParse({ action: 'schedule', profile_id: 'profile', scheduled_time: time }).success).toBe(false)
      expect(attendanceRequestSchema.safeParse({ action: 'enable', profile_id: 'profile', consent: true, scheduled_time: time }).success).toBe(false)
    }
    expect(attendanceRequestSchema.safeParse({ action: 'schedule', profile_id: 'profile', scheduled_time: '09:35', enabled: true }).success).toBe(false)
    expect(attendanceScheduledAt('user', 'uid', '2026-12-02', null)).toBe(attendanceScheduledAt('user', 'uid', '2026-12-02'))
  })
  it('bounds three retries, respects upstream delay and never crosses the day', () => {
    const first = Date.parse('2026-12-02T02:00:00+08:00')
    expect([1, 2, 3, 4].map((attempt) => attendanceRetryAt(first, attempt, first))).toEqual([
      new Date(first + 5 * 60000).toISOString(), new Date(first + 30 * 60000).toISOString(), new Date(first + 2 * 3600000).toISOString(), null,
    ])
    expect(attendanceRetryAt(first, 1, first, 3600000)).toBe(new Date(first + 3600000).toISOString())
    const late = Date.parse('2026-12-02T23:59:00+08:00')
    expect(attendanceRetryAt(late, 1, late)).toBeNull()
  })
})
