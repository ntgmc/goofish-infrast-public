import {
  initializeInventoryCampaignWorker, shutdownInventoryCampaignWorker, waitForInventoryCampaignWorkerIdle,
} from './inventory-campaign-worker'
import {
  initializeInvitationSettlementWorker, shutdownInvitationSettlementWorker, waitForInvitationSettlementWorkerIdle,
} from './invitation-settlement-worker'

import { createBackgroundWorker } from './background-worker-runtime'
import { hasDatabaseUrl } from './storage/postgres'
import { recoverInterruptedAiRequests } from './storage/schedule-explanation-store'

const aiRecovery = createBackgroundWorker({
  name: 'ai_credit_recovery', intervalMs: 1000, idleIntervalMs: 60000,
  run: recoverInterruptedAiRequests,
  retryInitialError: () => true,
})

export async function initializeBusinessMaintenance(): Promise<void> {
  if (hasDatabaseUrl()) void aiRecovery.initialize()
  await Promise.all([initializeInventoryCampaignWorker(), initializeInvitationSettlementWorker()])
}

export async function stopBusinessMaintenance(): Promise<void> {
  aiRecovery.stop()
  shutdownInventoryCampaignWorker()
  shutdownInvitationSettlementWorker()
  await Promise.all([aiRecovery.waitForIdle(), waitForInventoryCampaignWorkerIdle(), waitForInvitationSettlementWorkerIdle()])
}
