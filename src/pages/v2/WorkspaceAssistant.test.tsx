// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '../../test/private-query-render'
import userEvent from '@testing-library/user-event'
import { copy } from '../../copy'
import { CONFIG_PRESETS } from '../../lib/config'
import type { WorkspaceAssistantRequest, SavedWorkspaceAssistantRequest } from '../../lib/workspace-assistant'
import WorkspaceAssistant from './WorkspaceAssistant'

const mocks = vi.hoisted(() => ({ read: vi.fn(), ask: vi.fn(), features: vi.fn() }))
vi.mock('../../lib/workspace-assistant-client', () => ({ readWorkspaceAssistant: mocks.read, askWorkspaceAssistant: mocks.ask }))
vi.mock('../../lib/site-feature-context', () => ({ useSiteFeatures: mocks.features }))
const text = copy.v2.workspaceAssistant
const state = { explanation: null, pending: false, available: true, reason: null, credits: { service: 'comparison', price: '2.00', charge: '2.00', available: '10.00' }, provider: '测试' }
let saved: SavedWorkspaceAssistantRequest | null
const props = {
  task: 'comparison' as const, title: text.comparison, description: text.comparisonHelp, userId: 'u1', profileId: 'p1',
  buildRequest: (question: string): WorkspaceAssistantRequest => ({ task: 'comparison', profile_id: 'p1', question, config: CONFIG_PRESETS['243']!, context: { layout: '2-4-3', schedule: 'maa' } }),
  renderReply: () => <p>可计算的两个方案</p>,
}
beforeEach(() => {
  vi.resetAllMocks(); sessionStorage.clear(); saved = null
  mocks.features.mockReturnValue({ features: { ai_goal_comparison: true } })
  mocks.read.mockImplementation(async () => ({ ...state, request: saved }))
  mocks.ask.mockImplementation(async (request: WorkspaceAssistantRequest) => {
    saved = { request_id: request.request_id!, request, status: 'succeeded', error_code: null, created_at: new Date().toISOString(),
      reply: { status: 'ready', answer: '两个策略', plans: ['current', { layout: 'current', allocation: null, schedule: '8x3', drone: 'lmd' }], goal: { metrics: ['lmd'], priority: 'lmd' } } }
    return { state, reply: saved.reply, request: saved }
  })
})
afterEach(cleanup)

async function ask() {
  const user = userEvent.setup()
  await user.click(screen.getByText(text.comparison, { exact: true }))
  await user.type(screen.getByLabelText(text.question), '比较不开无人机和龙门币策略')
  await user.click(await screen.findByRole('button', { name: copy.balance.paid_action(text.ask, '2') }))
  await screen.findByText('可计算的两个方案')
}

it('restores the paid request and answer after remounting without another provider call', async () => {
  const view = render(<WorkspaceAssistant {...props} />)
  await ask()
  const id = mocks.ask.mock.calls[0][0].request_id
  expect(id).toMatch(/^[0-9a-f-]{36}$/)
  view.unmount()
  render(<WorkspaceAssistant {...props} />)
  expect(await screen.findByText('可计算的两个方案')).toBeInTheDocument()
  expect(screen.getByLabelText(text.question)).toHaveValue('比较不开无人机和龙门币策略')
  expect(mocks.read).toHaveBeenLastCalledWith('p1', 'comparison', expect.any(AbortSignal), id)
  expect(mocks.ask).toHaveBeenCalledTimes(1)
})

it('prepares a delivered answer once without asking the user to copy it into another form', async () => {
  const prepared = vi.fn()
  const view = render(<WorkspaceAssistant {...props} onReply={prepared} />)
  await ask()
  await waitFor(() => expect(prepared).toHaveBeenCalledTimes(1))
  expect(prepared).toHaveBeenCalledWith(saved?.reply, saved?.request_id)
  view.rerender(<WorkspaceAssistant {...props} onReply={prepared} />)
  expect(prepared).toHaveBeenCalledTimes(1)
  expect(mocks.ask).toHaveBeenCalledTimes(1)
})

it('recovers a completed request after losing its response without automatically resubmitting', async () => {
  const complete = mocks.ask.getMockImplementation()!
  mocks.ask.mockImplementationOnce(async (request) => { await complete(request); throw new Error('连接断开') })
  render(<WorkspaceAssistant {...props} />)
  await ask()
  expect(mocks.ask).toHaveBeenCalledTimes(1)
  await waitFor(() => expect(mocks.read.mock.calls.length).toBeGreaterThan(1))
})

it('keeps the original question while choosing a clarification and waits for explicit paid submission', async () => {
  const user = userEvent.setup()
  saved = { request_id: crypto.randomUUID(), request: props.buildRequest('保留无人机配置，比较252和当前布局'), status: 'succeeded', error_code: null, created_at: new Date().toISOString(),
    reply: { status: 'clarify', reason: '请选择252变体', choices: ['252满右', '252左侧缺一', '252全部满级'] } }
  const originalQuestion = saved.request.question
  render(<WorkspaceAssistant {...props} />)
  await user.click(screen.getByText(text.comparison, { exact: true }))
  await user.click(await screen.findByRole('button', { name: '252左侧缺一' }))
  expect(screen.getByLabelText(text.question)).toHaveValue(originalQuestion)
  expect(screen.getByText(text.clarificationSelected('252左侧缺一'))).toBeVisible()
  expect(mocks.ask).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: copy.balance.paid_action(text.ask, '2') }))
  await waitFor(() => expect(mocks.ask).toHaveBeenCalledOnce())
  expect(mocks.ask.mock.calls[0][0]).toMatchObject({ question: originalQuestion, clarification: '252左侧缺一', accepted_points: '2.00' })
})

it('withholds a saved draft after the configuration changes or the feature is revoked', async () => {
  const view = render(<WorkspaceAssistant {...props} />)
  await ask()
  view.rerender(<WorkspaceAssistant {...props} buildRequest={(question) => ({ ...props.buildRequest(question), task: 'comparison', config: CONFIG_PRESETS['333']!, context: { layout: '3-3-3', schedule: 'maa' } })} />)
  expect(screen.queryByText('可计算的两个方案')).not.toBeInTheDocument()
  mocks.features.mockReturnValue({ features: { ai_goal_comparison: false } })
  view.rerender(<WorkspaceAssistant {...props} />)
  expect(screen.queryByText(text.comparison, { exact: true })).not.toBeInTheDocument()
  expect(mocks.ask).toHaveBeenCalledTimes(1)
})
