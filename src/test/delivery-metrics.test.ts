import { describe, expect, it } from 'vitest'
import { deliveryReport, type StudyIntent } from './delivery-metrics'

type Event = StudyIntent['events'][number]
const start = Date.parse('2030-06-01T23:55:00+08:00') / 1000
const cutoff = Date.parse('2030-06-03T12:00:00+08:00') / 1000
const intent = (id: string, goal: StudyIntent['goal'], ...events: Event[]): StudyIntent => ({
  id, start, user: id === 'B' ? 'A' : id, profile: id, target: goal, goal, events: [{ at: 0, kind: 'ready' }, ...events],
})
function delivery(profile: string, target: string, evidence: Extract<Event, { kind: 'delivery' }>['evidence'], at: number, usable = 1): Extract<Event, { kind: 'delivery' }> {
  return { at, kind: 'delivery', profile, target, evidence, usable }
}
function job(id: string, seconds: number, cpu: number, status: 'succeeded' | 'failed' | 'cancelled' = 'succeeded', at = 10): Event[] {
  return [{ at, kind: 'submitted', key: id }, { at, kind: 'accepted', key: id, job: id },
    { at, kind: 'attempt', job: id, number: 1, seconds, cpu }, { at: at + seconds, kind: 'terminal', job: id, status }]
}
const rejection: Event[] = [{ at: 1, kind: 'submitted', key: 'r' }, { at: 2, kind: 'rejected', key: 'r' }]

describe('offline delivery study', () => {
  it('counts first delivery across midnight, includes all attempts and keeps history retrieval independent', () => {
    const submit: Event = { at: 10, kind: 'submitted', key: 'a' }
    const accepted: Event = { at: 11, kind: 'accepted', key: 'a', job: 'a' }
    const retry: Event = { at: 200, kind: 'attempt', job: 'a', number: 2, seconds: 40, cpu: 30 }
    const a = intent('A', 'maa', ...rejection, submit, submit, accepted, accepted,
      { at: 170, kind: 'attempt', job: 'a', number: 1, seconds: 30, cpu: 20 }, retry, retry,
      { at: 240, kind: 'attempt', job: 'a', number: 3, seconds: 60, cpu: 50 },
      { at: 300, kind: 'terminal', job: 'a', status: 'succeeded' },
      delivery('A', 'maa', 'server', 310), delivery('A', 'maa', 'download', 360), delivery('A', 'maa', 'download', 320))
    const report = deliveryReport([
      a, intent('B', 'maa', delivery('B', 'maa', 'restore', 1), delivery('B', 'maa', 'download', 20)),
      intent('C', 'production', ...job('c1', 50, 40), ...job('c2', 50, 35, 'succeeded', 70), delivery('C', 'production', 'compared', 140)),
      intent('D', 'handover', ...job('d', 60, 45), delivery('D', 'handover', 'checked', 100)),
      intent('E', 'cultivation', ...job('e', 65, 45), delivery('E', 'cultivation', 'decided', 240)),
      intent('F', 'maa', ...job('f', 50, 25, 'failed')),
      intent('G', 'maa', ...job('g', 20, 10, 'cancelled')),
      intent('H', 'maa', ...rejection, ...rejection),
      intent('I', 'maa', { at: 1, kind: 'submitted', key: 'i' }, { at: 2, kind: 'accepted', key: 'i', job: 'i' }),
      intent('J', 'operators', delivery('J', 'operators', 'compared', 300, 2)),
      intent('K', 'maa', { at: 30, kind: 'exit' }), intent('L', 'maa'),
      { ...intent('M', 'maa'), events: [{ at: 0, kind: 'blocked' }] },
      { ...intent('N', 'maa'), start: cutoff - 30 },
    ], cutoff, 2.5)
    expect(report).toMatchObject({ immature: 1, prepared: 12, delivered: 5, users: 4, rate: 5 / 12, allRate: 5 / 13,
      submitted: 8, submissions: 10, rejected: 2, accepted: 7, jobs: 8, attempts: 9, pendingRate: 1 / 8,
      directRate: null, updateRate: null,
      outcomes: { succeeded: 5, failed: 1, cancelled: 1, pending: 1 }, p50: 240, p95: 316,
      execution: 425, cpu: 300, executionPerDelivery: 85, cpuPerDelivery: 60, costPerDelivery: 0.5 })
    expect(report.rows[0]).toMatchObject({ date: '2030-06-01', first: 320, problems: new Set(['rejected', 'retry']) })
    expect(report.rows[1]).toMatchObject({ first: 20, accepted: false })
    expect(report.rows.map(row => row.outcome)).toEqual(['delivered', 'delivered', 'undelivered', 'delivered', 'delivered',
      'failed', 'cancelled', 'rejected', 'pending', 'delivered', 'exit', 'unknown', 'blocked'])
  })

  it('excludes wrong profiles, wrong targets, restoration, server preparation and the exact right boundary', () => {
    const a = intent('A', 'maa', delivery('B', 'maa', 'download', 1), delivery('A', 'old', 'download', 2),
      delivery('A', 'maa', 'server', 3), delivery('A', 'maa', 'restore', 4), delivery('A', 'maa', 'download', 86400))
    expect(deliveryReport([a], start + 86399, null)).toMatchObject({ immature: 1, rate: null, allRate: null })
    expect(deliveryReport([a], start + 86400, null)).toMatchObject({ rate: 0, p95: null, costPerDelivery: null })
    expect(() => deliveryReport([a, a], cutoff, null)).toThrow('Duplicate intent')
  })

  it('separates verified direct retrieval from fresh delivery after input changes', () => {
    const history = { ...delivery('A', 'maa', 'download', 20), source: 'history' as const }
    const report = deliveryReport([
      { ...intent('A', 'maa', history, ...job('later', 5, 3, 'succeeded', 30)), returning: 'unchanged' },
      { ...intent('B', 'maa', { ...history, profile: 'B', evidence: 'restore' }), returning: 'unchanged' },
      { ...intent('C', 'maa', { ...history, profile: 'C', target: 'old' }), returning: 'changed' },
      { ...intent('D', 'maa', ...job('new', 5, 2), { ...history, profile: 'D', source: 'updated' }), returning: 'changed' },
      intent('E', 'maa', { ...history, profile: 'E' }),
    ], cutoff, null)
    expect(report).toMatchObject({ delivered: 3, unchanged: 2, directRate: 0.5, changed: 2, updateRate: 0.5 })
  })

  it('keeps failed work on recovery in a new job and leaves incomplete resource data unknown', () => {
    const [submit, accepted, attempt] = job('first', 5, 2)
    const a = intent('A', 'maa', submit, accepted, attempt,
      { at: 15, kind: 'attempt', job: 'first', number: 2, seconds: 4, cpu: 3 },
      { at: 19, kind: 'terminal', job: 'first', status: 'failed' }, ...job('next', 10, 6, 'succeeded', 20),
      delivery('A', 'maa', 'download', 31))
    const b = intent('B', 'maa', ...job('late', 10, 5, 'succeeded', 86395))
    const report = deliveryReport([a, b], cutoff, null)
    expect(report.rows[0]).toMatchObject({ outcome: 'delivered', problems: new Set(['failed', 'retry']) })
    expect(report.rows[1].outcome).toBe('pending')
    expect(report).toMatchObject({ delivered: 1, execution: 24, cpuPerDelivery: null, costPerDelivery: null })
    expect(() => deliveryReport([a, { ...a, id: 'other' }], cutoff, null)).toThrow('Job attributed to multiple intents')
  })
})
