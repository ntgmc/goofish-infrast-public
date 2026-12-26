import { createHash, randomUUID } from 'node:crypto'
import { PostgreSqlContainer } from '@testcontainers/postgresql'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  adminGrantItem,
  configureOnboardingTask,
  createCustomGiftPack,
  createDistributionCampaign,
  createGiftPackDraft,
  createQqBotCampaign,
  processInventoryCampaignBatch,
  publishGiftPackVersion,
  revokeGrant,
  recoverStaleInventoryCampaignRecipients,
  retryFailedCampaignRecipients,
  listDistributionCampaigns,
  updateCampaignStatus,
} from './admin-inventory-store'
import {
  getItemBalance,
  grantFreePreviewLimitedVoucher,
  getProfileCapacityLimits,
  consumeInventoryItemImmediately,
  beginInventoryOperation,
  commitReservedItemsInTransaction,
  grantItem,
  grantItemInTransaction,
  grantItemsInTransaction,
  listInventory,
  listOnboardingTasks,
  markOnboardingTaskComplete,
  refundReservedItemsInTransaction,
  reserveItemsInTransaction,
  useInventoryItem,
} from './inventory-store'
import { closePool, query, withTransaction } from './postgres'
import { getAdminInvitationSettingsOverview, validateInvitationSettingsPatch } from './invitation-store'
import { ensureDatabaseSchema } from './schema'
import { buildAuthPayload } from '../handlers/user-auth'
import type { UserAccountRecord } from './user-store'
import {
  insertProfileOptimizationResultInTransaction,
  mutateProfileOptimizationResultInTransaction,
} from './optimization-result-store'

let container: PostgreSqlContainer

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start()
  process.env.DATABASE_URL = container.getConnectionUri()
  await ensureDatabaseSchema()
})

afterAll(async () => {
  await closePool()
  if (container) await container.stop()
})

describe('PostgreSQL unified inventory', () => {
  it('rejects permanent limited vouchers before publishing or granting and retains explicit deadlines', async () => {
    const { userId } = await seedUserProfile()
    const itemCode = 'limited_profile_voucher'
    const item = { item_code: itemCode, quantity: 1, expiry: { mode: 'never' as const } }
    const input = { userId, itemCode, quantity: 1, validityDays: 0, reason: '期限测试' }
    const grant = { ...input, expiry: item.expiry, sourceType: 'test', sourceId: 'expiry', recipientRole: 'test' }
    const invalid = { code: 'expiry_invalid' }
    await expect(adminGrantItem('root', input)).rejects.toMatchObject(invalid)
    await expect(withTransaction(client => grantItemsInTransaction(client, [grant]))).rejects.toMatchObject(invalid)
    await expect(createDistributionCampaign('root', { ...input, targetMode: 'user_ids', userIds: [userId] })).rejects.toMatchObject(invalid)
    await expect(createCustomGiftPack('root', { name: '测试礼包', description: '测试期限设置', contents: [item], publish: true })).rejects.toMatchObject(invalid)
    await expect(configureOnboardingTask('root', 'welcome_inventory', true, [item])).rejects.toMatchObject(invalid)
    await expect(createQqBotCampaign('root', { group_id: '12345', campaign_id: 'expiry', min_join_days: 0, joined_before: null, ends_at: null,
      item_code: itemCode, quantity: 1, validity_days: 0, idempotency_key: randomUUID() })).rejects.toMatchObject(invalid)
    expect(() => validateInvitationSettingsPatch({ rewards: [{ ...item, recipient: 'inviter' }] })).toThrow('必须设置有效期')
    expect(await getItemBalance(userId, itemCode)).toBe(0)
    await adminGrantItem('root', { ...input, validityDays: 1 })
    await withTransaction(client => grantItemsInTransaction(client, [{ ...grant, expiresAt: new Date(Date.now() + 86400000).toISOString() }]))
    expect(await getItemBalance(userId, itemCode)).toBe(2)
  })
  it.each([1, 2])('recovers only the original paid export with %i initial coupons', async quantity => {
    const { userId, profileId } = await seedUserProfile()
    const itemCode = 'maa_export_trial_coupon'
    await grantItem({ userId, itemCode, quantity, expiry: { mode: 'never' }, sourceType: 'test', sourceId: 'export', recipientRole: 'test' })
    const input = { userId, profileId, itemCode, idempotencyKey: randomUUID(), requestHash: 'original', operationType: 'maa_export', response: { result_id: 'result' } }
    const recover = { ...input, recoverOnly: true }
    await expect(consumeInventoryItemImmediately(recover)).rejects.toMatchObject({ code: 'export_receipt_missing' })
    const [original, concurrent] = await Promise.all([consumeInventoryItemImmediately(input), consumeInventoryItemImmediately(input)])
    expect(concurrent).toEqual(original)
    expect(await consumeInventoryItemImmediately(recover)).toEqual(original)
    await expect(consumeInventoryItemImmediately({ ...recover, requestHash: 'other' })).rejects.toMatchObject({ code: 'idempotency_conflict' })
    expect(await getItemBalance(userId, itemCode)).toBe(quantity - 1)
    expect((await query("select 1 from inventory_ledger where user_id=$1 and event_type='consume'", [userId])).rowCount).toBe(1)
  })
  it.each([true, false])('waits on a concurrent first insert and respects commit=%s', async commit => {
    const { userId } = await seedUserProfile()
    const input = { userId, idempotencyKey: randomUUID(), requestHash: 'first', operationType: 'result_history_mutation' }
    const now = new Date().toISOString()
    let second!: ReturnType<typeof beginInventoryOperation>
    const first = withTransaction(async client => {
      const op = await beginInventoryOperation(client, input, now)
      if (op.replay) throw new Error('unexpected replay')
      const pid = (await client.query('select pg_backend_pid() as pid')).rows[0].pid
      second = withTransaction(other => beginInventoryOperation(other, { ...input, requestHash: 'second' }, now))
      void second.catch(() => {})
      const deadline = Date.now() + 3000
      while (!(await client.query('select 1 from pg_stat_activity where $1=any(pg_blocking_pids(pid))', [pid])).rowCount) {
        if (Date.now() > deadline) throw new Error('second transaction never waited')
        await client.query('select pg_stat_clear_snapshot()')
      }
      if (!commit) throw new Error('roll back first')
      await client.query(`update inventory_operations set response_json='{}' where id=$1`, [op.operationId])
    })
    if (commit) {
      await first
      await expect(second).rejects.toMatchObject({ code: 'idempotency_conflict', status: 409 })
    } else {
      await expect(first).rejects.toThrow('roll back first')
      await expect(second).resolves.toMatchObject({ replay: null, operationId: expect.any(String) })
    }
  })

  it('uses archive folders in a single idempotent batch and rolls back insufficient stock or capacity', async () => {
    const { userId, profileId } = await seedUserProfile()
    await grantItem({
      userId, itemCode: 'result_archive_folder', quantity: 5, expiry: { mode: 'never' },
      sourceType: 'test', sourceId: 'batch-folders', recipientRole: 'test',
    })
    const request = { item_code: 'result_archive_folder', quantity: 3, profile_id: profileId, idempotency_key: randomUUID() }
    const [response, repeated] = await Promise.all([useInventoryItem(userId, request), useInventoryItem(userId, request)])
    expect(repeated).toEqual(response)
    expect(response).toMatchObject({ quantity: 3, previous_limit: 0, next_limit: 3 })
    expect(await useInventoryItem(userId, request)).toEqual(response)
    expect(await getItemBalance(userId, request.item_code)).toBe(2)
    expect((await getProfileCapacityLimits(profileId)).archive).toBe(3)
    await expect(useInventoryItem(userId, { ...request, idempotency_key: randomUUID() }))
      .rejects.toMatchObject({ code: 'item_unavailable' })
    expect(await getItemBalance(userId, request.item_code)).toBe(2)
    expect((await getProfileCapacityLimits(profileId)).archive).toBe(3)
    const maximum = (await listInventory(userId)).capacities.find((profile) => profile.profile_id === profileId)!.archive_slots.maximum
    await query("update profile_entitlement_balances set units = $2 where profile_id = $1 and entitlement_type = 'archive_slots'", [profileId, maximum - 1])
    await expect(useInventoryItem(userId, { ...request, quantity: 2, idempotency_key: randomUUID() }))
      .rejects.toMatchObject({ code: 'capacity_limit_reached' })
    expect(await getItemBalance(userId, request.item_code)).toBe(2)
    expect((await getProfileCapacityLimits(profileId)).archive).toBe(maximum - 1)
  })

  it('rolls back an oversized chest batch and merges rewards after a successful retry', async () => {
    const { userId } = await seedUserProfile()
    const pack = await createCustomGiftPack('root', {
      name: '批量宝箱', description: '测试批量开启', publish: true,
      contents: [{ item_code: 'priority_compute_coupon', quantity: 2, expiry: { mode: 'never' } }],
    }) as { item_code: string; version_id: string }
    await grantItem({
      userId, itemCode: pack.item_code, giftPackVersionId: pack.version_id, quantity: 2,
      expiry: { mode: 'never' }, sourceType: 'test', sourceId: 'batch-chest', recipientRole: 'test',
    })
    const request = { item_code: pack.item_code, gift_pack_version_id: pack.version_id, quantity: 3, idempotency_key: randomUUID() }
    await expect(useInventoryItem(userId, request)).rejects.toMatchObject({ code: 'item_unavailable' })
    expect(await getItemBalance(userId, pack.item_code)).toBe(2)
    expect(await getItemBalance(userId, 'priority_compute_coupon')).toBe(0)
    const response = await useInventoryItem(userId, { ...request, quantity: 2 })
    expect(response.rewards).toEqual([expect.objectContaining({ item_code: 'priority_compute_coupon', quantity: 4, description: expect.any(String) })])
    expect(await useInventoryItem(userId, { ...request, quantity: 2 })).toEqual(response)
    expect(await getItemBalance(userId, pack.item_code)).toBe(0)
    expect(await getItemBalance(userId, 'priority_compute_coupon')).toBe(4)
  })

  it.each(['random', 'choice'] as const)('opens a published %s chest atomically and preserves its issued version', async (mode) => {
    const { userId } = await seedUserProfile()
    const contents = [
      { item_code: 'priority_compute_coupon', quantity: 3, expiry: { mode: 'relative_days' as const, days: 7 } },
      { item_code: 'training_diagnosis_coupon', quantity: 2, expiry: { mode: 'never' as const } },
      { item_code: 'plan_capacity_certificate', quantity: 1, expiry: { mode: 'never' as const } },
    ]
    const pack = await createCustomGiftPack('root', {
      name: '多选宝箱', description: '领取两种奖励', contents, opening_rule: { mode, count: 2 }, publish: true,
    }) as { item_code: string; version_id: string; status: string }
    expect(pack.status).toBe('published')
    const invitationItem = (await getAdminInvitationSettingsOverview()).catalog.find((item) => item.item_code === pack.item_code)
    expect(invitationItem).toMatchObject({
      selectable: true, latest_gift_pack_version: { id: pack.version_id, opening_rule: { mode, count: 2 } },
    })
    await adminGrantItem('root', { userId, itemCode: pack.item_code, giftPackVersionId: pack.version_id, quantity: 2, validityDays: 0, reason: '测试宝箱' })
    const stack = (await listInventory(userId)).stacks.find((entry) => entry.item.code === pack.item_code)!
    expect(stack.gift_pack).toMatchObject({ opening_rule: { mode, count: 2 }, contents: expect.arrayContaining([expect.objectContaining({ item_code: 'priority_compute_coupon', quantity: 3 })]) })
    await createGiftPackDraft('root', pack.item_code, contents, randomUUID(), { opening_rule: { mode: 'all' }, publish: true })
    const request = { item_code: pack.item_code, quantity: 1 as const, gift_pack_version_id: pack.version_id, idempotency_key: randomUUID() }
    if (mode === 'choice') {
      await expect(useInventoryItem(userId, request)).rejects.toMatchObject({ code: 'gift_pack_selection_invalid' })
      expect(await getItemBalance(userId, pack.item_code)).toBe(2)
    }
    const selected = mode === 'choice' ? { selected_item_codes: ['priority_compute_coupon', 'training_diagnosis_coupon'] } : {}
    const result = await useInventoryItem(userId, { ...request, ...selected })
    const rewards = result.rewards as Array<{ item_code: string; quantity: number }>
    expect(rewards).toHaveLength(2)
    expect(new Set(rewards.map((reward) => reward.item_code)).size).toBe(2)
    for (const reward of rewards) expect(reward.quantity).toBe(contents.find((entry) => entry.item_code === reward.item_code)!.quantity)
    expect(await useInventoryItem(userId, { ...request, ...selected })).toEqual(result)
    expect(await getItemBalance(userId, pack.item_code)).toBe(1)
  })

  it.each(['random', 'choice'] as const)('grants every repeated %s reward atomically and replays the issued version', async (mode) => {
    const { userId } = await seedUserProfile()
    const contents = [
      { item_code: 'priority_compute_coupon', quantity: 3, expiry: { mode: 'relative_days' as const, days: 7 } },
      { item_code: 'training_diagnosis_coupon', quantity: 2, expiry: { mode: 'never' as const } },
      { item_code: 'plan_capacity_certificate', quantity: 1, expiry: { mode: 'never' as const } },
    ]
    const pack = await createCustomGiftPack('root', {
      name: '可重复宝箱', description: '从三种奖励中领取五次', contents,
      opening_rule: { mode, count: 5, allow_duplicates: true }, publish: true,
    }) as { item_code: string; version_id: string }
    await adminGrantItem('root', {
      userId, itemCode: pack.item_code, giftPackVersionId: pack.version_id,
      quantity: 2, validityDays: 0, reason: '测试重复领取',
    })
    const stack = (await listInventory(userId)).stacks.find((entry) => entry.item.code === pack.item_code)!
    expect(stack.gift_pack?.opening_rule).toEqual({ mode, count: 5, allow_duplicates: true })
    expect((await getAdminInvitationSettingsOverview()).catalog.find((item) => item.item_code === pack.item_code))
      .toMatchObject({ latest_gift_pack_version: { opening_rule: { mode, count: 5, allow_duplicates: true } } })
    await createGiftPackDraft('root', pack.item_code, contents, randomUUID(), { opening_rule: { mode, count: 1 }, publish: true })
    const request = {
      item_code: pack.item_code, quantity: 2, gift_pack_version_id: pack.version_id, idempotency_key: randomUUID(),
      ...(mode === 'choice' && { selected_item_codes: ['priority_compute_coupon', 'priority_compute_coupon', 'priority_compute_coupon', 'training_diagnosis_coupon', 'training_diagnosis_coupon'] }),
    }
    await expect(useInventoryItem(userId, { ...request, quantity: 3 })).rejects.toMatchObject({ code: 'item_unavailable' })
    expect(await getItemBalance(userId, pack.item_code)).toBe(2)
    for (const content of contents) expect(await getItemBalance(userId, content.item_code)).toBe(0)
    const result = await useInventoryItem(userId, request)
    const rewards = result.rewards as Array<{ item_code: string; quantity: number; expires_at: string | null }>
    expect(new Set(rewards.map((reward) => reward.item_code)).size).toBe(rewards.length)
    expect(rewards.reduce((total, reward) => total + reward.quantity / contents.find((content) => content.item_code === reward.item_code)!.quantity, 0)).toBe(10)
    if (mode === 'choice') {
      expect(rewards).toEqual([
        expect.objectContaining({ item_code: 'priority_compute_coupon', quantity: 18, expires_at: expect.any(String) }),
        expect.objectContaining({ item_code: 'training_diagnosis_coupon', quantity: 8, expires_at: null }),
      ])
    }
    for (const reward of rewards) expect(await getItemBalance(userId, reward.item_code)).toBe(reward.quantity)
    expect(await useInventoryItem(userId, request)).toEqual(result)
    expect(await getItemBalance(userId, pack.item_code)).toBe(0)
    for (const reward of rewards) expect(await getItemBalance(userId, reward.item_code)).toBe(reward.quantity)
  })

  it.each(['random', 'choice'] as const)('supports repeating a %s reward at the maximum per-draw quantity', async (mode) => {
    const { userId } = await seedUserProfile()
    const pack = await createCustomGiftPack('root', {
      name: '重复大量奖励', description: '每次发放一万张券',
      contents: [{ item_code: 'priority_compute_coupon', quantity: 10000, expiry: { mode: 'never' } }],
      opening_rule: { mode, count: 5, allow_duplicates: true }, publish: true,
    }) as { item_code: string; version_id: string }
    await grantItem({
      userId, itemCode: pack.item_code, giftPackVersionId: pack.version_id, quantity: 1,
      expiry: { mode: 'never' }, sourceType: 'test', sourceId: randomUUID(), recipientRole: 'test',
    })
    const request = {
      item_code: pack.item_code, quantity: 1, gift_pack_version_id: pack.version_id, idempotency_key: randomUUID(),
      ...(mode === 'choice' && { selected_item_codes: Array<string>(5).fill('priority_compute_coupon') }),
    }
    const result = await useInventoryItem(userId, request)
    expect(result.rewards).toEqual([expect.objectContaining({ item_code: 'priority_compute_coupon', quantity: 50000 })])
    expect(await useInventoryItem(userId, request)).toEqual(result)
    expect(await getItemBalance(userId, 'priority_compute_coupon')).toBe(50000)
  })

  it('lists an empty inventory for a scheduling profile without a workspace', async () => {
    const { userId, profileId } = await seedUserProfile()

    const inventory = await listInventory(userId)

    expect(inventory.stacks).toEqual([])
    expect(inventory.capacities).toEqual([expect.objectContaining({
      profile_id: profileId,
      plan_slots: expect.objectContaining({ used: 0 }),
      history_slots: expect.objectContaining({ used: 0 }),
      archive_slots: expect.objectContaining({ used: 0 }),
    })])
  })

  it('merges available grants by exact expiry while keeping permanent stock and other items separate', async () => {
    const { userId } = await seedUserProfile()
    const now = new Date('2026-11-15T00:00:00.000Z')
    const early = '2026-12-01T08:00:00.000Z'
    const later = '2026-12-01T08:01:00.000Z'
    const grants = [[2, null], [3, null], [4, early], [5, early], [6, later], [7, '2026-11-14T00:00:00.000Z']] as const
    for (const [index, [quantity, expiresAt]] of grants.entries()) {
      await grantItem({
        userId, itemCode: 'priority_compute_coupon', quantity, expiry: { mode: 'never' }, expiresAt,
        sourceType: 'test', sourceId: `expiry-${index}`, recipientRole: 'test', now: '2026-11-01T00:00:00.000Z',
      })
    }
    await grantItem({ userId, itemCode: 'training_diagnosis_coupon', quantity: 8, expiry: { mode: 'never' }, sourceType: 'test', sourceId: 'other-item', recipientRole: 'test' })

    const inventory = await listInventory(userId, now)
    const stack = inventory.stacks.find((entry) => entry.item.code === 'priority_compute_coupon')!
    expect(stack).toMatchObject({ quantity: 20, permanent: 5 })
    expect(new Date(stack.next_expiry_at!).toISOString()).toBe(early)
    expect(stack.expiry_buckets.map((bucket) => ({ ...bucket, expires_at: bucket.expires_at ? new Date(bucket.expires_at).toISOString() : null }))).toEqual([
      { quantity: 9, expires_at: early },
      { quantity: 6, expires_at: later },
      { quantity: 5, expires_at: null },
    ])
    expect(inventory.stacks.find((entry) => entry.item.code === 'training_diagnosis_coupon')?.expiry_buckets).toEqual([{ quantity: 8, expires_at: null }])
    expect(await getItemBalance(userId, 'priority_compute_coupon', now)).toBe(20)
    expect((await query('select count(*)::int as count from reward_grants where user_id = $1', [userId])).rows[0].count).toBe(7)
  })

  it.each(['grant', 'campaign'])('waits for reserved items before %s reversal', async (mode) => {
    const { userId, profileId } = await seedUserProfile()
    let grantId: string
    let campaignId: string | undefined
    if (mode === 'campaign') {
      const created = await createDistributionCampaign('root', { itemCode: 'priority_compute_coupon', quantity: 2, validityDays: 0,
        targetMode: 'user_ids', userIds: [userId], reason: 'reservation regression' })
      campaignId = String(created.campaign_id)
      await processInventoryCampaignBatch(100)
      grantId = (await query('select grant_id from inventory_distribution_recipients where campaign_id = $1', [campaignId])).rows[0].grant_id
    } else grantId = (await adminGrantItem('root', { userId, itemCode: 'priority_compute_coupon', quantity: 2, validityDays: 0, reason: 'reservation regression' }))!
    const jobId = randomUUID()
    await withTransaction((client) => reserveItemsInTransaction(client, userId, ['priority_compute_coupon'], 'test', jobId, profileId))
    if (campaignId) {
      await updateCampaignStatus('root', campaignId, 'reverse', 'regression reversal')
      await processInventoryCampaignBatch(100)
      expect((await query('select status from inventory_distribution_campaigns where id = $1', [campaignId])).rows[0].status).toBe('reversing')
    } else await expect(revokeGrant('root', grantId, 'regression reversal')).rejects.toMatchObject({ code: 'grant_reserved' })
    expect(await getItemBalance(userId, 'priority_compute_coupon')).toBe(1)
    await withTransaction((client) => refundReservedItemsInTransaction(client, 'test', jobId))
    expect(await getItemBalance(userId, 'priority_compute_coupon')).toBe(2)
    if (campaignId) {
      await processInventoryCampaignBatch(100)
      expect((await query('select status from inventory_distribution_campaigns where id = $1', [campaignId])).rows[0].status).toBe('reversed')
    } else await revokeGrant('root', grantId, 'settled reservation')
    expect(await getItemBalance(userId, 'priority_compute_coupon')).toBe(0)
    expect((await query("select quantity from inventory_ledger where user_id=$1 and event_type='revoke'", [userId])).rows).toEqual([{ quantity: 2 }])
  })

  it('keeps the old revoke receipt when an administrator withdraws a previously missed refund', async () => {
    const { userId, profileId } = await seedUserProfile()
    const itemCode = 'priority_compute_coupon'
    const root = (await adminGrantItem('root', { userId, itemCode, quantity: 2, validityDays: 7, reason: 'original' }))!
    const job = randomUUID()
    await withTransaction(async client => {
      await reserveItemsInTransaction(client, userId, [itemCode], 'test', job, profileId)
      await refundReservedItemsInTransaction(client, 'test', job)
      await client.query('update reward_grants set remaining_quantity=0, revoked_quantity=1 where id=$1', [root])
      await client.query(`insert into inventory_ledger (id,user_id,item_code,event_type,quantity,grant_id,reference_type,reference_id,created_at)
        values ($1,$2,$3,'revoke',1,$4,'admin_revoke',$4,now())`, [randomUUID(), userId, itemCode, root])
    })
    await expect(revokeGrant('root', root, 'withdraw remainder')).resolves.toMatchObject({ revoked_quantity: 1 })
    await expect(revokeGrant('root', root, 'repeat')).rejects.toMatchObject({ code: 'grant_consumed' })
    expect(await getItemBalance(userId, itemCode)).toBe(0)
    expect((await query(`select reference_type,quantity from inventory_ledger where grant_id=$1 and event_type='revoke' order by reference_type`, [root])).rows)
      .toEqual([{ reference_type: 'admin_revoke', quantity: 1 }, { reference_type: 'admin_revoke_refunds', quantity: 1 }])
  })

  it('follows repeated refunds while protecting a separate grant and settled consumption', async () => {
    const { userId, profileId } = await seedUserProfile()
    const itemCode = 'priority_compute_coupon'
    const root = (await adminGrantItem('root', { userId, itemCode, quantity: 2, validityDays: 7, reason: 'original' }))!
    const reserve = (id: string) => withTransaction(client => reserveItemsInTransaction(client, userId, [itemCode], 'test', id, profileId))
    const delivered = randomUUID()
    await reserve(delivered)
    await withTransaction(client => commitReservedItemsInTransaction(client, 'test', delivered))
    for (let i = 0; i < 2; i++) {
      const job = randomUUID()
      await reserve(job)
      await expect(revokeGrant('root', root, 'pending')).rejects.toMatchObject({ code: 'grant_reserved' })
      await withTransaction(client => refundReservedItemsInTransaction(client, 'test', job))
    }
    await adminGrantItem('root', { userId, itemCode, quantity: 1, validityDays: 0, reason: 'separate' })
    const results = await Promise.allSettled([revokeGrant('root', root, 'reverse'), revokeGrant('root', root, 'repeat')])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(await getItemBalance(userId, itemCode)).toBe(1)
    expect((await query("select quantity from inventory_ledger where user_id=$1 and event_type='revoke'", [userId])).rows).toEqual([{ quantity: 1 }])
    expect((await query("select quantity from inventory_ledger where user_id=$1 and event_type='consume'", [userId])).rows).toEqual([{ quantity: 1 }])
  })

  it('skips backoff and reserved reversals across campaigns and within a 100-recipient batch', async () => {
    const users = (await Promise.all(Array.from({ length: 101 }, () => seedUserProfile()))).sort((a,b) => a.userId < b.userId ? -1 : 1)
    const create = async (userIds: string[]) => String((await createDistributionCampaign('root', {
      itemCode: 'priority_compute_coupon', quantity: 2, validityDays: 0, targetMode: 'user_ids', userIds, reason: 'campaign fairness',
    })).campaign_id)
    const waiting = await create([users[0]!.userId])
    await query(`update inventory_distribution_recipients set next_attempt_at=now()+interval '1 hour' where campaign_id=$1`, [waiting])
    const reversing = await create(users.map(u => u.userId))
    expect(await processInventoryCampaignBatch(101)).toBe(101)
    const reserved = users.slice(0, 100)
    await withTransaction(async client => {
      for (const u of reserved) await reserveItemsInTransaction(client, u.userId, ['priority_compute_coupon'], 'test', u.userId, u.profileId)
    })
    await updateCampaignStatus('root', reversing, 'reverse', 'waiting for in-flight jobs')
    const delivery = await create([users[100]!.userId])
    expect(await processInventoryCampaignBatch(100)).toBe(1)
    expect((await query(`select user_id from inventory_distribution_recipients where campaign_id=$1 and status='revoked'`, [reversing])).rows)
      .toEqual([{ user_id: users[100]!.userId }])
    expect(await processInventoryCampaignBatch()).toBe(1)
    expect(await processInventoryCampaignBatch()).toBe(0)
    expect((await query(`select status from inventory_distribution_campaigns where id=$1`, [delivery])).rows[0].status).toBe('completed')
    await withTransaction(async client => {
      for (const u of reserved) await refundReservedItemsInTransaction(client, 'test', u.userId)
    })
    expect(await processInventoryCampaignBatch()).toBe(100)
    expect(await processInventoryCampaignBatch()).toBe(0)
    await updateCampaignStatus('root', waiting, 'cancel', 'cleanup')
  }, 20000)

  it('consumes the earliest expiring batch and refunds once with the original absolute expiry', async () => {
    const { userId, profileId } = await seedUserProfile()
    const grantedAt = '2026-07-01T00:00:00.000Z'
    await grantItem({ userId, itemCode: 'priority_compute_coupon', quantity: 1, expiry: { mode: 'never' }, sourceType: 'test', sourceId: 'permanent', recipientRole: 'test', now: grantedAt })
    const expiringGrantId = await grantItem({ userId, itemCode: 'priority_compute_coupon', quantity: 1, expiry: { mode: 'relative_days', days: 5 }, sourceType: 'test', sourceId: 'expiring', recipientRole: 'test', now: grantedAt })

    await withTransaction((client) => reserveItemsInTransaction(client, userId, ['priority_compute_coupon'], 'optimization_job', 'job-fefo', profileId, '2026-07-02T00:00:00.000Z'))
    const consumption = await query<{ grant_id: string }>("select grant_id from reward_consumptions where reference_id = 'job-fefo'")
    expect(consumption.rows[0]?.grant_id).toBe(expiringGrantId)

    const refundedAt = '2026-07-03T00:00:00.000Z'
    await withTransaction((client) => refundReservedItemsInTransaction(client, 'optimization_job', 'job-fefo', refundedAt))
    await withTransaction((client) => refundReservedItemsInTransaction(client, 'optimization_job', 'job-fefo', refundedAt))

    expect(await getItemBalance(userId, 'priority_compute_coupon', new Date(refundedAt))).toBe(2)
    const refund = await query<{ expires_at: string; count: string }>(
      `select max(expires_at)::text as expires_at, count(*)::text as count
         from reward_grants where user_id = $1 and source_type = 'operation_refund'`,
      [userId],
    )
    expect(refund.rows[0]?.count).toBe('1')
    expect(new Date(refund.rows[0]!.expires_at).toISOString()).toBe('2026-07-06T00:00:00.000Z')
  })

  it.each(['2026-07-03T00:00:00.000Z', '2026-07-04T00:00:00.000Z'])('does not restore an expired reservation at %s', async refundedAt => {
    const jobId = randomUUID()
    const { userId, profileId } = await seedUserProfile()
    await grantItem({
      userId,
      itemCode: 'priority_compute_coupon',
      quantity: 1,
      expiry: { mode: 'relative_days', days: 2 },
      sourceType: 'test',
      sourceId: 'expires-during-reservation',
      recipientRole: 'test',
      now: '2026-07-01T00:00:00.000Z',
    })
    await withTransaction((client) => reserveItemsInTransaction(
      client,
      userId,
      ['priority_compute_coupon'],
      'optimization_job',
      jobId,
      profileId,
      '2026-07-02T00:00:00.000Z',
    ))

    for (let i = 0; i < 2; i++) await withTransaction((client) => refundReservedItemsInTransaction(client, 'optimization_job', jobId, refundedAt))

    expect(await getItemBalance(userId, 'priority_compute_coupon', new Date(refundedAt))).toBe(0)
    const consumption = await query<{ refunded_grant_id: string | null }>(
      'select refunded_grant_id from reward_consumptions where reference_id = $1', [jobId],
    )
    expect(consumption.rows[0]?.refunded_grant_id).toBeNull()
    const ledger = await query<{ metadata_json: { restored: boolean; original_expires_at: string } }>(
      "select metadata_json from inventory_ledger where reference_id = $1 and event_type = 'refund'", [jobId],
    )
    expect(ledger.rows).toHaveLength(1)
    expect(ledger.rows[0]?.metadata_json).toMatchObject({
      restored: false,
      original_expires_at: '2026-07-03T00:00:00.000Z',
    })
  })

  it('allows only one concurrent reservation to claim the final coupon', async () => {
    const { userId, profileId } = await seedUserProfile()
    await grantItem({ userId, itemCode: 'priority_compute_coupon', quantity: 1, expiry: { mode: 'never' }, sourceType: 'test', sourceId: 'last', recipientRole: 'test' })

    const attempts = await Promise.allSettled(['job-a', 'job-b'].map((jobId) => (
      withTransaction((client) => reserveItemsInTransaction(client, userId, ['priority_compute_coupon'], 'optimization_job', jobId, profileId))
    )))
    expect(attempts.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(attempts.filter((result) => result.status === 'rejected')).toHaveLength(1)
    expect(await getItemBalance(userId, 'priority_compute_coupon')).toBe(0)
  })

  it('serializes concurrent reservations so both can consume a multi-quantity grant', async () => {
    const { userId, profileId } = await seedUserProfile()
    await grantItem({ userId, itemCode: 'priority_compute_coupon', quantity: 2, expiry: { mode: 'never' }, sourceType: 'test', sourceId: 'multi', recipientRole: 'test' })

    const attempts = await Promise.allSettled(['job-multi-a', 'job-multi-b'].map((jobId) => (
      withTransaction((client) => reserveItemsInTransaction(client, userId, ['priority_compute_coupon'], 'optimization_job', jobId, profileId))
    )))

    expect(attempts.every((result) => result.status === 'fulfilled')).toBe(true)
    expect(await getItemBalance(userId, 'priority_compute_coupon')).toBe(0)
  })

  it('keeps onboarding list rewards and enabled state pinned to the completed version', async () => {
    const { userId } = await seedUserProfile()
    await configureOnboardingTask('root', 'welcome_inventory', true, [
      { item_code: 'priority_compute_coupon', quantity: 1, expiry: { mode: 'never' } },
    ])
    await markOnboardingTaskComplete(userId, 'welcome_inventory', '2026-07-01T00:00:00.000Z')
    await configureOnboardingTask('root', 'welcome_inventory', false, [
      { item_code: 'training_diagnosis_coupon', quantity: 2, expiry: { mode: 'never' } },
    ])

    const task = (await listOnboardingTasks(userId)).find((entry) => entry.code === 'welcome_inventory')

    expect(task).toMatchObject({
      enabled: true,
      status: 'claimable',
      rewards: [{ item_code: 'priority_compute_coupon', quantity: 1 }],
    })
    expect(task?.version).toBeGreaterThan(1)
    expect(task?.version_id).toBeTruthy()
  })

  it('keeps issued gift packs pinned to their original immutable version', async () => {
    const { userId } = await seedUserProfile()
    const first = await createCustomGiftPack('root', {
      name: 'Versioned pack',
      description: 'Versioned pack test',
      contents: [{ item_code: 'priority_compute_coupon', quantity: 1, expiry: { mode: 'never' } }],
    }) as { item_code: string; version_id: string }
    await publishGiftPackVersion('root', first.version_id)
    await grantItem({
      userId,
      itemCode: first.item_code,
      quantity: 1,
      expiry: { mode: 'never' },
      sourceType: 'test',
      sourceId: 'old-pack',
      recipientRole: 'test',
      giftPackVersionId: first.version_id,
    })
    const second = await createGiftPackDraft('root', first.item_code, [
      { item_code: 'training_diagnosis_coupon', quantity: 2, expiry: { mode: 'never' } },
    ]) as { version_id: string }
    await publishGiftPackVersion('root', second.version_id)
    await grantItem({
      userId, itemCode: first.item_code, quantity: 2, expiry: { mode: 'never' },
      sourceType: 'test', sourceId: 'new-pack', recipientRole: 'test', giftPackVersionId: second.version_id,
    })
    const versions = (await listInventory(userId)).stacks.filter((entry) => entry.item.code === first.item_code)
    expect(versions).toHaveLength(2)
    expect(versions).toEqual(expect.arrayContaining([
      expect.objectContaining({ gift_pack_version_id: first.version_id, expiry_buckets: [{ quantity: 1, expires_at: null }] }),
      expect.objectContaining({ gift_pack_version_id: second.version_id, expiry_buckets: [{ quantity: 2, expires_at: null }] }),
    ]))

    const opened = await useInventoryItem(userId, {
      item_code: first.item_code,
      quantity: 1,
      gift_pack_version_id: first.version_id,
      idempotency_key: randomUUID(),
    })
    expect(opened).toMatchObject({
      gift_pack_version_id: first.version_id,
      rewards: [{ item_code: 'priority_compute_coupon', quantity: 1 }],
    })
    expect(await getItemBalance(userId, 'training_diagnosis_coupon')).toBe(0)
  })

  it('does not consume a capacity certificate after the profile reaches its hard maximum', async () => {
    const { userId, profileId } = await seedUserProfile()
    await query(
      `insert into profile_entitlement_balances (profile_id, entitlement_type, units, updated_at)
       values ($1, 'plan_slots', 16, now())`,
      [profileId],
    )
    await grantItem({ userId, itemCode: 'plan_capacity_certificate', quantity: 2, expiry: { mode: 'never' }, sourceType: 'test', sourceId: 'capacity', recipientRole: 'test' })

    await useInventoryItem(userId, { item_code: 'plan_capacity_certificate', quantity: 1, profile_id: profileId, idempotency_key: randomUUID() })
    await expect(useInventoryItem(userId, { item_code: 'plan_capacity_certificate', quantity: 1, profile_id: profileId, idempotency_key: randomUUID() })).rejects.toMatchObject({ code: 'capacity_limit_reached' })
    expect(await getProfileCapacityLimits(profileId)).toMatchObject({ plan: 20 })
    expect(await getItemBalance(userId, 'plan_capacity_certificate')).toBe(1)
  })

  it('projects expanded history and archive capacities through an auth refresh without trimming stored results', async () => {
    const { userId, profileId } = await seedUserProfile()
    const history = Array.from({ length: 6 }, (_, index) => historyItem(`history-${index + 1}`))
    const archived = [historyItem('archive-1')]
    const workspace = {
      version: 1,
      profile_id: profileId,
      operators: null,
      config: null,
      elite_overrides: {},
      saved_configs: [],
      free_schedule_entitlement: null,
      free_preview_normalized_activity_id: null,
      updated_at: '2026-07-01T00:00:00.000Z',
    }
    await query(
      `insert into user_profile_workspaces
        (profile_id, operators_json, config_json, elite_overrides_json, last_result_json, record_json, updated_at)
       values ($1, null, null, '{}'::jsonb, null, $2::jsonb, $3)`,
      [profileId, JSON.stringify(workspace), workspace.updated_at],
    )
    await withTransaction(async (client) => {
      for (const item of [...history].reverse()) {
        await insertProfileOptimizationResultInTransaction(client, profileId, item, 6)
      }
      await insertProfileOptimizationResultInTransaction(client, profileId, archived[0]!, 7)
      await mutateProfileOptimizationResultInTransaction(client, {
        profileId,
        resultId: archived[0]!.id,
        action: 'archive',
        historyLimit: 6,
        archiveLimit: 1,
        now: workspace.updated_at,
      })
    })
    const user = (await query<{ record_json: UserAccountRecord }>(
      'select record_json from user_accounts where id = $1',
      [userId],
    )).rows[0]!.record_json

    const before = await buildAuthPayload(user, profileId)
    expect(before.workspace?.result_history).toHaveLength(5)
    expect(before.workspace?.archived_results).toHaveLength(0)

    await grantItem({ userId, itemCode: 'history_capacity_certificate', quantity: 1, expiry: { mode: 'never' }, sourceType: 'test', sourceId: 'history-capacity-refresh', recipientRole: 'test' })
    await grantItem({ userId, itemCode: 'result_archive_folder', quantity: 1, expiry: { mode: 'never' }, sourceType: 'test', sourceId: 'archive-capacity-refresh', recipientRole: 'test' })
    await useInventoryItem(userId, { item_code: 'history_capacity_certificate', quantity: 1, profile_id: profileId, idempotency_key: randomUUID() })
    await useInventoryItem(userId, { item_code: 'result_archive_folder', quantity: 1, profile_id: profileId, idempotency_key: randomUUID() })

    const refreshed = await buildAuthPayload(user, profileId)
    expect(refreshed.workspace?.result_history.map((item) => item.id)).toEqual(history.map((item) => item.id))
    expect(refreshed.workspace?.archived_results.map((item) => item.id)).toEqual(['archive-1'])
    const stored = await query<{ history_count: number; archive_count: number }>(
      `select count(*) filter (where archived_at is null)::int as history_count,
              count(*) filter (where archived_at is not null)::int as archive_count
         from optimization_result_history where profile_id = $1`,
      [profileId],
    )
    expect(stored.rows[0]).toEqual({ history_count: 6, archive_count: 1 })
  })

  it('keeps the renamed result after archiving and immediately unarchiving a full history', async () => {
    const { userId, profileId } = await seedUserProfile()
    const now = new Date().toISOString()
    await withTransaction(async (client) => {
      for (let index = 0; index < 5; index += 1) {
        await insertProfileOptimizationResultInTransaction(client, profileId, historyItem(`history-${index}`), 5)
      }
    })
    const input = { profileId, resultId: 'history-0', historyLimit: 5, archiveLimit: 1, now }
    await query(
      `insert into user_profile_workspaces
       (profile_id, operators_json, config_json, elite_overrides_json, last_result_json, record_json, updated_at)
       values ($1, null, null, '{}'::jsonb, null, '{}'::jsonb, $2)`,
      [profileId, now],
    )
    await withTransaction((client) => mutateProfileOptimizationResultInTransaction(client, { ...input, action: 'archive' }))
    const archivedCapacity = (await listInventory(userId)).capacities.find((entry) => entry.profile_id === profileId)!
    expect(archivedCapacity.history_slots.used).toBe(4)
    expect(archivedCapacity.archive_slots.used).toBe(1)
    await expect(withTransaction((client) => mutateProfileOptimizationResultInTransaction(client, {
      ...input, resultId: 'history-1', action: 'archive',
    }))).rejects.toMatchObject({ code: 'result_archive_full' })
    await withTransaction((client) => mutateProfileOptimizationResultInTransaction(client, {
      ...input, action: 'rename', name: '保留的封存名',
    }))
    await withTransaction((client) => mutateProfileOptimizationResultInTransaction(client, { ...input, action: 'unarchive' }))
    const row = await query<{ name: string; archived_at: string | null }>(
      'select name, archived_at from optimization_result_history where profile_id = $1 and id = $2',
      [profileId, input.resultId],
    )
    expect(row.rows[0]).toEqual({ name: '保留的封存名', archived_at: null })
    const historyCapacity = (await listInventory(userId)).capacities.find((entry) => entry.profile_id === profileId)!
    expect(historyCapacity.history_slots.used).toBe(5)
    expect(historyCapacity.archive_slots.used).toBe(0)
    await expect(withTransaction((client) => mutateProfileOptimizationResultInTransaction(client, {
      ...input, action: 'rename', name: '非封存结果',
    }))).rejects.toMatchObject({ code: 'result_not_found' })
  })

  it('lists lifetime and limited vouchers with their dedicated actions and fixed expiry', async () => {
    const { userId } = await seedUserProfile()
    const now = new Date('2026-07-30T00:00:00.000Z')
    await grantItem({
      userId, itemCode: 'lifetime_profile_voucher', quantity: 1, expiry: { mode: 'never' },
      sourceType: 'test', sourceId: 'lifetime', recipientRole: 'test', now: now.toISOString(),
    })
    await grantItem({
      userId, itemCode: 'limited_profile_voucher', quantity: 1, expiry: { mode: 'never' },
      expiresAt: '2026-08-19T16:00:00.000Z', sourceType: 'test', sourceId: 'limited', recipientRole: 'test', now: now.toISOString(),
    })

    const inventory = await listInventory(userId, now)
    expect(inventory.stacks).toEqual(expect.arrayContaining([
      expect.objectContaining({ item: expect.objectContaining({ code: 'lifetime_profile_voucher' }), actions: ['bind'], permanent: 1 }),
      expect.objectContaining({ item: expect.objectContaining({ code: 'limited_profile_voucher' }), actions: ['use'], next_expiry_at: expect.anything() }),
    ]))
  })

  it('grants the activity voucher once and activates temporary advanced permission atomically', async () => {
    const { userId, profileId } = await seedFreePreviewProfile()
    const now = new Date('2026-07-30T00:00:00.000Z')

    expect(await grantFreePreviewLimitedVoucher(userId, now)).toBeTruthy()
    expect(await grantFreePreviewLimitedVoucher(userId, now)).toBeNull()
    expect(await getItemBalance(userId, 'limited_profile_voucher', now)).toBe(1)

    const operation = await useInventoryItem(userId, {
      item_code: 'limited_profile_voucher', quantity: 1, idempotency_key: randomUUID(),
    }, now)
    expect(operation).toMatchObject({
      item_code: 'limited_profile_voucher', profile_id: profileId, permission: 'advanced',
      ends_at: '2026-08-19T16:00:00.000Z',
    })
    expect(await getItemBalance(userId, 'limited_profile_voucher', now)).toBe(0)
    const profile = await query<{ record_json: { permission: string; temporary_permission: { permission: string; ends_at: string } } }>(
      'select record_json from user_game_accounts where id = $1', [profileId],
    )
    expect(profile.rows[0]?.record_json).toMatchObject({
      permission: 'growth',
      temporary_permission: { permission: 'advanced', ends_at: '2026-08-19T16:00:00.000Z' },
    })
  })

  it('creates, aggregates, reopens, and deduplicates item grant notifications', async () => {
    const { userId } = await seedUserProfile()
    const sourceId = randomUUID()
    const firstGrant = {
      userId, itemCode: 'priority_compute_coupon', quantity: 1, expiry: { mode: 'never' as const },
      sourceType: 'notification_test', sourceId, recipientRole: 'first', now: '2026-07-30T00:00:00.000Z',
    }
    await grantItem(firstGrant)
    await grantItem({
      userId, itemCode: 'plan_capacity_certificate', quantity: 2, expiry: { mode: 'relative_days', days: 30 },
      sourceType: 'notification_test', sourceId, recipientRole: 'second', now: '2026-07-30T00:00:01.000Z',
    })

    const grouped = await query<{ id: string; payload_json: { items: Array<{ item_code: string; quantity: number; grant_ids: string[] }> } }>(
      `select id, payload_json from user_notifications
        where user_id = $1 and source_type = 'notification_test' and source_id = $2`,
      [userId, sourceId],
    )
    expect(grouped.rows).toHaveLength(1)
    expect(grouped.rows[0]?.payload_json.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ item_code: 'priority_compute_coupon', quantity: 1 }),
      expect.objectContaining({ item_code: 'plan_capacity_certificate', quantity: 2 }),
    ]))

    await query('update user_notifications set read_at = now() where id = $1', [grouped.rows[0]!.id])
    await grantItem({ ...firstGrant, quantity: 3, recipientRole: 'third', now: '2026-07-30T00:00:02.000Z' })
    expect(await grantItem({ ...firstGrant, quantity: 3, recipientRole: 'third', now: '2026-07-30T00:00:02.000Z' })).toBeNull()

    const reopened = await query<{ read_at: string | null; payload_json: { items: Array<{ item_code: string; quantity: number; grant_ids: string[] }> } }>(
      'select read_at, payload_json from user_notifications where id = $1', [grouped.rows[0]!.id],
    )
    expect(reopened.rows[0]?.read_at).toBeNull()
    expect(reopened.rows[0]?.payload_json.items.find((item) => item.item_code === 'priority_compute_coupon')).toMatchObject({
      quantity: 4,
      grant_ids: expect.arrayContaining([expect.any(String), expect.any(String)]),
    })
  })

  it('rolls back the grant, ledger, and notification together', async () => {
    const { userId } = await seedUserProfile()
    const sourceId = randomUUID()

    await expect(withTransaction(async (client) => {
      await grantItemInTransaction(client, {
        userId, itemCode: 'priority_compute_coupon', quantity: 1, expiry: { mode: 'never' },
        sourceType: 'notification_rollback', sourceId, recipientRole: 'test',
      })
      throw new Error('force rollback')
    })).rejects.toThrow('force rollback')

    const counts = await query<{ grants: string; ledger: string; notifications: string }>(
      `select
        (select count(*) from reward_grants where user_id = $1 and source_id = $2)::text as grants,
        (select count(*) from inventory_ledger where user_id = $1 and reference_id = $2)::text as ledger,
        (select count(*) from user_notifications where user_id = $1 and source_id = $2)::text as notifications`,
      [userId, sourceId],
    )
    expect(counts.rows[0]).toEqual({ grants: '0', ledger: '0', notifications: '0' })
  })

  it('recovers only stale campaign claims after a worker interruption', async () => {
    const { userId } = await seedUserProfile()
    const campaignId = randomUUID()
    await query(
      `insert into inventory_distribution_campaigns
        (id, item_code, quantity, validity_days, target_mode, status, reason, created_by, created_at, updated_at)
       values ($1, 'priority_compute_coupon', 1, 0, 'user_ids', 'running', 'test', 'root', now(), now())`,
      [campaignId],
    )
    await query(
      `insert into inventory_distribution_recipients (campaign_id, user_id, status, processed_at)
       values ($1, $2, 'processing', '2026-07-01T00:00:00.000Z')`,
      [campaignId, userId],
    )

    expect(await recoverStaleInventoryCampaignRecipients(new Date('2026-07-01T00:11:00.000Z'))).toBe(1)
    const recipient = await query<{ status: string; processed_at: string | null }>(
      'select status, processed_at from inventory_distribution_recipients where campaign_id = $1 and user_id = $2',
      [campaignId, userId],
    )
    expect(recipient.rows[0]).toEqual({ status: 'pending', processed_at: null })
    await updateCampaignStatus('root', campaignId, 'cancel', 'test cleanup')
  })

  it('replays administrator grants and campaigns without duplicating assets or snapshots', async () => {
    const { userId } = await seedUserProfile()
    const grantInput = {
      userId,
      itemCode: 'priority_compute_coupon',
      quantity: 2,
      validityDays: 0,
      reason: 'idempotency regression',
      idempotencyKey: randomUUID(),
    }
    const firstGrantId = await adminGrantItem('root', grantInput)
    const replayedGrantId = await adminGrantItem('root', grantInput)
    expect(replayedGrantId).toBe(firstGrantId)
    expect(await getItemBalance(userId, 'priority_compute_coupon')).toBe(2)

    const campaignInput = {
      itemCode: 'training_diagnosis_coupon',
      quantity: 1,
      validityDays: 0,
      targetMode: 'user_ids' as const,
      userIds: [userId],
      reason: 'campaign idempotency regression',
      idempotencyKey: randomUUID(),
    }
    const firstCampaign = await createDistributionCampaign('root', campaignInput)
    const replayedCampaign = await createDistributionCampaign('root', campaignInput)
    expect(replayedCampaign).toEqual(firstCampaign)
    const campaigns = await query<{ count: string }>(
      'select count(*)::text as count from inventory_distribution_campaigns where reason = $1',
      [campaignInput.reason],
    )
    expect(campaigns.rows[0]?.count).toBe('1')
    await updateCampaignStatus('root', String(firstCampaign.campaign_id), 'cancel', 'test cleanup')
  })

  it('replays custom gift pack creation with the original response', async () => {
    const idempotencyKey = randomUUID()
    const input = {
      name: 'Idempotent pack',
      description: 'Created once across response retries',
      contents: [{ item_code: 'priority_compute_coupon', quantity: 1, expiry: { mode: 'never' as const } }],
      idempotencyKey,
    }

    const first = await createCustomGiftPack('root', input)
    const operation = await query<{ request_hash: string }>(
      'select request_hash from inventory_admin_operations where admin_username = $1 and idempotency_key = $2',
      ['root', idempotencyKey],
    )
    expect(operation.rows[0].request_hash).toBe(createHash('sha256').update(JSON.stringify({
      name: input.name, description: input.description, icon_key: 'generic_gift_pack', contents: input.contents,
    })).digest('hex'))
    const replayed = await createCustomGiftPack('root', input)

    expect(replayed).toEqual(first)
    expect(await createCustomGiftPack('root', { ...input, opening_rule: { mode: 'all' }, publish: false })).toEqual(first)
    const definitions = await query<{ count: string }>(
      "select count(*)::text as count from item_definitions where name = 'Idempotent pack'",
    )
    expect(definitions.rows[0]?.count).toBe('1')
  })

  it('returns claimed recipients to a safe state when a campaign is paused or cancelled', async () => {
    const { userId } = await seedUserProfile()
    const campaignId = randomUUID()
    await query(
      `insert into inventory_distribution_campaigns
        (id, item_code, quantity, validity_days, target_mode, status, reason, created_by, created_at, updated_at)
       values ($1, 'priority_compute_coupon', 1, 0, 'user_ids', 'running', 'pause test', 'root', now(), now())`,
      [campaignId],
    )
    await query(
      `insert into inventory_distribution_recipients (campaign_id, user_id, status, processed_at)
       values ($1, $2, 'processing', now())`,
      [campaignId, userId],
    )

    await updateCampaignStatus('root', campaignId, 'pause', 'pause delivery')
    expect((await query<{ status: string }>(
      'select status from inventory_distribution_recipients where campaign_id = $1 and user_id = $2',
      [campaignId, userId],
    )).rows[0]?.status).toBe('pending')

    await updateCampaignStatus('root', campaignId, 'resume', 'resume delivery')
    await query(
      "update inventory_distribution_recipients set status = 'processing', processed_at = now() where campaign_id = $1 and user_id = $2",
      [campaignId, userId],
    )
    await updateCampaignStatus('root', campaignId, 'cancel', 'cancel delivery')
    expect((await query<{ status: string }>(
      'select status from inventory_distribution_recipients where campaign_id = $1 and user_id = $2',
      [campaignId, userId],
    )).rows[0]?.status).toBe('skipped')
  })

  it('finds an older campaign and exports precisely the failed recipients beyond the preview', async () => {
    const id = randomUUID()
    await query(`insert into inventory_distribution_campaigns
      (id,item_code,quantity,validity_days,target_mode,status,reason,created_by,created_at,updated_at)
      select $1||i,'priority_compute_coupon',1,0,'user_ids',case when i=0 then 'completed_with_failures' else 'paused' end,
        'test','ops',now()+i*interval '1 second',now() from generate_series(0,100) i`, [id])
    const oldest = id + '0'
    const page = (await listDistributionCampaigns()).rows
    expect(page).toHaveLength(100)
    expect(page.some(row => row.id === oldest)).toBe(false)
    expect((await listDistributionCampaigns('', '', page[99].id)).rows.some(row => row.id === oldest)).toBe(true)
    expect((await listDistributionCampaigns('completed_with_failures')).rows[0].id).toBe(oldest)
    await query(`insert into user_accounts(id,email,password_hash,salt,iterations,permission,status,record_json,created_at,updated_at)
      select $1||i,$1||i||'@example.test','hash','salt',1,'free_preview','active','{}',now(),now() from generate_series(1,151) i`, [id])
    await query(`insert into inventory_distribution_recipients(campaign_id,user_id,status,processed_at)
      select $1,$2||i,'granted',now() from generate_series(1,151) i`, [oldest, id])
    for (const count of [49, 50, 51, 150]) {
      await query(`update inventory_distribution_recipients set status='failed' where campaign_id=$1 and user_id in
        (select $2||i from generate_series(1,$3::int) i)`, [oldest, id, count])
      const preview = (await listDistributionCampaigns('', oldest)).rows[0]
      const snapshot = (await listDistributionCampaigns('', oldest, '', true)).rows[0]
      expect(preview.failed_recipients).toHaveLength(Math.min(50, count))
      expect(snapshot.failed_count).toBe(count)
      expect(new Set(snapshot.failed_recipients.map((r: { user_id: string }) => r.user_id)).size).toBe(count)
    }
    expect(await retryFailedCampaignRecipients('ops', oldest, 'retry all failures')).toBe(150)
    expect((await listDistributionCampaigns('', oldest)).rows[0]).toMatchObject({ granted_count: 1, pending_count: 150 })
    await updateCampaignStatus('ops', oldest, 'pause', 'pause after retry')
  })

  it('retries campaign failures before exposing a partial completion and supports a controlled retry', async () => {
    const { userId } = await seedUserProfile()
    const campaign = await createDistributionCampaign('root', {
      itemCode: 'priority_compute_coupon',
      quantity: 1,
      validityDays: 0,
      targetMode: 'user_ids',
      userIds: [userId],
      reason: 'retry regression',
      idempotencyKey: randomUUID(),
    }) as { campaign_id: string }
    await query("update item_definitions set issuance_enabled = false where code = 'priority_compute_coupon'")

    for (let attempt = 0; attempt < 3; attempt += 1) {
      await query(
        'update inventory_distribution_recipients set next_attempt_at = now() - interval \'1 second\' where campaign_id = $1',
        [campaign.campaign_id],
      )
      await processInventoryCampaignBatch(1)
    }

    const failed = await query<{ campaign_status: string; recipient_status: string; attempt_count: number }>(
      `select campaign.status as campaign_status, recipient.status as recipient_status, recipient.attempt_count
         from inventory_distribution_campaigns campaign
         join inventory_distribution_recipients recipient on recipient.campaign_id = campaign.id
        where campaign.id = $1`,
      [campaign.campaign_id],
    )
    expect(failed.rows[0]).toEqual({
      campaign_status: 'completed_with_failures',
      recipient_status: 'failed',
      attempt_count: 3,
    })

    await query("update item_definitions set issuance_enabled = true where code = 'priority_compute_coupon'")
    expect(await retryFailedCampaignRecipients('root', campaign.campaign_id, 'retry repaired delivery')).toBe(1)
    await processInventoryCampaignBatch(1)
    expect((await query<{ status: string }>(
      'select status from inventory_distribution_campaigns where id = $1',
      [campaign.campaign_id],
    )).rows[0]?.status).toBe('completed')
    expect(await getItemBalance(userId, 'priority_compute_coupon')).toBe(1)
  })
})

async function seedUserProfile(): Promise<{ userId: string; profileId: string }> {
  const userId = randomUUID()
  const profileId = randomUUID()
  const now = new Date().toISOString()
  const email = `${userId}@inventory.test`
  const userRecord: UserAccountRecord = {
    version: 1,
    id: userId,
    email,
    password_hash: 'hash',
    salt: 'salt',
    iterations: 1,
    password_algorithm: 'pbkdf2-sha256',
    permission: 'advanced',
    status: 'active',
    cdk_key: null,
    cdk_code_hash: null,
    cdk_order_hash: null,
    email_verified_at: now,
    created_at: now,
    updated_at: now,
  }
  await query(
    `insert into user_accounts
      (id, email, password_hash, salt, iterations, permission, status, record_json, created_at, updated_at)
     values ($1, $2, 'hash', 'salt', 1, 'advanced', 'active', $3::jsonb, $4, $4)`,
    [userId, email, JSON.stringify(userRecord), now],
  )
  const profileRecord = {
    version: 1,
    id: profileId,
    user_id: userId,
    kind: 'cdk',
    cdk_key: null,
    cdk_code_hash: null,
    cdk_order_hash: null,
    permission: 'advanced',
    status: 'active',
    display_name: 'Inventory test',
    note: '',
    created_at: now,
    updated_at: now,
  }
  await query(
    `insert into user_game_accounts
      (id, user_id, permission, status, display_name, note, kind, record_json, created_at, updated_at)
     values ($1, $2, 'advanced', 'active', 'Inventory test', '', 'cdk', $3::jsonb, $4, $4)`,
    [profileId, userId, JSON.stringify(profileRecord), now],
  )
  return { userId, profileId }
}

function historyItem(id: string) {
  return {
    id,
    name: id,
    created_at: '2026-07-01T00:00:00.000Z',
    config: null,
    result: {},
    operator_count: 0,
    source: 'generated' as const,
  }
}

async function seedFreePreviewProfile(): Promise<{ userId: string; profileId: string }> {
  const seeded = await seedUserProfile()
  const now = '2026-07-30T00:00:00.000Z'
  const record = {
    version: 1,
    id: seeded.profileId,
    user_id: seeded.userId,
    kind: 'free_preview',
    permission: 'growth',
    status: 'active',
    display_name: '免费预览',
    skland_binding: {
      uid: `uid-${seeded.profileId}`,
      nickname: 'Test',
      channel_name: 'Official',
      bound_at: now,
      last_imported_at: now,
      encrypted_cred: 'encrypted',
    },
  }
  await query(
    `update user_game_accounts set permission = 'growth', record_json = $2::jsonb, updated_at = $3 where id = $1`,
    [seeded.profileId, JSON.stringify(record), now],
  )
  return seeded
}
