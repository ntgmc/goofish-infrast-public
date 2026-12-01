// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { copy } from '../../copy'
import ProfileExpiryPreview from './ProfileExpiryPreview'

const mocks = vi.hoisted(() => ({ session: vi.fn() }))
vi.mock('../../lib/admin-api-client', () => ({ adminApiJson: mocks.session, ADMIN_SESSION_EXPIRED_EVENT: 'goofish:admin-session-expired' }))
const text = copy.v2.profileExpiryPreview
const reminder = copy.dashboard.profile_expiry
const storageKey = 'maatool:profile-expiry-reminder:v2:user-1:profile-1:expiry'

beforeEach(() => {
  localStorage.clear()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime('2026-12-01T04:00:00.000Z')
  mocks.session.mockResolvedValue({ user: { username: 'admin' } })
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.resetAllMocks(); vi.restoreAllMocks() })
function mount() { render(<MemoryRouter><ProfileExpiryPreview /></MemoryRouter>) }

it('keeps previews hidden until administrator authorization succeeds', async () => {
  let resolve!: (value: unknown) => void
  mocks.session.mockReturnValue(new Promise((done) => { resolve = done }))
  mount()
  expect(screen.queryByRole('button')).not.toBeInTheDocument()
  await act(async () => resolve({ user: null }))
  expect(screen.queryByRole('button')).not.toBeInTheDocument()
  mocks.session.mockRejectedValue(new Error('offline'))
  fireEvent.focus(window)
  await waitFor(() => expect(mocks.session).toHaveBeenCalledTimes(2))
  expect(screen.queryByRole('button')).not.toBeInTheDocument()
})

it.each([false, true])('previews banners without writing reminder history (trial: %s)', async (trial) => {
  localStorage.setItem(storageKey, 'preserved')
  const save = vi.spyOn(Storage.prototype, 'setItem')
  const fetch = vi.spyOn(window, 'fetch')
  const user = userEvent.setup()
  mount()
  const opener = await screen.findByRole('button', { name: text.upcoming })
  if (trial) await user.selectOptions(screen.getByLabelText(text.type), 'trial')
  for (let run = 0; run < 2; run++) {
    await user.click(opener)
    const banner = screen.getByRole('region', { name: reminder.title })
    expect(banner).toHaveTextContent('2026/12/03 12:00')
    expect(banner).toHaveTextContent(trial ? '高级体验' : '付费权益')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(opener).toHaveFocus()
    await user.click(screen.getByRole('button', { name: reminder.close }))
    expect(screen.queryByRole('region', { name: reminder.title })).not.toBeInTheDocument()
  }
  await user.click(screen.getByRole('button', { name: text.expired }))
  expect(screen.getByRole('region', { name: reminder.title })).toHaveTextContent('已转为免费预览，已有记录保留')
  await user.click(screen.getByRole('button', { name: trial ? reminder.upgrade : reminder.renew }))
  expect(screen.queryByRole('region', { name: reminder.title })).not.toBeInTheDocument()
  expect(save).not.toHaveBeenCalled()
  expect(fetch).not.toHaveBeenCalled()
  expect(localStorage.getItem(storageKey)).toBe('preserved')
})

it('opens the shared feature dialog only on request and returns focus on dismissal', async () => {
  const user = userEvent.setup()
  mount()
  const opener = await screen.findByRole('button', { name: text.feature })
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  for (const action of [reminder.later, reminder.renew_now]) {
    await user.click(opener)
    expect(screen.getByRole('dialog')).toHaveTextContent('此功能需要「示例档案」的付费权益。您的权益已于 2026/11/30 12:00')
    expect(screen.getByRole('dialog')).toHaveTextContent('已有记录不受影响')
    await user.click(screen.getByRole('button', { name: action }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(opener).toHaveFocus()
  }
  await user.click(opener)
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(opener).toHaveFocus()
})

it('closes a preview on administrator expiration and keeps it closed on reauthorization', async () => {
  mount()
  fireEvent.click(await screen.findByRole('button', { name: text.feature }))
  expect(screen.getByRole('dialog')).toBeInTheDocument()
  act(() => window.dispatchEvent(new Event('goofish:admin-session-expired')))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.queryByRole('button')).not.toBeInTheDocument()
  fireEvent.focus(window)
  await screen.findByRole('button', { name: text.feature })
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})
