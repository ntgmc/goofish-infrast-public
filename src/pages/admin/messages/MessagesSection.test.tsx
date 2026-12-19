// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '../../../test/private-query-render'
import userEvent from '@testing-library/user-event'
import MessagesSection from './MessagesSection'

const api = vi.hoisted(() => vi.fn())
vi.mock('../../../lib/admin-api-client', () => ({ adminApiJson: api }))
afterEach(() => { cleanup(); api.mockReset() })

it('requires one explicit test recipient and invalidates confirmation after changing the message', async () => {
  api.mockImplementation(async (_url, options) => options.method === 'POST'
    ? { id: 'preview', recipients: 1, total: 1, excluded: 0, deliveries: [] }
    : { campaigns: [], templates: [], total: 0 })
  const user = userEvent.setup()
  render(<MessagesSection />)
  await user.type(screen.getByLabelText('标题'), '维护通知')
  const body = screen.getByLabelText('正文')
  await user.type(body, '稍后维护')
  await user.click(screen.getByRole('tab', { name: '消息模板' }))
  expect(screen.getByLabelText('正文')).toHaveValue('')
  await user.type(screen.getByLabelText('正文'), '模板正文')
  await user.click(screen.getByRole('tab', { name: '发送消息' }))
  expect(screen.getByLabelText('正文')).toHaveValue('稍后维护')
  await user.click(screen.getByLabelText(/测试发送/))
  const preview = screen.getByRole('button', { name: '预览收件人并核对内容' })
  await user.click(preview)
  expect(await screen.findByRole('alert')).toHaveTextContent('明确指定一个')
  expect(api.mock.calls.some(([, options]) => options.method === 'POST')).toBe(false)
  await user.type(screen.getByLabelText('用户 ID 或邮箱'), 'doctor@example.test')
  await user.click(preview)
  expect(await screen.findByRole('region', { name: '发送确认' })).toHaveFocus()
  expect(screen.getByRole('button', { name: '确认测试发送' })).toBeEnabled()
  await user.type(screen.getByLabelText('正文'), '，请提前保存。')
  expect(screen.queryByRole('button', { name: '确认测试发送' })).not.toBeInTheDocument()
  expect(api.mock.calls.filter(([, options]) => options.method === 'POST')).toHaveLength(1)
})
