import type { QueryClient } from './postgres'
import type { SiteFeatures } from '../../src/lib/site-features'
import { currentFeatureAccess } from '../feature-access'
import { randomUUID } from 'node:crypto'
import type {
  UserNotification,
  UserNotificationItemGrantDetail,
  UserNotificationPage,
} from '../../src/lib/types'
import { notificationsCopy } from '../../src/copy/zh-CN/notifications'
import { feedbackCopy } from '../../src/copy/zh-CN/feedback'
import { ensureDatabaseSchema } from './schema'
import { query, withTransaction } from './postgres'
import { snoozeInboxProfile } from './inbox-store'
import type { InboxMessagePayload, MessageCategory } from '../../src/lib/inbox-contracts'

const DEFAULT_PAGE_SIZE = 20
const MAX_PAGE_SIZE = 50
const prioritySql = "case when n.important and n.category='entitlement' and n.read_at is null then 1 else 0 end"

type InternalItemGrantDetail = UserNotificationItemGrantDetail & { grant_ids: string[] }
type InternalItemGrantPayload = { kind: 'item_grant'; items: InternalItemGrantDetail[] }

type StoredNotification = {
  id: string
  type: string
  title: string
  body: string
  action_kind: string | null
  payload_json: unknown
  read_at: string | null
  opened_at?: string | null
  created_at: string
  updated_at: string
  category?: MessageCategory
  important?: boolean
  profile_id?: string | null
  archived_at?: string | null
  current_profile?: UserNotification['current_profile']
}

export class NotificationError extends Error {
  constructor(readonly code: string, message: string, readonly status: 400 | 404 | 409) {
    super(message)
    this.name = 'NotificationError'
  }
}

let schemaReady: Promise<void> | null = null

export async function upsertItemGrantNotificationInTransaction(client: QueryClient, input: {
  userId: string
  grantId: string
  sourceType: string
  sourceId: string
  itemCode: string
  itemName: string
  iconKey: string
  quantity: number
  expiresAt: string | null
  now: string
}): Promise<void> {
  return upsertItemGrantNotificationGroupInTransaction(client, {
    userId: input.userId,
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    now: input.now,
    items: [{
      grantId: input.grantId,
      itemCode: input.itemCode,
      itemName: input.itemName,
      iconKey: input.iconKey,
      quantity: input.quantity,
      expiresAt: input.expiresAt,
    }],
  })
}

export async function upsertItemGrantNotificationGroupInTransaction(client: QueryClient, input: {
  userId: string
  sourceType: string
  sourceId: string
  now: string
  items: Array<{
    grantId: string
    itemCode: string
    itemName: string
    iconKey: string
    quantity: number
    expiresAt: string | null
  }>
}): Promise<void> {
  if (input.items.length === 0) return
  const items: InternalItemGrantDetail[] = input.items.map((item) => ({
    item_code: item.itemCode,
    name: item.itemName,
    icon_key: item.iconKey,
    quantity: item.quantity,
    expires_at: item.expiresAt,
    grant_ids: [item.grantId],
  }))
  const payload: InternalItemGrantPayload = { kind: 'item_grant', items }
  const inserted = await client.query<{ id: string }>(
    `insert into user_notifications
      (id, user_id, type, source_type, source_id, title, body, action_kind, payload_json, read_at, created_at, updated_at)
     values ($1, $2, 'item_grant', $3, $4, $5, $6, 'inventory', $7::jsonb, null, $8, $8)
     on conflict (user_id, type, source_type, source_id) do nothing
     returning id`,
    [randomUUID(), input.userId, input.sourceType, input.sourceId, notificationsCopy.itemGrantTitle,
      itemGrantBody(payload.items), JSON.stringify(payload), input.now],
  )
  if (inserted.rowCount) return

  const existing = await client.query<{ id: string; payload_json: unknown }>(
    `select id, payload_json from user_notifications
      where user_id = $1 and type = 'item_grant' and source_type = $2 and source_id = $3
      for update`,
    [input.userId, input.sourceType, input.sourceId],
  )
  const row = existing.rows[0]
  if (!row) throw new Error('Expected an existing item grant notification after a uniqueness conflict.')
  const current = normalizeInternalPayload(row.payload_json)
  for (const item of items) {
    if (current.items.some((entry) => entry.grant_ids.includes(item.grant_ids[0]!))) continue
    const matching = current.items.find((entry) => (
      entry.item_code === item.item_code && entry.expires_at === item.expires_at
    ))
    if (matching) {
      matching.quantity += item.quantity
      matching.grant_ids.push(...item.grant_ids)
    } else {
      current.items.push(item)
    }
  }
  await client.query(
    `update user_notifications
        set title = $2, body = $3, payload_json = $4::jsonb, read_at = null, opened_at = null, archived_at = null,
            updated_at = greatest($5::timestamptz, updated_at + interval '1 millisecond')
      where id = $1`,
    [row.id, notificationsCopy.itemGrantTitle, itemGrantBody(current.items), JSON.stringify(current), input.now],
  )
}

export async function upsertFeedbackNotificationInTransaction(client: QueryClient, input: {
  userId: string; feedbackId: string; now: string
}): Promise<void> {
  await client.query(
    `insert into user_notifications
      (id, user_id, type, source_type, source_id, title, body, action_kind, payload_json, created_at, updated_at,category)
     values ($1, $2, 'feedback_update', 'feedback', $3, $4, $5, 'feedback', $6::jsonb, $7, $7,'system')
     on conflict (user_id, type, source_type, source_id) do update
       set read_at = null, opened_at = null, archived_at = null, category='system', updated_at = greatest(excluded.updated_at, user_notifications.updated_at + interval '1 millisecond')`,
    [randomUUID(), input.userId, input.feedbackId, feedbackCopy.notificationTitle, feedbackCopy.notificationBody,
      JSON.stringify({ kind: 'feedback_update', feedback_id: input.feedbackId }), input.now],
  )
}

export async function listUserNotifications(
  userId: string,
  options: { cursor?: string | null; limit?: number; category?: string | null; unread?: boolean; archived?: boolean; id?: string | null } = {},
): Promise<UserNotificationPage> {
  await ensureSchema()
  const limit = normalizeLimit(options.limit)
  const cursor = decodeCursor(options.cursor)
  const featureClause = notificationFeatureClause(await currentFeatureAccess(userId))
  return withTransaction(async (client) => {
    await client.query('set transaction isolation level repeatable read read only')
    const snapshot = cursor?.asOf ?? new Date((await client.query<{ as_of: string }>(
      'select transaction_timestamp()::text as as_of',
    )).rows[0]!.as_of).toISOString()
    const values: unknown[] = [userId, limit + 1, snapshot, options.category ?? null, options.unread ?? false, options.archived ?? false, options.id ?? null]
    const cursorClause = cursor ? `and (${prioritySql},n.updated_at,n.id) < ($8::integer,$9::timestamptz,$10::text)` : ''
    if (cursor) values.push(cursor.priority, cursor.updatedAt, cursor.id)
    const notifications = await client.query<StoredNotification>(
      `select n.id,n.type,n.title,n.body,n.action_kind,n.payload_json,n.read_at,n.created_at,n.updated_at,
          n.category,n.important,n.profile_id,n.archived_at,n.opened_at,
          case when p.id is null then null else jsonb_build_object('status',p.status,'name',p.display_name,
            'expires_at',coalesce(p.record_json->>'expires_at',p.record_json->'temporary_permission'->>'ends_at'),
            'kind',p.kind,'permission',p.permission,'archived',p.archived_at is not null) end as current_profile
         from user_notifications n left join user_game_accounts p on p.id=n.profile_id and p.user_id=n.user_id
        where n.user_id = $1 and n.updated_at <= $3::timestamptz
          and ($4::text is null or n.category=$4) and (not $5::boolean or n.read_at is null)
          and (($6::boolean and n.archived_at is not null) or (not $6::boolean and n.archived_at is null))
          and ($7::text is null or n.id=$7) ${cursorClause} ${featureClause}
        order by ${prioritySql} desc, n.updated_at desc, n.id desc limit $2`,
      values,
    )
    const unread = await client.query<{ count: string }>(
      `select count(*)::text as count from user_notifications n
        where user_id = $1 and read_at is null and archived_at is null and updated_at <= $2::timestamptz ${featureClause}`,
      [userId, snapshot],
    )
    const rows = notifications.rows.slice(0, limit)
    return {
      notifications: rows.map(toPublicNotification),
      unread_count: Number(unread.rows[0]?.count ?? 0),
      next_cursor: notifications.rows.length > limit && rows.length > 0 ? encodeCursor(snapshot, rows.at(-1)!) : null,
      as_of: snapshot,
    }
  })
}

export async function markUserNotificationRead(userId: string, notificationId: string, updatedAt: string, now = new Date().toISOString()): Promise<number> {
  await ensureSchema()
  const updated = await withTransaction(async (client) => {
    const result = await client.query<{ profile_id: string | null; payload_json: InboxMessagePayload }>(
      `update user_notifications set read_at = coalesce(read_at, $3), opened_at = coalesce(opened_at, $3), updated_at = updated_at
        where id = $1 and user_id = $2 and updated_at = $4::timestamptz returning id,profile_id,payload_json`,
      [notificationId, userId, now, updatedAt],
    )
    const row = result.rows[0]
    if (row?.profile_id && row.payload_json.kind === 'inbox' && ['before_expiry','expired'].includes(row.payload_json.event) && row.payload_json.cycle && !row.payload_json.test) {
      await snoozeInboxProfile(client, userId, row.profile_id, row.payload_json.cycle, now)
    }
    return result
  })
  if (!updated.rowCount) {
    const exists = await query('select 1 from user_notifications where id = $1 and user_id = $2', [notificationId, userId])
    if (!exists.rowCount) throw new NotificationError('notification_not_found', notificationsCopy.apiNotFound, 404)
    throw new NotificationError('notification_version_conflict', '通知内容已更新，请刷新后查看。', 409)
  }
  return countUnread(userId)
}

export async function markAllUserNotificationsRead(userId: string, now = new Date().toISOString()): Promise<number> {
  await ensureSchema()
  await query('update user_notifications set read_at = $2 where user_id = $1 and read_at is null and archived_at is null', [userId, now])
  return countUnread(userId)
}

export async function exportUserNotifications(userId: string): Promise<UserNotification[]> {
  await ensureSchema()
  const featureClause = notificationFeatureClause(await currentFeatureAccess(userId))
  const result = await query<StoredNotification>(
    `select id, type, title, body, action_kind, payload_json, read_at, created_at, updated_at,category,important,profile_id,archived_at,opened_at
       from user_notifications n where user_id = $1 ${featureClause} order by created_at asc, id asc`,
    [userId],
  )
  return result.rows.map(toPublicNotification)
}

function toPublicNotification(row: StoredNotification): UserNotification {
  const metadata = { opened_at: row.opened_at ?? null, category: row.category ?? (row.type === 'feedback_update' ? 'system' : 'entitlement'), important: row.important ?? false, profile_id: row.profile_id ?? null, archived_at: row.archived_at ?? null, current_profile: row.current_profile }
  if (row.type === 'inbox') {
    const payload = row.payload_json as InboxMessagePayload
    if (payload?.kind !== 'inbox' || !Array.isArray(payload.ctas)) throw invalidNotification(row.id)
    return { ...metadata, id: row.id, type: 'inbox', title: row.title, body: row.body, action: { kind: 'inbox' }, payload,
      read_at: row.read_at, created_at: row.created_at, updated_at: row.updated_at }
  }
  if (row.type === 'feedback_update' && row.action_kind === 'feedback') {
    const payload = row.payload_json as Record<string, unknown> | null
    if (payload?.kind !== 'feedback_update' || typeof payload.feedback_id !== 'string' || !payload.feedback_id) throw invalidNotification(row.id)
    return {
      ...metadata, id: row.id, type: 'feedback_update', title: row.title, body: row.body,
      action: { kind: 'feedback', feedback_id: payload.feedback_id },
      payload: { kind: 'feedback_update', feedback_id: payload.feedback_id },
      read_at: row.read_at, created_at: row.created_at, updated_at: row.updated_at,
    }
  }
  if (row.type !== 'item_grant' || row.action_kind !== 'inventory') {
    throw invalidNotification(row.id)
  }
  let payload: InternalItemGrantPayload
  try {
    payload = normalizeInternalPayload(row.payload_json)
  } catch {
    throw invalidNotification(row.id)
  }
  return {
    ...metadata,
    id: row.id,
    type: 'item_grant',
    title: row.title,
    body: row.body,
    action: row.action_kind === 'inventory' ? { kind: 'inventory' } : null,
    payload: {
      kind: 'item_grant',
      items: payload.items.map(({ grant_ids: _grantIds, ...item }) => item),
    },
    read_at: row.read_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  }
}

function normalizeInternalPayload(value: unknown): InternalItemGrantPayload {
  if (!value || typeof value !== 'object' || !('kind' in value) || value.kind !== 'item_grant'
    || !('items' in value) || !Array.isArray(value.items) || value.items.length === 0) {
    throw invalidNotificationPayload()
  }
  const items = value.items.map((raw): InternalItemGrantDetail => {
    if (!raw || typeof raw !== 'object') throw invalidNotificationPayload()
    const item = raw as Record<string, unknown>
    if (typeof item.item_code !== 'string' || !item.item_code || typeof item.name !== 'string' || !item.name
      || typeof item.icon_key !== 'string' || !item.icon_key) throw invalidNotificationPayload()
    if (typeof item.quantity !== 'number' || !Number.isFinite(item.quantity) || item.quantity <= 0) {
      throw invalidNotificationPayload()
    }
    const expiresAt = item.expires_at === null
      ? null
      : typeof item.expires_at === 'string' && !Number.isNaN(Date.parse(item.expires_at))
        ? item.expires_at
        : undefined
    const rawGrantIds = item.grant_ids
    const grantIds = Array.isArray(rawGrantIds) ? rawGrantIds.filter((id): id is string => typeof id === 'string' && Boolean(id)) : []
    if (expiresAt === undefined || grantIds.length === 0 || !Array.isArray(rawGrantIds) || grantIds.length !== rawGrantIds.length) {
      throw invalidNotificationPayload()
    }
    return {
      item_code: item.item_code,
      name: item.name,
      icon_key: item.icon_key,
      quantity: item.quantity,
      expires_at: expiresAt,
      grant_ids: grantIds,
    }
  })
  return { kind: 'item_grant', items }
}

function invalidNotification(notificationId: string): Error {
  console.error(`Invalid stored notification contract: ${notificationId}`)
  return new Error('Invalid stored notification contract.')
}

function invalidNotificationPayload(): Error {
  return new Error('Invalid stored item grant notification payload.')
}

function itemGrantBody(items: InternalItemGrantDetail[]): string {
  return items.length === 1
    ? notificationsCopy.itemGrantSingleBody(items[0]!.name, items[0]!.quantity)
    : notificationsCopy.itemGrantMultipleBody(items.length)
}

function normalizeLimit(value: number | undefined): number {
  const limit = value ?? DEFAULT_PAGE_SIZE
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
    throw new NotificationError('invalid_limit', notificationsCopy.apiInvalidLimit, 400)
  }
  return limit
}

function encodeCursor(asOf: string, row: StoredNotification): string {
  return Buffer.from(JSON.stringify({ asOf, updatedAt: row.updated_at, id: row.id, priority: row.important && row.category === 'entitlement' && !row.read_at ? 1 : 0 }), 'utf8').toString('base64url')
}

function decodeCursor(value: string | null | undefined): { asOf: string; updatedAt: string; id: string; priority: number } | null {
  if (!value) return null
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as Record<string, unknown>
    const updatedAt = typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null
    const asOf = typeof parsed.asOf === 'string' ? parsed.asOf : updatedAt
    if (!updatedAt || !asOf || Number.isNaN(Date.parse(updatedAt)) || Number.isNaN(Date.parse(asOf))
      || typeof parsed.id !== 'string' || !parsed.id) {
      throw new Error('invalid cursor')
    }
    return { asOf, updatedAt, id: parsed.id, priority: parsed.priority === 1 ? 1 : 0 }
  } catch {
    throw new NotificationError('invalid_cursor', notificationsCopy.apiInvalidCursor, 400)
  }
}

function notificationFeatureClause(access: SiteFeatures | null): string {
  if (!access) return ''
  if (!access.notifications || !access.v2) return 'and false'
  return [
    !access.inventory && "and n.type <> 'item_grant'",
    !access.support && "and n.type <> 'feedback_update'",
    !access.profiles && 'and n.profile_id is null',
    (!access.skland_attendance || !access.skland_attendance_official || !access.skland_attendance_bilibili) && "and n.source_type <> 'skland_attendance'",
  ].filter(Boolean).join(' ')
}

async function countUnread(userId: string): Promise<number> {
  const featureClause = notificationFeatureClause(await currentFeatureAccess(userId))
  const result = await query<{ count: string }>(
    `select count(*)::text as count from user_notifications n where user_id = $1 and read_at is null and archived_at is null ${featureClause}`,
    [userId],
  )
  return Number(result.rows[0]?.count ?? 0)
}

function ensureSchema(): Promise<void> {
  schemaReady ??= ensureDatabaseSchema().catch((error) => {
    schemaReady = null
    throw error
  })
  return schemaReady
}
