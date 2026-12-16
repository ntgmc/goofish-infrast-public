import type { OptimizationJobSnapshot } from '../../../lib/optimization-contracts'
import type { OptimizeResult } from '../../../lib/types'
import { getOptimizePollRetryDelayMs } from '../../../lib/optimize-poll'
import { fetchOptimizeJobSnapshotStatus, isRetryableOptimizePollError, OptimizeJobPollCancelledError, waitForOptimizePoll } from './job-progress'

type ActiveJob<T> = Extract<OptimizationJobSnapshot<T>, { status: 'queued' | 'running' }>

export async function pollJobUntilTerminal<T = OptimizeResult>(options: {
  jobId: string
  pollToken?: string
  fallbackMessage: string
  cancelled: () => boolean
  shouldRefresh?: () => boolean
  initialDelay?: number
  initialFailures?: number
  onProgress: (job: ActiveJob<T>, reconnected: boolean) => number | void
  onReconnect: (failures: number) => void
}) {
  const { jobId, pollToken, fallbackMessage, cancelled, shouldRefresh } = options
  let failures = options.initialFailures ?? 0
  let delay = options.initialDelay
  while (!cancelled()) {
    if (delay !== undefined) await waitForOptimizePoll(delay, cancelled, shouldRefresh)
    if (cancelled()) break
    let job: OptimizationJobSnapshot<T>
    try {
      job = await fetchOptimizeJobSnapshotStatus<T>(jobId, fallbackMessage, pollToken, cancelled)
    } catch (error) {
      if (cancelled()) break
      if (!isRetryableOptimizePollError(error)) throw error
      options.onReconnect(++failures)
      delay = getOptimizePollRetryDelayMs(failures)
      continue
    }
    if (cancelled()) break
    if (job.status !== 'queued' && job.status !== 'running') return job
    delay = options.onProgress(job, failures > 0) ?? job.pollAfterMs ?? 1000
    failures = 0
  }
  throw new OptimizeJobPollCancelledError()
}
