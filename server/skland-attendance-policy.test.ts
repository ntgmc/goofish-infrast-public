import { describe, expect, it } from 'vitest'
import { attendanceDay } from '../src/lib/skland-attendance'
import { attendanceRetryAt, attendanceScheduledAt, readAttendanceResult, readAttendanceStatus } from './skland-attendance-policy'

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
    expect(() => readAttendanceResult({ awards: [{ resource: { name: '龙门币' }, count: -1 }] })).toThrow()
  })
  it('spreads a stable UID across the agreed execution window', () => {
    const first = attendanceScheduledAt('user', 'uid', '2026-12-02')
    expect(first).toBeGreaterThanOrEqual(Date.parse('2026-12-02T01:00:00+08:00'))
    expect(first).toBeLessThan(Date.parse('2026-12-02T03:00:00+08:00'))
    expect(first).toBe(attendanceScheduledAt('user', 'uid', '2026-12-02'))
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
