// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { copy } from '../../copy'
import ProfileExpiryPreview from './ProfileExpiryPreview'

const mocks = vi.hoisted(() => ({ session: vi.fn() }))
vi.mock('../../lib/admin-api-client', () => ({ adminApiJson: mocks.session, ADMIN_SESSION_EXPIRED_EVENT: 'goofish:admin-session-expired' }))
const text = copy.v2.profileExpiryPreview
const reminder = copy.dashboard.profile_expiry
const storageKey = 'maatool:profile-expiry-prompt:v1:user-1:profile-1:expiry'

beforeEach(() => {
  localStorage.clear()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime('2026-12-01T04:00:00.000Z')
  mocks.session.mockResolvedValue({ user: { username: 'admin' } })
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.resetAllMocks(); vi.restoreAllMocks() })

it('keeps the preview hidden until administrator authorization succeeds', async () => {
  let resolve!: (value: unknown) => void
  mocks.session.mockReturnValue(new Promise((done) => { resolve = done }))
  render(<ProfileExpiryPreview />)
  expect(screen.queryByRole('button')).not.toBeInTheDocument()
  await act(async () => resolve({ user: null }))
  expect(screen.queryByRole('button')).not.toBeInTheDocument()
  mocks.session.mockRejectedValue(new Error('offline'))
  fireEvent.focus(window)
  await waitFor(() => expect(mocks.session).toHaveBeenCalledTimes(2))
  expect(screen.queryByRole('button')).not.toBeInTheDocument()
})

it.each([false, true])('repeats the real reminder dialog and preserves dismissal history (trial: %s)', async (trial) => {
  localStorage.setItem(storageKey, '2026-12-01')
  const save = vi.spyOn(Storage.prototype, 'setItem')
  const fetch = vi.spyOn(window, 'fetch')
  const user = userEvent.setup()
  render(<ProfileExpiryPreview />)
  const opener = await screen.findByRole('button', { name: trial ? text.trial : text.paid })
  for (const close of [reminder.dismiss, reminder.export, reminder.close]) {
    await user.click(opener)
    const dialog = screen.getByRole('dialog', { name: reminder.title })
    expect(dialog).toHaveTextContent(text.profile)
    expect(dialog).toHaveTextContent('2026/12/03 12:00')
    expect(dialog).toHaveTextContent(trial ? '高级版体验' : '付费权益')
    expect(dialog).toHaveTextContent(text.notice)
    expect(dialog).toContainElement(document.activeElement as HTMLElement)
    await user.click(screen.getByRole('button', { name: close }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(opener).toHaveFocus()
  }
  await user.click(opener)
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(opener).toHaveFocus()
  expect(save).not.toHaveBeenCalled()
  expect(fetch).not.toHaveBeenCalled()
  expect(localStorage.getItem(storageKey)).toBe('2026-12-01')
})

it('closes an open preview when administrator authorization expires and stays closed on reauthorization', async () => {
  render(<ProfileExpiryPreview />)
  fireEvent.click(await screen.findByRole('button', { name: text.paid }))
  expect(screen.getByRole('dialog')).toBeInTheDocument()
  act(() => window.dispatchEvent(new Event('goofish:admin-session-expired')))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.queryByRole('button')).not.toBeInTheDocument()
  fireEvent.focus(window)
  await screen.findByRole('button', { name: text.paid })
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})
