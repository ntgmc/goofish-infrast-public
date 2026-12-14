// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '../../../test/query-render'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { v3Wrapper } from '../../../test/interface-version'
import { copy } from '../../../copy'
import Messages from './Messages'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('only shows the empty state after a successful list read', async () => {
  let failed = true
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.includes('/inbox')) return Response.json({ preferences: { system: true, marketing: true, important_only: false }, reminders: [] })
    return failed ? Response.json({ error: 'Temporary failure' }, { status: 503 })
      : Response.json({ notifications: [], unread_count: 0, next_cursor: null })
  })
  const user = userEvent.setup()
  render(<MemoryRouter><Messages userId="user-a" /></MemoryRouter>)
  expect(await screen.findByRole('alert')).toBeVisible()
  expect(screen.queryByText(copy.notifications.inbox.empty)).not.toBeInTheDocument()
  expect(screen.queryByText(copy.notifications.unreadLive(0))).not.toBeInTheDocument()
  failed = false
  await user.click(screen.getByRole('button', { name: copy.notifications.retry }))
  expect(await screen.findByText(copy.notifications.inbox.empty)).toBeVisible()
  expect(screen.queryByText(copy.notifications.inbox.select)).not.toBeInTheDocument()
})

it('retries a failed preference read without reloading a successful notification list', async () => {
  let listReads = 0
  let failed = true
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.includes('/inbox')) return failed ? Response.json({}, { status: 503 })
      : Response.json({ preferences: { system: true, marketing: true, important_only: false }, reminders: [] })
    listReads++
    return Response.json({ notifications: [], unread_count: 0, next_cursor: null })
  })
  const user = userEvent.setup()
  render(<MemoryRouter><Messages userId="user-a" /></MemoryRouter>)
  expect(await screen.findByRole('alert')).toHaveTextContent(copy.notifications.inbox.preferenceError)
  expect(await screen.findByText(copy.notifications.inbox.empty)).toBeVisible()
  failed = false
  await user.click(screen.getByRole('button', { name: copy.notifications.retry }))
  await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  expect(listReads).toBe(1)
})

it('navigates between loaded messages without opening the next message in advance', async () => {
  const stamp = '2026-12-01T00:00:00Z'
  const messages = ['a', 'b'].map(id => ({ id, title: `消息${id}`, body: `内容${id}`, type: 'feedback_update', payload: { kind: 'inbox', event: 'system', ctas: [] }, created_at: stamp, updated_at: id === 'a' ? '2026-12-02T00:00:00Z' : stamp, read_at: stamp, opened_at: stamp }))
  const opened: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.includes('/inbox')) return Response.json({ preferences: {}, reminders: [] })
    const id = new URL(url, 'http://localhost').searchParams.get('id')
    if (id) opened.push(id)
    return Response.json({ notifications: id ? messages.filter(message => message.id === id) : messages, unread_count: 0, next_cursor: null })
  }))
  render(<MemoryRouter initialEntries={['/v2?section=messages&message=a']}><Messages userId="user-a" /></MemoryRouter>, { wrapper: v3Wrapper('3') })
  const next = await screen.findByRole('button', { name: copy.notifications.inbox.next })
  expect(opened).toEqual(['a'])
  await userEvent.click(next)
  await waitFor(() => expect(screen.getByRole('region', { name: copy.notifications.inbox.detail })).toHaveTextContent('内容b'))
  expect(opened).toEqual(['a', 'b'])
  expect(next).toBeDisabled()
})

it.each(['retry', 'refresh'])('recovers a deep-linked detail with %s without repeating reading or archiving writes', async (action) => {
  let detailReads = 0
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    expect(init?.method ?? 'GET').toBe('GET')
    if (url.includes('notifications?id=')) {
      detailReads += 1
      if (detailReads === 1) return Response.json({ error: 'Temporary detail failure' }, { status: 503 })
      return Response.json({ notifications: [{ id: 'outside-list', title: '链接消息', body: '恢复后的详情', type: 'feedback_update', payload: { kind: 'inbox', event: 'system', ctas: [] }, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', read_at: '2026-12-01T00:00:00Z', opened_at: '2026-12-01T00:00:00Z' }], unread_count: 0, next_cursor: null })
    }
    return Response.json(url.includes('/inbox') ? { preferences: { system: true, marketing: true, important_only: false }, reminders: [] } : { notifications: [], unread_count: 0, next_cursor: null })
  })
  vi.stubGlobal('fetch', fetch)
  const user = userEvent.setup()
  render(<MemoryRouter initialEntries={['/v2?section=messages&message=outside-list']}><Messages userId="user-a" /></MemoryRouter>)
  expect(await screen.findByRole('alert')).toHaveTextContent(copy.notifications.loadError)
  await user.click(screen.getByRole('button', { name: action === 'retry' ? copy.notifications.retry : copy.notifications.inbox.refresh }))
  expect(await screen.findByText('恢复后的详情')).toBeVisible()
  await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  expect(detailReads).toBe(2)
})
