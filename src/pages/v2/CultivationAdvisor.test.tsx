// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router'
import { render } from '../../test/query-render'
import { copy } from '../../copy'
import { DEFAULT_SITE_FEATURES } from '../../lib/site-features'
import CultivationAdvisor from './CultivationAdvisor'

const mocks = vi.hoisted(() => ({ read: vi.fn(), ask: vi.fn(), enabled: false }))
vi.mock('../../lib/workspace-assistant-client', () => ({ readWorkspaceAssistant: mocks.read, askWorkspaceAssistant: mocks.ask }))
vi.mock('../../lib/site-feature-context', () => ({ useSiteFeatures: () => ({ features: { ...DEFAULT_SITE_FEATURES, ai_cultivation_advisor: mocks.enabled } }) }))
const text = copy.v2.workspaceAssistant
const rows = [
  { id: 'a', title: '候选甲', facts: ['材料齐备，培养消耗现有库存', '每日收益 4'] },
  { id: 'b', title: '候选乙', facts: ['缺少材料 2 种', '每日收益 6'] },
]
afterEach(() => { cleanup(); mocks.read.mockReset(); mocks.ask.mockReset(); mocks.enabled = false; sessionStorage.clear() })
function mount() {
  return render(<MemoryRouter><CultivationAdvisor scope={{ userId: 'u', profileId: 'p' }} rows={rows} /></MemoryRouter>)
}

it('compares existing facts and adjusts candidates while the AI service is closed', () => {
  mount()
  fireEvent.click(screen.getByText(text.candidateComparison, { exact: true }))
  expect(screen.getByText(rows[0].facts[0])).toBeVisible()
  expect(screen.getByText(rows[1].facts[1])).toBeVisible()
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: text.cultivationEdit }))
  fireEvent.click(screen.getByRole('checkbox', { name: rows[1].title }))
  fireEvent.click(screen.getByRole('button', { name: text.cultivationDone }))
  expect(screen.queryByText(rows[1].facts[1])).not.toBeInTheDocument()
  expect(mocks.read).not.toHaveBeenCalled()
  expect(mocks.ask).not.toHaveBeenCalled()
})

it('only reads optional AI state when opened and never generates from local comparison', async () => {
  mocks.enabled = true
  mocks.read.mockResolvedValue({ request: null, available: true, pending: false, reason: null, explanation: null,
    provider: '测试服务商', credits: { price: '2.00', charge: '2.00', available: '8.00' } })
  mount()
  fireEvent.click(screen.getByText(text.candidateComparison, { exact: true }))
  expect(mocks.read).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText(text.cultivation, { exact: true }))
  await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(1))
  expect(screen.getByLabelText(text.question)).toBeVisible()
  expect(mocks.ask).not.toHaveBeenCalled()
})
