// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '../../../test/private-query-render'
import userEvent from '@testing-library/user-event'
import { copy } from '../../../copy'
import type { AdminAiPrompts, AiPromptTrial } from '../../../lib/ai-prompts'
import { ApiError } from '../../../lib/api-client'
import { CONFIG_PRESETS } from '../../../lib/config'
import AiPromptsSection from './AiPromptsSection'

const mocks = vi.hoisted(() => ({ api: vi.fn(), features: vi.fn() }))
vi.mock('../../../lib/admin-api-client', () => ({ adminApiJson: mocks.api }))
vi.mock('../../../lib/site-feature-context', () => ({ useSiteFeatures: mocks.features }))
const text = copy.aiPrompts
const prompts = { schedule_explanation: '原排班提示词', comparison: '原对比提示词', cultivation: '原培养提示词', changes: '原摘要提示词' }
const initial: AdminAiPrompts = { prompts, defaults: { ...prompts, schedule_explanation: '默认排班提示词' }, revision: 3, updated_at: null }
const state = { explanation: null, pending: false, available: true, reason: null, provider: '测试', credits: { service: 'schedule_explanation', price: '1.00', charge: '1.00', available: '10.00' } }
const first: AiPromptTrial = { request_id: '11111111-1111-4111-8111-111111111111', task: 'schedule_explanation', profile_id: 'p1', result_id: 'r1', text: '第一轮回答', reply: null,
  item: { id: 'a1', user_id: 'u1', profile_id: 'p1', result_id: 'r1', status: 'succeeded', created_at: '2026-12-05T12:00:00Z', settled_at: null, duration_ms: 1000,
    cost_micro_cny: 100, reserved_micro_cny: 900, cost_basis: 'usage', pricing: null, usage: null, breakdown: null, provider_request_id: null, error_code: null } }
let savedTrial: AiPromptTrial | null

beforeEach(() => {
  vi.resetAllMocks(); sessionStorage.clear(); savedTrial = null
  mocks.features.mockReturnValue({ status: 'ready', userId: 'u1', access: {} })
  mocks.api.mockImplementation(async (url, init) => {
    if (url === '/api/admin/ai-prompts') return init?.method === 'PUT' ? { ...initial, revision: 4, prompts: { ...prompts, [init.json.task]: init.json.prompt } } : initial
    if (url.startsWith('/api/admin/ai-prompt-trial?id=')) return { trial: savedTrial, state }
    if (init?.json?.action === 'prepare') return { user_id: 'u1', sample: init.json.sample, content: '{"layout":243}', input_hash: 'a'.repeat(64), state }
    if (init?.json?.action === 'run') { savedTrial = { ...first, request_id: init.json.request_id }; return { trial: savedTrial, state } }
    return { user: { id: 'u1', email: 'test@example.test' }, profiles: [{ id: 'p1', name: '测试档案' }], results: [{ id: 'r1', name: '测试报告', source: 'generated' }] }
  })
})
afterEach(cleanup)

it('retains drafts across tasks and publication conflicts, requires a reason, and publishes only the selected prompt', async () => {
  const user = userEvent.setup()
  render(<AiPromptsSection />)
  const editor = await screen.findByLabelText(`${text.tasks.schedule_explanation} · ${text.prompt}`)
  fireEvent.change(editor, { target: { value: '新排班提示词' } })
  await user.click(screen.getByLabelText(text.tasks.cultivation))
  fireEvent.change(screen.getByLabelText(`${text.tasks.cultivation} · ${text.prompt}`), { target: { value: '新培养提示词' } })
  await user.click(screen.getByLabelText(new RegExp(text.tasks.schedule_explanation)))
  expect(screen.getByLabelText(`${text.tasks.schedule_explanation} · ${text.prompt}`)).toHaveValue('新排班提示词')
  await user.click(screen.getByRole('button', { name: text.publish }))
  expect(await screen.findByRole('alert')).toHaveTextContent(text.invalid)
  await waitFor(() => expect(screen.getByRole('alert')).toHaveFocus())
  await user.type(screen.getByLabelText(text.reason), '优化输出')
  const original = mocks.api.getMockImplementation()!
  mocks.api.mockImplementationOnce(async () => { throw new ApiError('配置版本冲突', 409, {}, '/api/admin/ai-prompts') })
  await user.click(screen.getByRole('button', { name: text.publish }))
  expect(await screen.findByRole('alert')).toHaveTextContent('配置版本冲突')
  expect(screen.getByLabelText(`${text.tasks.schedule_explanation} · ${text.prompt}`)).toHaveValue('新排班提示词')
  mocks.api.mockImplementation(original)
  await user.click(screen.getByRole('button', { name: text.publish }))
  expect(await screen.findByText(text.published)).toBeInTheDocument()
  expect(mocks.api).toHaveBeenCalledWith('/api/admin/ai-prompts', expect.objectContaining({ json: { task: 'schedule_explanation', prompt: '新排班提示词', expected_revision: 3, reason: '优化输出' } }))
  await user.click(screen.getByLabelText(new RegExp(text.tasks.cultivation)))
  expect(screen.getByLabelText(`${text.tasks.cultivation} · ${text.prompt}`)).toHaveValue('新培养提示词')
})

it('updates prepared reports and request JSON automatically without starting paid runs', async () => {
  const user = userEvent.setup()
  const original = mocks.api.getMockImplementation()!
  mocks.api.mockImplementation(async (url, init) => {
    const value = await original(url, init)
    if (value?.results) return { ...value, results: [...value.results, { id: 'r2', name: '另一份报告', source: 'generated' }] }
    return value
  })
  render(<AiPromptsSection />)
  await user.selectOptions(await screen.findByLabelText(text.profile), 'p1')
  await user.selectOptions(await screen.findByLabelText(text.result), 'r1')
  await screen.findByText(text.prepared)
  await user.selectOptions(screen.getByLabelText(text.result), 'r2')
  expect(screen.queryByRole('button', { name: text.paid_run(text.run, '1') })).not.toBeInTheDocument()
  await screen.findByText(text.prepared)
  const preparations = () => mocks.api.mock.calls.filter(([, init]) => init?.json?.action === 'prepare')
  expect(preparations()[preparations().length - 1][1].json.sample).toMatchObject({ result_id: 'r2' })
  expect(mocks.api.mock.calls.some(([, init]) => init?.json?.action === 'run')).toBe(false)
  await user.click(screen.getByLabelText(text.tasks.comparison))
  await user.selectOptions(await screen.findByLabelText(text.profile), 'p1')
  await screen.findByText(text.prepared)
  fireEvent.change(screen.getByLabelText(text.request), { target: { value: JSON.stringify({ question: '使用新的比较问题', config: CONFIG_PRESETS['252-1'], context: { layout: '2-5-2', schedule: 'maa' } }) } })
  expect(screen.queryByRole('button', { name: text.paid_run(text.run, '1') })).not.toBeInTheDocument()
  await screen.findByText(text.prepared)
  expect(preparations()[preparations().length - 1][1].json.sample).toMatchObject({ question: '使用新的比较问题' })
  expect(mocks.api.mock.calls.some(([, init]) => init?.json?.action === 'run')).toBe(false)
})

it('prepares the selected sample automatically, uses a fresh request ID on an explicit rerun, keeps the successful answer after a failed round and removes revoked content', async () => {
  const user = userEvent.setup()
  const view = render(<AiPromptsSection />)
  await user.selectOptions(await screen.findByLabelText(text.profile), 'p1')
  await user.selectOptions(await screen.findByLabelText(text.result), 'r1')
  expect(await screen.findByText(text.prepared)).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: text.paid_run(text.run, '1') }))
  await waitFor(() => expect(screen.getByRole('region', { name: text.current })).toHaveTextContent('第一轮回答'))
  fireEvent.change(screen.getByLabelText(`${text.tasks.schedule_explanation} · ${text.prompt}`), { target: { value: '修改后的草稿' } })
  const original = mocks.api.getMockImplementation()!
  mocks.api.mockImplementation(async (url, init) => {
    if (init?.json?.action === 'run') { savedTrial = { ...first, request_id: init.json.request_id, text: null, item: { ...first.item, status: 'failed', error_code: 'provider_error' } }; return { trial: savedTrial, state } }
    return original(url, init)
  })
  await user.click(screen.getByRole('button', { name: text.paid_run(text.rerun, '1') }))
  await screen.findByText(text.failed_refund)
  expect(screen.getByRole('region', { name: text.previous })).toHaveTextContent('第一轮回答')
  const runs = mocks.api.mock.calls.filter(([, init]) => init?.json?.action === 'run').map(([, init]) => init.json)
  expect(runs).toHaveLength(2)
  expect(runs[0].request_id).not.toBe(runs[1].request_id)
  expect(runs[1]).toMatchObject({ sample: runs[0].sample, input_hash: runs[0].input_hash, prompt: '修改后的草稿', accepted_points: '1.00' })
  expect(mocks.api.mock.calls.filter(([, init]) => init?.json?.action === 'prepare')).toHaveLength(1)
  await user.click(screen.getByRole('button', { name: text.recover }))
  await waitFor(() => expect(mocks.api.mock.calls.filter(([, init]) => init?.json?.action === 'run')).toHaveLength(2))
  mocks.features.mockReturnValue({ status: 'ready', userId: 'u1', access: { ai_schedule_explanation: false } })
  view.rerender(<AiPromptsSection />)
  expect(screen.queryByRole('region', { name: text.previous })).not.toBeInTheDocument()
  expect(screen.getByText(copy.features.rollout.denied_body)).toBeInTheDocument()
})
