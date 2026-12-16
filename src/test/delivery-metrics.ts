// Offline study inputs only. Each offset is measured in seconds from the original intent.
type Goal = 'maa' | 'handover' | 'operators' | 'production' | 'cultivation'
type Outcome = 'succeeded' | 'failed' | 'cancelled' | 'pending'
type Event = { at: number } & (
  | { kind: 'ready' | 'blocked' | 'exit' }
  | { kind: 'submitted' | 'rejected'; key: string }
  | { kind: 'accepted'; key: string; job: string }
  | { kind: 'terminal'; job: string; status: Exclude<Outcome, 'pending'> }
  | { kind: 'attempt'; job: string; number: number; seconds: number; cpu: number | null }
  | { kind: 'delivery'; profile: string; target: string; evidence: 'server' | 'restore' | 'download' | 'checked' | 'compared' | 'decided'; usable: number; source?: 'history' | 'updated' }
)
export type StudyIntent = {
  id: string; user: string; profile: string; target: string; goal: Goal; start: number; events: Event[]
  returning?: 'unchanged' | 'changed'
}

const day = 86_400
const evidence = { maa: 'download', handover: 'checked', operators: 'compared', production: 'compared', cultivation: 'decided' }
const ratio = (numerator: number, denominator: number) => denominator ? numerator / denominator : null

export function deliveryReport(intents: StudyIntent[], cutoff: number, costCny: number | null) {
  if (new Set(intents.map(intent => intent.id)).size !== intents.length) throw new Error('Duplicate intent')
  const mature = intents.filter(intent => intent.start + day <= cutoff)
  const jobs = new Map<string, Outcome>()
  const attempts = new Set<string>()
  const deliveredUsers = new Set<string>()
  const times: number[] = []
  let execution = 0, cpu = 0, submissions = 0, rejected = 0
  let cpuComplete = true
  const rows = mature.map(intent => {
    const events = intent.events.filter(e => e.at >= 0 && e.at < day).sort((a, b) => a.at - b.at)
    const keys = new Set<string>()
    const refusals = new Set<string>()
    const owned = new Set<string>()
    let ready = false
    let first: number | null = null
    let direct = false, updated = false
    let last = 'unknown'
    const problems = new Set<string>()
    const usable = intent.goal === 'operators' || intent.goal === 'production' ? 2 : 1
    for (const e of events) {
      switch (e.kind) {
        case 'ready': ready = true; last = 'unknown'; break
        case 'submitted':
          if (!keys.has(e.key)) { keys.add(e.key); last = 'unconfirmed' }
          break
        case 'accepted':
          if (!keys.has(e.key)) throw new Error('Unknown submission')
          if (owned.has(e.job)) break
          if (jobs.has(e.job)) throw new Error('Job attributed to multiple intents')
          owned.add(e.job)
          jobs.set(e.job, 'pending')
          last = 'pending'
          break
        case 'terminal':
          if (!owned.has(e.job) || jobs.get(e.job) !== 'pending') throw new Error('Invalid terminal status')
          jobs.set(e.job, e.status)
          last = e.status === 'succeeded' ? 'undelivered' : e.status
          if (e.status !== 'succeeded') problems.add(e.status)
          break
        case 'blocked': case 'exit': case 'rejected':
          if (e.kind === 'rejected') {
            if (!keys.has(e.key)) throw new Error('Unknown submission')
            if (refusals.has(e.key)) break
            refusals.add(e.key)
          }
          problems.add(e.kind)
          last = e.kind
          break
        case 'attempt': {
          if (!owned.has(e.job)) throw new Error('Unattributed attempt')
          const key = `${e.job}:${e.number}`
          if (attempts.has(key)) break
          attempts.add(key)
          if (e.number > 1) problems.add('retry')
          execution += Math.min(e.seconds, day - e.at)
          // A whole-attempt CPU reading cannot be prorated across the cutoff.
          if (e.cpu === null || e.at + e.seconds > day) cpuComplete = false
          else cpu += e.cpu
          break
        }
        case 'delivery':
          if (!ready || e.profile !== intent.profile || e.target !== intent.target || e.evidence !== evidence[intent.goal]
            || e.usable < usable) break
          if (first === null) {
            first = e.at
            direct = e.source === 'history' && !owned.size
          }
          if (e.source === 'updated') updated = true
          break
      }
    }
    if (first !== null) { times.push(first); deliveredUsers.add(intent.user) }
    const date = new Date((intent.start + 8 * 3600) * 1000).toISOString().slice(0, 10)
    submissions += keys.size
    rejected += refusals.size
    const pending = [...owned].some(id => jobs.get(id) === 'pending')
    return { id: intent.id, date, ready, submitted: keys.size > 0, accepted: owned.size > 0, first, problems,
      returning: intent.returning, direct, updated,
      outcome: first !== null ? 'delivered' : pending ? 'pending' : last }
  })
  times.sort((a, b) => a - b)
  function percentile(p: number) {
    if (!times.length) return null
    const index = p * (times.length - 1)
    const lower = Math.floor(index)
    return times[lower] + (times[Math.ceil(index)] - times[lower]) * (index - lower)
  }
  const prepared = rows.filter(row => row.ready).length
  const unchanged = rows.filter(row => row.ready && row.returning === 'unchanged')
  const changed = rows.filter(row => row.ready && row.returning === 'changed')
  const count = times.length
  const jobCount = (status: Outcome) => [...jobs.values()].filter(value => value === status).length
  return {
    rows, immature: intents.filter(intent => intent.start <= cutoff && intent.start + day > cutoff).length,
    prepared, delivered: count, users: deliveredUsers.size, rate: ratio(count, prepared), allRate: ratio(count, rows.length),
    submitted: rows.filter(row => row.submitted).length, accepted: rows.filter(row => row.accepted).length,
    submissions, rejected, jobs: jobs.size, attempts: attempts.size, pendingRate: ratio(jobCount('pending'), jobs.size),
    unchanged: unchanged.length, directRate: ratio(unchanged.filter(row => row.direct).length, unchanged.length),
    changed: changed.length, updateRate: ratio(changed.filter(row => row.updated).length, changed.length),
    outcomes: { succeeded: jobCount('succeeded'), failed: jobCount('failed'), cancelled: jobCount('cancelled'), pending: jobCount('pending') },
    p50: percentile(0.5), p95: percentile(0.95), execution, cpu: cpuComplete ? cpu : null,
    executionPerDelivery: ratio(execution, count), cpuPerDelivery: cpuComplete ? ratio(cpu, count) : null,
    costPerDelivery: costCny === null ? null : ratio(costCny, count),
  }
}
