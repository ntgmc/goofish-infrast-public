import { describe, expect, it } from 'vitest'
import { contentNeedsProfile, messageContentSchema, renderMessageContent, type MessageContent } from './inbox-contracts'

const content: MessageContent = { title: '「{档案名称}」权益到期', body: '{权益名称}将于 **{到期时间}** 到期，{到期后状态}。', category: 'entitlement', important: true, ctas: [{ label: '续期', href: '/v2?section=add-account&mode=renew' }] }
describe('inbox message contracts', () => {
  it('renders all supported variables with Beijing time and binds actions to the actual profile', () => {
    const result = renderMessageContent(content, { profile: '示例档案', entitlement: '高级权益', expires_at: '2026-12-20T10:00:00.000Z', after_expiry: '转为免费预览', records_retained: true }, 'profile with spaces')
    expect(result.title).toBe('「示例档案」权益到期')
    expect(result.body).toContain('2026/12/20 18:00（北京时间）')
    expect(result.ctas[0].href).toContain('profile_id=profile+with+spaces')
    expect(contentNeedsProfile(content)).toBe(true)
  })
  it.each(['https://evil.test/', '//evil.test/', '/\\evil.test/', '/v2\n?section=pricing', '/admin/users', '/api/user/inbox', 'javascript:alert(1)'])('rejects action URL %s', (href) => {
    expect(messageContentSchema.safeParse({ ...content, ctas: [{ label: '查看', href }] }).success).toBe(false)
  })
  it('rejects unknown or missing variables before a campaign can be confirmed', () => {
    expect(() => renderMessageContent(content, null, null)).toThrow('变量')
    expect(() => renderMessageContent({ ...content, title: '{unknown}' }, null, null)).toThrow('unknown')
  })
  it('treats an associated renewal action as personalized even without variables and does not make ordinary messages personal', () => {
    expect(contentNeedsProfile({ ...content, title: '续期', body: '查看权益' })).toBe(true)
    expect(contentNeedsProfile({ ...content, title: '维护完成', body: '服务已恢复', ctas: [{ label: '查看', href: '/v2?section=status' }] })).toBe(false)
  })
  it('never lets marketing be declared a required transaction', () => {
    expect(messageContentSchema.safeParse({ ...content, category: 'marketing', transactional: true }).success).toBe(false)
  })
})
