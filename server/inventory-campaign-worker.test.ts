import { afterEach, describe, expect, it, vi } from 'vitest'

const processInventoryCampaignBatch = vi.hoisted(() => vi.fn())
vi.mock('./storage/admin-inventory-store', () => ({ processInventoryCampaignBatch }))

import {
  initializeInventoryCampaignWorker,
  shutdownInventoryCampaignWorker,
  waitForInventoryCampaignWorkerIdle,
} from './inventory-campaign-worker'

afterEach(async () => {
  shutdownInventoryCampaignWorker()
  await waitForInventoryCampaignWorkerIdle()
  vi.useRealTimers()
  processInventoryCampaignBatch.mockReset()
})

describe('inventory campaign worker lifecycle', () => {
  it('retries a failed first batch without blocking startup, and stops scheduling at drain', async () => {
    vi.useFakeTimers()
    processInventoryCampaignBatch.mockRejectedValueOnce(new Error('inventory unavailable')).mockResolvedValue(0)
    await initializeInventoryCampaignWorker()
    expect(processInventoryCampaignBatch).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(7000)
    expect(processInventoryCampaignBatch).toHaveBeenCalledTimes(2)
    shutdownInventoryCampaignWorker()
    await vi.advanceTimersByTimeAsync(30000)
    expect(processInventoryCampaignBatch).toHaveBeenCalledTimes(2)
  })
})
