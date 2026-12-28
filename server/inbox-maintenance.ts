import { randomUUID } from 'node:crypto'
import { renderMessageContent, type InboxAudience, type InboxMessagePayload, type MessageContent, type MessageFacts } from '../src/lib/inbox-contracts'
import { activeInboxProfile, inboxDefaultTemplates, profileExpiry, profileFacts } from './inbox-content'
import { ensureInboxTemplates, matchesAudience } from './storage/inbox-admin-store'
import { canReceiveMessage, insertInboxMessage } from './storage/inbox-store'
import { query, withPostgresAdvisoryLock, withTransaction, type QueryClient } from './storage/postgres'
import type { UserGameAccountRecord } from './storage/user-store'

let timer: ReturnType<typeof setInterval> | null = null
let running: Promise<void> | null = null
export function initializeInboxMaintenance(): void {
  if (timer) return
  timer = setInterval(() => void runSafely(), 60_000)
  timer.unref?.()
  void runSafely()
}
export async function shutdownInboxMaintenance(): Promise<void> {
  if (timer) clearInterval(timer)
  timer = null
  await running
}
async function runSafely(): Promise<void> {
  if (running) return running
  running = runInboxMaintenance().catch((error: unknown) => { console.warn('[inbox] processing failed', error instanceof Error ? error.name : 'unknown') }).finally(() => { running = null })
  return running
}
export async function runInboxMaintenance(now = new Date()): Promise<void> {
  await withPostgresAdvisoryLock('inbox-maintenance', async () => {
    const failures: unknown[] = []
    for (const run of [ensureInboxTemplates, () => processProfileEvents(now.toISOString()),
      () => processExpiryReminders(now), () => processDeliveries(now.toISOString()),
      () => query("delete from inbox_previews where created_at < now()-interval '1 day'")]) {
      try { await run() } catch (error) { failures.push(error) }
    }
    if (failures.length) throw new AggregateError(failures, 'Inbox maintenance stages failed')
  })
}
async function automaticContent(client: QueryClient, event: Exclude<InboxMessagePayload['event'], 'manual'>, profile: UserGameAccountRecord): Promise<MessageContent> {
  const template = (await client.query<{ published_content_json: MessageContent | null }>('select published_content_json from inbox_templates where id=$1', [event])).rows[0]
  const content = template?.published_content_json ?? inboxDefaultTemplates[event]
  const rendered = renderMessageContent(content, profileFacts(profile), profile.id)
  const attendance = (await client.query<{ requires_confirmation: boolean }>('select requires_confirmation from skland_attendance_settings where user_id=$1 and profile_id=$2 and enabled', [profile.user_id, profile.id])).rows[0]
  if (attendance && ['before_expiry', 'expired'].includes(event)) rendered.body += '\n\n维护权益到期后，每日自动签到会暂停；签到设置和最近 10 天记录保留，仍可手动签到。'
  if (attendance && ['renewal', 'upgrade', 'rights_change'].includes(event)) rendered.body += attendance.requires_confirmation ? '\n\n自动签到需要重新确认开启，请前往森空岛数据页处理。' : '\n\n已开启的自动签到会在权益、授权和服务正常时继续，详情可在森空岛数据页查看。'
  if (profile.kind === 'free_preview') rendered.ctas = rendered.ctas.map((cta) => cta.href.includes('mode=renew') ? { label: '去升级', href: cta.href.replace('mode=renew', 'mode=upgrade') } : cta)
  return { ...rendered, category: 'entitlement', important: true }
}
async function processProfileEvents(now: string): Promise<void> {
  const events = await query<{ id: string }>(`select id::text from inbox_profile_events where processed_at is null
    and (next_attempt_at is null or next_attempt_at <= $1) order by next_attempt_at nulls first, inbox_profile_events.id limit 200`, [now])
  for (const event of events.rows) await withTransaction(async (client) => {
    const row = (await client.query<{ id: string; kind: 'renewal' | 'upgrade' | 'rights_change'; after_json: UserGameAccountRecord; created_at: string }>('select id::text,kind,after_json,created_at::text from inbox_profile_events where id=$1 and processed_at is null for update', [event.id])).rows[0]
    if (!row) return
    const profile = row.after_json
    const current = (await client.query<{ record_json: UserGameAccountRecord }>('select record_json from user_game_accounts where id=$1 for share', [profile.id])).rows[0]?.record_json
    if (current && activeInboxProfile(current) && activeInboxProfile(profile)) {
      const content = await automaticContent(client, row.kind, profile)
      if (await canReceiveMessage(client, profile.user_id, content, true)) await sendAutomaticMessage(client, {
        userId: profile.user_id, profileId: profile.id, sourceType: 'profile_event', sourceId: row.id, content,
        payload: { kind: 'inbox', event: row.kind, cycle: profileExpiry(profile), facts: profileFacts(profile), ctas: content.ctas, test: false }, transactional: true, now: row.created_at,
      })
    }
    await client.query('update inbox_profile_events set processed_at=clock_timestamp(), next_attempt_at=null where id=$1', [event.id])
  }).catch(async error => {
    console.warn('[inbox] profile event deferred', error instanceof Error ? error.name : 'unknown')
    await query(`update inbox_profile_events set next_attempt_at=$2::timestamptz + interval '5 minutes'
      where id=$1 and processed_at is null`, [event.id, now])
  })
}
async function processExpiryReminders(now: Date): Promise<void> {
  const rows = await query<{ id: string; cycle: string }>(`select p.id, coalesce(nullif(p.record_json->>'expires_at',''),p.record_json->'temporary_permission'->>'ends_at') as cycle
    from user_game_accounts p join user_accounts u on u.id=p.user_id cross join inbox_settings s
    left join inbox_expiry_retries retry on retry.profile_id=p.id and retry.cycle=coalesce(nullif(p.record_json->>'expires_at',''),p.record_json->'temporary_permission'->>'ends_at')
    where u.status='active' and p.status='active' and p.archived_at is null and p.kind in ('cdk','free_preview')
      and (p.kind <> 'free_preview' or (p.record_json->'temporary_permission'->>'starts_at')::timestamptz <= $1)
      and coalesce(nullif(p.record_json->>'expires_at',''),p.record_json->'temporary_permission'->>'ends_at')::timestamptz > s.enabled_at
      and coalesce(nullif(p.record_json->>'expires_at',''),p.record_json->'temporary_permission'->>'ends_at')::timestamptz between $1::timestamptz-interval '7 days' and $1::timestamptz+interval '7 days'
      and not exists(select 1 from user_notifications n where n.user_id=p.user_id and n.type='inbox' and n.source_type='expiry'
        and n.source_id=p.id || ':' || coalesce(nullif(p.record_json->>'expires_at',''),p.record_json->'temporary_permission'->>'ends_at') || ':' ||
          case when coalesce(nullif(p.record_json->>'expires_at',''),p.record_json->'temporary_permission'->>'ends_at')::timestamptz <= $1 then 'expired' else 'before_expiry' end)
      and (retry.next_attempt_at is null or retry.next_attempt_at <= $1)
    order by retry.next_attempt_at nulls first, p.id limit 500`, [now.toISOString()])
  for (const item of rows.rows) await withTransaction(async (client) => {
    const profile = (await client.query<{ record_json: UserGameAccountRecord }>('select record_json from user_game_accounts where id=$1 for update', [item.id])).rows[0]?.record_json
    if (!profile) return
    const cycle = profileExpiry(profile)
    if (!activeInboxProfile(profile) || !cycle || cycle !== item.cycle) return deferExpiryReminder(item, now, client)
    const remaining = Date.parse(cycle) - now.getTime()
    if (remaining > 7 * 86400000 || remaining < -7 * 86400000) return deferExpiryReminder(item, now, client)
    if (profile.kind === 'free_preview' && profile.temporary_permission && Date.parse(profile.temporary_permission.starts_at) > now.getTime()) return deferExpiryReminder(item, now, client)
    const event = remaining <= 0 ? 'expired' : 'before_expiry'
    const content = await automaticContent(client, event, profile)
    if (!await canReceiveMessage(client, profile.user_id, content, true)) return deferExpiryReminder(item, now, client)
    await sendAutomaticMessage(client, { userId: profile.user_id, profileId: profile.id, sourceType: 'expiry', sourceId: `${profile.id}:${cycle}:${event}`, content,
      payload: { kind: 'inbox', event, cycle, facts: profileFacts(profile), ctas: content.ctas, test: false }, transactional: true, now: now.toISOString() })
    await client.query('delete from inbox_expiry_retries where profile_id=$1', [item.id])
  }).catch(async error => {
    console.warn('[inbox] expiry reminder deferred', error instanceof Error ? error.name : 'unknown')
    await deferExpiryReminder(item, now)
  })
}
async function deferExpiryReminder(item: { id: string; cycle: string }, now: Date, client: QueryClient = { query }): Promise<void> {
  await client.query(`insert into inbox_expiry_retries(profile_id,cycle,next_attempt_at)
    select id,$2,$3::timestamptz + interval '5 minutes' from user_game_accounts where id=$1
    on conflict(profile_id) do update set cycle=excluded.cycle,next_attempt_at=excluded.next_attempt_at`, [item.id, item.cycle, now])
}
async function sendAutomaticMessage(client: QueryClient, input: Parameters<typeof insertInboxMessage>[1]): Promise<void> {
  const campaignId = randomUUID()
  const audience = { recipients: [input.userId], profile_ids: [input.profileId], expiry: 'any' }
  const created = await client.query(`insert into inbox_campaigns(id,actor,content_json,audience_json,scheduled_at,test,request_id,status)
    values($1,'[automatic]',$2::jsonb,$3::jsonb,$4,false,$5,'completed') on conflict(actor,request_id) do nothing returning id`,
  [campaignId, JSON.stringify(input.content), JSON.stringify(audience), input.now, `${input.sourceType}:${input.sourceId}`])
  if (!created.rowCount) return
  const notificationId = await insertInboxMessage(client, { ...input, campaignId })
  await client.query(`insert into inbox_deliveries(id,campaign_id,user_id,profile_id,content_json,facts_json,eligibility_json,status,notification_id)
    values($1,$2,$3,$4,$5::jsonb,$6::jsonb,'{}'::jsonb,'sent',$7)`, [randomUUID(), campaignId, input.userId, input.profileId, JSON.stringify(input.content), JSON.stringify(input.payload.facts), notificationId])
}

type Delivery = { id: string; campaign_id: string; user_id: string; profile_id: string | null; content_json: MessageContent; facts_json: MessageFacts | null; eligibility_json: { cycle: string | null }; test: boolean; audience_json: InboxAudience; attempts: number }
async function processDeliveries(now: string): Promise<void> {
  const due = await query<{ id: string; campaign_id: string }>(`select d.id,d.campaign_id from inbox_deliveries d join inbox_campaigns c on c.id=d.campaign_id
    where d.status='pending' and d.next_attempt_at<=$1 and c.scheduled_at<=$1 and c.status in ('scheduled','sending') order by c.scheduled_at,d.id limit 200`, [now])
  for (const entry of due.rows) {
    try {
      await withTransaction(async (client) => {
        const campaign = await client.query<{ status: string }>('select status from inbox_campaigns where id=$1 for update', [entry.campaign_id])
        if (!campaign.rows[0] || campaign.rows[0].status === 'cancelled') return
        const row = (await client.query<Delivery>(`select d.*,c.test,c.audience_json from inbox_deliveries d join inbox_campaigns c on c.id=d.campaign_id where d.id=$1 and d.status='pending' for update of d`, [entry.id])).rows[0]
        if (!row) return
        let allowed = await canReceiveMessage(client, row.user_id, row.content_json, row.content_json.category === 'entitlement' || !!row.content_json.transactional)
        const profiles = (await client.query<{ record_json: UserGameAccountRecord }>('select record_json from user_game_accounts where user_id=$1 for share', [row.user_id])).rows.map((p) => p.record_json)
        if (row.profile_id) {
          const profile = profiles.find((p) => p.id === row.profile_id)
          allowed = allowed && !!profile && matchesAudience(profile, row.audience_json, Date.parse(now)) && profileExpiry(profile) === row.eligibility_json.cycle && profileFacts(profile).entitlement === row.facts_json?.entitlement
        } else if (row.audience_json.profile_ids.length || row.audience_json.permission || row.audience_json.kind || row.audience_json.expiry !== 'any' || row.audience_json.expires_from || row.audience_json.expires_to) {
          allowed = allowed && profiles.some((profile) => matchesAudience(profile, row.audience_json, Date.parse(now)))
        }
        let notificationId: string | null = null
        if (allowed) notificationId = await insertInboxMessage(client, { userId: row.user_id, profileId: row.profile_id, campaignId: row.campaign_id, sourceType: 'campaign', sourceId: row.id, content: row.content_json,
          payload: { kind: 'inbox', event: 'manual', cycle: row.eligibility_json.cycle, facts: row.facts_json, ctas: row.content_json.ctas, test: row.test }, transactional: row.content_json.category === 'entitlement' || !!row.content_json.transactional, now })
        await client.query('update inbox_deliveries set status=$2,notification_id=$3,error=$4 where id=$1', [row.id, allowed ? 'sent' : 'skipped', notificationId, allowed ? null : '接收偏好、账号或关联权益已变化'])
        await client.query("update inbox_campaigns set status='sending' where id=$1", [row.campaign_id])
      })
    } catch {
      await query(`update inbox_deliveries set attempts=attempts+1,status=case when attempts>=3 then 'failed' else 'pending' end,
        next_attempt_at=$2::timestamptz + case when attempts=0 then interval '1 minute' when attempts=1 then interval '5 minutes' else interval '30 minutes' end,
        error='暂时无法发送，请稍后重试。' where id=$1 and status='pending'`, [entry.id, now])
    }
  }
  await query(`update inbox_campaigns c set status=case when exists(select 1 from inbox_deliveries d where d.campaign_id=c.id and d.status='failed') then 'failed' else 'completed' end
    where c.status in ('scheduled','sending') and not exists(select 1 from inbox_deliveries d where d.campaign_id=c.id and d.status='pending')`)
}
