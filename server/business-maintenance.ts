import {
  initializeInventoryCampaignWorker, shutdownInventoryCampaignWorker, waitForInventoryCampaignWorkerIdle,
} from './inventory-campaign-worker'
import {
  initializeInvitationSettlementWorker, shutdownInvitationSettlementWorker, waitForInvitationSettlementWorkerIdle,
} from './invitation-settlement-worker'

export async function initializeBusinessMaintenance(): Promise<void> {
  await Promise.all([initializeInventoryCampaignWorker(), initializeInvitationSettlementWorker()])
}

export async function stopBusinessMaintenance(): Promise<void> {
  shutdownInventoryCampaignWorker()
  shutdownInvitationSettlementWorker()
  await Promise.all([waitForInventoryCampaignWorkerIdle(), waitForInvitationSettlementWorkerIdle()])
}
