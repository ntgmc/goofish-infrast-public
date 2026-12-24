// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { focusManager } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import App from './App'
import { copy } from './copy'
import { notifyFeatureSession } from './lib/feature-session'
import { cloneDefaultPublicContentSettings } from './lib/public-content'
import { computeFeatureAccess, DEFAULT_SITE_FEATURE_SETTINGS } from './lib/site-features'
import type { V2Session } from './pages/v2/OptionsDrawer'

// Keep the real route, feature gate, providers and session. Only replace the dashboard below them.
vi.mock('./pages/v2/V2GuestDashboard', () => ({
  default: ({ session }: { session: V2Session }) => <main>
    <p>{session.user ? `${session.user.id}/${session.activeProfile?.id}` : 'guest'}</p>
    <button type="button" onClick={session.handleLogout}>Logout</button>
  </main>,
}))

const features = '/api/site/features'
const auth = '/api/auth/me'
const explicit = `${auth}?profile_id=p1`
const reads: string[] = []
let account: string | null
let allowed: boolean
let readSession: (url: string) => Promise<Response>

async function sessionResponse(url: string) {
  const id = new URL(url, location.origin).searchParams.get('profile_id') ?? 'default'
  const profile = { id, kind: 'cdk' }
  return Response.json(account ? { user: { id: account }, active_profile: profile, profiles: [profile], workspace: null } : { user: null })
}

beforeEach(() => {
  reads.length = 0
  account = 'a'
  allowed = true
  readSession = sessionResponse
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === features || url.startsWith(auth)) reads.push(url)
    if (url === features) return Response.json({ ...DEFAULT_SITE_FEATURE_SETTINGS, user_id: account,
      features: { ...DEFAULT_SITE_FEATURE_SETTINGS.features, v2: allowed },
      access: { ...computeFeatureAccess(DEFAULT_SITE_FEATURE_SETTINGS), v2: allowed }, gray_features: allowed ? ['v2'] : [] })
    if (url.startsWith(auth)) return readSession(url)
    if (url === '/api/auth/logout') account = null
    if (url === '/api/site/public-content') return Response.json(cloneDefaultPublicContentSettings())
    if (url.startsWith('/api/user/notifications')) return Response.json({ notifications: [], unread_count: 0, next_cursor: null })
    return Response.json({})
  }))
})

afterEach(() => {
  cleanup()
  focusManager.setFocused(undefined)
  localStorage.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function enter(path = '/v2?profile_id=p1') {
  render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>)
}

function refocus() {
  act(() => { focusManager.setFocused(false); focusManager.setFocused(true) })
}

it('keeps the confirmed profile mounted on same-account confirmation and rechecks a real switch and logout', async () => {
  localStorage.setItem('maatool:v2:last-profile:a', 'other')
  enter()
  const first = await screen.findByText('a/p1')
  act(() => notifyFeatureSession('a'))
  expect(screen.getByText('a/p1')).toBe(first)
  expect(reads).toEqual([features, explicit])
  account = 'b'
  act(() => notifyFeatureSession('b'))
  expect(screen.queryByText('a/p1')).toBeNull()
  expect(await screen.findByText('b/p1')).toBeVisible()
  fireEvent.click(screen.getByText('Logout'))
  expect(await screen.findByText('guest')).toBeVisible()
  expect(reads).toEqual([features, explicit, features, explicit, features, explicit])
})

it('opens the account default in one request and keeps another account’s last profile', async () => {
  localStorage.setItem('maatool:v2:default-profile:a', 'p1')
  localStorage.setItem('maatool:v2:last-profile:a', 'p2')
  localStorage.setItem('maatool:v2:last-profile:b', 'p3')
  enter('/v2')
  expect(await screen.findByText('a/p1')).toBeVisible()
  account = 'b'
  refocus()
  expect(await screen.findByText('b/p3')).toBeVisible()
  expect(reads).toEqual([features, explicit, features, `${auth}?profile_id=p3`])
})

it('reads the confirmed account’s remembered profile directly and follows another tab through logout and login', async () => {
  localStorage.setItem('maatool:v2:last-profile:a', 'p2')
  localStorage.setItem('maatool:v2:last-profile:b', 'p3')
  enter('/v2')
  expect(await screen.findByText('a/p2')).toBeVisible()
  account = 'b'
  refocus()
  expect(await screen.findByText('b/p3')).toBeVisible()
  account = null
  refocus()
  expect(await screen.findByText('guest')).toBeVisible()
  account = 'a'
  refocus()
  expect(await screen.findByText('a/p2')).toBeVisible()
  expect(reads).toEqual([features, `${auth}?profile_id=p2`, features, `${auth}?profile_id=p3`, features, auth, features, `${auth}?profile_id=p2`])
})

it('discards a late session after a focus check changes identity and closes the workspace on revocation', async () => {
  let finish!: (response: Response) => void
  const original = await sessionResponse(explicit)
  readSession = () => new Promise(resolve => { finish = resolve })
  enter()
  await waitFor(() => expect(reads).toContain(explicit))
  account = 'b'
  readSession = sessionResponse
  refocus()
  expect(await screen.findByText('b/p1')).toBeVisible()
  await act(async () => finish(original))
  expect(screen.getByText('b/p1')).toBeVisible()
  allowed = false
  refocus()
  expect(await screen.findByRole('heading', { name: copy.features.closed_title })).toBeVisible()
  expect(screen.queryByText('b/p1')).toBeNull()
  expect(reads).toEqual([features, explicit, features, explicit, features])
})

it('retries a failed session read without treating the failure as logout', async () => {
  readSession = async () => { throw new TypeError('offline') }
  enter()
  const retry = await screen.findByRole('button', { name: copy.common.pages_ToolPage_005 })
  expect(screen.queryByText('guest')).toBeNull()
  readSession = sessionResponse
  fireEvent.click(retry)
  expect(await screen.findByText('a/p1')).toBeVisible()
  expect(reads).toEqual([features, explicit, explicit])
})
