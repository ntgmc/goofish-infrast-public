// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '../../test/private-query-render'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import SklandAttendanceSection from './SklandAttendanceSection'

const api = vi.hoisted(() => vi.fn())
vi.mock('../../lib/admin-api-client', () => ({ adminApiJson: api }))
afterEach(cleanup)

it('keeps the reason with the selected UID and distinguishes an accepted retry from a failed refresh', async () => {
  const user = userEvent.setup()
  const rows = ['failed', 'success', 'unknown'].map((state, index) => ({
    user_id: `account-${index}`, email: `user${index}@example.test`, uid: `uid-${index}`, enabled: true, day: { state },
  }))
  api.mockResolvedValueOnce({ rows, total: 3 }).mockResolvedValueOnce({}).mockRejectedValue(new Error('读取失败'))
  render(<MemoryRouter><SklandAttendanceSection canViewUser={false} /></MemoryRouter>)
  const [first, done, last] = await screen.findAllByRole('article')
  expect(done.querySelector('summary')).toBeNull()
  await user.click(first.querySelector('summary')!)
  await user.type(within(first).getByRole('textbox'), '售后复查')
  await user.click(last.querySelector('summary')!)
  expect(within(last).getByRole('textbox')).toHaveValue('')
  await user.click(within(first).getByRole('button', { name: /确认重试 UID uid-0/ }))
  expect(await screen.findByText(/已提交重试。列表刷新失败/)).toBeInTheDocument()
  expect(api.mock.calls.filter(([, options]) => options.method === 'POST').map(([, options]) => options.json))
    .toEqual([{ action: 'retry', reason: '售后复查', uid: 'uid-0', user_id: 'account-0' }])
})
