// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '../../../test/query-render'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { copy } from '../../../copy'
import Messages from './Messages'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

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
