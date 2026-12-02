import type { ApiProcessHooks } from './api-process'
import { initializeAttendanceMaintenance, shutdownAttendanceMaintenance } from './skland-attendance-maintenance'
import { initializeInboxMaintenance, shutdownInboxMaintenance } from './inbox-maintenance'
import {
  initializeOptimizeQueueMaintenance,
  shutdownOptimizeQueueMaintenance,
} from './optimize-queue-maintenance'
import { initializeAuthDataMaintenance, shutdownAuthDataMaintenance } from './auth-data-maintenance'
import { initializeCultivationMaintenance, shutdownCultivationMaintenance } from './cultivation/maintenance'
import {
  initializeServiceStatusHistory,
  shutdownServiceStatusHistory,
  waitForServiceStatusHistoryIdle,
} from './service-status-history'

export const apiOnlyProcessHooks: ApiProcessHooks = {
  initialize: async () => {
    await initializeOptimizeQueueMaintenance()
    await initializeAuthDataMaintenance()
    await initializeServiceStatusHistory()
    initializeCultivationMaintenance()
    initializeInboxMaintenance()
    initializeAttendanceMaintenance()
  },
  drain: async () => {
    shutdownServiceStatusHistory()
    shutdownAuthDataMaintenance()
    shutdownOptimizeQueueMaintenance()
    await shutdownCultivationMaintenance()
    await shutdownInboxMaintenance()
    await shutdownAttendanceMaintenance()
    await waitForServiceStatusHistoryIdle()
  },
  forceDrain: () => {
    shutdownServiceStatusHistory()
    shutdownAuthDataMaintenance()
    shutdownOptimizeQueueMaintenance()
    void shutdownCultivationMaintenance()
    void shutdownInboxMaintenance()
    void shutdownAttendanceMaintenance()
  },
}
