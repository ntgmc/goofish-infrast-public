import type { ApiProcessHooks } from './api-process'
import { initializeAttendanceMaintenance, shutdownAttendanceMaintenance } from './skland-attendance-maintenance'
import { initializeInboxMaintenance, shutdownInboxMaintenance } from './inbox-maintenance'
import {
  initializeOptimizeQueueMaintenance,
  shutdownOptimizeQueueMaintenance,
  waitForOptimizeQueueMaintenanceIdle,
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
    shutdownOptimizeQueueMaintenance()
    await Promise.all([
      shutdownAuthDataMaintenance(),
      shutdownCultivationMaintenance(),
      shutdownInboxMaintenance(),
      shutdownAttendanceMaintenance(),
      waitForOptimizeQueueMaintenanceIdle(),
      waitForServiceStatusHistoryIdle(),
    ])
  },
  forceDrain: () => {
    shutdownServiceStatusHistory()
    void shutdownAuthDataMaintenance()
    shutdownOptimizeQueueMaintenance()
    void shutdownCultivationMaintenance()
    void shutdownInboxMaintenance()
    void shutdownAttendanceMaintenance()
  },
}
