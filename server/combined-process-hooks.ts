import type { ApiProcessHooks } from './api-process'
import { resolveWorkerShutdownGraceMs } from './process-shutdown-deadline'
import { initializeBusinessMaintenance, stopBusinessMaintenance } from './business-maintenance'
import { valueClockMaintenance } from './value-clock-maintenance'
import { initializeAttendanceMaintenance, shutdownAttendanceMaintenance } from './skland-attendance-maintenance'
import { initializeInboxMaintenance, shutdownInboxMaintenance } from './inbox-maintenance'
import {
  initializeOptimizeJobProcessing,
  shutdownOptimizeJobProcessing,
} from './optimize-job-runner'
import { initializeAuthDataMaintenance, shutdownAuthDataMaintenance } from './auth-data-maintenance'
import {
  initializeServiceStatusHistory,
  shutdownServiceStatusHistory,
  waitForServiceStatusHistoryIdle,
} from './service-status-history'
import {
  registerOptimizerPort,
  type OptimizerPort,
} from './optimization/jobs/optimizer-port'
import {
  initializeWorkerLifecycleStages,
  stopWorkerLifecycleStages,
  waitForWorkerLifecycleStagesIdle,
} from './worker-lifecycle-stages'
import {
  initializeOptimizeWorkerRegistration,
  stopOptimizeWorkerRegistration,
  waitForOptimizeWorkerRegistrationIdle,
} from './optimize-worker-registration'

export function createCombinedProcessHooks(optimizerPort: OptimizerPort): ApiProcessHooks {
  resolveWorkerShutdownGraceMs()
  let unregisterOptimizerPort: (() => void) | null = null

  const releaseOptimizerPort = () => {
    unregisterOptimizerPort?.()
    unregisterOptimizerPort = null
  }

  const stop = async (graceMs?: number) => {
    stopOptimizeWorkerRegistration()
    const draining = waitForOptimizeWorkerRegistrationIdle()
    stopWorkerLifecycleStages()
    shutdownServiceStatusHistory()
    valueClockMaintenance.stop()
    const businessStopped = stopBusinessMaintenance()
    const authStopped = shutdownAuthDataMaintenance()
    try {
      if (graceMs === undefined) await shutdownOptimizeJobProcessing()
      else await shutdownOptimizeJobProcessing(graceMs)
    } finally {
      try {
        await draining
        await waitForWorkerLifecycleStagesIdle()
        await businessStopped
        await authStopped
        await valueClockMaintenance.waitForIdle()
        await waitForServiceStatusHistoryIdle()
        await shutdownInboxMaintenance()
        await shutdownAttendanceMaintenance()
      } finally {
        releaseOptimizerPort()
      }
    }
  }

  return {
    initialize: async () => {
      if (unregisterOptimizerPort) return
      unregisterOptimizerPort = registerOptimizerPort(optimizerPort)
      try {
        await initializeWorkerLifecycleStages()
        await initializeAuthDataMaintenance()
        await initializeServiceStatusHistory()
        await valueClockMaintenance.initialize()
        initializeInboxMaintenance()
        initializeAttendanceMaintenance()
        await initializeBusinessMaintenance()
        await initializeOptimizeWorkerRegistration()
        await initializeOptimizeJobProcessing()
      } catch (error) {
        await stop(0).catch(() => undefined)
        throw error
      }
    },
    drain: () => stop(),
    forceDrain: () => stop(0),
  }
}
