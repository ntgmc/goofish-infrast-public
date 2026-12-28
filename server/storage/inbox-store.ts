import { randomUUID } from 'node:crypto'
import { computeFeatureAccess } from '../../shared/site-features'
import { getSiteFeatureSettings } from './feature-settings-store'
import { defaultInboxPreferences, type InboxMessagePayload, type InboxPreferences, type InboxState, type MessageContent } from '../../src/lib/inbox-contracts'
import { query, type QueryClient, withTransaction } from './postgres'
import { ensureDatabaseSchema } from './schema'
import { activeInboxProfile, profileExpiry } from '../inbox-content'
import type { UserGameAccountRecord } from './user-store'

export class InboxError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409 = 400) { super(message); this.name = 'InboxError' }
}
export async function getInboxState(userId: string, read = query): Promise<InboxState> {
  await ensureDatabaseSchema()
  const [preferences, reminders] = await Promise.all([
    read<InboxPreferences>('select system, marketing, important_only from inbox_preferences where user_id = $1', [userId]),
    read<InboxState['reminders'][number]>('select profile_id, cycle, seen, snoozed_until::text from inbox_reminders where user_id = $1', [userId]),
  ])
  return { preferences: preferences.rows[0] ?? defaultInboxPreferences, reminders: reminders.rows }
}
export async function saveInboxPreferences(userId: string, preferences: InboxPreferences): Promise<void> {
  await ensureDatabaseSchema()
  await query(`insert into inbox_preferences(user_id, system, marketing, important_only) values($1,$2,$3,$4)
    on conflict(user_id) do update set system = excluded.system, marketing = excluded.marketing, important_only = excluded.important_only`, [userId, preferences.system, preferences.marketing, preferences.important_only])
}
export async function canReceiveMessage(client: QueryClient, userId: string, content: MessageContent, transactional: boolean): Promise<boolean> {
  const result = await client.query<InboxPreferences & { status: string }>(`select u.status, coalesce(p.system, true) as system,
    coalesce(p.marketing, true) as marketing, coalesce(p.important_only, false) as important_only
    from user_accounts u left join inbox_preferences p on p.user_id = u.id where u.id = $1 for share of u`, [userId])
  const user = result.rows[0]
  if (!user || user.status !== 'active') return false
  const access = computeFeatureAccess(await getSiteFeatureSettings(), userId)
  if (!access.v2 || !access.notifications) return false
  return transactional || (content.category !== 'marketing' || user.marketing) && (content.category !== 'system' || user.system) && (!user.important_only || content.category !== 'marketing' && content.important)
}
export async function insertInboxMessage(client: QueryClient, input: {
  userId: string; profileId: string | null; sourceType: string; sourceId: string; campaignId?: string;
  content: MessageContent; payload: InboxMessagePayload; transactional: boolean; now: string;
}): Promise<string | null> {
  const id = randomUUID()
  const result = await client.query<{ id: string }>(`insert into user_notifications
    (id,user_id,type,source_type,source_id,title,body,action_kind,payload_json,created_at,updated_at,category,important,transactional,profile_id,campaign_id)
    values($1,$2,'inbox',$3,$4,$5,$6,'inbox',$7::jsonb,$8,$8,$9,$10,$11,$12,$13)
    on conflict(user_id,type,source_type,source_id) do nothing returning id`,
  [id, input.userId, input.sourceType, input.sourceId, input.content.title, input.content.body, JSON.stringify(input.payload), input.now, input.content.category, input.content.important, input.transactional, input.profileId, input.campaignId ?? null])
  return result.rows[0]?.id ?? null
}
export async function snoozeInboxProfile(client: QueryClient, userId: string, profileId: string, cycle: string, now: string): Promise<void> {
  await client.query(`insert into inbox_reminders(user_id,profile_id,cycle,snoozed_until)
    select $1,$2,$3,$4::timestamptz + interval '7 days' where exists(select 1 from user_game_accounts where id=$2 and user_id=$1
      and coalesce(nullif(record_json->>'expires_at',''),record_json->'temporary_permission'->>'ends_at')=$3)
    on conflict(user_id,profile_id,cycle) do update set snoozed_until = greatest(inbox_reminders.snoozed_until,excluded.snoozed_until)`, [userId, profileId, cycle, now])
}
export async function claimInboxReminder(userId: string, profileId: string, cycle: string, stage: string): Promise<boolean> {
  await ensureDatabaseSchema()
  return withTransaction(async (client) => {
    const profile = (await client.query<{ record_json: UserGameAccountRecord }>('select record_json from user_game_accounts where id=$1 and user_id=$2 for share', [profileId, userId])).rows[0]?.record_json
    if (!profile || !activeInboxProfile(profile) || profileExpiry(profile) !== cycle) return false
    const result = await client.query(`insert into inbox_reminders(user_id,profile_id,cycle,seen) values($1,$2,$3,array[$4]::text[])
      on conflict(user_id,profile_id,cycle) do update set seen=array_append(inbox_reminders.seen,$4)
      where not $4=any(inbox_reminders.seen) and cardinality(inbox_reminders.seen)<3 and (inbox_reminders.snoozed_until is null or inbox_reminders.snoozed_until<=now()) returning profile_id`, [userId, profileId, cycle, stage])
    return !!result.rowCount
  })
}
export async function updateInboxMessage(userId: string, id: string, archived: boolean): Promise<void> {
  await ensureDatabaseSchema()
  const result = await query('update user_notifications set archived_at = case when $3 then now() else null end where user_id=$1 and id=$2 returning id', [userId, id, archived])
  if (!result.rowCount) throw new InboxError('消息不存在。', 404)
}
export async function recordInboxClick(userId: string, id: string, index: number): Promise<string> {
  await ensureDatabaseSchema()
  return withTransaction(async (client) => {
    const row = (await client.query<{ payload_json: InboxMessagePayload }>("select payload_json from user_notifications where user_id=$1 and id=$2 and type='inbox' for update", [userId, id])).rows[0]
    const cta = row?.payload_json.ctas[index]
    if (!cta) throw new InboxError('消息操作不存在。', 404)
    await client.query(`insert into inbox_clicks(notification_id,cta_index,first_at,last_at) values($1,$2,now(),now())
      on conflict(notification_id,cta_index) do update set last_at=excluded.last_at`, [id, index])
    return cta.href
  })
}
export async function recordInboxRedemption(client: QueryClient, profileId: string, userId: string, kind: 'renewal' | 'upgrade', referenceId: string, now: string): Promise<void> {
  await client.query(`update inbox_profile_events set kind=$2 where profile_id=$1 and transaction_id=txid_current()`, [profileId, kind])
  await client.query(`insert into inbox_conversions(reference_id,notification_id,kind,created_at)
    select $1,n.id,$4,$5 from user_notifications n join inbox_clicks c on c.notification_id=n.id
    where n.user_id=$2 and n.profile_id=$3 and n.type='inbox' and coalesce((n.payload_json->>'test')::boolean,false)=false
      and n.payload_json->>'event' in ('before_expiry','expired','manual') and c.last_at <= $5::timestamptz and c.last_at >= $5::timestamptz - interval '7 days'
    order by c.last_at desc,n.id desc limit 1 on conflict(reference_id) do nothing`, [referenceId, userId, profileId, kind, now])
}
