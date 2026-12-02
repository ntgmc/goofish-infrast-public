import { randomUUID } from 'node:crypto'
import { contentNeedsProfile, renderMessageContent, type InboxAudience, type InboxCampaign, type InboxDelivery, type InboxPreview, type InboxTemplate, type MessageContent } from '../../src/lib/inbox-contracts'
import { activeInboxProfile, inboxDefaultTemplates, profileExpiry, profileFacts } from '../inbox-content'
import { query, withTransaction, type QueryClient } from './postgres'
import { ensureDatabaseSchema } from './schema'
import { canReceiveMessage, InboxError } from './inbox-store'
import { recordAdminOperationAuditInTransaction } from './admin-operation-audit-store'
import type { UserGameAccountRecord } from './user-store'

type Recipient = InboxPreview['deliveries'][number] & { eligibility: { profile_version: string | null; cycle: string | null } }
export async function ensureInboxTemplates(): Promise<void> {
  await ensureDatabaseSchema()
  for (const [id, content] of Object.entries(inboxDefaultTemplates)) await query(`insert into inbox_templates(id,name,content_json,published_content_json,published) values($1,$2,$3::jsonb,$3::jsonb,true) on conflict do nothing`, [id, ({ before_expiry: '到期前提醒', expired: '到期提醒', renewal: '续期成功', upgrade: '升级成功', rights_change: '权益变更' } as Record<string, string>)[id], JSON.stringify(content)])
}
export async function listInboxTemplates(): Promise<InboxTemplate[]> {
  await ensureInboxTemplates()
  return (await query<InboxTemplate>('select id,name,content_json as content,revision,published from inbox_templates order by id')).rows
}
export async function saveInboxTemplate(actor: string, input: { id: string; name: string; content: MessageContent; expected_revision: number; published: boolean }): Promise<void> {
  await ensureInboxTemplates()
  renderMessageContent(input.content, { entitlement: '示例权益', profile: '示例档案', expires_at: new Date().toISOString(), after_expiry: '转为免费预览', records_retained: true }, 'preview')
  if (Object.hasOwn(inboxDefaultTemplates, input.id) && input.content.category !== 'entitlement') throw new InboxError('自动权益模板必须属于权益通知。')
  await withTransaction(async (client) => {
    const values = [input.id, input.name, JSON.stringify(input.content), input.published, input.expected_revision]
    const result = input.expected_revision === 0
      ? await client.query(`insert into inbox_templates(id,name,content_json,published_content_json,published)
          values($1,$2,$3::jsonb,case when $4 then $3::jsonb else null end,$4) on conflict(id) do nothing returning id`, values.slice(0, 4))
      : await client.query(`update inbox_templates set name=$2,content_json=$3::jsonb,published=$4,
          published_content_json=case when $4 then $3::jsonb else published_content_json end,
          revision=revision+1,updated_at=now() where id=$1 and revision=$5 returning id`, values)
    if (!result.rowCount) throw new InboxError('模板已更新，请重新加载后再保存。', 409)
    await audit(client, actor, 'template', input.id, input)
  })
}
export async function previewInboxCampaign(actor: string, content: MessageContent, audience: InboxAudience): Promise<InboxPreview> {
  await ensureDatabaseSchema()
  const personalized = contentNeedsProfile(content)
  const needsProfile = personalized || audience.profile_ids.length > 0 || !!audience.permission || !!audience.kind || audience.expiry !== 'any' || !!audience.expires_from || !!audience.expires_to
  const rows = await query<{ id: string; email: string; profile: UserGameAccountRecord | null }>(`select u.id,u.email,p.record_json as profile from user_accounts u
    left join user_game_accounts p on p.user_id=u.id where u.status='active' and
    (cardinality($1::text[])=0 or u.id=any($1::text[]) or lower(u.email)=any($1::text[])) order by u.id,p.id`, [audience.recipients.map((value) => value.toLowerCase())])
  const candidates: Recipient[] = []
  const accounts = new Set<string>()
  let excluded = 0
  for (const row of rows.rows) {
    if (needsProfile && (!row.profile || !matchesAudience(row.profile, audience))) continue
    if (!personalized && accounts.has(row.id)) continue
    accounts.add(row.id)
    const profile = personalized ? row.profile : null
    const facts = profile ? profileFacts(profile) : null
    const rendered = renderMessageContent(content, facts, profile?.id ?? null)
    if (!await canReceiveMessage({ query }, row.id, rendered, content.category === 'entitlement' || !!content.transactional)) { excluded++; continue }
    candidates.push({ user_id: row.id, email: row.email, profile_id: profile?.id ?? null, content: rendered, facts, eligibility: { profile_version: profile?.updated_at ?? null, cycle: profile ? profileExpiry(profile) : null } })
  }
  if (audience.recipients.length) {
    const known = new Set(rows.rows.flatMap((row) => [row.id.toLowerCase(), row.email.toLowerCase()]))
    const missing = audience.recipients.filter((value) => !known.has(value.toLowerCase()))
    if (missing.length) throw new InboxError(`这些账号不存在或不可接收：${missing.slice(0, 5).join('、')}。`)
  }
  const id = randomUUID()
  await query('insert into inbox_previews(id,actor,content_json,audience_json,recipients_json,excluded) values($1,$2,$3::jsonb,$4::jsonb,$5::jsonb,$6)', [id, actor, JSON.stringify(content), JSON.stringify(audience), JSON.stringify(candidates), excluded])
  return { id, recipients: new Set(candidates.map((row) => row.user_id)).size, total: candidates.length, excluded, deliveries: candidates.slice(0, 20), truncated: candidates.length > 20 }
}
export async function createInboxCampaign(actor: string, input: { preview_id: string; request_id: string; content: MessageContent; audience: InboxAudience; scheduled_at: string | null; test: boolean }): Promise<string> {
  await ensureDatabaseSchema()
  return withTransaction(async (client) => {
    const existing = (await client.query<{ id: string; content_json: MessageContent; audience_json: InboxAudience; test: boolean }>('select id,content_json,audience_json,test from inbox_campaigns where actor=$1 and request_id=$2', [actor, input.request_id])).rows[0]
    if (existing) {
      if (!sameJson(existing.content_json, input.content) || !sameJson(existing.audience_json, input.audience) || existing.test !== input.test) throw new InboxError('这次提交与已确认的任务不一致，请重新预览。', 409)
      return existing.id
    }
    const preview = (await client.query<{ recipients_json: Recipient[]; content_json: MessageContent; audience_json: InboxAudience }>(`select recipients_json,content_json,audience_json from inbox_previews where id=$1 and actor=$2 and created_at>now()-interval '1 hour' for update`, [input.preview_id, actor])).rows[0]
    if (!preview || !sameJson(preview.content_json, input.content) || !sameJson(preview.audience_json, input.audience)) throw new InboxError('预览已过期或内容或受众已变化，请重新预览。', 409)
    const recipients = preview.recipients_json
    if (!recipients.length) throw new InboxError('没有可接收消息的账号。')
    if (input.test && (input.audience.recipients.length !== 1 || new Set(recipients.map((r) => r.user_id)).size !== 1)) throw new InboxError('测试发送必须明确指定一个账号。')
    if (input.scheduled_at && Date.parse(input.scheduled_at) <= Date.now()) throw new InboxError('请选择未来的发送时间。')
    const id = randomUUID()
    const inserted = await client.query<{ id: string }>(`insert into inbox_campaigns(id,actor,content_json,audience_json,scheduled_at,test,request_id,status)
      values($1,$2,$3::jsonb,$4::jsonb,coalesce($5::timestamptz,now()),$6,$7,'scheduled') on conflict(actor,request_id) do nothing returning id`, [id, actor, JSON.stringify(input.content), JSON.stringify(input.audience), input.scheduled_at, input.test, input.request_id])
    if (!inserted.rowCount) return (await client.query<{ id: string }>('select id from inbox_campaigns where actor=$1 and request_id=$2', [actor, input.request_id])).rows[0]!.id
    for (const recipient of recipients) await client.query(`insert into inbox_deliveries(id,campaign_id,user_id,profile_id,content_json,facts_json,eligibility_json,status)
      values($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7::jsonb,'pending')`, [randomUUID(), id, recipient.user_id, recipient.profile_id, JSON.stringify(recipient.content), JSON.stringify(recipient.facts), JSON.stringify(recipient.eligibility)])
    await audit(client, actor, input.test ? 'test' : 'send', id, { content: input.content, scheduled_at: input.scheduled_at, test: input.test, recipients: recipients.length })
    return id
  })
}
export async function mutateInboxCampaign(actor: string, id: string, action: 'cancel' | 'retry'): Promise<void> {
  await ensureDatabaseSchema()
  await withTransaction(async (client) => {
    const task = await client.query('select id from inbox_campaigns where id=$1 for update', [id])
    if (!task.rowCount) throw new InboxError('发送任务不存在。', 404)
    if (action === 'cancel') {
      await client.query("update inbox_campaigns set status='cancelled' where id=$1", [id])
      await client.query("update inbox_deliveries set status='cancelled' where campaign_id=$1 and status in ('pending','failed')", [id])
    } else {
      await client.query("update inbox_deliveries set status='pending',attempts=0,next_attempt_at=now(),error=null where campaign_id=$1 and status='failed'", [id])
      await client.query("update inbox_campaigns set status='scheduled',scheduled_at=least(scheduled_at,now()) where id=$1 and status<>'cancelled'", [id])
    }
    await audit(client, actor, action, id, { action })
  })
}
export async function listInboxCampaigns(page: number): Promise<{ campaigns: InboxCampaign[]; total: number }> {
  await ensureDatabaseSchema()
  const result = await query<InboxCampaign>(`select c.id,c.actor,c.content_json as content,c.scheduled_at::text,c.status,c.test,c.created_at::text,
    (select count(distinct d.user_id)::integer from inbox_deliveries d where d.campaign_id=c.id) as recipients,
    (select count(distinct d.user_id)::integer from inbox_deliveries d where d.campaign_id=c.id and d.status='sent') as reached,
    (select count(*)::integer from inbox_deliveries d where d.campaign_id=c.id) as total,
    ${['sent','failed','skipped','cancelled'].map((state) => `(select count(*)::integer from inbox_deliveries d where d.campaign_id=c.id and d.status='${state}') as ${state}`).join(',')},
    (select count(distinct n.user_id)::integer from user_notifications n where n.campaign_id=c.id and n.opened_at is not null) as read,
    (select count(distinct n.user_id)::integer from user_notifications n join inbox_clicks k on k.notification_id=n.id where n.campaign_id=c.id) as clicked,
    (select count(distinct n.user_id)::integer from user_notifications n join inbox_conversions v on v.notification_id=n.id where n.campaign_id=c.id and v.kind='renewal') as renewed,
    (select count(distinct n.user_id)::integer from user_notifications n join inbox_conversions v on v.notification_id=n.id where n.campaign_id=c.id and v.kind='upgrade') as upgraded,
    coalesce((select jsonb_agg(x) from (select k.cta_index as index,count(distinct n.user_id)::integer as users from user_notifications n join inbox_clicks k on k.notification_id=n.id where n.campaign_id=c.id group by k.cta_index) x),'[]'::jsonb) as clicks
    from inbox_campaigns c order by c.created_at desc,c.id desc limit 20 offset $1`, [(page - 1) * 20])
  return { campaigns: result.rows, total: Number((await query<{ count: string }>('select count(*)::text as count from inbox_campaigns')).rows[0]!.count) }
}
export async function listInboxDeliveries(id: string, page: number): Promise<{ deliveries: InboxDelivery[]; total: number }> {
  const result = await query<InboxDelivery>(`select d.id,d.user_id,u.email,d.profile_id,d.status,d.attempts,d.error,d.notification_id,n.read_at::text,d.content_json as content,d.facts_json as facts
    from inbox_deliveries d join user_accounts u on u.id=d.user_id left join user_notifications n on n.id=d.notification_id where d.campaign_id=$1 order by d.id limit 50 offset $2`, [id, (page - 1) * 50])
  return { deliveries: result.rows, total: Number((await query<{ count: string }>('select count(*)::text as count from inbox_deliveries where campaign_id=$1', [id])).rows[0]!.count) }
}
export function matchesAudience(profile: UserGameAccountRecord, audience: InboxAudience, now = Date.now()): boolean {
  if (!activeInboxProfile(profile)) return false
  if (audience.profile_ids.length && !audience.profile_ids.includes(profile.id)) return false
  if (audience.permission && profile.permission !== audience.permission || audience.kind && (profile.kind ?? 'cdk') !== audience.kind) return false
  const expiry = profileExpiry(profile)
  const at = expiry ? Date.parse(expiry) : Infinity
  if (audience.expiry === 'active' && at <= now || audience.expiry === 'expired' && at > now || audience.expiry === 'expiring' && !(at > now && at <= now + 7 * 86400000)) return false
  return (!audience.expires_from || at >= Date.parse(audience.expires_from)) && (!audience.expires_to || at <= Date.parse(audience.expires_to))
}
function sameJson(a: unknown, b: unknown): boolean {
  const canonical = (value: unknown): string => JSON.stringify(value, (_, entry: unknown) => entry && typeof entry === 'object' && !Array.isArray(entry) ? Object.fromEntries(Object.entries(entry).sort(([x], [y]) => x.localeCompare(y))) : entry)
  return canonical(a) === canonical(b)
}
function audit(client: QueryClient, actor: string, action: string, id: string, after: unknown): Promise<void> {
  return recordAdminOperationAuditInTransaction(client, { actorUsername: actor, action: `inbox.${action}`, targetType: 'inbox', targetId: id, requestId: randomUUID(), reason: '管理站内信', after })
}
