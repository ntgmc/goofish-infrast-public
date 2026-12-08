// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '../../../test/query-render'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { copy } from '../../../copy'
import AddAccount from './AddAccount'
import { Balance } from './Billing'
import { TaskDraftProvider } from '../../../lib/task-drafts'

vi.mock('../../../components/SklandBindingDialog', () => ({ default: () => null }))
vi.mock('../../../lib/site-feature-context', () => ({ useSiteFeatures: () => ({ features: { free_preview: true, cdk_redemption: true } }) }))
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
function Location() { const location = useLocation(); return <output data-testid="location">{location.search}{JSON.stringify(location.state)}</output> }
it('carries a detected credit code to the credit form and waits for explicit redemption', async () => {
  const fetch = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url === '/api/user/cdk/redeem') return Response.json({ error: '请前往积分页兑换。', code: 'cdk_type_mismatch', target: '/tool/balance' }, { status: 409 })
    if (url === '/api/user/balance/redeem') return Response.json({ cdk: { amount: '10.00' } })
    return Response.json({ balance: { available: '0.00' }, transactions: [], next_cursor: null })
  })
  vi.stubGlobal('fetch', fetch)
  const user = userEvent.setup()
  render(<TaskDraftProvider><MemoryRouter initialEntries={['/add?mode=cdk']}><Routes><Route path="/add" element={<AddAccount userId="owner" onAdded={vi.fn()} onInventory={vi.fn()} />} /><Route path="/v2" element={<Balance userId="owner" activeProfileId={null} redemptionEnabled />} /></Routes><Location /></MemoryRouter></TaskDraftProvider>)
  await user.type(screen.getByLabelText('CDK'), 'POINTS-TEST')
  await user.click(screen.getByRole('button', { name: copy.dashboard.pages_tool_dashboard_RedeemSection_015 }))
  await user.click(await screen.findByRole('link', { name: copy.balance.go_to_balance_redeem }))
  expect(await screen.findByLabelText(copy.balance.redeem_placeholder)).toHaveValue('POINTS-TEST')
  expect(screen.getByTestId('location')).toHaveTextContent('?section=balancenull')
  expect(fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
  await user.click(screen.getByRole('button', { name: copy.balance.redeem }))
  await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/user/balance/redeem', expect.objectContaining({ body: expect.stringContaining('POINTS-TEST') })))
})
