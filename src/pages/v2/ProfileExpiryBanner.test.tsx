// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { copy } from '../../copy'
import type { UserGameAccount } from '../../lib/types'
import ProfileExpiryBanner from './ProfileExpiryBanner'

const DAY_MS = 86_400_000
const NOW = Date.parse('2026-12-01T04:00:00.000Z')
const text = copy.dashboard.profile_expiry
const features = vi.hoisted(() => ({ cdk_redemption: true, profiles: true }))
vi.mock('../../lib/site-feature-context', () => ({ useSiteFeatures: () => ({ features }) }))

beforeEach(() => {
  localStorage.clear()
  features.cdk_redemption = true
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  vi.setSystemTime(NOW)
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

function profile(overrides: Partial<UserGameAccount> = {}): UserGameAccount {
  return { id: 'profile-1', user_id: 'user-1', kind: 'cdk', permission: 'advanced', status: 'active',
    expires_at: new Date(NOW + 7 * DAY_MS).toISOString(), cdk_order_hash: null, display_name: '测试档案', note: '',
    operator_count: 1, updated_at: null, created_at: '2026-09-01T00:00:00.000Z', ...overrides }
}
function mount(value = profile(), userId = 'user-1') {
  const onRenew = vi.fn()
  const view = render(<MemoryRouter><ProfileExpiryBanner userId={userId} profile={value} onRenew={onRenew} /></MemoryRouter>)
  return { ...view, onRenew }
}
function moveTo(at: number) { act(() => { vi.setSystemTime(at); fireEvent.focus(window) }) }
function history(value = profile(), userId = 'user-1') {
  return JSON.parse(localStorage.getItem(`maatool:profile-expiry-reminder:v2:${userId}:${value.id}:${value.expires_at ?? value.trial?.ends_at}`)!)
}

describe('ProfileExpiryBanner', () => {
  it('announces the actual date without opening a modal, moving focus, or blocking the page', () => {
    const { onRenew } = mount()
    const banner = screen.getByRole('region', { name: text.title })
    expect(banner).toHaveTextContent('您的「测试档案」付费权益将于 2026/12/08 12:00（北京时间）到期。到期后自动转为免费预览，已有记录保留。')
    expect(screen.getByText('2026/12/08 12:00').tagName).toBe('STRONG')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(document.activeElement).toBe(document.body)
    expect(screen.getByRole('link', { name: text.benefits })).toHaveAttribute('href', '/v2?section=pricing&profile_id=profile-1')
    fireEvent.click(screen.getByRole('button', { name: text.renew }))
    expect(onRenew).toHaveBeenCalledOnce()
  })

  it.each<Partial<UserGameAccount>>([
    { expires_at: null }, { expires_at: 'invalid' }, { expires_at: new Date(NOW + 7 * DAY_MS + 1).toISOString() },
    { kind: 'free_preview', expires_at: null }, { kind: 'metered_personal' }, { status: 'frozen' }, { status: 'revoked' }, { archived_at: '2026-11-01' },
  ])('skips ineligible profiles %j', (overrides) => {
    mount(profile(overrides))
    expect(screen.queryByRole('region', { name: text.title })).not.toBeInTheDocument()
  })

  it('shows each of the three stages once across reloads and later visits', () => {
    const value = profile()
    mount(value)
    expect(history().seen).toEqual(['week'])
    cleanup(); mount(value)
    expect(screen.queryByRole('region', { name: text.title })).not.toBeInTheDocument()
    moveTo(NOW + 6 * DAY_MS)
    expect(screen.getByRole('region', { name: text.title })).toBeInTheDocument()
    expect(history().seen).toEqual(['week', 'day'])
    moveTo(NOW + 7 * DAY_MS)
    expect(screen.getByRole('region', { name: text.title })).toHaveTextContent('付费权益已到期，已转为免费预览，已有记录保留')
    expect(history().seen).toEqual(['week', 'day', 'expired'])
    cleanup(); mount(value)
    moveTo(NOW + 30 * DAY_MS)
    expect(screen.queryByRole('region', { name: text.title })).not.toBeInTheDocument()
  })

  it('snoozes all stages for seven days after dismissal and shows expiry only once afterward', () => {
    const value = profile({ expires_at: new Date(NOW + 2 * DAY_MS).toISOString() })
    mount(value)
    fireEvent.click(screen.getByRole('button', { name: text.close }))
    cleanup(); mount(value)
    moveTo(NOW + DAY_MS)
    expect(screen.queryByRole('region', { name: text.title })).not.toBeInTheDocument()
    moveTo(NOW + 7 * DAY_MS - 1)
    expect(screen.queryByRole('region', { name: text.title })).not.toBeInTheDocument()
    moveTo(NOW + 7 * DAY_MS)
    expect(screen.getByRole('region', { name: text.title })).toHaveTextContent('付费权益已到期')
    cleanup(); mount(value)
    expect(screen.queryByRole('region', { name: text.title })).not.toBeInTheDocument()
  })

  it('keeps cycles separate for each account, profile and renewed expiry', () => {
    mount(); cleanup()
    mount(profile(), 'user-2')
    expect(screen.getByRole('region', { name: text.title })).toBeInTheDocument()
    cleanup(); mount(profile({ id: 'profile-2' }))
    expect(screen.getByRole('region', { name: text.title })).toBeInTheDocument()
    cleanup(); mount(profile({ expires_at: new Date(NOW + 2 * DAY_MS).toISOString() }))
    expect(screen.getByRole('region', { name: text.title })).toBeInTheDocument()
  })

  it('updates the reminder window while the page stays open and keeps trials distinct', () => {
    const value = profile({ kind: 'free_preview', expires_at: null, trial: { id: 'trial-1', starts_at: new Date(NOW - DAY_MS).toISOString(), ends_at: new Date(NOW + 7 * DAY_MS + 60_000).toISOString(), active: true, effective_permission: 'advanced' } })
    mount(value)
    expect(screen.queryByRole('region', { name: text.title })).not.toBeInTheDocument()
    act(() => { vi.advanceTimersByTime(60_000) })
    expect(screen.getByRole('region', { name: text.title })).toHaveTextContent('高级体验将于')
    expect(screen.getByRole('button', { name: text.upgrade })).toBeInTheDocument()
    moveTo(NOW + 8 * DAY_MS)
    expect(screen.getByRole('region', { name: text.title })).toHaveTextContent('高级体验已结束')
  })

  it.each([false, true])('honors another tab dismissal and handles unavailable storage (reads blocked: %s)', (readsBlocked) => {
    const value = profile({ id: 'storage-check' })
    localStorage.setItem(`maatool:profile-expiry-reminder:v2:user-1:${value.id}:${value.expires_at}`, '{invalid')
    mount(value)
    const key = `maatool:profile-expiry-reminder:v2:user-1:${value.id}:${value.expires_at}`
    localStorage.setItem(key, JSON.stringify({ seen: ['week'], snoozedUntil: NOW + 7 * DAY_MS }))
    fireEvent(window, new StorageEvent('storage', { key }))
    expect(screen.queryByRole('region', { name: text.title })).not.toBeInTheDocument()
    cleanup()
    if (readsBlocked) vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    mount(profile({ id: `blocked-storage-${readsBlocked}` }))
    fireEvent.click(screen.getByRole('button', { name: text.close }))
    cleanup(); mount(profile({ id: `blocked-storage-${readsBlocked}` }))
    expect(screen.queryByRole('region', { name: text.title })).not.toBeInTheDocument()
  })

  it('keeps benefits available when redemption is paused', () => {
    features.cdk_redemption = false
    mount()
    expect(screen.queryByRole('button', { name: text.renew })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: text.benefits })).toBeInTheDocument()
  })
})
