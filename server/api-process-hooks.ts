import type { ApiProcessHooks } from './api-process'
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
  },
  drain: async () => {
    shutdownServiceStatusHistory()
    shutdownAuthDataMaintenance()
    shutdownOptimizeQueueMaintenance()
    await shutdownCultivationMaintenance()
    await shutdownInboxMaintenance()
    await waitForServiceStatusHistoryIdle()
  },
  forceDrain: () => {
    shutdownServiceStatusHistory()
    shutdownAuthDataMaintenance()
    shutdownOptimizeQueueMaintenance()
    void shutdownCultivationMaintenance()
    void shutdownInboxMaintenance()
  },
}
