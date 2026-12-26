import { afterEach, describe, expect, it, vi } from 'vitest'

const {
  processInvitationSettlementBatch,
  processAdminInvitationVerificationOutboxBatch,
} = vi.hoisted(() => ({
  processInvitationSettlementBatch: vi.fn(),
  processAdminInvitationVerificationOutboxBatch: vi.fn(),
}))

vi.mock('./handlers/user-auth', () => ({ resendEmailVerificationForUserId: vi.fn() }))
vi.mock('./storage/invitation-store', () => ({ processInvitationSettlementBatch }))
vi.mock('./storage/admin-registration-invitation-store', () => ({ processAdminInvitationVerificationOutboxBatch }))

import {
  initializeInvitationSettlementWorker,
  shutdownInvitationSettlementWorker,
  waitForInvitationSettlementWorkerIdle,
} from './invitation-settlement-worker'

afterEach(async () => {
  shutdownInvitationSettlementWorker()
  await waitForInvitationSettlementWorkerIdle()
  vi.useRealTimers()
  processInvitationSettlementBatch.mockReset()
  processAdminInvitationVerificationOutboxBatch.mockReset()
})

describe('invitation settlement worker lifecycle', () => {
  it('retries independently of startup and stops claiming before waiting for active mail', async () => {
    vi.useFakeTimers()
    const delivery = Promise.withResolvers<number>()
    processInvitationSettlementBatch.mockResolvedValue(0)
    processAdminInvitationVerificationOutboxBatch.mockRejectedValueOnce(new Error('outbox unavailable')).mockReturnValueOnce(delivery.promise)
    await initializeInvitationSettlementWorker()
    await vi.advanceTimersByTimeAsync(7000)
    expect(processInvitationSettlementBatch).toHaveBeenCalledTimes(2)
    const accepting = processAdminInvitationVerificationOutboxBatch.mock.calls[1][2]
    expect(accepting()).toBe(true)
    shutdownInvitationSettlementWorker()
    expect(accepting()).toBe(false)
    const drained = vi.fn()
    const idle = waitForInvitationSettlementWorkerIdle().then(drained)
    await vi.advanceTimersByTimeAsync(30000)
    expect(drained).not.toHaveBeenCalled()
    delivery.resolve(1)
    await idle
    expect(processAdminInvitationVerificationOutboxBatch).toHaveBeenCalledTimes(2)
  })
})
