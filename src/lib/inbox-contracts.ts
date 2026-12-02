import { z } from 'zod'
import { notificationsCopy } from '../copy/zh-CN/notifications'
const text = notificationsCopy.inbox

export class MessageVariableError extends Error {}

export const messageCategories = ['entitlement', 'system', 'marketing'] as const
export type MessageCategory = typeof messageCategories[number]
export const inboxPreferencesSchema = z.strictObject({ system: z.boolean(), marketing: z.boolean(), important_only: z.boolean() })
export type InboxPreferences = z.infer<typeof inboxPreferencesSchema>
export const defaultInboxPreferences: InboxPreferences = { system: true, marketing: true, important_only: false }
const internalHref = z.string().max(1024).refine((value) => {
  if (!value.startsWith('/') || value.startsWith('//') || /[\\\s\u0000-\u001f]/.test(value)) return false
  const url = new URL(value, 'https://inbox.internal')
  return url.origin === 'https://inbox.internal' && (url.pathname === '/v2' || url.pathname.startsWith('/v2/'))
}, text.internalOnly)
export const messageContentSchema = z.strictObject({
  title: z.string().trim().min(1).max(120), body: z.string().trim().min(1).max(10000),
  category: z.enum(messageCategories), important: z.boolean(), transactional: z.boolean().optional(),
  ctas: z.array(z.strictObject({ label: z.string().trim().min(1).max(40), href: internalHref })).max(3),
}).refine((content) => content.category !== 'marketing' || !content.transactional, text.internalOnly)
export type MessageContent = z.infer<typeof messageContentSchema>
export type MessageFacts = { entitlement: string; profile: string; expires_at: string | null; after_expiry: string; records_retained: boolean }
export type InboxMessagePayload = {
  kind: 'inbox'; ctas: MessageContent['ctas']; facts: MessageFacts | null;
  event: 'before_expiry' | 'expired' | 'renewal' | 'upgrade' | 'rights_change' | 'manual';
  cycle: string | null; test: boolean;
}
export const audienceSchema = z.strictObject({
  recipients: z.array(z.string().trim().min(1).max(320)).max(1000).default([]),
  profile_ids: z.array(z.string().trim().min(1).max(128)).max(1000).default([]),
  permission: z.string().max(64).optional(), kind: z.enum(['cdk', 'free_preview', 'metered_personal', 'metered_commercial', 'depot_value']).optional(),
  expiry: z.enum(['any', 'active', 'expiring', 'expired']).default('any'),
  expires_from: z.iso.datetime().optional(), expires_to: z.iso.datetime().optional(),
})
export type InboxAudience = z.infer<typeof audienceSchema>
export const adminMessageRequestSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('preview'), content: messageContentSchema, audience: audienceSchema }),
  z.strictObject({ action: z.literal('send'), content: messageContentSchema, audience: audienceSchema, preview_id: z.string().uuid(), scheduled_at: z.iso.datetime().nullable(), test: z.boolean(), request_id: z.string().uuid() }),
  z.strictObject({ action: z.literal('template'), id: z.string().min(1).max(128), name: z.string().trim().min(1).max(100), content: messageContentSchema, expected_revision: z.number().int().min(0), published: z.boolean() }),
  z.strictObject({ action: z.enum(['cancel', 'retry']), id: z.string().uuid() }),
])
export const inboxUserRequestSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('preferences'), preferences: inboxPreferencesSchema }),
  z.strictObject({ action: z.enum(['archive', 'restore']), id: z.string().min(1).max(128) }),
  z.strictObject({ action: z.literal('click'), id: z.string().min(1).max(128), index: z.number().int().min(0).max(2) }),
  z.strictObject({ action: z.literal('snooze'), profile_id: z.string().min(1).max(128), cycle: z.string().min(1).max(128) }),
  z.strictObject({ action: z.literal('reminder_seen'), profile_id: z.string().min(1).max(128), cycle: z.string().min(1).max(128), stage: z.enum(['week', 'day', 'expired']) }),
])
export type InboxTemplate = { id: string; name: string; content: MessageContent; revision: number; published: boolean }
export type InboxCampaign = { id: string; actor: string; content: MessageContent; scheduled_at: string; status: string; test: boolean; created_at: string; recipients: number; reached: number; total: number; sent: number; failed: number; skipped: number; cancelled: number; read: number; clicked: number; renewed: number; upgraded: number; clicks: Array<{ index: number; users: number }> }
export type InboxDelivery = { id: string; user_id: string; email: string; profile_id: string | null; status: string; attempts: number; error: string | null; notification_id: string | null; read_at: string | null; content: MessageContent; facts: MessageFacts | null }
export type InboxPreview = { id: string; recipients: number; total: number; excluded: number; deliveries: Array<{ user_id: string; email: string; profile_id: string | null; content: MessageContent; facts: MessageFacts | null }>; truncated: boolean }
export const inboxStateSchema = z.strictObject({ claimed: z.boolean().optional(), preferences: inboxPreferencesSchema,
  reminders: z.array(z.strictObject({ profile_id: z.string(), cycle: z.string(), seen: z.array(z.enum(['week', 'day', 'expired'])).max(3), snoozed_until: z.string().nullable() })),
})
export type InboxState = z.infer<typeof inboxStateSchema>

export const messageVariables = text.variables
export function contentNeedsProfile(content: MessageContent): boolean {
  return /\{(?:权益名称|档案名称|到期时间|到期后状态)\}/.test(JSON.stringify(content)) || content.ctas.some((cta) => {
    const params = new URL(cta.href, 'https://inbox.internal').searchParams
    return params.has('profile_id') || ['renew', 'upgrade'].includes(params.get('mode') ?? '')
  })
}
export function renderMessageContent(content: MessageContent, facts: MessageFacts | null, profileId: string | null): MessageContent {
  const values: Record<string, string | undefined> = facts ? {
    权益名称: facts.entitlement, 档案名称: facts.profile, 到期时间: facts.expires_at ? new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(facts.expires_at)) + text.beijing : text.perpetual, 到期后状态: facts.after_expiry,
  } : {}
  const replace = (value: string) => value.replace(/\{([^{}]+)\}/g, (_, key: string) => {
    if (!messageVariables.includes(key as typeof messageVariables[number]) || !values[key]) throw new MessageVariableError(text.missingVariable(key))
    return values[key]!
  })
  return { ...content, title: replace(content.title), body: replace(content.body), ctas: content.ctas.map((cta) => {
    const url = new URL(cta.href, 'https://inbox.internal')
    if (profileId) url.searchParams.set('profile_id', profileId)
    return { label: replace(cta.label), href: `${url.pathname}${url.search}${url.hash}` }
  }) }
}
