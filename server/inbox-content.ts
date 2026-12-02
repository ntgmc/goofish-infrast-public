import type { InboxMessagePayload, MessageContent, MessageFacts } from '../src/lib/inbox-contracts'
import type { UserGameAccountRecord } from './storage/user-store'
import { getPermissionProfile } from '../src/lib/product-catalog'

export const inboxDefaultTemplates: Record<Exclude<InboxMessagePayload['event'], 'manual'>, MessageContent> = {
  before_expiry: { title: '「{档案名称}」权益将于 7 天内到期', body: '您的「{档案名称}」{权益名称}将于 **{到期时间}** 到期。到期后{到期后状态}，已有记录保留。续期后可继续查看培养建议并使用付费导出功能。', category: 'entitlement', important: true, ctas: [{ label: '去续期', href: '/v2?section=add-account&mode=renew' }, { label: '查看权益', href: '/v2?section=pricing' }, { label: '了解免费预览', href: '/v2?section=pricing' }] },
  expired: { title: '「{档案名称}」权益已到期', body: '您的「{档案名称}」{权益名称}已于 **{到期时间}** 到期，{到期后状态}，已有记录保留。', category: 'entitlement', important: true, ctas: [{ label: '去续期', href: '/v2?section=add-account&mode=renew' }, { label: '查看权益', href: '/v2?section=pricing' }] },
  renewal: { title: '「{档案名称}」续期成功', body: '您的「{档案名称}」{权益名称}已续期，新的有效期为 **{到期时间}**。已有记录保留，可继续使用对应权益。', category: 'entitlement', important: true, ctas: [{ label: '查看权益', href: '/v2?section=pricing' }] },
  upgrade: { title: '「{档案名称}」升级成功', body: '您的「{档案名称}」已升级为{权益名称}，有效期为 **{到期时间}**。已有记录保留。', category: 'entitlement', important: true, ctas: [{ label: '查看权益', href: '/v2?section=pricing' }] },
  rights_change: { title: '「{档案名称}」权益已更新', body: '您的「{档案名称}」权益已调整为{权益名称}，有效期为 **{到期时间}**。已有记录保留，请查看当前权益。', category: 'entitlement', important: true, ctas: [{ label: '查看权益', href: '/v2?section=pricing' }] },
}
export function profileExpiry(profile: UserGameAccountRecord): string | null {
  if (profile.kind === 'free_preview') return profile.temporary_permission?.ends_at ?? null
  return (profile.kind ?? 'cdk') === 'cdk' ? profile.expires_at ?? null : null
}
export function profileFacts(profile: UserGameAccountRecord): MessageFacts {
  const label = getPermissionProfile(profile.permission).label
  return { entitlement: profile.kind === 'free_preview' ? '高级体验' : label, profile: profile.display_name || '未命名档案', expires_at: profileExpiry(profile), after_expiry: '转为免费预览', records_retained: true }
}
export function activeInboxProfile(profile: UserGameAccountRecord): boolean {
  return profile.status === 'active' && !profile.archived_at && !profile.merged_into_profile_id
}
