import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { audienceSchema, type MessageContent } from '../../src/lib/inbox-contracts'
import { runInboxMaintenance } from '../inbox-maintenance'
import { closePool, query, withTransaction } from './postgres'
import { cleanupRetainedDetails } from './detail-retention'
import { ensureDatabaseSchema } from './schema'
import { DEFAULT_SITE_FEATURE_SETTINGS, saveSiteFeatureSettings } from './feature-settings-store'
import { deleteUserAccount, insertUserAccountForRegistration, type UserGameAccountRecord } from './user-store'
import { saveProfileInTransaction } from './cdk-redemption'
import { createInboxCampaign, listInboxCampaigns, listInboxDeliveries, listInboxTemplates, mutateInboxCampaign, previewInboxCampaign, saveInboxTemplate } from './inbox-admin-store'
import { claimInboxReminder, getInboxState, recordInboxClick, recordInboxRedemption, saveInboxPreferences, updateInboxMessage } from './inbox-store'
import { listUserNotifications, markAllUserNotificationsRead, markUserNotificationRead } from './notification-store'

let container: StartedPostgreSqlContainer
let userId: string
let profile: UserGameAccountRecord
const content: MessageContent = { title: '服务消息', body: '服务已经恢复。', category: 'system', important: false, ctas: [{ label: '查看', href: '/v2?section=status' }] }
beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start()
  process.env.DATABASE_URL = container.getConnectionUri()
  await ensureDatabaseSchema()
  userId = randomUUID()
  const now = new Date().toISOString()
  await insertUserAccountForRegistration({ version: 1, id: userId, email: `${userId}@example.test`, password_hash: 'fixture', salt: 'fixture', iterations: 1, permission: 'advanced', status: 'active', cdk_key: null, cdk_code_hash: null, cdk_order_hash: null, email_verified_at: now, created_at: now, updated_at: now })
  profile = { version: 1, id: randomUUID(), user_id: userId, kind: 'cdk', permission: 'advanced', status: 'active', display_name: '示例档案', note: '', cdk_key: null, cdk_code_hash: null, cdk_order_hash: null, expires_at: new Date(Date.now() + 5 * 86400000).toISOString(), created_at: now, updated_at: now }
  await withTransaction((client) => saveProfileInTransaction(client, profile))
})
afterAll(async () => { await closePool(); await container?.stop() })
const audience = () => audienceSchema.parse({ recipients: [userId] })
async function campaign(value = content, scheduled_at: string | null = null, test = false) {
  const preview = await previewInboxCampaign('root', value, audience())
  const input = { preview_id: preview.id, request_id: randomUUID(), content: value, audience: audience(), scheduled_at, test }
  const id = await createInboxCampaign('root', input)
  // Make immediate deliveries due before the next simulated scan, even with PostgreSQL microseconds.
  if (!scheduled_at) {
    const due = new Date(Date.now() - 1000)
    await query('update inbox_campaigns set scheduled_at=$2 where id=$1', [id, due])
    await query('update inbox_deliveries set next_attempt_at=$2 where campaign_id=$1', [id, due])
  }
  return { id, input, preview }
}
it('keeps all categories on initially, snapshots audiences, and sends one message despite concurrent processing and confirmation replay', async () => {
  expect((await getInboxState(userId)).preferences).toEqual({ system: true, marketing: true, important_only: false })
  const task = await campaign()
  expect(await createInboxCampaign('root', task.input)).toBe(task.id)
  await Promise.all([runInboxMaintenance(), runInboxMaintenance()])
  const records = await listInboxDeliveries(task.id, 1)
  expect(records.deliveries).toHaveLength(1)
  expect(records.deliveries[0].status).toBe('sent')
  expect((await query('select id from user_notifications where campaign_id=$1', [task.id])).rowCount).toBe(1)
})
it('exposes no message before the deadline and delivers once on the next due scan', async () => {
  const due = new Date(Date.now() + 60000)
  const task = await campaign({ ...content, title: '定时消息' }, due.toISOString())
  await runInboxMaintenance(new Date(due.getTime() - 1))
  expect((await listInboxDeliveries(task.id, 1)).deliveries[0]).toMatchObject({ status: 'pending', notification_id: null })
  expect((await listUserNotifications(userId)).notifications.some(n => n.title === '定时消息')).toBe(false)
  await runInboxMaintenance(due)
  await runInboxMaintenance(new Date(due.getTime() + 60000))
  expect((await listInboxDeliveries(task.id, 1)).deliveries[0]).toMatchObject({ status: 'sent', notification_id: expect.any(String) })
  expect((await query('select id from user_notifications where campaign_id=$1', [task.id])).rowCount).toBe(1)
})
it('rechecks marketing unsubscribe at delivery and never bypasses it with an important label', async () => {
  const marketing = { ...content, category: 'marketing' as const, important: true }
  const task = await campaign(marketing)
  await saveInboxPreferences(userId, { system: true, marketing: false, important_only: false })
  await runInboxMaintenance()
  expect((await listInboxDeliveries(task.id, 1)).deliveries[0].status).toBe('skipped')
  expect((await previewInboxCampaign('root', marketing, audience())).total).toBe(0)
  await saveInboxPreferences(userId, { system: true, marketing: true, important_only: false })
})
it('does not impose a daily or weekly cap and distinguishes account messages from per-profile messages', async () => {
  const other = { ...profile, id: randomUUID(), display_name: '第二档案' }
  await withTransaction((client) => saveProfileInTransaction(client, other))
  expect((await previewInboxCampaign('root', content, audience())).total).toBe(1)
  const personalized = { ...content, title: '「{档案名称}」消息' }
  expect((await previewInboxCampaign('root', personalized, audience())).total).toBe(2)
  for (let index = 0; index < 4; index++) await campaign({ ...content, category: 'marketing' })
  await runInboxMaintenance()
  expect(Number((await query<{ count: string }>("select count(*)::text as count from user_notifications where user_id=$1 and category='marketing'", [userId])).rows[0].count)).toBe(4)
  await query('delete from user_game_accounts where id=$1', [other.id])
})
it('keeps task content fixed, rejects changed previews, and enforces template revisions', async () => {
  const task = await campaign()
  await expect(createInboxCampaign('root', { ...task.input, request_id: randomUUID(), content: { ...content, body: 'changed' } })).rejects.toThrow('预览')
  const template = (await listInboxTemplates())[0]
  await saveInboxTemplate('root', { ...template, content: { ...template.content, title: '新模板标题' }, expected_revision: template.revision })
  await expect(saveInboxTemplate('root', { ...template, expected_revision: template.revision })).rejects.toThrow('重新加载')
  await runInboxMaintenance()
  expect((await listInboxDeliveries(task.id, 1)).deliveries[0].content.body).toBe(content.body)
  await saveInboxTemplate('root', { ...template, content: { ...template.content, title: '未发布的草稿' }, published: false, expected_revision: template.revision + 1 })
  expect((await query<{ published_content_json: MessageContent }>('select published_content_json from inbox_templates where id=$1', [template.id])).rows[0].published_content_json.title).toBe('新模板标题')
})
it('cancels only unsent messages, and retry never repeats a successful delivery', async () => {
  const scheduled = await campaign(content, new Date(Date.now() + 86400000).toISOString())
  await mutateInboxCampaign('root', scheduled.id, 'cancel')
  await runInboxMaintenance(new Date(Date.now() + 2 * 86400000))
  expect((await listInboxDeliveries(scheduled.id, 1)).deliveries[0].status).toBe('cancelled')
  const sent = await campaign()
  await runInboxMaintenance()
  await mutateInboxCampaign('root', sent.id, 'retry')
  await runInboxMaintenance()
  expect((await query('select id from user_notifications where campaign_id=$1', [sent.id])).rowCount).toBe(1)
})
it('keeps expiry events unique, syncs read snoozes, and excludes archived messages from unread counts', async () => {
  await runInboxMaintenance()
  const messages = await listUserNotifications(userId)
  const reminder = messages.notifications.find((n) => n.profile_id === profile.id && n.payload.kind === 'inbox' && n.payload.event === 'before_expiry')!
  expect(reminder).toBeDefined()
  await Promise.all([runInboxMaintenance(), runInboxMaintenance()])
  expect((await query("select id from user_notifications where profile_id=$1 and source_type='expiry'", [profile.id])).rowCount).toBe(1)
  await markUserNotificationRead(userId, reminder.id, reminder.updated_at)
  const state = await getInboxState(userId)
  expect(Date.parse(state.reminders.find((r) => r.profile_id === profile.id)!.snoozed_until!)).toBeGreaterThan(Date.now() + 6 * 86400000)
  const before = (await listUserNotifications(userId)).unread_count
  const unread = (await listUserNotifications(userId)).notifications.find((n) => !n.read_at)!
  await updateInboxMessage(userId, unread.id, true)
  expect((await listUserNotifications(userId)).unread_count).toBe(before - 1)
  expect((await listUserNotifications(userId, { archived: true })).notifications.some((n) => n.id === unread.id)).toBe(true)
  await updateInboxMessage(userId, unread.id, false)
  expect((await listUserNotifications(userId)).unread_count).toBe(before)
})
it('cancels old-cycle expiry after renewal, emits one renewal message, and attributes a redemption to the latest relevant clicked message', async () => {
  const renewalPrompt = { ...content, title: '续期「{档案名称}」', category: 'entitlement' as const, ctas: [{ label: '续期', href: '/v2?section=add-account&mode=renew' }] }
  const task = await campaign(renewalPrompt)
  await runInboxMaintenance()
  const delivery = (await listInboxDeliveries(task.id, 1)).deliveries[0]
  expect(delivery).toMatchObject({ status: 'sent', notification_id: expect.any(String) })
  const message = (await listUserNotifications(userId, { id: delivery.notification_id })).notifications[0]
  expect(message.id).toBe(delivery.notification_id)
  await recordInboxClick(userId, message.id, 0)
  const renewed = { ...profile, expires_at: new Date(Date.now() + 60 * 86400000).toISOString(), updated_at: new Date().toISOString() }
  await withTransaction(async (client) => { await saveProfileInTransaction(client, renewed); await recordInboxRedemption(client, profile.id, userId, 'renewal', 'renewal-1', new Date().toISOString()) })
  await runInboxMaintenance()
  expect((await query("select id from user_notifications where profile_id=$1 and payload_json->>'event'='renewal'", [profile.id])).rowCount).toBe(1)
  expect((await query("select notification_id from inbox_conversions where reference_id='renewal-1'")).rows[0]).toEqual({ notification_id: delivery.notification_id })
  await runInboxMaintenance(new Date(Date.parse(profile.expires_at!) + 1000))
  expect((await query("select id from user_notifications where profile_id=$1 and payload_json->>'event'='expired' and payload_json->>'cycle'=$2", [profile.id, profile.expires_at])).rowCount).toBe(0)
  profile = renewed
})
it('excludes test sends from conversions and prevents cross-account reads, actions, and tests without an explicit account', async () => {
  const value = { ...content, title: '{档案名称}测试', category: 'entitlement' as const }
  const task = await campaign(value, null, true)
  await runInboxMaintenance()
  const delivery = (await listInboxDeliveries(task.id, 1)).deliveries[0]
  const message = (await listUserNotifications(userId, { id: delivery.notification_id })).notifications[0]
  expect(message.payload.kind === 'inbox' && message.payload.test).toBe(true)
  await expect(recordInboxClick('other', message.id, 0)).rejects.toThrow('不存在')
  await expect(updateInboxMessage('other', message.id, true)).rejects.toThrow('不存在')
  await expect(markUserNotificationRead('other', message.id, message.updated_at)).rejects.toThrow('不存在')
  await recordInboxClick(userId, message.id, 0)
  await withTransaction((client) => recordInboxRedemption(client, profile.id, userId, 'upgrade', 'test-conversion', new Date().toISOString()))
  expect((await query("select notification_id from inbox_conversions where reference_id='test-conversion'")).rows[0]?.notification_id).not.toBe(message.id)
  const preview = await previewInboxCampaign('root', content, audienceSchema.parse({}))
  await expect(createInboxCampaign('root', { preview_id: preview.id, request_id: randomUUID(), content, audience: audienceSchema.parse({}), scheduled_at: null, test: true })).rejects.toThrow('明确指定')
})
it('claims banner stages atomically, honors server snoozes, and rejects another user or a stale cycle', async () => {
  const value = { ...profile, id: randomUUID() }
  await withTransaction((client) => saveProfileInTransaction(client, value))
  expect((await Promise.all([claimInboxReminder(userId, value.id, value.expires_at!, 'week'), claimInboxReminder(userId, value.id, value.expires_at!, 'week')])).sort()).toEqual([false, true])
  expect(await claimInboxReminder('other', value.id, value.expires_at!, 'day')).toBe(false)
  expect(await claimInboxReminder(userId, value.id, '2026-01-01T00:00:00Z', 'day')).toBe(false)
  await query("update inbox_reminders set snoozed_until=now()+interval '7 days' where profile_id=$1", [value.id])
  expect(await claimInboxReminder(userId, value.id, value.expires_at!, 'day')).toBe(false)
  await query('delete from user_game_accounts where id=$1', [value.id])
})
it('does not chase historical expiries or send both reminders after an outage, and handles trial reminders', async () => {
  const now = Date.now()
  const history = { ...profile, id: randomUUID(), expires_at: new Date(now - 86400000).toISOString() }
  const due = { ...profile, id: randomUUID(), expires_at: new Date(now + 60000).toISOString() }
  const missed = { ...profile, id: randomUUID(), expires_at: due.expires_at }
  const trial = { ...profile, id: randomUUID(), kind: 'free_preview' as const, expires_at: undefined, temporary_permission: { source: 'limited_profile_voucher' as const, activity_id: 'fixture', permission: 'advanced' as const, starts_at: new Date(now).toISOString(), ends_at: new Date(now + 2 * 86400000).toISOString(), operation_id: randomUUID() } }
  await withTransaction(async (client) => { for (const p of [history, due, trial]) await saveProfileInTransaction(client, p) })
  await runInboxMaintenance(new Date(now + 120000))
  const dueMessages = await query<{ event: string }>("select payload_json->>'event' as event from user_notifications where profile_id=$1", [due.id])
  expect(dueMessages.rows).toEqual([{ event: 'expired' }])
  expect((await query('select id from user_notifications where profile_id=$1', [history.id])).rowCount).toBe(0)
  expect((await query<{ body: string }>('select body from user_notifications where profile_id=$1', [trial.id])).rows[0].body).toContain('高级体验')
  await withTransaction((client) => saveProfileInTransaction(client, missed))
  await runInboxMaintenance(new Date(now + 8 * 86400000))
  expect((await query('select id from user_notifications where profile_id=$1', [missed.id])).rowCount).toBe(0)
  await query('delete from user_game_accounts where id=any($1::text[])', [[history.id, due.id, missed.id, trial.id]])
})
it('merges changes in one transaction and ignores saves with no actual entitlement change', async () => {
  const next = { ...profile, permission: 'ultimate' as const }
  await withTransaction(async (client) => { await saveProfileInTransaction(client, next); await saveProfileInTransaction(client, { ...next, permission: 'growth' }) })
  await runInboxMaintenance()
  expect((await query("select id from user_notifications where profile_id=$1 and payload_json->>'event'='rights_change'", [profile.id])).rowCount).toBe(1)
  await query(`update inbox_profile_events set processed_at=now()-interval '90 days' where profile_id=$1 and processed_at is not null`, [profile.id])
  await cleanupRetainedDetails()
  expect((await query('select kind,before_json,after_json from inbox_profile_events where profile_id=$1 and details_cleared_at is not null', [profile.id])).rows)
    .toContainEqual({ kind: 'rights_change', before_json: null, after_json: {} })
  await withTransaction((client) => saveProfileInTransaction(client, { ...next, permission: 'growth', note: 'metadata only' }))
  await runInboxMaintenance()
  expect((await query("select id from user_notifications where profile_id=$1 and payload_json->>'event'='rights_change'", [profile.id])).rowCount).toBe(1)
  profile = { ...next, permission: 'growth' }
})
it('counts message delivery, recipient reads, and CTA recipients separately in campaign statistics', async () => {
  const task = await campaign()
  await runInboxMaintenance()
  const id = (await listInboxDeliveries(task.id, 1)).deliveries[0].notification_id!
  const message = (await listUserNotifications(userId, { id })).notifications[0]
  await markAllUserNotificationsRead(userId)
  expect((await listInboxCampaigns(1)).campaigns.find((row) => row.id === task.id)!.read).toBe(0)
  await markUserNotificationRead(userId, id, message.updated_at)
  await recordInboxClick(userId, id, 0); await recordInboxClick(userId, id, 0)
  const stats = (await listInboxCampaigns(1)).campaigns.find((row) => row.id === task.id)!
  expect(stats).toMatchObject({ total: 1, sent: 1, reached: 1, read: 1, clicked: 1, clicks: [{ index: 0, users: 1 }] })
})
it('defers a failing profile independently and continues other events, expiry and manual delivery', async () => {
  const now = new Date()
  const profiles = ['broken', 'healthy'].map(name => ({ ...profile, id: randomUUID(), display_name: name,
    expires_at: new Date(now.getTime() + 2 * 86400000).toISOString() }))
  for (const value of profiles) {
    await withTransaction(client => saveProfileInTransaction(client, value))
    await withTransaction(client => saveProfileInTransaction(client, { ...value, permission: 'ultimate' }))
  }
  const task = await campaign()
  const counts = async () => (await query(`select profile_id,count(*)::int as count from user_notifications
    where profile_id=any($1) and source_type in ('expiry','profile_event') group by profile_id`, [profiles.map(p => p.id)])).rows
  await query(`alter table user_notifications add constraint test_reject_inbox check(profile_id <> '${profiles[0]!.id}') not valid`)
  try {
    await runInboxMaintenance(now)
    expect(await counts()).toEqual([{ profile_id: profiles[1]!.id, count: 2 }])
    expect((await listInboxDeliveries(task.id, 1)).deliveries[0].status).toBe('sent')
  } finally { await query('alter table user_notifications drop constraint test_reject_inbox') }
  await runInboxMaintenance(new Date(+now + 60000))
  expect(await counts()).toHaveLength(1)
  await runInboxMaintenance(new Date(+now + 300000))
  await runInboxMaintenance(new Date(+now + 360000))
  expect(await counts()).toEqual(expect.arrayContaining(profiles.map(p => ({ profile_id: p.id, count: 2 }))))
})
it('rotates past 500 ineligible expiry profiles and delivers once when their access returns', async () => {
  const excluded = randomUUID()
  const now = new Date()
  const cycle = new Date(+now + 3 * 86400000).toISOString()
  await query(`insert into user_accounts(id,email,password_hash,salt,iterations,permission,status,record_json,created_at,updated_at)
    values ($1,$2,'test','test',1,'advanced','active','{}',now(),now())`, [excluded, `${excluded}@example.test`])
  await query(`insert into user_game_accounts(id,user_id,kind,permission,status,display_name,note,record_json,created_at,updated_at)
    select id,owner,'cdk','advanced','active',id,'',jsonb_build_object('id',id,'user_id',owner,'kind','cdk','permission','advanced',
      'status','active','expires_at',$3::text),now(),now() from (select 'rotate-'||i as id,case when i<1500 then $1::text else $2 end as owner
      from generate_series(1000,1501) i) profiles`, [excluded, userId, cycle])
  const count = async () => (await query(`select id from user_notifications where source_type='expiry' and profile_id like 'rotate-%'`)).rowCount
  const settings = await saveSiteFeatureSettings(DEFAULT_SITE_FEATURE_SETTINGS.features, 0, undefined,
    { notifications: { mode: 'selected', user_ids: [userId] } })
  try {
    await runInboxMaintenance(now)
    expect(await count()).toBe(0)
    await runInboxMaintenance(new Date(+now + 60000))
    expect(await count()).toBe(2)
    await saveSiteFeatureSettings(settings.features, settings.revision, undefined, {})
    await runInboxMaintenance(new Date(+now + 300000))
    await runInboxMaintenance(new Date(+now + 360000))
    expect(await count()).toBe(502)
  } finally {
    await deleteUserAccount(excluded)
    await query(`delete from user_game_accounts where id like 'rotate-%'`)
  }
}, 20000)
it('passes the migration verifier with inbox data and validated constraints', async () => {
  const report = JSON.parse(execFileSync(process.execPath, ['scripts/verify-migrated-data.mjs'], { encoding: 'utf8', env: process.env }))
  expect(report).toMatchObject({ ok: true })
  expect((await query<{ count: number }>("select count(*)::int as count from pg_constraint where not convalidated and (conname like 'inbox_%' or conname in ('user_notifications_type_check','user_notifications_payload_kind_check','user_notifications_action_kind_check'))")).rows[0].count).toBe(0)
})
it('removes account messages, previews, clicks, conversions and single-account tasks on account deletion', async () => {
  await deleteUserAccount(userId)
  for (const table of ['user_notifications', 'inbox_deliveries', 'inbox_profile_events', 'inbox_preferences', 'inbox_reminders']) expect((await query(`select user_id from ${table} where user_id=$1`, [userId])).rowCount).toBe(0)
  expect((await query('select id from inbox_campaigns')).rowCount).toBe(0)
  expect((await query(`select id from inbox_previews where recipients_json @> jsonb_build_array(jsonb_build_object('user_id',$1::text))`, [userId])).rowCount).toBe(0)
})
