import { ApiError } from '../../../lib/api-client'
import { isRetryableOptimizePollStatus } from '../../../lib/optimize-poll'
import type { OptimizeJobAccepted, OptimizeJobStatusResponse } from '../../../lib/types'
import type { OptimizationJobSnapshot } from '../../../lib/optimization-contracts'
import type { ScheduleProgressState } from '../../../components/ScheduleProgress'
import { getScheduleProgressPercent } from '../../../components/schedule-progress-model'
import { fetchOptimizationJob, fetchOptimizationJobSnapshot } from './optimization-api'
import { copy } from '../../../copy/index'

export const OPTIMIZE_POLL_REQUEST_TIMEOUT_MS = 20_000
const OPTIMIZE_HIDDEN_POLL_MULTIPLIER = 3

export function waitForOptimizePoll(
  ms: number,
  isCancelled?: () => boolean,
  shouldRefresh?: () => boolean,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const baseDelayMs = Math.max(500, ms)
    const startedAt = Date.now()
    const check = () => {
      if (isCancelled?.()) {
        reject(new OptimizeJobPollCancelledError())
        return
      }
      if (shouldRefresh?.()) {
        resolve()
        return
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        window.setTimeout(check, 250)
        return
      }
      const delayMs = document.visibilityState === 'hidden'
        ? baseDelayMs * OPTIMIZE_HIDDEN_POLL_MULTIPLIER
        : baseDelayMs
      const remainingMs = delayMs - (Date.now() - startedAt)
      if (remainingMs <= 0) {
        resolve()
        return
      }
      window.setTimeout(check, Math.min(250, remainingMs))
    }
    check()
  })
}

export async function fetchOptimizeJobStatus(
  jobId: string,
  fallbackMessage: string,
  pollToken?: string,
  isCancelled?: () => boolean,
): Promise<OptimizeJobStatusResponse> {
  const controller = new AbortController()
  let cancellationRequested = false
  const timeout = window.setTimeout(() => controller.abort(), OPTIMIZE_POLL_REQUEST_TIMEOUT_MS)
  const cancellationCheck = window.setInterval(() => {
    if (isCancelled?.()) {
      cancellationRequested = true
      controller.abort()
    }
  }, 100)

  try {
    return await fetchOptimizationJob(jobId, fallbackMessage, pollToken, controller.signal)
  } catch (error) {
    if (cancellationRequested || isCancelled?.()) {
      throw new OptimizeJobPollCancelledError()
    }
    throw error
  } finally {
    window.clearTimeout(timeout)
    window.clearInterval(cancellationCheck)
  }
}

export function isRetryableOptimizePollError(error: unknown): boolean {
  if (error instanceof ApiError) {
    return error.status === 0
      || error.code === 'invalid_response'
      || isRetryableOptimizePollStatus(error.status)
  }
  return error instanceof TypeError || (error instanceof DOMException && error.name === 'AbortError')
}

function getOptimizeEstimateAdjustment(
  current: ScheduleProgressState | null | undefined,
  next: OptimizeJobAccepted | OptimizeJobStatusResponse,
): string | undefined {
  if (next.estimate_phase === 'overdue') return copy.optimize.pages_tool_optimize_job_progress_001
  if (!current) return undefined

  if (next.status === 'queued' && (next.service_unavailable || next.estimated_remaining_ms === null)) return undefined

  if (current.queueStatus === 'queued' && next.status === 'running') {
    return copy.optimize.pages_tool_optimize_job_progress_003
  }

  if (
    current.queueStatus === 'queued'
    && next.status === 'queued'
    && typeof current.queuePosition === 'number'
    && typeof next.queue_position === 'number'
  ) {
    if (next.queue_position > current.queuePosition) return copy.optimize.pages_tool_optimize_job_progress_004
    if (next.queue_position < current.queuePosition) return copy.optimize.pages_tool_optimize_job_progress_005
  }

  return undefined
}

export function mergeOptimizeJobProgress(
  current: ScheduleProgressState | null | undefined,
  next: OptimizeJobAccepted | OptimizeJobStatusResponse,
  mode: ScheduleProgressState['mode'],
  now: number,
): ScheduleProgressState {
  const sameJob = current?.jobId === next.job_id
  const startedAt = sameJob && current ? current.startedAt : Date.parse(next.submitted_at) || now
  const queued = next.status === 'queued'
  const running = next.status === 'running'
  const continuing = sameJob && running && current?.queueStatus === 'running'
  const observedRunning = Boolean(running || (sameJob && current?.observedRunning) || getOptimizeJobStartedAt(next))
  const retrying = queued && 'execution_phase' in next && next.execution_phase === 'retry_wait'
  const previousPercentFloor = sameJob && current && (!queued || retrying) ? getScheduleProgressPercent(current, now) : 0
  const overdue = continuing && current.estimatePhase === 'overdue'
  const projected = continuing ? getProjectedOptimizeRemainingMs(current, now) : null
  const remaining = next.estimated_remaining_ms
  const estimatedRemainingMs = overdue || next.service_unavailable ? null
    : projected !== null && remaining !== null ? Math.min(remaining, projected) : remaining

  return {
    mode: sameJob ? current?.mode ?? mode : mode,
    startedAt,
    queueStatus: queued ? 'queued' : running ? 'running' : current?.queueStatus,
    queuePosition: queued ? next.queue_position : null,
    serviceUnavailable: queued && next.service_unavailable,
    calculationStartedAt: running ? Date.parse(getOptimizeJobStartedAt(next) ?? '') || (continuing && current.calculationStartedAt) || now : undefined,
    priority: next.priority,
    jobId: next.job_id,
    historyResultId: next.history_result_id,
    observedRunning,
    percentFloor: Math.max(0, Math.min(99, previousPercentFloor)),
    estimatedDurationMs: next.estimated_duration_ms,
    estimatedRemainingMs,
    estimatedTotalMs: next.service_unavailable ? null : next.estimated_total_ms,
    estimatePhase: queued ? 'queued' : overdue ? 'overdue' : next.estimate_phase,
    estimateUpdatedAt: next.estimate_updated_at,
    estimateAdjustment: getOptimizeEstimateAdjustment(current, next),
    lastUpdatedAt: now,
    executionPhase: 'execution_phase' in next ? next.execution_phase : undefined,
    calculationStage: next.calculation_stage,
    calculationStageUpdatedAt: next.calculation_stage_updated_at,
    upgradeSuggestionsRequested: next.upgrade_suggestions_requested,
    upgradeSuggestionsAllowed: next.upgrade_suggestions_allowed,
    attemptCount: 'attempt_count' in next ? next.attempt_count : undefined,
    nextAttemptAt: 'next_attempt_at' in next ? next.next_attempt_at : undefined,
    cancellationRequested: 'cancellation_requested' in next ? next.cancellation_requested : false,
    billing: next.billing ?? (sameJob ? current?.billing ?? null : null),
  }
}

function getProjectedOptimizeRemainingMs(progress: ScheduleProgressState, now: number): number | null {
  if (typeof progress.estimatedRemainingMs !== 'number' || !Number.isFinite(progress.estimatedRemainingMs)) return null
  const updatedAt = parseOptimizeEstimateUpdatedAt(progress)
  const elapsedSinceUpdate = updatedAt === null ? 0 : Math.max(0, now - updatedAt)
  return Math.max(0, progress.estimatedRemainingMs - elapsedSinceUpdate)
}

function getOptimizeJobStartedAt(job: OptimizeJobAccepted | OptimizeJobStatusResponse): string | null | undefined {
  return 'started_at' in job ? job.started_at : undefined
}

function parseOptimizeEstimateUpdatedAt(progress: ScheduleProgressState): number | null {
  const parsed = Date.parse(progress.estimateUpdatedAt ?? '')
  if (Number.isFinite(parsed)) return parsed
  return typeof progress.lastUpdatedAt === 'number' && Number.isFinite(progress.lastUpdatedAt) ? progress.lastUpdatedAt : null
}

export function buildOptimizeJobStorageKey(
  profileId: string,
  orderHash: string,
  signature: string,
  mode: ScheduleProgressState['mode'],
): string {
  return ['maa-optimize-job-v2', profileId || orderHash || 'anonymous', mode, signature].join(':')
}

export function clearLegacyOptimizeJobStorage(
  profileId: string,
  orderHash: string,
  signature: string,
  mode: ScheduleProgressState['mode'],
): void {
  try {
    const legacyKey = ['maa-optimize-job', profileId || orderHash || 'anonymous', mode, signature].join(':')
    window.sessionStorage.removeItem(legacyKey)
  } catch {
    // Session storage is best-effort only.
  }
}

export interface ActiveOptimizeJobStorageEntry {
  job: OptimizeJobAccepted | OptimizeJobStatusResponse;
  progress?: ScheduleProgressState;
}

export async function fetchOptimizeJobSnapshotStatus<TResult>(
  jobId: string,
  fallbackMessage: string,
  pollToken?: string,
  isCancelled?: () => boolean,
): Promise<OptimizationJobSnapshot<TResult>> {
  const controller = new AbortController()
  let cancellationRequested = false
  const timeout = window.setTimeout(() => controller.abort(), OPTIMIZE_POLL_REQUEST_TIMEOUT_MS)
  const cancellationCheck = window.setInterval(() => {
    if (isCancelled?.()) {
      cancellationRequested = true
      controller.abort()
    }
  }, 100)
  try {
    return await fetchOptimizationJobSnapshot<TResult>(jobId, fallbackMessage, pollToken, controller.signal)
  } catch (error) {
    if (cancellationRequested || isCancelled?.()) throw new OptimizeJobPollCancelledError()
    throw error
  } finally {
    window.clearTimeout(timeout)
    window.clearInterval(cancellationCheck)
  }
}

interface PendingOptimizeSubmission {
  version: 1;
  idempotencyKey: string;
  requestJson: string;
  createdAt: number;
}

export function getOrCreateOptimizeSubmissionKey(storageKey: string, request: unknown): string {
  const requestJson = JSON.stringify(request)
  const key = `${storageKey}:pending-submission`
  try {
    const raw = window.sessionStorage.getItem(key)
    const current = raw ? JSON.parse(raw) as Partial<PendingOptimizeSubmission> : null
    if (current?.version === 1 && current.requestJson === requestJson && typeof current.idempotencyKey === 'string') {
      return current.idempotencyKey
    }
    const idempotencyKey = crypto.randomUUID()
    window.sessionStorage.setItem(key, JSON.stringify({ version: 1, idempotencyKey, requestJson, createdAt: Date.now() }))
    return idempotencyKey
  } catch {
    return crypto.randomUUID()
  }
}

export function clearOptimizeSubmissionKey(storageKey: string): void {
  try {
    window.sessionStorage.removeItem(`${storageKey}:pending-submission`)
  } catch {
    // Session storage is best-effort only.
  }
}

export function writeActiveOptimizeJob(
  key: string,
  job: OptimizeJobAccepted | OptimizeJobStatusResponse,
  progress?: ScheduleProgressState,
): void {
  try {
    if (!isActiveOptimizeJob(job)) {
      window.sessionStorage.removeItem(key)
      return
    }
    window.sessionStorage.setItem(key, JSON.stringify({ version: 2, job, progress }))
  } catch {
    // Session storage is best-effort only.
  }
}

export function readActiveOptimizeJob(key: string): ActiveOptimizeJobStorageEntry | null {
  try {
    const raw = window.sessionStorage.getItem(key)
    if (!raw) return null
    const value = JSON.parse(raw) as unknown
    if (!isObjectRecord(value) || value.version !== 2 || !isObjectRecord(value.job)) return null
    const maybeRecord = value.job
    if (!isStoredOptimizeJob(maybeRecord)) return null
    const progress = isObjectRecord(value) && isStoredScheduleProgress(value.progress) ? value.progress : undefined
    return { job: maybeRecord, progress }
  } catch {
    // Session storage is best-effort only.
  }
  return null
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object')
}

function isStoredOptimizeJob(value: unknown): value is OptimizeJobAccepted | OptimizeJobStatusResponse {
  if (!isObjectRecord(value)) return false
  return typeof value.job_id === 'string'
    && (value.status === 'queued' || value.status === 'running' || value.status === 'succeeded' || value.status === 'failed')
    && (value.priority === 'priority_coupon' || value.priority === 'paid' || value.priority === 'analysis' || value.priority === 'standard')
    && typeof value.submitted_at === 'string'
}

function isStoredScheduleProgress(value: unknown): value is ScheduleProgressState {
  if (!isObjectRecord(value)) return false
  return (value.mode === 'generate' || value.mode === 'apply')
    && typeof value.startedAt === 'number'
    && Number.isFinite(value.startedAt)
}

export function isActiveOptimizeJob(
  job: OptimizeJobAccepted | OptimizeJobStatusResponse | null,
): job is OptimizeJobAccepted | (OptimizeJobStatusResponse & { status: 'queued' | 'running' }) {
  return job?.status === 'queued' || job?.status === 'running'
}

export function clearActiveOptimizeJob(key: string): void {
  try {
    window.sessionStorage.removeItem(key)
  } catch {
    // Session storage is best-effort only.
  }
}

export class OptimizeJobPollCancelledError extends Error {
  constructor() {
    super('optimize job polling cancelled')
    this.name = 'OptimizeJobPollCancelledError'
  }
}

export function isOptimizeJobPollCancelled(error: unknown): boolean {
  return error instanceof OptimizeJobPollCancelledError
}
