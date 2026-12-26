import type { ApiProcessHooks } from './api-process'
import { initializeBusinessMaintenance, stopBusinessMaintenance } from './business-maintenance'
import { valueClockMaintenance } from './value-clock-maintenance'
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
    await valueClockMaintenance.initialize()
    initializeCultivationMaintenance()
    initializeInboxMaintenance()
    initializeAttendanceMaintenance()
    await initializeBusinessMaintenance()
  },
  drain: async () => {
    shutdownServiceStatusHistory()
    shutdownOptimizeQueueMaintenance()
    valueClockMaintenance.stop()
    await Promise.all([
      stopBusinessMaintenance(),
      valueClockMaintenance.waitForIdle(),
      shutdownAuthDataMaintenance(),
      shutdownCultivationMaintenance(),
      shutdownInboxMaintenance(),
      shutdownAttendanceMaintenance(),
      waitForOptimizeQueueMaintenanceIdle(),
      waitForServiceStatusHistoryIdle(),
    ])
  },
  forceDrain: () => {
    void stopBusinessMaintenance()
    valueClockMaintenance.stop()
    shutdownServiceStatusHistory()
    void shutdownAuthDataMaintenance()
    shutdownOptimizeQueueMaintenance()
    void shutdownCultivationMaintenance()
    void shutdownInboxMaintenance()
    void shutdownAttendanceMaintenance()
  },
}
