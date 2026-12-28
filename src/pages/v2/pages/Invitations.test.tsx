// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router'
import userEvent from '@testing-library/user-event'
import { cleanup, render, screen, waitFor } from '../../../test/query-render'
import { copy } from '../../../copy'
import type { V2Session } from '../OptionsDrawer'
import { v2Href } from '../navigation'
import Accounts from './Accounts'

const flags = vi.hoisted(() => ({ invitations: true, registration: true }))
vi.mock('../../../lib/site-feature-context', () => ({ useSiteFeatures: () => ({ features: flags }) }))
const text = copy.v2.invitations
const summary = { can_invite: true, campaign_enabled: true, code: 'ABCDEFGHIJ', code_status: 'active', share_url: '/register?invite=ABCDEFGHIJ',
  reward_preview: { inviter: [], invitee: [] }, stats: { registered: 1, activated: 1, rewarded_invitations: 1 }, daily_limit: { used: 1, limit: 1, remaining: 0 },
  records: [{ id: 'one', invitee_label: '好友甲', registered_at: '2026-12-26T12:00:00Z', status: 'settled', inviter_reward_status: 'granted',
    inviter_rewards: [{ name: '加速券', available: true, quantity: 1, expiry: { mode: 'never' } }] }], next_cursor: 'a+b' }
function mount() {
  const session = { user: { id: 'user' }, cdkProfiles: [], activeProfile: null } as unknown as V2Session
  render(<MemoryRouter initialEntries={[v2Href('/tool/invitations')]}><Accounts session={session} onOpen={vi.fn()} onUpgrade={vi.fn()} /></MemoryRouter>)
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); flags.invitations = flags.registration = true })

it('does not read invitations when disabled even on the former invitation route', () => {
  flags.invitations = false
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  mount()
  expect(screen.queryByText(text.title)).toBeNull()
  expect(fetch).not.toHaveBeenCalled()
})

it.each(['paused', 'ineligible', 'closed', 'adminOnly'] as const)('retains progress without exposing a share link when %s', async state => {
  flags.registration = state !== 'closed'
  vi.stubGlobal('fetch', vi.fn(async url => Response.json(url.includes('registration-settings') ? { invite_code_required: state === 'adminOnly' }
    : { ...summary, can_invite: state !== 'ineligible', campaign_enabled: state !== 'paused' })))
  mount()
  expect(await screen.findByText(text[state])).toBeVisible()
  expect(screen.getByText(/加速券 × 1/)).toBeVisible()
  expect(screen.queryByLabelText(text.link)).toBeNull()
  expect(screen.queryByText(text.rotate)).toBeNull()
})

it('deduplicates pages and only re-reads after a confirmed rotation loses its refresh', async () => {
  const user = userEvent.setup()
  let writes = 0, lost = false
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    if (url.includes('registration-settings')) return Response.json({ invite_code_required: false })
    if (init?.method === 'POST') {
      expect(JSON.parse(init.body)).toEqual({ action: 'rotate' })
      writes++; lost = true
      return Response.json({})
    }
    if (lost) { lost = false; return Response.json({}, { status: 503 }) }
    if (url.includes('?')) {
      expect(url).toContain('cursor=a%2Bb')
      return Response.json({ ...summary, next_cursor: null, records: [...summary.records, { ...summary.records[0], id: 'two', invitee_label: '好友乙' }] })
    }
    return Response.json(summary)
  }))
  mount()
  expect(await screen.findByText(text.limit)).toBeVisible()
  await user.click(screen.getByText(text.more))
  await screen.findByText(/好友乙/)
  expect(screen.getAllByText(/好友甲/)).toHaveLength(1)
  vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true)
  await user.click(screen.getByText(text.rotate))
  expect(writes).toBe(0)
  await user.click(screen.getByText(text.rotate))
  await screen.findByRole('alert')
  expect(screen.queryByLabelText(text.link)).toBeNull()
  await waitFor(() => expect(screen.getByText(text.refresh)).toBeEnabled())
  await user.click(screen.getByText(text.refresh))
  expect(await screen.findByLabelText(text.link)).toHaveValue(`${window.location.origin}${summary.share_url}`)
  expect(writes).toBe(1)
})
