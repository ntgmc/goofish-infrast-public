// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { copy } from '../../copy'
import type { UserGameAccount } from '../../lib/types'
import type { InboxState } from '../../lib/inbox-contracts'
import ProfileExpiryBanner from './ProfileExpiryBanner'

const DAY_MS = 86_400_000
const NOW = Date.parse('2026-12-01T04:00:00.000Z')
const text = copy.dashboard.profile_expiry
const features = vi.hoisted(() => ({ cdk_redemption: true, profiles: true }))
const remote = vi.hoisted(() => ({ data: undefined as InboxState | undefined, update: vi.fn() }))
vi.mock('../../lib/site-feature-context', () => ({ useSiteFeatures: () => ({ features }) }))
vi.mock('../../lib/inbox-query', () => ({ useInboxState: () => remote }))
beforeEach(() => {
  localStorage.clear(); features.cdk_redemption = true
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW)
  remote.data = { preferences: { system: true, marketing: true, important_only: false }, reminders: [] }
  remote.update.mockReset().mockResolvedValue({ ...remote.data, claimed: true })
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })
function profile(overrides: Partial<UserGameAccount> = {}): UserGameAccount {
  return { id: 'profile-1', user_id: 'user-1', kind: 'cdk', permission: 'advanced', status: 'active', expires_at: new Date(NOW + 7 * DAY_MS).toISOString(), cdk_order_hash: null, display_name: '测试档案', note: '', operator_count: 1, updated_at: null, created_at: '2026-09-01T00:00:00.000Z', ...overrides }
}
function mount(value = profile()) {
  const onRenew = vi.fn()
  const view = render(<MemoryRouter><ProfileExpiryBanner userId="user-1" profile={value} onRenew={onRenew} /></MemoryRouter>)
  return { ...view, onRenew }
}
describe('ProfileExpiryBanner server history', () => {
  it('claims a stage before showing an inline notice, keeps the actual date bold, and leaves focus available', async () => {
    const { onRenew } = mount()
    const banner = await screen.findByRole('region', { name: text.title })
    expect(remote.update).toHaveBeenCalledWith({ action: 'reminder_seen', profile_id: 'profile-1', cycle: profile().expires_at, stage: 'week' })
    expect(banner).toHaveTextContent('2026/12/08 12:00（北京时间）到期。到期后自动转为免费预览，已有记录保留。')
    expect(screen.getByText('2026/12/08 12:00').tagName).toBe('STRONG')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(document.activeElement).toBe(document.body)
    fireEvent.click(screen.getByRole('button', { name: text.renew })); expect(onRenew).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: text.close }))
    expect(remote.update).toHaveBeenCalledWith({ action: 'snooze', profile_id: 'profile-1', cycle: profile().expires_at })
  })
  it('honors a snooze made on another device and keeps renewed cycles independent', async () => {
    remote.data!.reminders = [{ profile_id: 'profile-1', cycle: profile().expires_at!, seen: ['week'], snoozed_until: new Date(NOW + 7 * DAY_MS).toISOString() }]
    mount(); expect(screen.queryByRole('region', { name: text.title })).not.toBeInTheDocument(); expect(remote.update).not.toHaveBeenCalled()
    cleanup(); mount(profile({ expires_at: new Date(NOW + DAY_MS).toISOString() }))
    expect(await screen.findByRole('region', { name: text.title })).toBeInTheDocument()
  })
  it('does not display a stage claimed concurrently on another device', async () => {
    remote.update.mockResolvedValue({ ...remote.data, claimed: false })
    mount(); await waitFor(() => expect(remote.update).toHaveBeenCalledOnce())
    expect(screen.queryByRole('region', { name: text.title })).not.toBeInTheDocument()
  })
  it('waits for server history and stays quiet when the stage claim fails', async () => {
    remote.data = undefined; const view = mount(); expect(remote.update).not.toHaveBeenCalled()
    remote.data = { preferences: { system: true, marketing: true, important_only: false }, reminders: [] }
    remote.update.mockRejectedValue(new Error('offline'))
    view.rerender(<MemoryRouter><ProfileExpiryBanner userId="user-1" profile={profile()} onRenew={() => undefined} /></MemoryRouter>)
    await waitFor(() => expect(remote.update).toHaveBeenCalledOnce())
    expect(screen.queryByRole('region', { name: text.title })).not.toBeInTheDocument()
  })
  it('hides a visible banner when a read on another device creates a server snooze', async () => {
    const view = mount(); await screen.findByRole('region', { name: text.title })
    remote.data = { ...remote.data!, reminders: [{ profile_id: 'profile-1', cycle: profile().expires_at!, seen: ['week'], snoozed_until: new Date(NOW + 7 * DAY_MS).toISOString() }] }
    act(() => view.rerender(<MemoryRouter><ProfileExpiryBanner userId="user-1" profile={profile()} onRenew={() => undefined} /></MemoryRouter>))
    expect(screen.queryByRole('region', { name: text.title })).not.toBeInTheDocument()
  })
  it.each<Partial<UserGameAccount>>([{ expires_at: null }, { expires_at: 'invalid' }, { expires_at: new Date(NOW + 7 * DAY_MS + 1).toISOString() }, { kind: 'free_preview', expires_at: null }, { kind: 'metered_personal' }, { status: 'frozen' }, { status: 'revoked' }, { archived_at: '2026-11-01' }])('skips ineligible profiles %j', (overrides) => {
    mount(profile(overrides)); expect(screen.queryByRole('region', { name: text.title })).not.toBeInTheDocument(); expect(remote.update).not.toHaveBeenCalled()
  })
})
