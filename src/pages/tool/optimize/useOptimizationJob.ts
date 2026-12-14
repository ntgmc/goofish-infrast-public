import { useCallback, useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import type { CreateOptimizationJobRequest } from '../../../lib/optimization-contracts'
import { getOptimizePollRetryDelayMs } from '../../../lib/optimize-poll'
import type { OptimizeJobAccepted, OptimizeJobStatusResponse, OptimizeResult } from '../../../lib/types'
import type { ScheduleProgressState } from '../../../components/ScheduleProgress'
import { buildOptimizeJobStorageKey, clearActiveOptimizeJob, clearOptimizeSubmissionKey, fetchOptimizeJobStatus, getOrCreateOptimizeSubmissionKey, isOptimizeJobPollCancelled, isRetryableOptimizePollError, mergeOptimizeJobProgress, OptimizeJobPollCancelledError, readActiveOptimizeJob, waitForOptimizePoll, writeActiveOptimizeJob } from './job-progress'
import { submitOptimizationJob } from './optimization-api'
import { publishLegacyOptimizationJobUpdate, subscribeOptimizationJobUpdates, withOptimizationSubmissionLock } from './optimization-job-events'
import { copy } from '../../../copy/index'


interface UseOptimizationJobOptions {
  profileId: string;
  orderHash: string;
  signature: string;
  progressRef: MutableRefObject<ScheduleProgressState | null>;
  setProgress: Dispatch<SetStateAction<ScheduleProgressState | null>>;
}

class OptimizationJobTerminalError extends Error {
  readonly code?: string
  readonly jobId: string
  readonly retryable: boolean
  readonly recoveryAction?: OptimizeJobStatusResponse['recovery_action']
  readonly supportReference?: string
  readonly status: Extract<OptimizeJobStatusResponse['status'], 'failed' | 'cancelled' | 'dead_lettered'>

  constructor(job: OptimizeJobStatusResponse, fallbackMessage: string) {
    const supportSuffix = job.support_reference ? ` (${job.support_reference})` : ''
    super(`${job.error || fallbackMessage}${supportSuffix}`)
    this.name = 'OptimizationJobTerminalError'
    this.code = job.error_code
    this.jobId = job.job_id
    this.retryable = job.error_retryable ?? false
    this.recoveryAction = job.recovery_action
    this.supportReference = job.support_reference
    this.status = job.status as OptimizationJobTerminalError['status']
  }
}

export function getOptimizationFailureJobId(error: unknown): string | undefined {
  return error instanceof OptimizationJobTerminalError && error.status !== 'cancelled' ? error.jobId : undefined
}

export function getOptimizationFailureRecovery(error: unknown) {
  if (!(error instanceof OptimizationJobTerminalError)) return {}
  return { ...(error.code && { code: error.code }), ...(error.recoveryAction && { recoveryAction: error.recoveryAction }) }
}

export function isOptimizationJobCancelledError(error: unknown): boolean {
  return error instanceof OptimizationJobTerminalError && error.status === 'cancelled'
}

export function useOptimizationJob({
  profileId,
  orderHash,
  signature,
  progressRef,
  setProgress,
}: UseOptimizationJobOptions) {
  const lifecycleRef = useRef(0)
  useEffect(() => () => { lifecycleRef.current += 1 }, [profileId, orderHash])

  const pollOptimizationJob = useCallback(async (
    job: OptimizeJobAccepted | OptimizeJobStatusResponse,
    storageKey: string,
    progressMode: ScheduleProgressState['mode'],
    fallbackMessage: string,
    isCancelled?: () => boolean,
  ): Promise<OptimizeResult> => {
    const lifecycle = lifecycleRef.current
    const cancelled = () => lifecycleRef.current !== lifecycle || isCancelled?.() === true
    const throwIfCancelled = () => {
      if (cancelled()) throw new OptimizeJobPollCancelledError()
    }
    throwIfCancelled()
    let latestJob: OptimizeJobStatusResponse = job
    const updateProgress = (
      next: OptimizeJobAccepted | OptimizeJobStatusResponse,
      connection?: Pick<ScheduleProgressState, 'connectionStatus' | 'consecutivePollFailures'>,
    ) => {
      const stored = readActiveOptimizeJob(storageKey)
      const storedProgress = stored?.job.job_id === next.job_id ? stored.progress : null
      const currentProgress = progressRef.current ?? storedProgress
      const nextProgress = {
        ...mergeOptimizeJobProgress(currentProgress, next, progressMode, Date.now()),
        connectionStatus: connection?.connectionStatus ?? 'connected',
        consecutivePollFailures: connection?.consecutivePollFailures ?? 0,
        lastSuccessfulSyncAt: connection?.connectionStatus === 'reconnecting'
          ? progressRef.current?.lastSuccessfulSyncAt ?? storedProgress?.lastSuccessfulSyncAt
          : Date.now(),
      } satisfies ScheduleProgressState
      progressRef.current = nextProgress
      setProgress(nextProgress)
      writeActiveOptimizeJob(storageKey, next, nextProgress)
      if (!connection && unchangedPolls === 0) publishLegacyOptimizationJobUpdate(profileId, next)
      return nextProgress
    }

    let unchangedPolls = 0
    let terminalRefreshRequested = false
    const unsubscribe = subscribeOptimizationJobUpdates((event) => {
      if (
        event.profileId === profileId
        && event.jobId === job.job_id
        && (event.status === 'succeeded' || event.status === 'failed' || event.status === 'cancelled' || event.status === 'dead_lettered')
      ) {
        terminalRefreshRequested = true
      }
    })

    try {
      const initialStoredProgress = readActiveOptimizeJob(storageKey)?.progress
      const initialFailures = initialStoredProgress?.connectionStatus === 'reconnecting'
        ? Math.max(1, initialStoredProgress.consecutivePollFailures ?? 1)
        : 0
      updateProgress(job, initialFailures > 0
        ? { connectionStatus: 'reconnecting', consecutivePollFailures: initialFailures }
        : undefined)
      let consecutivePollFailures = initialFailures
      let pollAfterMs = job.poll_after_ms || (job.status === 'queued' ? 3_000 : 1_500)

      while (true) {
        throwIfCancelled()
        await waitForOptimizePoll(pollAfterMs, cancelled, () => {
          if (!terminalRefreshRequested) return false
          terminalRefreshRequested = false
          return true
        })
        throwIfCancelled()

        let status: OptimizeJobStatusResponse
        try {
          status = await fetchOptimizeJobStatus(job.job_id, fallbackMessage, latestJob.poll_token, cancelled)
          throwIfCancelled()
          if (latestJob.poll_token) status.poll_token = latestJob.poll_token
        } catch (error) {
          throwIfCancelled()
          if (!isRetryableOptimizePollError(error)) throw error
          consecutivePollFailures += 1
          updateProgress(latestJob, { connectionStatus: 'reconnecting', consecutivePollFailures })
          pollAfterMs = getOptimizePollRetryDelayMs(consecutivePollFailures)
          continue
        }

        const unchanged = status.status === latestJob.status && status.queue_position === latestJob.queue_position
          && status.calculation_stage === latestJob.calculation_stage
          && status.calculation_stage_updated_at === latestJob.calculation_stage_updated_at
          && status.service_unavailable === latestJob.service_unavailable
          && status.attempt_count === latestJob.attempt_count && status.execution_phase === latestJob.execution_phase
          && status.cancellation_requested === latestJob.cancellation_requested
        unchangedPolls = unchanged && !consecutivePollFailures ? unchangedPolls + 1 : 0
        latestJob = status
        consecutivePollFailures = 0
        if (status.status === 'succeeded') {
          updateProgress(status)
          if (!status.result) throw new Error(copy.optimize.pages_tool_optimize_useOptimizationJob_002)
          clearActiveOptimizeJob(storageKey)
          return status.result
        }
        if (status.status === 'failed' || status.status === 'cancelled' || status.status === 'dead_lettered') {
          updateProgress(status)
          clearActiveOptimizeJob(storageKey)
          throw new OptimizationJobTerminalError(status, copy.optimize.pages_tool_optimize_useOptimizationJob_003)
        }
        updateProgress(status)
        pollAfterMs = status.poll_after_ms || (status.status === 'queued' ? 3_000 : 1_500)
        if (unchangedPolls >= 2 && !status.cancellation_requested
          && status.calculation_stage !== 'persisting_result' && status.calculation_stage !== 'formatting_result') {
          pollAfterMs = Math.max(pollAfterMs, 3_000)
        }
      }
    } finally {
      unsubscribe()
    }
  }, [profileId, progressRef, setProgress])

  const runOptimizationJob = useCallback(async (
    payload: CreateOptimizationJobRequest,
    progressMode: ScheduleProgressState['mode'],
    fallbackMessage: string,
  ): Promise<OptimizeResult> => {
    const lifecycle = lifecycleRef.current
    const storageKey = buildOptimizeJobStorageKey(profileId, orderHash, signature, progressMode)
    const idempotencyKey = getOrCreateOptimizeSubmissionKey(storageKey, payload)
    const accepted = await withOptimizationSubmissionLock(profileId || orderHash, async () => (
      await submitOptimizationJob(payload, fallbackMessage, idempotencyKey)
    ))
    writeActiveOptimizeJob(storageKey, accepted)
    clearOptimizeSubmissionKey(storageKey)
    try {
      if (lifecycleRef.current !== lifecycle) throw new OptimizeJobPollCancelledError()
      return await pollOptimizationJob(accepted, storageKey, progressMode, fallbackMessage)
    } catch (error) {
      if (!isOptimizeJobPollCancelled(error)) clearActiveOptimizeJob(storageKey)
      throw error
    }
  }, [orderHash, pollOptimizationJob, profileId, signature])

  return { pollOptimizationJob, runOptimizationJob }
}
