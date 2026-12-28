// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '../../../test/query-render'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { copy } from '../../../copy'
import type { V2Session } from '../OptionsDrawer'
import Inventory from './Inventory'
import { MemoryRouter } from 'react-router'

const mocks = vi.hoisted(() => ({ api: vi.fn(), binding: vi.fn() }))
vi.mock('../../../lib/api-client', () => ({ apiJson: mocks.api, getApiErrorMessage: (error: Error) => error.message }))
vi.mock('../../../lib/site-feature-context', () => ({ useSiteFeatures: () => ({ features: { onboarding_tasks: false } }) }))
vi.mock('../../../components/SklandBindingDialog', () => ({ default: (props: unknown) => { mocks.binding(props); return null } }))

afterEach(() => { cleanup(); vi.resetAllMocks() })

it('distinguishes expired releases from restored and legacy refunds', async () => {
  const events = [{ restored: false, original_expires_at: '2026-07-03T00:00:00Z' }, { restored: true }, {}]
  mocks.api.mockResolvedValue({ stacks: [], capacities: [], recent_events: events.map((metadata, id) => ({
    id: String(id), item_code: 'coupon', event_type: 'refund', created_at: '2026-07-04T00:00:00Z', quantity: 1, metadata,
  })) })
  render(<MemoryRouter><Inventory session={{ user: { id: 'user' }, activeProfile: null, applyAuthPayload: vi.fn() } as unknown as V2Session} onProfiles={vi.fn()} /></MemoryRouter>)
  await userEvent.click(await screen.findByRole('button', { name: copy.v2.inventoryActivity }))
  expect(await screen.findByText(/已解除占用.*08:00.*过期.*未恢复/)).toBeVisible()
  expect(screen.getAllByText(copy.inventory.ledger_refund)).toHaveLength(2)
})

it('carries the lifetime profile name and note from the V2 item form into Skland binding', async () => {
  const stack = { stack_id: 'lifetime_profile_voucher', quantity: 1, permanent: 1, next_expiry_at: null, expiry_buckets: [], actions: ['bind'], item: { code: 'lifetime_profile_voucher', kind: 'license_voucher', name: '终身档案道具', description: '创建终身档案', icon_key: 'placeholder' } }
  mocks.api.mockResolvedValue({ stacks: [stack], capacities: [], recent_events: [] })
  const user = userEvent.setup()
  render(<MemoryRouter><Inventory session={{ user: { id: 'user' }, activeProfile: null, applyAuthPayload: vi.fn() } as unknown as V2Session} onProfiles={vi.fn()} /></MemoryRouter>)
  await user.click(await screen.findByRole('button', { name: /终身档案道具/ }))
  await user.type(screen.getByLabelText(copy.inventory.lifetime_profile_name), '我的主号')
  await user.type(screen.getByLabelText(copy.inventory.lifetime_profile_note), '常用账号')
  await user.click(screen.getByRole('button', { name: copy.inventory.bind_and_use }))
  expect(mocks.binding).toHaveBeenLastCalledWith(expect.objectContaining({ open: true, claimProfileMeta: { displayName: '我的主号', note: '常用账号' } }))
  expect(mocks.api.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
})

it('keeps a failed item use open and reuses its idempotency key when retried from V2', async () => {
  const stack = { stack_id: 'gift', quantity: 2, permanent: 2, next_expiry_at: null, expiry_buckets: [{ quantity: 2, expires_at: null }], actions: ['open'], item: { code: 'gift', kind: 'gift_pack', name: '测试礼包', description: '领取礼包道具', icon_key: 'placeholder' } }
  const requests: Array<{ quantity: number; idempotency_key: string }> = []
  mocks.api.mockImplementation(async (_url: string, options?: { method?: string; json?: typeof requests[number] }) => {
    if (options?.method === 'POST') {
      requests.push(options.json!)
      if (requests.length === 1) throw new Error('请重试')
      return { rewards: [] }
    }
    return { stacks: [stack], capacities: [], recent_events: [] }
  })
  const user = userEvent.setup()
  render(<MemoryRouter><Inventory session={{ user: { id: 'user' }, activeProfile: { id: 'profile-1' }, applyAuthPayload: vi.fn() } as unknown as V2Session} onProfiles={vi.fn()} /></MemoryRouter>)
  await user.click(await screen.findByRole('button', { name: /测试礼包/ }))
  const dialog = within(screen.getByRole('dialog'))
  const quantity = dialog.getByRole('spinbutton', { name: copy.inventory.use_quantity })
  await user.clear(quantity)
  await user.type(quantity, '2')
  await user.click(dialog.getByRole('button', { name: copy.inventory.open }))
  expect(await dialog.findByRole('alert')).toHaveTextContent('请重试')
  expect(quantity).toHaveValue(2)
  await user.click(document.querySelector('[data-slot="dialog-overlay"]')!)
  expect(screen.getByRole('dialog')).toBeVisible()
  expect(quantity).toHaveValue(2)
  await user.click(dialog.getByRole('button', { name: copy.inventory.open }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(requests).toHaveLength(2)
  expect(requests[0].quantity).toBe(2)
  expect(requests[1]).toEqual(requests[0])
  expect(requests[0].idempotency_key).toBeTruthy()
})
