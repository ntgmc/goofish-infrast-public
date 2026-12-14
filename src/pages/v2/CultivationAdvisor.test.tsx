// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router'
import { render } from '../../test/query-render'
import { copy } from '../../copy'
import { DEFAULT_SITE_FEATURES } from '../../lib/site-features'
import type { SavedWorkspaceAssistantRequest, WorkspaceAssistantRequest } from '../../lib/workspace-assistant'
import CultivationAdvisor from './CultivationAdvisor'

const mocks = vi.hoisted(() => ({ read: vi.fn(), ask: vi.fn(), enabled: true }))
vi.mock('../../lib/workspace-assistant-client', () => ({ readWorkspaceAssistant: mocks.read, askWorkspaceAssistant: mocks.ask }))
vi.mock('../../lib/site-feature-context', () => ({ useSiteFeatures: () => ({ features: { ...DEFAULT_SITE_FEATURES, cultivation_projects: true, ai_cultivation_advisor: mocks.enabled } }) }))
const text = copy.v2.workspaceAssistant
const state = { request: null, available: true, pending: false, reason: null, explanation: null,
  provider: '测试服务商', credits: { service: 'cultivation', price: '2.00', charge: '2.00', available: '8.00' } }
const rows = [
  { id: 'a', title: '候选甲', facts: ['材料齐备，培养消耗现有库存', '每日收益 4'],
    projects: [{ operatorId: 'char_a', elite: 2, level: 90, skill: 1, skillLevel: 7, paused: false, deadline: '' }] },
  { id: 'b', title: '候选乙', facts: ['缺少材料 2 种', '每日收益 6'] },
]
let saved: SavedWorkspaceAssistantRequest | null
beforeEach(() => {
  mocks.enabled = true
  saved = null
  mocks.read.mockImplementation(async () => ({ ...state, request: saved }))
  mocks.ask.mockImplementation(async (request: WorkspaceAssistantRequest) => {
    saved = { request_id: request.request_id!, request, reply: { keys: ['candidate-1'] }, status: 'succeeded', error_code: null, created_at: new Date().toISOString() }
    return { state, reply: saved.reply, request: saved }
  })
})
afterEach(() => { cleanup(); mocks.read.mockReset(); mocks.ask.mockReset(); sessionStorage.clear() })
function mount() {
  return render(<MemoryRouter><CultivationAdvisor scope={{ userId: 'u', profileId: 'p' }} rows={rows} /></MemoryRouter>)
}

it('opens one AI form with candidate names and only reads availability until explicitly submitted', async () => {
  const view = mount()
  expect(view.container.querySelectorAll('details')).toHaveLength(1)
  expect(screen.getByLabelText(text.question)).toBeVisible()
  expect(screen.getByText(rows[0].title)).toBeVisible()
  expect(screen.queryByText(rows[0].facts[0])).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: copy.cultivationProjects.importSuggestion })).not.toBeInTheDocument()
  await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(1))
  expect(mocks.ask).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText(text.question), { target: { value: '优先考虑已经备齐材料的目标' } })
  fireEvent.click(screen.getByRole('button', { name: copy.balance.paid_action(text.ask, '2') }))
  await waitFor(() => expect(mocks.ask).toHaveBeenCalledTimes(1))
  expect(mocks.ask.mock.calls[0][0]).toMatchObject({ task: 'cultivation', accepted_points: '2.00', candidates: rows.map(({ title, facts }, index) => ({ key: `candidate-${index + 1}`, title, facts })) })
  expect(await screen.findByRole('button', { name: copy.cultivationProjects.importSuggestion })).toBeVisible()
})

it('defers the project advisor until opened and restores a submitted question on return', async () => {
  const projects = <MemoryRouter><CultivationAdvisor scope={{ userId: 'u', profileId: 'p' }} rows={rows} defaultOpen={false} /></MemoryRouter>
  const view = render(projects)
  expect(screen.getByLabelText(text.question)).not.toBeVisible()
  expect(mocks.read).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText(text.cultivation))
  const submit = await screen.findByRole('button', { name: copy.balance.paid_action(text.ask, '2') })
  expect(mocks.ask).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText(text.question), { target: { value: '优先现有材料够用的目标' } })
  fireEvent.click(submit)
  await screen.findByRole('heading', { name: text.cultivationResults })
  view.unmount()
  render(projects)
  expect(await screen.findByRole('heading', { name: text.cultivationResults })).toBeVisible()
  expect(mocks.ask).toHaveBeenCalledTimes(1)
})

it('sends only the selected candidates after editing without generating during selection', async () => {
  mount()
  await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(1))
  fireEvent.click(screen.getByRole('button', { name: text.cultivationEdit }))
  fireEvent.click(screen.getByRole('checkbox', { name: rows[1].title }))
  fireEvent.click(screen.getByRole('button', { name: text.cultivationDone }))
  expect(screen.queryByText(rows[1].title)).not.toBeInTheDocument()
  expect(mocks.ask).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText(text.question), { target: { value: '优先材料齐备的目标' } })
  fireEvent.click(screen.getByRole('button', { name: copy.balance.paid_action(text.ask, '2') }))
  await waitFor(() => expect(mocks.ask).toHaveBeenCalledTimes(1))
  expect(mocks.ask.mock.calls[0][0].candidates).toEqual([{ key: 'candidate-1', title: rows[0].title, facts: rows[0].facts }])
})

it('hides the optional assistant while its feature is closed without reading or generating', () => {
  mocks.enabled = false
  const view = mount()
  expect(view.container).toBeEmptyDOMElement()
  expect(mocks.read).not.toHaveBeenCalled()
  expect(mocks.ask).not.toHaveBeenCalled()
})
