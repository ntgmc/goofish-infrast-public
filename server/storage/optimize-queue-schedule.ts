import { getOptimizeGlobalWorkerConcurrency, getOptimizeJobHardTimeoutMs } from '../optimize-job-config'
import type { OptimizeJobQueueEstimate, OptimizeJobRecord } from './optimize-job-store'

const PAID_PRIORITY = 10
const PAID_STREAK_LIMIT = 3
export const COMMERCIAL_RUNNING_LIMIT = 2

export const DISPATCH_ORDER_SQL = `case when $8::boolean and priority > 0 and priority < ${PAID_PRIORITY} then 0 else 1 end,
  priority desc, created_at asc, id asc`

export function prioritizeAnalysis(streak: number): boolean {
  return streak >= PAID_STREAK_LIMIT
}

export function nextPriorityStreak(streak: number, priority: number): number {
  return priority >= PAID_PRIORITY ? streak + 1 : 0
}

type Candidate = Pick<OptimizeJobRecord, 'priority' | 'id'> & { created_at: string | Date }

export function compareQueuedJobs(left: Candidate, right: Candidate, streak = 0): number {
  const preferred = (job: Candidate) => prioritizeAnalysis(streak) && job.priority > 0 && job.priority < PAID_PRIORITY
  return Number(preferred(right)) - Number(preferred(left)) || right.priority - left.priority
    || new Date(left.created_at).getTime() - new Date(right.created_at).getTime()
    || left.id.localeCompare(right.id)
}

export function requiresManualSimulation(payload: unknown) {
  return Boolean((payload as { request?: { manual_schedule?: unknown } } | null)?.request?.manual_schedule)
}

export const QUEUE_SCHEDULE_FIELDS = `job.owner_key,
  jsonb_typeof(job.payload_json #> '{request,manual_schedule}') = 'object' as requires_manual,
  job.payload_json #> '{estimate,estimated_duration_ms}' as estimated_duration_ms,
  case when job.billing_json->>'billing_kind' = 'metered_commercial' then job.billing_user_id end as commercial_user,
  (select prioritized_streak from optimize_dispatch_state where id = true) as prioritized_streak`

export const OPTIMIZE_QUEUE_CAPACITY_SELECT = `select id, status, priority, created_at, started_at, next_attempt_at,
  ${QUEUE_SCHEDULE_FIELDS} from optimize_jobs job where status in ('queued', 'running')`

export type OptimizeQueueCapacityJob = Candidate & Pick<OptimizeJobRecord, 'status' | 'owner_key'> & {
  requires_manual?: boolean
  estimated_duration_ms: unknown
  started_at: string | Date | null
  next_attempt_at: string | Date | null
  commercial_user: string | null
  prioritized_streak: number
}

export function toQueueCapacityJob(job: OptimizeJobRecord, streak: number): OptimizeQueueCapacityJob {
  const payload = job.payload_json as { estimate?: { estimated_duration_ms?: unknown } } | null
  return {
    id: job.id, status: job.status, priority: job.priority, owner_key: job.owner_key,
    created_at: job.created_at, started_at: job.started_at, next_attempt_at: job.next_attempt_at,
    requires_manual: requiresManualSimulation(payload),
    estimated_duration_ms: payload?.estimate?.estimated_duration_ms, prioritized_streak: streak,
    commercial_user: job.billing_json?.billing_kind === 'metered_commercial' ? job.billing_user_id : null,
  }
}

function duration(job: OptimizeQueueCapacityJob): number {
  const ms = Number(job.estimated_duration_ms)
  return Number.isFinite(ms) && ms > 0 ? Math.max(1_000, Math.round(ms)) : 60_000
}

// Advance to the next eligible start before applying the same priority rule as a normal claim.
export function simulateQueue(active: OptimizeQueueCapacityJob[], nowMs: number, options: { newOwner?: string; registeredConcurrency?: number; manualConcurrency?: number; newManual?: boolean } = {}) {
  const { newOwner, registeredConcurrency } = options
  const estimates = new Map<string, OptimizeJobQueueEstimate>()
  const limit = getOptimizeGlobalWorkerConcurrency()
  // With no live capacity we can still order the queue, but cannot predict start times.
  const workers = Array<number>(registeredConcurrency ? Math.min(limit, registeredConcurrency) : limit).fill(0)
  const manual = Array<number>(Math.min(workers.length, options.manualConcurrency ?? workers.length)).fill(0)
  const owners = new Map<string, number>()
  const commercial = new Map<string, number[]>()
  const queued = active.filter((job) => job.status === 'queued')
  let streak = active[0]?.prioritized_streak ?? 0

  function occupy(job: OptimizeQueueCapacityJob, end: number) {
    workers[workers.indexOf(Math.min(...workers))] = end
    if (job.requires_manual && manual.length) manual[manual.indexOf(Math.min(...manual))] = end
    owners.set(job.owner_key, end)
    if (job.commercial_user) {
      const slots = commercial.get(job.commercial_user) ?? Array<number>(COMMERCIAL_RUNNING_LIMIT).fill(0)
      slots[slots.indexOf(Math.min(...slots))] = end
      commercial.set(job.commercial_user, slots)
    }
  }
  let uncertainFrom = Infinity
  for (const job of active) {
    if (job.status !== 'running') continue
    const elapsed = job.started_at ? Math.max(0, nowMs - new Date(job.started_at).getTime()) : 0
    const ms = duration(job)
    const end = Math.max(1_000, (elapsed >= ms ? getOptimizeJobHardTimeoutMs() : ms) - elapsed)
    // Keep the conservative admission reservation out of user-facing estimates.
    if (elapsed >= ms) uncertainFrom = Math.min(uncertainFrom, end)
    occupy(job, end)
  }
  const blocked = manual.length ? [] : queued.filter(job => job.requires_manual)
  if (blocked.length) queued.splice(0, queued.length, ...queued.filter(job => !job.requires_manual))
  // Once an eligible job can start at freeAt, only a preferred analysis job can outrank it.
  queued.sort((a, b) => compareQueuedJobs(a, b))
  let time = 0
  while (queued.length) {
    const freeAt = Math.max(time, Math.min(...workers))
    let start = Infinity
    let index = 0
    for (const [i, job] of queued.entries()) {
      const slots = job.commercial_user && commercial.get(job.commercial_user)
      const ready = Math.max(freeAt, job.requires_manual ? Math.min(...manual) : 0, owners.get(job.owner_key) ?? 0, slots ? Math.min(...slots) : 0,
        job.next_attempt_at ? new Date(job.next_attempt_at).getTime() - nowMs : 0)
      if (ready < start || (ready === start && compareQueuedJobs(job, queued[index], streak) < 0)) {
        index = i
        start = ready
        if (ready === freeAt && (!prioritizeAnalysis(streak) || job.priority < PAID_PRIORITY)) break
      }
    }
    const [job] = queued.splice(index, 1)
    estimates.set(job.id, { queuePosition: estimates.size + 1, estimatedWaitMs: registeredConcurrency === 0 || start >= uncertainFrom ? null : start })
    occupy(job, start + duration(job))
    streak = nextPriorityStreak(streak, job.priority)
    time = start
  }
  for (const job of blocked) estimates.set(job.id, { queuePosition: estimates.size + 1, estimatedWaitMs: null, serviceUnavailable: true })
  // Admission reserves room behind all existing work, even for a new priority job.
  return { estimates, waitMs: Math.max(time, Math.min(...workers), options.newManual && manual.length ? Math.min(...manual) : 0, newOwner ? owners.get(newOwner) ?? 0 : 0) }
}
