// @vitest-environment jsdom
import { useState, type ComponentProps } from 'react'
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '../../test/query-render'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import AuthPage from './AuthPage'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { copy } from '../../copy'
import { MotionPreferenceProvider } from '../../lib/motion-preference'
import { V3ThemeProvider } from '../../test/interface-version'
import { CONFIG_PRESETS, normalizeConfig, validateScheduleConfig } from '../../lib/config'
import { DEFAULT_SITE_FEATURES } from '../../lib/site-features'
import { cloneDefaultPublicContentSettings } from '../../lib/public-content'
import { getSku } from '../../lib/product-catalog'
import { PublicContentProvider } from '../../lib/public-content-context'
import type { OptimizeResult, UserGameAccount, WorkspaceResultHistorySummary } from '../../lib/types'
import type { V2Session } from './OptionsDrawer'
import { SAMPLE_CONFIG, SAMPLE_OPERATORS, SAMPLE_RESULT } from './test-fixtures/sample-252'
import { SAMPLE_CONFIG as DEMO_CONFIG, SAMPLE_OPERATORS as DEMO_OPERATORS } from './sample-result'
import { sectionLabels, toolSections, v2Path, v2SectionFeature } from './navigation'
import { SANITY_PER_LMD, SANITY_PER_PURE_GOLD } from '../../lib/orundum-economy'
import { ApiError } from '../../lib/api-client'
import { FIRST_SCHEDULE_INTENT_KEY } from '../../lib/first-schedule'
import type { ResultDownloadNotice, ResultExportFailure } from '../tool/optimize/useResultDownloads'
import type ManualScheduleEditor from '../../components/result-panel/ManualScheduleEditor'
import { prepareResult } from '../../components/result-panel/formatters'

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  workflow: vi.fn(),
  features: vi.fn(),
  tasks: vi.fn(),
  manual: vi.fn(),
  image: vi.fn(),
  pageVisit: vi.fn(),
}))
vi.mock('../../lib/usage-tracking', () => ({ reportPageVisit: mocks.pageVisit }))
vi.mock('./ScheduleExplanation', () => ({ default: () => null }))
vi.mock('../../lib/admin-api-client', () => ({ adminApiJson: vi.fn(async () => ({ user: null })), ADMIN_SESSION_EXPIRED_EVENT: 'goofish:admin-session-expired' }))
vi.mock('../../components/result-panel/ManualScheduleEditor', () => ({ default: mocks.manual }))
vi.mock('../../components/result-panel/schedule-image', () => ({ downloadScheduleImage: mocks.image }))
vi.mock('../tool/useToolSession', () => ({ useToolSession: mocks.session }))
vi.mock('../tool/optimize/useOptimizeWorkflow', () => ({ useOptimizeWorkflow: mocks.workflow }))
vi.mock('../tool/optimize/useOptimizationTaskCenter', () => ({ useOptimizationTaskCenter: mocks.tasks }))
vi.mock('../../lib/site-feature-context', async (original) => ({
  ...await original<typeof import('../../lib/site-feature-context')>(),
  useSiteFeatures: mocks.features,
}))

import V2Workspace from './V2Page'

// Lazy page imports share the dual-core CI runner with another test worker.
configure({ asyncUtilTimeout: 3_000 })

let session: V2Session
const summary: WorkspaceResultHistorySummary = {
  id: 'saved-result', name: 'My personal schedule', created_at: '2026-10-01T10:00:00Z',
  operator_count: SAMPLE_OPERATORS.length, source: 'generated', archived: false, schedule_mode: 'maa', maa_exportable: true, has_config: true,
}

beforeEach(() => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
  mocks.features.mockReturnValue({ status: 'ready', features: DEFAULT_SITE_FEATURES, retry: vi.fn() })
  mocks.tasks.mockReturnValue({ jobs: [], refresh: vi.fn(), cancel: vi.fn(), busyJobId: null, error: null, notice: null })
  mocks.image.mockReset().mockResolvedValue(undefined)
  mocks.pageVisit.mockReset().mockResolvedValue(undefined)
  session = {
    user: null, profiles: [], announcementUnreadCount: 0, popups: [], setAnnouncementUnreadCount: vi.fn(), activeProfile: null, license: null, workspace: null, configOverride: null,
    authStatus: 'anonymous', cdkProfiles: [], openingProfileId: null, workspaceLoadError: null,
    configSyncStatus: 'idle', eliteOverrides: {}, banner: null,
    retryAuth: vi.fn(), setLicense: vi.fn(), applyAuthPayload: vi.fn(),
    setConfigOverride: vi.fn(), flushConfigSave: vi.fn(async () => true), getSavedWorkspace: () => session.workspace, retryConfigSave: vi.fn(),
    persistWorkspacePatch: vi.fn(async () => undefined), applyWorkspaceSnapshot: vi.fn(),
    handleLogout: vi.fn(), refreshProfileWorkspace: vi.fn().mockResolvedValue(true),
  } as unknown as V2Session
  mocks.session.mockImplementation(() => session)
})

afterEach(() => {
  cleanup()
  window.localStorage.removeItem('maatool-reduce-motion')
  window.localStorage.removeItem('maatool-theme')
  window.localStorage.removeItem('maatool-ui-version')
  window.localStorage.removeItem(FIRST_SCHEDULE_INTENT_KEY)
  window.sessionStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function RouteLocation() {
  const location = useLocation()
  return <span data-testid="route-location" data-pathname={location.pathname}>{location.search}</span>
}

function V2Page() {
  return <Routes><Route path="/login" element={<AuthPage />} /><Route path="/register" element={<AuthPage />} /><Route path="*" element={<V2Workspace />} /></Routes>
}
function mount(path = '/v2', version?: '3-alpha' | '3') {
  window.localStorage.setItem('maatool-reduce-motion', 'true')
  if (version) window.localStorage.setItem('maatool-ui-version', version)
  const page = <MemoryRouter initialEntries={[path]}><V2Page /><RouteLocation /></MemoryRouter>
  return render(version ? <V3ThemeProvider>{page}</V3ThemeProvider> : page, { wrapper: MotionPreferenceProvider })
}

it.each(['new', 'history'] as const)('preserves the support %s action through the guest login redirect', async (view) => {
  const user = userEvent.setup()
  mount('/v2?section=support')
  const link = await screen.findByRole('link', { name: view === 'new' ? copy.feedback.newFeedback : copy.feedback.myFeedback })
  await user.click(link)
  expect(await screen.findByRole('heading', { name: copy.auth.pageTitle })).toBeVisible()
  expect(new URLSearchParams(screen.getByTestId('route-location').textContent!).get('return_to')).toBe(`/v2?feedback=${view}`)
})

it('starts with the tutorial and restores its first step when authentication is cancelled', async () => {
  const user = userEvent.setup()
  mount('/v2')
  await user.click(await screen.findByRole('button', { name: copy.v2.generateMine }))
  const tutorial = await screen.findByRole('region', { name: copy.v2.firstSchedule.title })
  const guide = screen.getByRole('complementary', { name: copy.v2.firstSchedule.title })
  expect(within(guide).getByRole('list').children).toHaveLength(4)
  expect(within(guide).getByRole('progressbar')).toHaveAttribute('value', '0')
  expect(guide.querySelector('[aria-current="step"]')).toHaveTextContent(copy.v2.firstSchedule.login)
  expect(screen.queryByLabelText(copy.auth.components_AuthForm_011)).not.toBeInTheDocument()
  await user.click(within(tutorial).getByRole('link', { name: copy.v2.guestAccount.firstSchedule }))
  await screen.findByRole('heading', { name: copy.auth.pageTitle })
  expect(new URLSearchParams(screen.getByTestId('route-location').textContent!).get('return_to')).toBe('/v2?section=generation')
  await user.click(screen.getByRole('link', { name: copy.auth.backToTask }))
  expect(await screen.findByRole('progressbar', { name: copy.v2.firstSchedule.title })).toHaveAttribute('value', '0')
  expect(screen.getByTestId('route-location')).toHaveTextContent('?section=generation')
  await user.click(screen.getByRole('link', { name: copy.v2.firstSchedule.backToExample }))
  expect(await screen.findByRole('button', { name: copy.v2.generateMine })).toBeVisible()
  expect(screen.getByTestId('route-location').textContent).toBe('')
  expect(session.applyAuthPayload).not.toHaveBeenCalled()
})

it('opens the public tutorial from navigation and preserves it when switching to registration', async () => {
  const user = userEvent.setup()
  mount('/v2?section=tools')
  const navigation = screen.getByRole('navigation', { name: copy.v2.navigation })
  await user.click(within(navigation).getByRole('link', { name: copy.v2.generateMine }))
  const tutorial = await screen.findByRole('region', { name: copy.v2.firstSchedule.title })
  expect(screen.getByTestId('route-location')).toHaveTextContent('?section=generation')
  await user.click(within(tutorial).getByRole('link', { name: copy.v2.guestAccount.firstSchedule }))
  await screen.findByRole('heading', { name: copy.auth.pageTitle })
  await user.click(within(screen.getByRole('group', { name: copy.auth.components_AuthForm_007 })).getByRole('button', { name: copy.auth.components_AuthForm_009 }))
  expect(await screen.findByRole('heading', { name: copy.auth.registerTitle })).toBeVisible()
  expect(screen.getByRole('link', { name: copy.auth.backToTask })).toHaveAttribute('href', '/v2?section=generation')
  await user.click(screen.getByRole('link', { name: copy.auth.backToTask }))
  expect(await screen.findByRole('progressbar', { name: copy.v2.firstSchedule.title })).toBeVisible()
})

it('shows the tutorial before authentication when visiting generation directly', async () => {
  mount('/v2?section=generation')
  expect(await screen.findByRole('heading', { name: copy.v2.firstSchedule.title })).toBeVisible()
  expect(screen.getByRole('progressbar', { name: copy.v2.firstSchedule.title })).toHaveAttribute('value', '0')
  expect(screen.queryByRole('heading', { name: copy.auth.pageTitle })).not.toBeInTheDocument()
})

it('allows a guest to leave authentication after directly visiting protected inventory', async () => {
  const user = userEvent.setup()
  mount('/v2?section=inventory')
  await screen.findByRole('heading', { name: copy.auth.pageTitle })
  expect(screen.getByRole('link', { name: copy.auth.backToTask })).toHaveAttribute('href', '/v2')
  await user.click(screen.getByRole('link', { name: copy.auth.backToTask }))
  expect(await screen.findByRole('button', { name: copy.v2.generateMine })).toBeVisible()
  expect(screen.getByTestId('route-location')).toHaveAttribute('data-pathname', '/v2')
})

it('pauses waiting decorations in the background and clears the page marker on departure', () => {
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const view = mount()
  hidden.mockReturnValue(true)
  fireEvent(document, new Event('visibilitychange'))
  expect(document.documentElement).toHaveAttribute('data-v2-hidden')
  hidden.mockReturnValue(false)
  fireEvent(document, new Event('visibilitychange'))
  expect(document.documentElement).not.toHaveAttribute('data-v2-hidden')
  hidden.mockReturnValue(true)
  fireEvent(document, new Event('visibilitychange'))
  view.unmount()
  expect(document.documentElement).not.toHaveAttribute('data-v2-hidden')
})

it('allows a guest to open the benchmark from navigation and return to the workspace', async () => {
  const user = userEvent.setup()
  mount('/v2')
  const more = screen.getByText(copy.v2.navigationMore)
  more.closest('summary')!.focus()
  await user.keyboard('{ArrowDown}')
  const disclosure = within(more.closest('details')!)
  const support = disclosure.getByRole('group', { name: copy.v2.navigationGroups.support })
  expect(within(support).getByRole('link', { name: sectionLabels.help })).toHaveFocus()
  await user.keyboard('{End}')
  expect(disclosure.getByRole('link', { name: sectionLabels.status })).toHaveFocus()
  await user.keyboard('{Escape}')
  expect(more.closest('details')).not.toHaveAttribute('open')
  expect(more.closest('summary')).toHaveFocus()
  await user.keyboard('{ArrowUp}')
  await user.tab()
  expect(more.closest('details')).not.toHaveAttribute('open')
  await user.click(more)
  await user.click(within(disclosure.getByRole('group', { name: copy.v2.navigationGroups.product })).getByRole('link', { name: copy.siteBenchmark.title }))
  await screen.findByRole('heading', { name: copy.siteBenchmark.headline('MaaTool', 30).join('') }, { timeout: 5_000 })
  expect(screen.getByTestId('route-location')).toHaveAttribute('data-pathname', '/v2/benchmarks')
  expect(mocks.pageVisit.mock.calls).toEqual([['overview'], ['benchmarks']])
  await user.click(screen.getByRole('link', { name: copy.v2.guestNavigation.example }))
  expect(screen.getByTestId('route-location')).toHaveAttribute('data-pathname', '/v2')
  expect(mocks.pageVisit.mock.calls).toEqual([['overview'], ['benchmarks'], ['overview']])
}, 10_000)

it.each([null, '2099-01-01T00:00:00Z'])('lets a first-time guest choose when to read an announcement (deadline %s)', async (popupUntil) => {
  session.popups = [{
    id: 'guest-report', kind: 'popup', active: true, title: '排班实测报告',
    body: '报告摘要。\n\n[查看实测](/v2/benchmarks)\n\n' + '报告正文。\n\n'.repeat(100),
    popup_until: popupUntil, created_at: '2026-10-01T00:00:00Z', updated_at: '2026-10-01T00:00:00Z',
  }]
  const user = userEvent.setup()
  mount('/')
  const notice = await screen.findByRole('region', { name: copy.public.components_AnnouncementBanner_001 })
  expect(within(notice).getByText('排班实测报告')).toBeVisible()
  expect(await screen.findByRole('heading', { name: copy.v2.exampleSchedule })).toBeVisible()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(within(notice).getByRole('link', { name: '查看实测', hidden: true })).not.toBeVisible()
  expect(window.sessionStorage.getItem('maa-announcement-popup-shown')).toBeNull()
  await user.click(within(notice).getByText(copy.public.components_AnnouncementBanner_002))
  expect(within(notice).getByRole('link', { name: '查看实测' })).toBeVisible()
  await user.click(within(notice).getByText(copy.public.components_AnnouncementBanner_003))
  expect(within(notice).getByRole('link', { name: '查看实测', hidden: true })).not.toBeVisible()
  expect(window.localStorage.getItem('maa-announcement-read:guest-report')).toBeNull()
})

it('keeps the global banner first and respects the announcements feature switch', async () => {
  session.popups = [{ id: 'ordinary-report', kind: 'popup', active: true, title: '普通报告', body: '正文', created_at: '', updated_at: '' }]
  session.banner = { id: 'service-banner', kind: 'banner', active: true, title: '服务通知', body: '通知内容', created_at: '', updated_at: '' }
  const view = mount()
  expect(await screen.findByRole('region', { name: copy.public.components_AnnouncementBanner_001 })).toHaveTextContent('服务通知')
  expect(screen.queryByText('普通报告')).not.toBeInTheDocument()
  session.banner = null
  mocks.features.mockReturnValue({ status: 'ready', features: { ...DEFAULT_SITE_FEATURES, announcements: false }, retry: vi.fn() })
  view.rerender(<MemoryRouter><V2Page /></MemoryRouter>)
  expect(screen.queryByRole('region', { name: copy.public.components_AnnouncementBanner_001 })).not.toBeInTheDocument()
})

it.each([false, true])('keeps personal navigation in the account drawer and respects feature availability (mobile: %s)', async (mobile) => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: mobile && ['(max-width: 40rem)', '(max-width: 60rem)'].includes(query), addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  connect()
  mocks.features.mockReturnValue({ status: 'ready', features: { ...DEFAULT_SITE_FEATURES, skland: false, inventory: false }, retry: vi.fn() })
  const user = userEvent.setup()
  mount('/v2?profile_id=profile-1')
  const navigation = within(await screen.findByRole('navigation', { name: copy.v2.navigation }))
  expect(navigation.queryByRole('button', { name: copy.v2.settings })).not.toBeInTheDocument()
  const opener = screen.getByRole('button', { name: session.activeProfile!.display_name })
  expect(opener).toHaveAttribute('aria-haspopup', 'dialog')
  expect(opener).toHaveAttribute('aria-expanded', 'false')
  await user.click(opener)
  expect(opener).toHaveAttribute('aria-expanded', 'true')
  const dialog = within(await screen.findByRole('dialog'))
  expect(dialog.queryByRole('button', { name: copy.inventory.nav })).not.toBeInTheDocument()
  expect(dialog.queryByRole('button', { name: copy.skland.title })).not.toBeInTheDocument()
  expect(dialog.getByRole('button', { name: copy.v2.settings })).toBeVisible()
  expect(dialog.getByRole('button', { name: copy.balance.nav })).toBeVisible()
  await dismissDrawer(user)
  await waitFor(() => expect(opener).toHaveFocus())
  await user.click(opener)
  await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: copy.v2.manageProfiles }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  await waitFor(() => expect(screen.getByTestId('route-location')).toHaveTextContent('section=profiles&profile_id=profile-1'))
  expect(opener).toHaveAttribute('aria-expanded', 'false')
  expect(screen.getByRole('link', { name: copy.balance.nav })).toHaveAttribute('href', '/v2?section=balance&profile_id=profile-1')
  const location = within(screen.getByRole('navigation', { name: copy.v2.topbar.location }))
  expect(location.getByText(sectionLabels.profiles)).toHaveAttribute('aria-current', 'page')
  await user.click(location.getByRole('link', { name: copy.v2.workspace }))
  await waitFor(() => expect(screen.getByTestId('route-location')).toHaveTextContent('profile_id=profile-1'))
  expect(location.getByText(sectionLabels.overview)).toHaveAttribute('aria-current', 'page')
  if (mobile) await user.click(screen.getByRole('button', { name: copy.v2.topbar.more }))
  const taskCenter = screen.getByRole('button', { name: copy.optimize.pages_tool_optimize_OptimizationTaskCenter_033 })
  await user.click(taskCenter)
  expect(await screen.findByRole('dialog', { name: copy.optimize.pages_tool_optimize_OptimizationTaskCenter_001 })).toContainElement(document.activeElement as HTMLElement)
  await user.keyboard('{Escape}')
  await waitFor(() => expect(taskCenter).toHaveFocus())
  if (mobile) {
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.getByRole('button', { name: copy.v2.topbar.more })).toHaveFocus())
    expect(screen.queryByRole('dialog', { name: copy.v2.topbar.actions })).not.toBeInTheDocument()
  }
  const fetch = vi.spyOn(globalThis, 'fetch')
  await user.click(opener)
  await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: copy.balance.nav }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(screen.getByTestId('route-location')).toHaveTextContent('section=balance&profile_id=profile-1')
  expect(await screen.findByText(copy.balance.unavailable)).toBeVisible()
  expect(fetch.mock.calls.some(([url]) => String(url).startsWith('/api/user/balance'))).toBe(false)
})

it('closes mobile navigation with Escape and restores the menu trigger', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 60rem)', addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  const user = userEvent.setup()
  mount()
  const opener = screen.getByRole('button', { name: copy.v2.menu })
  await user.click(opener)
  const navigation = screen.getByRole('dialog', { name: copy.v2.navigation })
  expect(navigation).toContainElement(document.activeElement as HTMLElement)
  expect(screen.getByRole('main', { hidden: true }).closest('.v2-workspace')).toHaveAttribute('inert')
  expect(document.documentElement.style.overflow).toBe('hidden')
  expect(within(navigation).getByRole('button', { name: copy.v2.sidebar.close })).toHaveFocus()
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('dialog', { name: copy.v2.navigation })).not.toBeInTheDocument()
  expect(opener).toHaveFocus()
  expect(screen.getByRole('main').closest('.v2-workspace')).not.toHaveAttribute('inert')
  expect(document.documentElement.style.overflow).not.toBe('hidden')
})

it.each(toolSections)('mounts the guest tool %s only when its audience permits it', async section => {
  const key = v2SectionFeature(section)
  if (key) {
    mocks.features.mockReturnValue({ status: 'ready', features: DEFAULT_SITE_FEATURES, access: { [key]: false }, retry: vi.fn() })
    const denied = mount(v2Path(section))
    expect(await screen.findByText(copy.features.rollout.denied_body)).toBeVisible()
    denied.unmount()
  }
  mocks.features.mockReturnValue({ status: 'ready', features: DEFAULT_SITE_FEATURES, access: { building_rating_radar: false }, retry: vi.fn() })
  mount(v2Path(section))
  await waitFor(() => {
    const pages = document.querySelectorAll('.v2-feature-content .v2-section-body:not([hidden])')
    expect(pages).toHaveLength(section === 'building-ratings' ? 1 : 2)
    const destination = pages[pages.length - 1]!
    expect(destination.querySelector('.v2-section-loading-region')).toBeNull()
    expect(destination.textContent?.trim()).toBeTruthy()
    expect(screen.queryByText(copy.features.rollout.denied_body)).toBeNull()
  })
})

it('limits V3 jump links to available pages and changes tools from the detail header', async () => {
  window.localStorage.setItem('maatool-ui-version', '3')
  mocks.features.mockReturnValue({ status: 'ready', features: DEFAULT_SITE_FEATURES, access: { cultivation_plan: false }, retry: vi.fn() })
  render(<V3ThemeProvider><MemoryRouter initialEntries={['/v2?section=tools']}><V2Page /><RouteLocation /></MemoryRouter></V3ThemeProvider>, { wrapper: MotionPreferenceProvider })
  const nav = await screen.findByRole('navigation', { name: copy.v2.navigation })
  const jump = within(nav).getByRole('searchbox', { name: copy.v2.jump })
  fireEvent.change(jump, { target: { value: sectionLabels.cultivation } })
  expect(within(nav).queryByRole('link', { name: sectionLabels.cultivation })).toBeNull()
  fireEvent.change(jump, { target: { value: sectionLabels['material-demand'] } })
  fireEvent.keyDown(jump, { key: 'Enter' })
  const menu = await screen.findByRole('button', { name: copy.v2.switchTool })
  await userEvent.click(menu)
  expect(screen.queryByRole('menuitem', { name: sectionLabels.cultivation })).toBeNull()
  await userEvent.click(screen.getByRole('menuitem', { name: sectionLabels['manual-tool'] }))
  expect(screen.getByTestId('route-location')).toHaveTextContent('section=manual-tool')
})

it('opens material demand charts from the V2 tools directory without an account', async () => {
  mount('/v2?section=tools')
  await userEvent.click(await screen.findByRole('link', { name: /材料需求趋势/ }))
  const chart = await screen.findByRole('slider', { name: /固源岩组的材料需求趋势/ }, { timeout: 5_000 })
  expect(screen.getByTestId('route-location')).toHaveTextContent('section=material-demand')
  expect(screen.getAllByRole('button', { name: /^查看.+详细趋势$/ })).toHaveLength(21)
  const before = chart.getAttribute('aria-valuenow')
  fireEvent.keyDown(chart, { key: 'ArrowLeft' })
  expect(Number(chart.getAttribute('aria-valuenow'))).toBe(Number(before) - 1)
  expect(screen.getByRole('button', { name: '下载全部材料月度 CSV', hidden: true })).not.toBeVisible()
}, 10_000)

it.each(['/#release-v2.0.1016', '/v2#release-v2.0.1016'])('opens the changelog from a version anchor at %s', async (path) => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
    releases: [{ id: 'v2.0.1016', version: '2.0.1016', displayVersion: 'v2.0.1016', releasedAt: '2026-10-11', kind: 'release', sections: [] }],
    page: 1, pageSize: 10, total: 1,
  }), { headers: { 'Content-Type': 'application/json' } }))
  mount(path)
  await screen.findByRole('heading', { name: 'v2.0.1016' }, { timeout: 3000 })
  expect(screen.getByRole('region', { name: copy.v2.updates })).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: /v2.0.1016/ }))
  expect(screen.getByTestId('route-location')).toHaveTextContent('?section=updates&page=1')
  expect(screen.getByRole('heading', { name: 'v2.0.1016' })).toBeInTheDocument()
})

async function dismissDrawer(user: ReturnType<typeof userEvent.setup>) {
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
}

it.each(['/#announcement-popup-21', '/v2#announcement-popup-21'])('opens announcements from an announcement anchor at %s without the popup feed', async (path) => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
    announcements: [{ announcement: {
      id: 'popup-21', kind: 'popup', active: true, title: '目标公告', body: '定位正文',
      created_at: '2026-10-01T00:00:00Z', updated_at: '2026-10-01T00:00:00Z',
    }, read_at: null }], page: 3, pageSize: 10, total: 21,
  }), { headers: { 'Content-Type': 'application/json' } }))
  mount(path)
  await screen.findByRole('heading', { name: '目标公告' }, { timeout: 3000 })
  expect(screen.getByRole('region', { name: copy.v2.announcements })).toBeVisible()
  expect(mocks.session).toHaveBeenCalledWith(null, true, false)
  await waitFor(() => expect(screen.getByTestId('route-location')).toHaveTextContent('?section=announcements&page=3'))
})

function connect() {
  const profile = {
    id: 'profile-1', kind: 'cdk', permission: 'ultimate', display_name: 'My Doctor',
    status: 'active', cdk_order_hash: 'profile-order',
  } as UserGameAccount
  session = {
    ...session,
    authStatus: 'authenticated',
    user: { id: 'user-1', email: 'doctor@example.test' } as V2Session['user'],
    activeProfile: profile, cdkProfiles: [profile], profiles: [profile], announcementUnreadCount: 0, popups: [], setAnnouncementUnreadCount: vi.fn(),
    license: { version: 2, order_hash: 'order', operators: SAMPLE_OPERATORS, config: SAMPLE_CONFIG, issued_at: '', sig: '' },
  }
  const workflow = {
    queries: {
      profile,
      savedConfigs: [],
      archivedResults: [],
      itemBalances: {} as Partial<Record<import('../../lib/inventory-contracts').SystemItemCode, number>>,
      userCanExportMaaWithoutCoupon: true,
      inventoryLoaded: true,
      inventoryError: null as string | null,
      latestWorkspaceResult: summary,
      permission: 'ultimate',
      userCanEditConfig: true,
      userCanUseIntermediateAutoConfig: true,
      userCanUseUpgradeFeatures: true,
      userCanUseScenarioLab: true,
      userCanViewFullData: true,
      userCanDownloadFullResult: true,
      resultHistory: [summary],
      isRestrictedPreview: false,
      billingQuote: null as { charge: string; available: string; tier: number | null; sufficient: boolean } | null,
      billingQuoteLoading: false,
      billingQuoteError: null as string | null,
    },
    commands: {
      handleViewHistory: vi.fn(async () => undefined),
      updateConfig: vi.fn(),
      handleGenerate: vi.fn(async () => undefined),
      handleDownloadMAA: vi.fn(),
      downloadMaaResult: vi.fn(),
      downloadFullResult: vi.fn(),
      refreshInventory: vi.fn(async () => undefined),
      handleDownloadFullResult: vi.fn(),
      refreshBillingQuote: vi.fn(async () => undefined),
    },
    state: {
      suggestions: [],
      currentResult: null as OptimizeResult | null,
      finalResult: null,
      historyItem: { result: SAMPLE_RESULT },
      activeConfig: SAMPLE_CONFIG,
      mergedOperators: SAMPLE_OPERATORS,
      loading: false,
      progress: null as import('../../components/ScheduleProgress').ScheduleProgressState | null,
    },
    view: {
      configDiffRows: [],
      resultConfigChanged: false,
      configValidation: { ok: true } as ReturnType<typeof validateScheduleConfig>,
      configPresetLabel: '2-5-2',
      hasResult: true,
      resultIsCurrent: false,
      workspaceError: null,
      inlineError: null,
      workspaceNotice: null,
      declarationDialog: null,
      exportFailure: null as ResultExportFailure | null,
      downloadNotice: null as ResultDownloadNotice | null,
      configToast: null as { message: string } | null,
    },
  }
  mocks.workflow.mockImplementation(() => workflow)
  return workflow
}

it('shows the full-page connection error when a result view cannot load', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  connect()
  mocks.manual.mockImplementation(() => { throw new TypeError('Failed to fetch dynamically imported module: /assets/ManualScheduleEditor.js') })
  try {
    mount('/v2?profile_id=profile-1')
    await userEvent.click(screen.getByRole('button', { name: copy.v2.manualTab }))
    const error = await screen.findByRole('alert')
    expect(error).toHaveTextContent(copy.common.pageLoadFailed)
    expect(error.closest('main')).toHaveClass('v2-loading-screen')
    expect(screen.getByRole('button', { name: '重新加载' })).toBeVisible()
    expect(screen.getByRole('link', { name: sectionLabels.status })).toBeVisible()
    expect(screen.queryByText(copy.inventory.result_data_incompatible)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '下载完整计算数据' })).not.toBeInTheDocument()
  } finally {
    mocks.manual.mockReset()
  }
})

it('opens the Skland data page with partial game data and keeps unsupported resources unavailable', async () => {
  connect()
  session.activeProfile!.skland_binding = { uid: 'skland-uid', credential_status: 'available' } as NonNullable<UserGameAccount['skland_binding']>
  const fetchedAt = new Date().toISOString()
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => Response.json(String(url).includes('/skland/snapshot') ? {
    uid: 'skland-uid', version: 'skland-page-test', retryAt: null,
    game: { fetchedAt, state: 'fresh', error: null, data: { currentTs: 0,
      player: { name: '测试博士', level: 120, mainStage: null, dataAt: null, lastOnline: null, operators: 200, skins: 0, furniture: null, sanity: { current: 0, max: 135 } },
      routine: { daily: null, weekly: null }, recruit: null, building: null } },
    inventory: { fetchedAt: null, state: 'unavailable', items: null, lmd: null, exp: null, error: '背包读取失败' },
  } : String(url).includes('/skland/attendance') ? { uid: 'skland-uid', settings: null, today: null, history: [], eligible: false, available: false, reason: '签到服务暂未开放。', execution_profile: null, next_at: null, retry_after: null } : { notifications: [], unread_count: 0, next_cursor: null }))
  const user = userEvent.setup()
  mount('/v2?section=skland&profile_id=profile-1')
  await screen.findByRole('heading', { name: /测试博士/ })
  expect(screen.getByRole('tab', { name: copy.skland.overview })).toHaveAttribute('aria-selected', 'true')
  expect(screen.getByText('0 / 135')).toBeInTheDocument()
  expect(fetch.mock.calls.some(([url, init]) => url === '/api/user/skland/snapshot/refresh' && init?.method === 'POST')).toBe(true)
  await user.click(screen.getByRole('tab', { name: copy.skland.backpack }))
  expect(await screen.findByText(copy.skland.noInventory)).toBeVisible()
  await user.click(screen.getByRole('tab', { name: copy.skland.infrastructure }))
  expect(await screen.findByText(copy.skland.noBuilding)).toBeVisible()
})

describe('V2 results-first workspace', () => {
  it('continues from the homepage through login and account setup to generation without submitting early', async () => {
    const guest = session
    const workflow = connect()
    const readySession = session
    workflow.queries.latestWorkspaceResult = null as unknown as typeof summary
    workflow.state.historyItem = null as unknown as typeof workflow.state.historyItem
    workflow.view.hasResult = false
    session = guest
    const loginPayload = { user: readySession.user!, profiles: [], active_profile: null, workspace: null }
    const accountPayload = { ...loginPayload, profiles: readySession.profiles, active_profile: readySession.activeProfile,
      workspace: { profile_id: 'profile-1', operators: null, config: null, elite_overrides: {}, latest_result: null,
        saved_configs: [], result_history: [], archived_results: [], result_history_next_cursor: null,
        archived_results_next_cursor: null, free_schedule_entitlement: null, updated_at: null } }
    vi.mocked(session.applyAuthPayload).mockImplementation((payload) => {
      if (!payload) return
      session = { ...session, ...payload, activeProfile: payload.active_profile, authStatus: 'authenticated', cdkProfiles: payload.profiles,
        license: payload.workspace?.operators && payload.workspace.config ? readySession.license : null }
    })
    vi.mocked(session.persistWorkspacePatch).mockImplementation(async (patch) => {
      const workspace = { ...accountPayload.workspace, ...patch }
      session = { ...session, workspace, license: readySession.license }
      return { ...accountPayload, workspace }
    })
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => new Response(JSON.stringify(
      String(url) === '/api/auth/login' ? loginPayload
        : String(url) === '/api/user/cdk/redeem' ? { redemption_type: 'profile', auth: accountPayload }
          : { notifications: [], unread_count: 0, next_cursor: null },
    ), { headers: { 'Content-Type': 'application/json' } }))
    const user = userEvent.setup()
    let page = mount('/')
    await user.click(screen.getByRole('button', { name: copy.v2.generateMine }))
    expect(await screen.findByRole('progressbar', { name: copy.v2.firstSchedule.title })).toHaveAttribute('value', '0')
    await user.click(within(screen.getByRole('region', { name: copy.v2.firstSchedule.title })).getByRole('link', { name: copy.v2.guestAccount.firstSchedule }))
    const login = await screen.findByRole('heading', { name: copy.auth.pageTitle })
    const guide = () => screen.getByRole('complementary', { name: copy.v2.firstSchedule.title })
    expect(screen.getByTestId('route-location')).toHaveAttribute('data-pathname', '/login')
    expect(window.localStorage.getItem(FIRST_SCHEDULE_INTENT_KEY)).toBe('true')
    const form = within(login.closest('section')!)
    fireEvent.change(form.getByLabelText(copy.auth.components_AuthForm_011), { target: { value: 'doctor@example.test' } })
    fireEvent.change(form.getByLabelText(copy.auth.components_AuthForm_012), { target: { value: 'password123' } })
    await user.click(form.getAllByRole('button', { name: copy.auth.components_AuthForm_020 }).find((button) => button.getAttribute('type') === 'submit')!)
    await waitFor(() => expect(session.applyAuthPayload).toHaveBeenCalledWith(loginPayload))
    page.rerender(<MemoryRouter initialEntries={['/']}><V2Page /><RouteLocation /></MemoryRouter>)
    expect(screen.getByTestId('route-location')).toHaveTextContent('section=generation')
    expect(guide().querySelector('[aria-current="step"]')).toHaveTextContent(copy.v2.firstSchedule.import)
    // Cold imports of the lazy account and generation pages can exceed the default 1s wait in CI.
    expect(await screen.findByRole('button', { name: copy.v2.firstSchedule.importAction }, { timeout: 5_000 })).toBeVisible()
    expect(screen.getByText(copy.v2.accountCreation.freeDescription)).toBeVisible()
    await user.click(screen.getByText(copy.v2.firstSchedule.accountOptions))
    await user.click(await screen.findByRole('button', { name: copy.v2.accountCreation.cdkTitle }))
    expect(fetch.mock.calls.some(([url]) => String(url).includes('/personal-use-declaration'))).toBe(false)
    fireEvent.change(screen.getByRole('textbox', { name: 'CDK' }), { target: { value: 'MAA-FIRST-ACCOUNT' } })
    await user.click(screen.getByRole('button', { name: copy.dashboard.pages_tool_dashboard_RedeemSection_015 }))
    await waitFor(() => expect(session.applyAuthPayload).toHaveBeenCalledWith(accountPayload))
    page.rerender(<MemoryRouter initialEntries={['/']}><V2Page /><RouteLocation /></MemoryRouter>)
    await screen.findByText(copy.v2.generationImport)
    await user.click(screen.getByRole('button', { name: copy.public.pages_LandingPage_001 }))
    await user.upload(await screen.findByLabelText(copy.v2.uploadMaa, { selector: 'input' }), new File([JSON.stringify(SAMPLE_OPERATORS)], 'operators.json', { type: 'application/json' }))
    await waitFor(() => expect(session.persistWorkspacePatch).toHaveBeenCalledWith(expect.objectContaining({ operators: SAMPLE_OPERATORS, config: expect.objectContaining({ layout: DEMO_CONFIG.layout }) })))
    page.rerender(<MemoryRouter initialEntries={['/']}><V2Page /><RouteLocation /></MemoryRouter>)
    await screen.findByText(copy.v2.firstSchedule.configTitle, {}, { timeout: 5_000 })
    expect(guide().querySelector('[aria-current="step"]')).toHaveTextContent(copy.v2.firstSchedule.config)
    expect(screen.queryByRole('button', { name: copy.v2.execute })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: copy.v2.firstSchedule.configAction }))
    vi.mocked(session.flushConfigSave).mockResolvedValueOnce(false)
    await user.click(screen.getByRole('button', { name: copy.v2.firstSchedule.confirmConfig }))
    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent(copy.v2.firstSchedule.configFailed)
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: copy.v2.firstSchedule.confirmConfig }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await screen.findByText(copy.v2.prepare)
    expect(guide().querySelector('[aria-current="step"]')).toHaveTextContent(copy.v2.firstSchedule.generate)
    page.unmount()
    // Server snapshots may return the same configuration with a different key order.
    workflow.state.activeConfig = normalizeConfig(Object.fromEntries(Object.entries(SAMPLE_CONFIG).reverse()) as typeof SAMPLE_CONFIG)
    page = mount('/v2?section=generation&profile_id=profile-1')
    await screen.findByText(copy.v2.prepare)
    expect(guide().querySelector('[aria-current="step"]')).toHaveTextContent(copy.v2.firstSchedule.generate)
    expect(screen.getByTestId('route-location')).toHaveTextContent('section=generation&profile_id=profile-1')
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
    expect(fetch.mock.calls.some(([url]) => String(url).includes('/api/optimization/jobs'))).toBe(false)
    await user.click(screen.getByRole('button', { name: copy.v2.execute }))
    await waitFor(() => expect(workflow.commands.handleGenerate).toHaveBeenCalledOnce())
    workflow.state.currentResult = SAMPLE_RESULT
    workflow.view.hasResult = true
    page.rerender(<MemoryRouter initialEntries={['/']}><V2Page /><RouteLocation /></MemoryRouter>)
    expect(screen.queryByRole('complementary', { name: copy.v2.firstSchedule.title })).not.toBeInTheDocument()
    expect(window.localStorage.getItem(FIRST_SCHEDULE_INTENT_KEY)).toBeNull()
  }, 15_000)

  it.each(['252', '252-1', '252-full'])('uses fixed production counts when switching a custom comparison draft to %s', async (layout) => {
    connect()
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      tasks: [], notifications: [], unread_count: 0, next_cursor: null,
    }), { headers: { 'Content-Type': 'application/json' } }))
    const user = userEvent.setup()
    mount('/v2?section=lab&profile_id=profile-1')
    const layoutSelect = await screen.findByRole('combobox', { name: copy.v2.comparison.layout })
    const orundum = screen.getByRole('combobox', { name: copy.v2.comparison.productCount('合成玉') })
    const shard = screen.getByRole('combobox', { name: copy.v2.comparison.productCount('源石碎片') })
    const gold = screen.getByRole('combobox', { name: copy.v2.comparison.productCount('赤金') })
    await user.selectOptions(orundum, '1')
    await user.selectOptions(shard, '1')
    await user.selectOptions(gold, '1')

    await user.selectOptions(layoutSelect, layout)
    expect(orundum).toBeDisabled()
    expect(shard).toBeDisabled()
    expect(gold).toBeDisabled()
    expect(orundum).toHaveValue('0')
    expect(shard).toHaveValue('0')
    expect(gold).toHaveValue('2')
    await user.click(screen.getByRole('button', { name: copy.v2.comparison.addPlan }))
    const stored = JSON.parse(window.sessionStorage.getItem('maa:scenario-lab:v2:profile-1')!)
    expect(stored.factors.layouts.find((entry: { layout: string }) => entry.layout === layout)?.plans).toEqual([{
      trading: { lmd: 2, orundum: 0 },
      manufacturing: { pureGold: 2, battleRecord: 3, originiumShard: 0 },
    }])

    await user.selectOptions(layoutSelect, '243')
    for (const select of [orundum, shard, gold]) {
      expect(select).toBeEnabled()
      expect(select).toHaveValue('1')
    }
  })

  it('lists historical comparisons and opens them in place without submitting another calculation', async () => {
    connect()
    const refresh = vi.fn(async () => undefined)
    const loadMore = vi.fn(async () => undefined)
    const job = { id: 'historical-comparison', kind: 'scenario_comparison', status: 'succeeded', resultAvailable: true,
      timestamps: { submittedAt: '2026-10-01T09:00:00Z', finishedAt: '2026-10-01T10:00:00Z' } }
    mocks.tasks.mockReturnValue({ jobs: [job, { ...job, id: 'unavailable-comparison', resultAvailable: false },
      { ...job, id: 'schedule', kind: 'schedule' }, { ...job, id: 'queued-comparison', status: 'queued' }],
    refresh, loadMore, hasMore: true, loading: false, error: null, notice: null })
    const historicalResult = {
      kind: 'scenario_comparison', scenarioCount: 0, screeningCount: 0, verifiedCount: 0, failedCount: 0,
      rawCombinationCount: 0, skipped: [], points: [], frontierScenarioIds: [], warnings: ['已恢复历史对比'],
      frontierBasis: 'fast_top_3_per_actual_operation_cost_then_layout_aware_verification',
      buildMeta: SAMPLE_RESULT.build_meta,
    }
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      return new Response(JSON.stringify(url.includes('/api/optimization/jobs/historical-comparison')
        ? { ...job, result: historicalResult }
        : { tasks: [], notifications: [], unread_count: 0, next_cursor: null }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    mount('/v2?section=lab&profile_id=profile-1')
    const history = within(await screen.findByRole('region', { name: copy.v2.comparison.historyTitle }))
    const viewButtons = history.getAllByRole('button', { name: copy.optimize.pages_tool_optimize_OptimizationTaskCenter_037 })
    expect(viewButtons).toHaveLength(2)
    expect(viewButtons[1]).toBeDisabled()
    await userEvent.click(viewButtons[0])
    expect(await screen.findByText('已恢复历史对比')).toBeVisible()
    expect(fetch).toHaveBeenCalledWith('/api/optimization/jobs/historical-comparison', expect.any(Object))
    expect(fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
    expect(screen.getByTestId('route-location')).toHaveTextContent('section=lab')
    await userEvent.click(history.getByRole('button', { name: copy.optimize.pages_tool_optimize_OptimizationTaskCenter_003 }))
    await userEvent.click(history.getByRole('button', { name: copy.optimize.pages_tool_optimize_result_history_load_more }))
    expect(refresh).toHaveBeenCalledOnce()
    expect(loadMore).toHaveBeenCalledOnce()
  })

  it('waits for service and login restoration before showing a confirmed guest example', async () => {
    session.authStatus = 'loading'
    mocks.features.mockReturnValue({ status: 'loading', features: DEFAULT_SITE_FEATURES, retry: vi.fn() })
    const page = mount()
    expect(screen.getByRole('status')).toHaveTextContent(copy.v2.loading)
    expect(screen.queryByText(copy.v2.sampleSource)).not.toBeInTheDocument()

    mocks.features.mockReturnValue({ status: 'ready', features: DEFAULT_SITE_FEATURES, retry: vi.fn() })
    page.rerender(<MemoryRouter><V2Page /></MemoryRouter>)
    expect(screen.getByRole('status')).toHaveTextContent(copy.v2.loading)
    expect(screen.queryByText(copy.v2.sampleSource)).not.toBeInTheDocument()

    session.authStatus = 'anonymous'
    page.rerender(<MemoryRouter><V2Page /></MemoryRouter>)
    expect(screen.getByText(copy.v2.sampleSource)).toBeInTheDocument()
    expect(screen.queryByText(copy.v2.loading)).not.toBeInTheDocument()
    expect(mocks.workflow).not.toHaveBeenCalled()
    const navigation = within(screen.getByRole('navigation', { name: copy.v2.navigation }))
    expect(navigation.getAllByRole('link').slice(0, 4).map((link) => link.textContent)).toEqual([
      copy.v2.guestNavigation.example, copy.v2.generateMine, copy.v2.tools, copy.v2.guestNavigation.pricing,
    ])
    const count = DEMO_OPERATORS.filter((operator) => operator.own).length
    expect(navigation.getByRole('button', { name: copy.v2.sidebar.editOperators }).querySelector('small')).toHaveTextContent(copy.v2.guestNavigation.operatorSample)
    expect(screen.getByText(copy.v2.contextDetails, { selector: 'summary > span' }).closest('details')).not.toHaveAttribute('open')
    await userEvent.click(screen.getByText(copy.v2.contextDetails, { selector: 'summary > span' }))
    expect(screen.getByText(copy.v2.guestNavigation.sampleOwned(count))).toBeVisible()
    expect(navigation.getByText(copy.v2.navigationMore).closest('details')).not.toHaveAttribute('open')
    expect(navigation.queryByRole('button', { name: copy.v2.settings })).not.toBeInTheDocument()

    const workflow = connect()
    workflow.state.mergedOperators = [{ ...SAMPLE_OPERATORS[0], own: true }]
    workflow.state.historyItem = null as unknown as typeof workflow.state.historyItem
    workflow.queries.latestWorkspaceResult = null as unknown as typeof summary
    page.rerender(<MemoryRouter><V2Page /></MemoryRouter>)
    const personalNavigation = within(screen.getByRole('navigation', { name: copy.v2.navigation }))
    expect(personalNavigation.queryByRole('link', { name: copy.v2.guestNavigation.example })).not.toBeInTheDocument()
    expect(personalNavigation.getByRole('link', { name: copy.v2.history })).toHaveAttribute('href', '/v2?section=plans&profile_id=profile-1')
    expect(personalNavigation.getByRole('button', { name: copy.v2.sidebar.editOperators }).querySelector('small')).toHaveTextContent(/^1$/)
    await userEvent.click(screen.getByText(copy.v2.contextDetails, { selector: 'summary > span' }))
    expect(screen.getByText(copy.v2.owned(1))).toBeVisible()
    expect(screen.queryByText(copy.v2.guestNavigation.sampleOwned(1))).not.toBeInTheDocument()
  })

  it('shows common configuration first and opens other tasks on demand', async () => {
    const user = userEvent.setup()
    mount('/v2')
    await user.click(screen.getByRole('button', { name: copy.v2.sidebar.editConfig }))
    const dialog = within(await screen.findByRole('dialog'))
    expect(dialog.getByText(copy.workspace.config_sample, { exact: true })).toBeInTheDocument()
    expect(dialog.queryByText(copy.common.components_ConfigEditor_023)).not.toBeInTheDocument()
    expect(await dialog.findByRole('tab', { name: copy.v2.configEditor.common })).toHaveAttribute('aria-selected', 'true')
    expect(dialog.getByRole('button', { name: '243 均衡' })).toBeInTheDocument()
    expect(dialog.queryByRole('switch', { name: '无人机' })).not.toBeInTheDocument()
    await user.click(dialog.getByRole('tab', { name: copy.v2.configEditor.strategy }))
    expect(dialog.getByRole('switch', { name: '无人机' })).toBeInTheDocument()
  })

  it('uses compact save states in the mobile configuration drawer', async () => {
    connect()
    session.configSyncStatus = 'pending'
    const user = userEvent.setup()
    mount('/v2')
    await user.click(screen.getByRole('button', { name: copy.v2.sidebar.editConfig }))
    expect(within(await screen.findByRole('dialog')).getByText(copy.workspace.config_save_pending_short, { exact: true })).toBeInTheDocument()
  })

  it('offers login recovery instead of switching to example data after a session error', async () => {
    session.authStatus = 'error'
    mount()
    expect(screen.getByRole('alert')).toHaveTextContent(copy.common.pages_ToolPage_003)
    expect(screen.queryByText(copy.v2.sampleSource)).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: copy.v2.helpAction })).toHaveAttribute('href', '/v2?section=help')
    expect(screen.getByRole('link', { name: copy.public.pages_PublicInfoPage_061 })).toHaveAttribute('href', '/v2?section=support')
    expect(screen.getByRole('link', { name: copy.status.pages_StatusPage_002 })).toHaveAttribute('href', '/v2?section=status')
    await userEvent.click(screen.getByRole('button', { name: copy.common.pages_ToolPage_005 }))
    expect(session.retryAuth).toHaveBeenCalledOnce()
    expect(mocks.workflow).not.toHaveBeenCalled()
  })

  it.each(['loading', 'error'] as const)('keeps help and support usable while login status is %s', async (authStatus) => {
    session.authStatus = authStatus
    const user = userEvent.setup()
    mount('/v2?section=help')
    expect(await screen.findByRole('searchbox', { name: copy.public.faq_search_label })).toBeVisible()
    if (authStatus === 'error') {
      expect(screen.getByRole('alert')).toHaveTextContent(copy.v2.loginServiceUnavailable)
      await user.click(screen.getByRole('button', { name: copy.common.pages_ToolPage_005 }))
      expect(session.retryAuth).toHaveBeenCalledOnce()
    }
    const navigation = within(screen.getByRole('navigation', { name: copy.v2.navigation }))
    await user.click(navigation.getByText(copy.v2.navigationMore))
    await user.click(navigation.getByRole('link', { name: copy.v2.contactSupport }))
    expect(await screen.findByRole('heading', { name: copy.feedback.support.heading })).toBeVisible()
    expect(screen.getByTestId('route-location')).toHaveTextContent('section=support')
    expect(mocks.workflow).not.toHaveBeenCalled()
  })

  it('reads service status after a 503 login failure and keeps the page visible during recovery', async () => {
    const { useToolSession } = await vi.importActual<typeof import('../tool/useToolSession')>('../tool/useToolSession')
    mocks.session.mockImplementation(useToolSession)
    let authReads = 0
    let finishRetry!: (response: Response) => void
    const retry = new Promise<Response>((resolve) => { finishRetry = resolve })
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url) === '/api/auth/me') {
        authReads += 1
        return authReads === 1 ? Response.json({ error: 'Service unavailable' }, { status: 503 }) : retry
      }
      return Response.json(String(url) === '/api/status' ? {
        generated_at: '2026-08-08T09:00:00.000Z', status: 'available',
        components: [{ id: 'optimization', status: 'available' }, { id: 'skland_import', status: 'available' }],
      } : { banner: null, popups: [] })
    })
    const user = userEvent.setup()
    mount()
    expect(await screen.findByRole('alert')).toHaveTextContent(copy.common.pages_ToolPage_003)
    await user.click(screen.getByRole('link', { name: copy.status.pages_StatusPage_002 }))
    const statusHeading = await screen.findByRole('heading', { name: '当前服务运行正常。' }, { timeout: 5_000 })
    expect(statusHeading).toBeVisible()
    expect(screen.getByRole('grid', { name: copy.status.pages_StatusPage_043 })).toBeVisible()
    expect(screen.getByRole('alert')).toHaveTextContent(copy.v2.loginServiceUnavailable)
    expect(fetch).toHaveBeenCalledWith('/api/status', expect.any(Object))
    await user.click(screen.getByRole('button', { name: copy.common.pages_ToolPage_005 }))
    await waitFor(() => expect(authReads).toBe(2))
    expect(screen.getByRole('heading', { name: '当前服务运行正常。' })).toBe(statusHeading)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await act(async () => { finishRetry(Response.json({ user: null })) })
    expect(screen.getByRole('heading', { name: '当前服务运行正常。' })).toBe(statusHeading)
    await user.click(within(screen.getByRole('navigation', { name: copy.v2.navigation })).getByRole('link', { name: copy.v2.guestNavigation.example }))
    expect(screen.getByText(copy.v2.sampleSource)).toBeVisible()
    expect(mocks.workflow).not.toHaveBeenCalled()
  })

  it.each(['generation', 'profiles', 'plans', 'inventory', 'settings', 'lab'])('blocks %s after a failed login check even with a retained account', (section) => {
    connect()
    session.authStatus = 'error'
    mount(`/v2?section=${section}`)
    expect(screen.getByRole('alert')).toHaveTextContent(copy.common.pages_ToolPage_003)
    expect(screen.queryByText(copy.v2.sampleSource)).not.toBeInTheDocument()
    expect(mocks.workflow).not.toHaveBeenCalled()
  })

  it('uses the public announcement feed when a previous account is retained after login failure', async () => {
    connect()
    session.authStatus = 'error'
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      announcements: [{ announcement: {
        id: 'outage', kind: 'popup', active: true, title: '登录服务维护', body: '请稍后重试登录。',
        created_at: '2026-10-01T00:00:00Z', updated_at: '2026-10-01T00:00:00Z',
      }, read_at: null }], page: 1, pageSize: 10, total: 1,
    }))
    mount('/v2?section=announcements')
    expect(await screen.findByRole('heading', { name: '登录服务维护' })).toBeVisible()
    expect(fetch).toHaveBeenCalledWith('/api/announcement?page=1', expect.any(Object))
    expect(fetch.mock.calls.some(([url]) => String(url).startsWith('/api/user/'))).toBe(false)
    expect(screen.queryByRole('button', { name: copy.dashboard.pages_tool_dashboard_AnnouncementsSection_011 })).not.toBeInTheDocument()
    expect(mocks.workflow).not.toHaveBeenCalled()
  })

  it('honors public service switches during login failure and hides disabled recovery links', async () => {
    session.authStatus = 'error'
    mocks.features.mockReturnValue({ status: 'ready', features: { ...DEFAULT_SITE_FEATURES, faq: false, support: false, service_status: false }, retry: vi.fn() })
    const user = userEvent.setup()
    mount('/v2?section=status')
    expect(await screen.findByText(copy.v2.featureUnavailable)).toBeVisible()
    expect(screen.queryByRole('grid')).not.toBeInTheDocument()
    await user.click(within(screen.getByRole('navigation', { name: copy.v2.navigation })).getByRole('link', { name: copy.v2.guestNavigation.example }))
    expect(screen.getByRole('alert')).toHaveTextContent(copy.common.pages_ToolPage_003)
    expect(screen.queryByRole('link', { name: copy.v2.helpAction })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: copy.public.pages_PublicInfoPage_061 })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: copy.status.pages_StatusPage_002 })).not.toBeInTheDocument()
  })

  it('offers preparation before generating when the personal workspace has no previous result', async () => {
    const workflow = connect()
    workflow.queries.latestWorkspaceResult = null as unknown as typeof summary
    workflow.state.historyItem = null as unknown as typeof workflow.state.historyItem
    workflow.queries.resultHistory = []
    mocks.tasks.mockReturnValue({ jobs: [], loading: true })
    const page = mount()
    await waitFor(() => expect(mocks.tasks).toHaveBeenCalled())
    expect(document.querySelector('.v2-data-skeleton[data-layout="overview"]')).toBeInTheDocument()
    expect(screen.queryByText(copy.v2.scheduleActivity.checking)).not.toBeInTheDocument()
    expect(screen.queryByText(copy.v2.sampleSource)).not.toBeInTheDocument()

    mocks.tasks.mockReturnValue({ jobs: [], loading: false })
    page.rerender(<MemoryRouter><V2Page /><RouteLocation /></MemoryRouter>)
    expect(await screen.findByRole('status', { busy: false })).toHaveTextContent(copy.v2.dataPending)
    expect(screen.getByText(copy.v2.sampleSource)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: copy.v2.generateMine }))
    await screen.findByText(copy.v2.prepare)
    expect(screen.getByTestId('route-location')).toHaveTextContent('section=generation&profile_id=profile-1')
    expect(workflow.commands.handleViewHistory).not.toHaveBeenCalled()
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
  })

  it.each([true, false])('keeps restored progress and cancellation without sample preparation (prior result: %s)', async (hasLatest) => {
    const workflow = connect()
    if (!hasLatest) workflow.queries.latestWorkspaceResult = null as unknown as typeof summary
    workflow.state.historyItem = null as unknown as typeof workflow.state.historyItem
    workflow.state.loading = true
    workflow.state.progress = { mode: 'generate', startedAt: Date.now(), jobId: 'running-job', estimatePhase: 'running' }
    const job = { id: 'running-job', canCancel: true, cancellationRequested: false }
    const cancel = vi.fn(async () => undefined)
    mocks.tasks.mockReturnValue({ jobs: [job], cancel, busyJobId: null, error: null, notice: null })
    mount()
    const stop = await screen.findByRole('button', { name: copy.v2.stopSchedule })
    expect(screen.getByText(hasLatest ? copy.v2.loading : copy.v2.generationProgress)).toBeInTheDocument()
    expect(screen.queryByText(copy.v2.dataPending)).not.toBeInTheDocument()
    expect(screen.queryByText(copy.v2.sampleSource)).not.toBeInTheDocument()
    await userEvent.click(stop)
    expect(cancel).toHaveBeenCalledWith(job)
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
  })

  it('shows inventory depletion warnings without analysis access and opens configuration from the warning', async () => {
    const workflow = connect()
    workflow.queries.userCanViewFullData = false
    workflow.state.historyItem = { result: { ...SAMPLE_RESULT,
      inventory_warnings: [{ product: 'Pure Gold', days_remaining: 0 }],
    } }
    mount()
    const warning = screen.getByRole('alert')
    expect(warning).toHaveTextContent('赤金库存已耗尽')
    expect(warning).toHaveTextContent('请补充库存或调整生产配置')
    await userEvent.click(within(warning).getByRole('button', { name: copy.v2.configure }))
    expect(await screen.findByRole('dialog', { name: copy.v2.facilities })).toBeInTheDocument()
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
  })

  it.each([
    [129.02, copy.v2.goldInventoryDuration('129')],
    [0.5, copy.v2.goldInventoryToday],
    [0, copy.v2.goldInventoryDepleted],
    [null, copy.v2.goldInventoryUnknown],
  ])('keeps gold consumption, inventory duration (%s days), and configuration together without requiring analysis access', async (days, hint) => {
    const workflow = connect()
    workflow.queries.userCanViewFullData = false
    workflow.state.historyItem = { result: { ...SAMPLE_RESULT, inventory_warnings: undefined,
      intermediate_depletion: [{ product: 'Pure Gold', stock: 772, net_per_day: -5.98, days_remaining: days }],
    } }
    mount()
    const gold = within(screen.getByRole('region', { name: copy.v2.goldNetChange }))
    expect(gold.getByText('-5.98')).toBeInTheDocument()
    expect(gold.getByText(hint)).toBeInTheDocument()
    await userEvent.click(gold.getByRole('button', { name: new RegExp(copy.v2.adjustProduction) }))
    expect(await screen.findByRole('dialog', { name: copy.v2.facilities })).toBeInTheDocument()
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
  })

  it('uses normalized backend station output and drone consumption without rescaling or averaging', async () => {
    const workflow = connect()
    workflow.state.historyItem = { result: { ...SAMPLE_RESULT, daily_production: {
      hours: 24, source_hours: 16, normalization_factor: 1.5,
      support: { Clue: 2, 'Recruitment Refresh': 3 },
      manufacturing: { 'Pure Gold': 20, 'Battle Record': 32.4 }, trading: { LMD: 3000 }, consumption: { 'Pure Gold': 6 },
      details: [
        { shift: '早班', room_type: 'meeting', room_index: 1, product: 'Clue', amount: 2 },
        { shift: '早班', room_type: 'hire', room_index: 1, product: 'Recruitment Refresh', amount: 3 },
        { shift: '早班', room_type: 'manufacture', room_index: 1, product: 'Pure Gold', amount: 20 },
        { shift: '早班', room_type: 'manufacture', room_index: 2, product: 'Battle Record', amount: 32.4 },
        { shift: '早班', room_type: 'trading', room_index: 2, product: 'LMD', amount: 2500, consume: { 'Pure Gold': 5 } },
        { shift: '早班', room_type: 'trading', room_index: 2, product: 'LMD', source: 'drones', amount: 500, consume: { 'Pure Gold': 1 } },
      ],
    } } }
    const user = userEvent.setup()
    mount()
    expect(screen.getByRole('region', { name: copy.v2.exp })).toHaveTextContent(`32,400${copy.v2.expUnit}`)
    await user.click(screen.getByText(copy.v2.contextDetails, { selector: 'summary > span' }))
    const output = within(screen.getByRole('heading', { name: copy.v2.dailyOutput }).closest('section')!)
    expect(output.getByText('32,400').closest('.v2-output-row')).toHaveTextContent(`经验32,400${copy.v2.expUnit}`)
    expect(screen.queryByText(copy.v2.totalEfficiency)).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: copy.v2.analysisTab }))
    const station = within(await screen.findByRole('region', { name: copy.v2.stationOutput }))
    const stations = station.getAllByRole('article')
    expect(stations).toHaveLength(5)
    expect(stations[0].querySelector('summary')).toHaveTextContent('会客室 1线索 2')
    expect(stations[1].querySelector('summary')).toHaveTextContent('办公室 1公招标签刷新 3')
    expect(stations[2].querySelector('summary')).toHaveTextContent('赤金 20')
    expect(stations[3].querySelector('summary')).toHaveTextContent('经验 32,400')
    expect(stations[4].querySelector('summary')).toHaveTextContent('龙门币 3,000')
    await user.click(within(stations[4]).getByText(copy.v2.stationShiftDetails))
    const tradeRows = within(stations[4]).getAllByRole('listitem')
    expect(tradeRows).toHaveLength(2)
    expect(tradeRows[0]).toHaveTextContent(`早班龙门币 2,500${copy.v2.consumption}赤金 5`)
    expect(tradeRows[1]).toHaveTextContent(`早班${copy.v2.drones}龙门币 500${copy.v2.consumption}赤金 1`)
    const sanity = (3000 + 32400) * SANITY_PER_LMD + 14 * SANITY_PER_PURE_GOLD + 2 * 1.296 + 3 * 2.384317143511598
    const calculation = screen.getByRole('region', { name: copy.v2.sanityCalculation })
    expect(calculation).toHaveTextContent(sanity.toFixed(2))
    expect(screen.getByRole('region', { name: copy.v2.sanity })).toHaveTextContent(`${sanity.toFixed(2)}${copy.v2.sanityUnit}`)
    await user.click(within(calculation).getByText(copy.v2.conversionDetails))
    expect(calculation).toHaveTextContent('32,400 × 0.003600 ≈ 116.64')
    expect(calculation).toHaveTextContent(copy.v2.battleRecordEquivalent('32.4'))
    expect(calculation).toHaveTextContent(copy.v2.supportIncomeNote)
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
  })

  it('shows the selected room and shift output with the same units and drone amounts as income analysis', async () => {
    const workflow = connect()
    const result = structuredClone(SAMPLE_RESULT)
    result.plans[0].name = '早班'
    result.plans[1].name = '晚班'
    result.daily_production = { hours: 24, source_hours: 16, normalization_factor: 1.5, details: [
      { shift: '早班', room_type: 'manufacture', room_index: 1, product: 'Battle Record', amount: 32.4 },
      { shift: '早班', room_type: 'manufacture', room_index: 1, product: 'Battle Record', source: 'drones', amount: 0.5 },
      { shift: '早班', room_type: 'manufacture', room_index: 2, product: 'Pure Gold', amount: 999 },
      { shift: '早班', room_type: 'trading', room_index: 1, product: 'LMD', amount: 2500 },
      { shift: '晚班', room_type: 'manufacture', room_index: 1, product: 'Battle Record', amount: 7.5 },
    ] }
    workflow.state.historyItem = { result }
    const user = userEvent.setup()
    mount('/v2', '3')
    await user.click(screen.getAllByRole('button', { name: /制造站/ })[0])
    let dialog = within(await screen.findByRole('dialog'))
    let output = within((await dialog.findByText(copy.v2.estimatedAmount)).parentElement!)
    expect(output.getByText('经验 32,400')).toBeInTheDocument()
    expect(output.getByText('经验 500')).toBeInTheDocument()
    expect(output.getByText(copy.v2.drones)).toBeInTheDocument()
    expect(output.queryByText(/999|2,500|7,500/)).not.toBeInTheDocument()
    await user.click(dialog.getByRole('button', { name: '晚班' }))
    expect(dialog.getByText('经验 7,500')).toBeInTheDocument()
    expect(dialog.queryByText('经验 500')).not.toBeInTheDocument()
    await dismissDrawer(user)
    expect(screen.getByRole('tab', { name: /早班/ })).toHaveAttribute('aria-selected', 'true')
    await user.click(screen.getByRole('tab', { name: /晚班/ }))
    await user.click(screen.getAllByRole('button', { name: /制造站/ })[0])
    dialog = within(await screen.findByRole('dialog'))
    output = within(dialog.getByText(copy.v2.estimatedAmount).parentElement!)
    expect(output.getByText('经验 7,500')).toBeInTheDocument()
    expect(output.queryByText(copy.v2.drones)).not.toBeInTheDocument()
    await dismissDrawer(user)
    await user.click(screen.getAllByRole('button', { name: /贸易站/ })[0])
    expect(within(await screen.findByRole('dialog')).queryByText(copy.v2.estimatedAmount)).not.toBeInTheDocument()
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
  })

  it.each(['free', 'preview', 'sample', 'missing'] as const)('hides room production for %s results', async (restriction) => {
    if (restriction !== 'sample') {
      const workflow = connect()
      if (restriction === 'free') workflow.queries.userCanViewFullData = false
      if (restriction === 'preview') workflow.state.historyItem = { result: { ...SAMPLE_RESULT, preview_limit: { room_limit: 1, hidden_room_count: 1, notice: 'Preview' } } }
      if (restriction === 'missing') workflow.state.historyItem = { result: { ...SAMPLE_RESULT, daily_production: undefined } }
    }
    mount()
    await userEvent.click(screen.getAllByRole('button', { name: /制造站/ })[0])
    expect(within(await screen.findByRole('dialog')).queryByText(copy.v2.estimatedAmount)).not.toBeInTheDocument()
  })

  it('compares the selected historical result with its predecessor and ignores a late response after switching results', async () => {
    const workflow = connect()
    const older = { ...summary, id: 'older', name: 'Older plan', created_at: '2026-09-30T10:00:00Z' }
    const newer = { ...summary, id: 'newer', created_at: '2026-10-02T10:00:00Z' }
    workflow.queries.resultHistory = [newer, summary, older]
    workflow.queries.latestWorkspaceResult = newer
    Object.assign(workflow.state.historyItem, { id: summary.id, config: SAMPLE_CONFIG })
    workflow.state.activeConfig = normalizeConfig({ ...SAMPLE_CONFIG, layout: 'unsaved-draft' })
    const priorConfig = normalizeConfig({ ...SAMPLE_CONFIG, drones: { ...SAMPLE_CONFIG.drones!, enable: false } })
    const priorResult = { ...SAMPLE_RESULT, daily_production: {
      trading: { LMD: 51000 }, manufacturing: { 'Battle Record': 30 }, net: { 'Pure Gold': -1 },
    } }
    let finish!: (response: Response) => void
    const delayed = new Promise<Response>((resolve) => { finish = resolve })
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => String(url).startsWith('/api/user/results/older?')
      ? delayed : new Response(JSON.stringify({ notifications: [], unread_count: 0, next_cursor: null }), { status: 200 }))
    const page = mount()
    const goldMetric = screen.getByRole('region', { name: copy.v2.goldNetChange })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: copy.v2.productionChanges })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: copy.v2.comparePrevious }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/user/results/older?profile_id=profile-1', expect.anything()))
    expect(screen.getByText(copy.v2.loadingPreviousProduction)).toBeInTheDocument()
    await act(async () => finish(Response.json({ item: { ...older, config: priorConfig, result: priorResult } })))
    const changes = await screen.findByRole('region', { name: copy.v2.productionChanges })
    expect(changes).toHaveTextContent('龙门币+2,594.99 龙门币 / 天')
    expect(changes).toHaveTextContent('经验+12,426.6 经验 / 天')
    expect(changes).toHaveTextContent('赤金净变化-4.98 个 / 天')
    expect(changes).toHaveTextContent(`${copy.v2.sanity}+48.63 理智 / 天`)
    expect(goldMetric).toHaveTextContent('-5.98')
    const comparison = within(screen.getByRole('dialog', { name: copy.v2.resultComparison }))
    expect(comparison.getByText(/与「Older plan」/)).toBeInTheDocument()
    const configChanges = comparison.getByRole('region', { name: copy.v2.resultConfigChanges })
    expect(configChanges).toHaveTextContent(copy.common.lib_workspace_history_024)
    expect(configChanges).toHaveTextContent(copy.common.lib_workspace_history_037)
    expect(configChanges).not.toHaveTextContent('unsaved-draft')

    let finishNew!: (response: Response) => void
    const delayedNew = new Promise<Response>((resolve) => { finishNew = resolve })
    fetch.mockImplementation(async (url) => String(url).startsWith(`/api/user/results/${summary.id}?`)
      ? delayedNew : new Response(JSON.stringify({ notifications: [], unread_count: 0, next_cursor: null }), { status: 200 }))
    Object.assign(workflow.state.historyItem, { id: newer.id })
    page.rerender(<MemoryRouter initialEntries={['/v2']}><V2Page /><RouteLocation /></MemoryRouter>)
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(`/api/user/results/${summary.id}?profile_id=profile-1`, expect.anything()))
    expect(screen.queryByRole('region', { name: copy.v2.productionChanges })).not.toBeInTheDocument()
    Object.assign(workflow.state.historyItem, { id: older.id, result: priorResult })
    page.rerender(<MemoryRouter initialEntries={['/v2']}><V2Page /><RouteLocation /></MemoryRouter>)
    expect(screen.getByText(copy.v2.noPreviousProduction)).toBeInTheDocument()
    await act(async () => finishNew(Response.json({ item: { ...summary, result: SAMPLE_RESULT } })))
    expect(screen.queryByRole('region', { name: copy.v2.productionChanges })).not.toBeInTheDocument()
    await dismissDrawer(userEvent.setup())
    expect(screen.getByRole('region', { name: copy.v2.goldNetChange })).toHaveTextContent(copy.v2.goldInventoryDuration('129'))
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
  })

  it('keeps yield comparisons available when reading the current saved configuration fails and retries the read', async () => {
    const workflow = connect()
    const older = { ...summary, id: 'older', created_at: '2026-09-30T10:00:00Z' }
    workflow.queries.resultHistory = [summary, older]
    Object.assign(workflow.state.historyItem, { id: summary.id })
    let configReads = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).startsWith(`/api/user/results/${summary.id}?`)) {
        configReads += 1
        return Response.json(configReads === 1 ? { error: 'Read failed' } : { item: { ...summary, config: SAMPLE_CONFIG, result: SAMPLE_RESULT } }, { status: configReads === 1 ? 500 : 200 })
      }
      if (String(url).startsWith('/api/user/results/older?')) return Response.json({ item: { ...older, config: SAMPLE_CONFIG, result: SAMPLE_RESULT } })
      return Response.json({ notifications: [], unread_count: 0, next_cursor: null })
    })
    mount()
    await userEvent.click(screen.getByRole('button', { name: copy.v2.comparePrevious }))
    await screen.findByText(copy.v2.resultConfigReadFailed)
    expect(screen.getByRole('region', { name: copy.v2.productionChanges })).toHaveTextContent(copy.v2.sameAsPrevious)
    await userEvent.click(within(screen.getByRole('region', { name: copy.v2.resultConfigChanges })).getByRole('button', { name: copy.v2.retry }))
    await screen.findByText(copy.v2.resultConfigUnchanged)
    expect(configReads).toBe(2)
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
  })

  it('retries a failed previous-result read and keeps missing production data distinct from zero yield', async () => {
    const workflow = connect()
    const older = { ...summary, id: 'older', created_at: '2026-09-30T10:00:00Z' }
    workflow.queries.resultHistory = [summary, older]
    Object.assign(workflow.state.historyItem, { id: summary.id, config: SAMPLE_CONFIG })
    let historyReads = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).startsWith('/api/user/results/older?')) {
        historyReads += 1
        return Response.json(historyReads === 1 ? { error: 'Read failed' } : { item: { ...older, config: null, result: { ...SAMPLE_RESULT, daily_production: undefined } } }, { status: historyReads === 1 ? 500 : 200 })
      }
      return new Response(JSON.stringify({ notifications: [], unread_count: 0, next_cursor: null }), { status: 200 })
    })
    const page = mount()
    await userEvent.click(screen.getByRole('button', { name: copy.v2.comparePrevious }))
    const failed = await screen.findByText(copy.v2.previousProductionFailed)
    await userEvent.click(within(failed.closest('p')!).getByRole('button', { name: copy.v2.retry }))
    await screen.findByText(copy.v2.previousProductionUnavailable)
    expect(screen.getByRole('region', { name: copy.v2.resultConfigChanges })).toHaveTextContent(copy.v2.resultConfigUnavailable)
    expect(historyReads).toBe(2)
    expect(screen.queryByRole('region', { name: copy.v2.productionChanges })).toHaveTextContent(copy.v2.previousProductionUnavailable)
    await dismissDrawer(userEvent.setup())
    workflow.state.historyItem = { result: { ...SAMPLE_RESULT, daily_production: undefined } }
    page.rerender(<MemoryRouter initialEntries={['/v2']}><V2Page /><RouteLocation /></MemoryRouter>)
    expect(screen.getByRole('region', { name: copy.v2.lmd })).toHaveTextContent('—')
    expect(screen.getByRole('region', { name: copy.v2.exp })).toHaveTextContent('—')
    expect(screen.getByRole('region', { name: copy.v2.goldNetChange })).toHaveTextContent(copy.v2.goldNetUnavailable)
    expect(screen.getByRole('region', { name: copy.v2.sanity })).toHaveTextContent('—')
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
  })

  it('reads facility levels and operator moods from the chosen result and resolves skills using saved training', async () => {
    const workflow = connect()
    const result = structuredClone(SAMPLE_RESULT)
    result.buildingType = 252
    const room = result.plans[0].rooms.trading[0]
    delete room.level
    room.facility_level = 2
    room.mood = { 但书: { start: 21.5, end: 7.2 } }
    result.plans[0].mood_assumptions = { max_mood: 30 }
    room.overflow = { time: '7h', equivalent: { equivalent_efficiency: 304.2 } }
    workflow.state.historyItem = { result }
    const user = userEvent.setup()
    mount()
    const card = screen.getByRole('button', { name: /贸易站.*推进之王/ })
    expect(card).toHaveTextContent('Lv.2')
    expect(card).toHaveTextContent(`${copy.v2.equivalentEfficiency}304.2%`)
    await user.click(card)
    const dialog = within(await screen.findByRole('dialog'))
    expect(dialog.getByText('21.5')).toBeInTheDocument()
    expect(dialog.getByText('7.2')).toBeInTheDocument()
    expect(dialog.getAllByText(copy.v2.moodUnavailable)).toHaveLength(4)
    const mood = dialog.getByText('7.2').closest('.v2-room-mood')!
    expect(mood).toHaveTextContent('/ 30')
    expect(parseFloat(mood.querySelector<HTMLElement>('.v2-mood-level')!.style.width)).toBeCloseTo(24)
    expect(dialog.getByRole('region', { name: copy.v2.roomOperators }).querySelectorAll('.v2-mood-track')).toHaveLength(1)
    const calculation = dialog.getByText(copy.v2.roomDetails).closest('details')!
    expect(calculation).not.toHaveAttribute('open')
    await user.click(within(calculation).getByText(copy.v2.roomDetails))
    expect(dialog.getByText(`${copy.v2.expectedFullOrders}7h`)).toBeVisible()
    const skills = dialog.getByRole('button', { name: copy.v2.operatorManagement.skills('但书') })
    const skillPanel = document.getElementById(skills.getAttribute('aria-controls')!)!
    expect(skills).toHaveAttribute('aria-expanded', 'false')
    expect(skillPanel).toHaveAttribute('inert')
    await user.click(skills)
    expect(skills).toHaveAttribute('aria-expanded', 'true')
    expect(skillPanel).not.toHaveAttribute('inert')
    await waitFor(() => expect(within(skillPanel).getAllByText(new RegExp(copy.domain.building_skills.active))[0]).toBeVisible())
    await user.keyboard('{Enter}')
    expect(skills).toHaveFocus()
    expect(skills).toHaveAttribute('aria-expanded', 'false')
    expect(skillPanel).toHaveAttribute('aria-hidden', 'true')
    expect(skillPanel).toHaveAttribute('inert')
    await user.click(skills)
    await user.click(within(skillPanel).getByRole('link', { name: copy.buildingRatings.detailsLink }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(await screen.findByRole('searchbox', { name: copy.buildingRatings.search })).toBeVisible()
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
  })

  it.each([false, true])('omits V1 navigation for signed-in state %s', (signedIn) => {
    if (signedIn) connect()
    mount('/')
    expect(document.querySelector('a[href="/v1"]')).toBeNull()
    expect(screen.getByTestId('route-location')).toHaveAttribute('data-pathname', '/')
  })

  it.each([
    '/?profile_id=profile-1',
    '/v2?profile_id=profile-1&panel=operators',
  ])('opens profile management and closes the operator drawer from %s', async (path) => {
    connect()
    const user = userEvent.setup()
    mount(path)
    if (!path.includes('panel=operators')) await user.click(screen.getByRole('button', { name: copy.v2.sidebar.editOperators }))
    const dialog = within(await screen.findByRole('dialog'))
    await user.click(dialog.getByText(copy.v2.manageProfiles))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: copy.v2.account })).toBeVisible())
    expect(screen.getByTestId('route-location')).toHaveTextContent('?section=profiles&profile_id=profile-1')
    expect(screen.getByTestId('route-location')).not.toHaveTextContent('panel=')
  })

  it('shows actual roster training in operator management while the schedule uses a simulated promotion', async () => {
    const workflow = connect()
    const actual = SAMPLE_OPERATORS.map((operator) => operator.name === '但书' ? { ...operator, elite: 0, level: 1 } : operator)
    session.workspace = { operators: actual, config: SAMPLE_CONFIG } as V2Session['workspace']
    workflow.state.mergedOperators = SAMPLE_OPERATORS
    const user = userEvent.setup()
    mount('/v2?profile_id=profile-1&panel=operators')
    const drawer = within(await screen.findByRole('dialog'))
    await user.type(drawer.getByRole('textbox', { name: copy.v2.searchOperators }), '但书')
    await user.click(drawer.getByRole('button', { name: copy.v2.operatorManagement.details('但书') }))
    const details = within(await screen.findByRole('dialog', { name: '但书' }))
    const stage = details.getByRole('combobox', { name: copy.v2.operatorManagement.ratingStage('贸易站') })
    expect(stage).toHaveValue('0')
    expect(details.queryByText('违约索赔·β')).not.toBeInTheDocument()
    await user.selectOptions(stage, '1')
    expect(details.getByText('违约索赔·β').closest('.v2-skill')).toHaveClass('v2-skill-locked')
    expect(session.persistWorkspacePatch).not.toHaveBeenCalled()
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
  })

  it('closes both operator dialogs when a skill link opens the public ratings section', async () => {
    connect()
    const user = userEvent.setup()
    mount('/v2?profile_id=profile-1&panel=operators')
    const drawer = within(await screen.findByRole('dialog'))
    await user.type(drawer.getByRole('textbox', { name: copy.v2.searchOperators }), '但书')
    await user.click(drawer.getByRole('button', { name: copy.v2.operatorManagement.details('但书') }))
    const details = within(await screen.findByRole('dialog', { name: '但书' }))
    await user.click(details.getByRole('link', { name: copy.buildingRatings.detailsLink }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(await screen.findByRole('searchbox', { name: copy.buildingRatings.search })).toBeVisible()
    expect(screen.getByTestId('route-location')).toHaveTextContent('section=building-ratings&profile_id=profile-1')
  })

  it.each(['operators', 'config'] as const)('dismisses the %s drawer through the overlay despite its input controls', async (panel) => {
    const workflow = connect()
    const user = userEvent.setup()
    mount(`/v2?profile_id=profile-1&panel=${panel}`)
    const dialog = await screen.findByRole('dialog')
    if (panel === 'operators') await user.type(within(dialog).getByRole('textbox', { name: copy.v2.searchOperators }), '但书')
    else {
      await user.click(await within(dialog).findByRole('button', { name: copy.common.components_ConfigEditor_007 }))
      expect(workflow.commands.updateConfig).toHaveBeenCalledOnce()
    }
    expect(dialog.querySelector('input, select, textarea')).not.toBeNull()
    await user.click(document.querySelector('[data-slot="dialog-overlay"]')!)
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByTestId('route-location')).not.toHaveTextContent('panel='))
    expect(session.setConfigOverride).not.toHaveBeenCalled()
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
  })

  it('refreshes cached teams and open skill details when saved training and the result change', async () => {
    const workflow = connect()
    const user = userEvent.setup()
    const page = mount()
    await user.click(screen.getByRole('button', { name: copy.v2.sidebar.editOperators }))
    const dialog = within(await screen.findByRole('dialog'))
    await user.type(dialog.getByRole('textbox', { name: copy.v2.searchOperators }), '但书')
    expect(dialog.queryByText('违约索赔·β')).not.toBeInTheDocument()
    await user.click(dialog.getByRole('button', { name: copy.v2.operatorManagement.details('但书') }))
    const skillDetails = within(await screen.findByRole('dialog', { name: '但书' }))
    await user.click(skillDetails.getByRole('tab', { name: copy.v2.operatorManagement.skillTab }))
    expect((await skillDetails.findByText('违约索赔·β')).closest('.v2-skill')).toHaveClass('v2-skill-active')

    workflow.state.mergedOperators = SAMPLE_OPERATORS.map((operator) => operator.name === '但书' ? { ...operator, elite: 0, level: 1 } : operator)
    session.license = { ...session.license!, operators: workflow.state.mergedOperators }
    const nextResult = structuredClone(SAMPLE_RESULT)
    nextResult.plans[0].rooms.trading[0].level = 2
    workflow.state.historyItem = { result: nextResult }
    page.rerender(<MemoryRouter initialEntries={['/v2']}><V2Page /><RouteLocation /></MemoryRouter>)
    expect(skillDetails.getByText('违约索赔·β').closest('.v2-skill')).toHaveClass('v2-skill-locked')
    expect(skillDetails.getByText('违约索赔·α').closest('.v2-skill')).toHaveClass('v2-skill-active')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '但书' })).not.toBeInTheDocument())
    await dismissDrawer(user)
    const card = screen.getByRole('button', { name: /贸易站.*推进之王/ })
    expect(card).toHaveTextContent('Lv.2')
    expect(card.querySelector('[data-operator-name="但书"]')).toHaveAttribute('data-operator-elite', '0')
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
    expect(session.persistWorkspacePatch).not.toHaveBeenCalled()
  })

  it('switches teams by mouse and keyboard and exposes room details on demand', async () => {
    connect()
    const user = userEvent.setup()
    mount()
    const originalRoom = within(screen.getByRole('tabpanel')).getByRole('button', { name: /贸易站.*推进之王/ })
    const originalPane = originalRoom.closest('.v2-transition-pane')
    const originalSlot = originalRoom.querySelector('.v2-operator')
    const second = screen.getByRole('tab', { name: /第2班/ })
    await user.click(second)
    expect(second).toHaveAttribute('aria-selected', 'true')
    expect(within(screen.getByRole('tabpanel')).getByText('推进之王')).toBeInTheDocument()
    expect(within(screen.getByRole('tabpanel')).getByRole('button', { name: /贸易站.*推进之王/ })).toBe(originalRoom)
    expect(originalRoom.closest('.v2-transition-pane')).toBe(originalPane)
    await user.keyboard('{ArrowRight}')
    const third = screen.getByRole('tab', { name: /第3班/ })
    expect(third).toHaveFocus()
    expect(third).toHaveAttribute('aria-selected', 'true')
    expect(within(screen.getByRole('tabpanel')).getByRole('button', { name: /贸易站.*巫恋/ })).toBe(originalRoom)
    expect(originalRoom.querySelector('.v2-operator')).toBe(originalSlot)
    await user.click(screen.getByRole('button', { name: /贸易站.*巫恋/ }))
    expect(await screen.findByRole('dialog')).toHaveTextContent(copy.v2.roomDetails)
    expect(originalRoom).toHaveAttribute('data-shared-card-open')
    await dismissDrawer(user)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(originalRoom).not.toHaveAttribute('data-shared-card-open')
    expect(originalRoom).toHaveFocus()
  })

  it('preserves the selected shift, Fiammetta target and display mode across result views without generating', async () => {
    const workflow = connect()
    const result = structuredClone(SAMPLE_RESULT)
    result.shift_hours = [7.5, 8, 8.5]
    result.plans[0].Fiammetta = { enable: true, target: ' 但书 ', order: 'pre' }
    result.plans[1].Fiammetta = { enable: true, target: '德克萨斯', order: 'post' }
    result.plans[2].Fiammetta = { enable: false, target: '但书', order: 'pre' }
    workflow.state.historyItem = { result }
    const user = userEvent.setup()
    const page = mount()
    expect(within(screen.getByRole('tabpanel')).getByText('菲亚梅塔 → 但书')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /第1班.*00:00–07:30/ })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /第3班.*15:30–00:00/ })).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: /第2班.*07:30–15:30/ }))
    expect(within(screen.getByRole('tabpanel')).getByText('菲亚梅塔 → 德克萨斯')).toBeInTheDocument()
    expect(within(screen.getByRole('tabpanel')).queryByText('菲亚梅塔 → 但书')).not.toBeInTheDocument()
    const room = within(screen.getByRole('tabpanel')).getByRole('button', { name: /贸易站.*推进之王/ })
    await user.click(screen.getByText(copy.v2.contextDetails, { selector: 'summary > span' }))
    const output = screen.getByRole('heading', { name: copy.v2.dailyOutput }).closest('section')
    const config = screen.getByRole('heading', { name: copy.v2.currentConfig }).closest('section')
    await user.click(screen.getByRole('button', { name: copy.v2.list }))
    expect(within(screen.getByRole('tabpanel')).getByRole('button', { name: /贸易站.*推进之王/ })).toBe(room)
    await user.click(screen.getByRole('button', { name: copy.v2.expandRooms }))
    expect(screen.getByRole('button', { name: copy.v2.compactRooms })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('heading', { name: copy.v2.dailyOutput }).closest('section')).toBe(output)
    expect(screen.getByRole('heading', { name: copy.v2.currentConfig }).closest('section')).toBe(config)
    expect(within(screen.getByRole('tabpanel')).getByRole('button', { name: /贸易站.*推进之王/ })).toBe(room)
    await user.click(screen.getByRole('button', { name: copy.v2.compactRooms }))
    expect(screen.getByRole('button', { name: copy.v2.expandRooms })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('heading', { name: copy.v2.dailyOutput }).closest('section')).toBe(output)
    expect(screen.getByRole('heading', { name: copy.v2.currentConfig }).closest('section')).toBe(config)
    await user.click(screen.getByRole('button', { name: copy.v2.expandRooms }))
    expect(screen.getByRole('tab', { name: /第2班/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('button', { name: copy.v2.list })).toHaveAttribute('aria-pressed', 'true')
    expect(within(screen.getByRole('tabpanel')).getByText('推进之王')).toBeInTheDocument()
    expect(within(screen.getByRole('tabpanel')).getByText('菲亚梅塔 → 德克萨斯')).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: /第3班/ }))
    expect(within(screen.getByRole('tabpanel')).queryByText(/菲亚梅塔 →/)).not.toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: /第2班/ }))
    await user.click(screen.getByRole('button', { name: copy.v2.analysisTab }))
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: copy.v2.scheduleTab }))
    expect(screen.getByRole('button', { name: copy.v2.compactRooms })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('tab', { name: /第2班/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('button', { name: copy.v2.list })).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => expect(screen.getByRole('tabpanel')).toBeVisible())
    expect(within(screen.getByRole('tabpanel')).getByText('菲亚梅塔 → 德克萨斯')).toBeInTheDocument()
    result.schedule_mode = 'rotation'
    workflow.state.historyItem = { result: { ...result } }
    page.rerender(<MemoryRouter initialEntries={['/v2']}><V2Page /><RouteLocation /></MemoryRouter>)
    expect(within(screen.getByRole('tabpanel')).queryByText(/菲亚梅塔 →/)).not.toBeInTheDocument()
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
  })

  it('filters the displayed shift by facility and operator without changing the schedule', async () => {
    const workflow = connect()
    const user = userEvent.setup()
    mount('/v2', '3-alpha')
    const board = within(screen.getByRole('tabpanel'))
    expect(board.queryByRole('button', { name: copy.v2.handover })).not.toBeInTheDocument()
    const search = board.getByRole('searchbox', { name: copy.v2.findInShift })
    await user.type(search, '贸易站 tjzw')
    expect(screen.getByRole('tab', { name: /第1班.*1 间匹配/ })).toBeVisible()
    expect(screen.getByRole('tab', { name: /第3班.*0 间匹配/ })).toBeVisible()
    expect(board.getByRole('button', { name: /贸易站.*推进之王/ })).toBeVisible()
    expect(board.queryByRole('button', { name: /制造站/ })).not.toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: /第3班/ }))
    expect(board.getByText(copy.v2.matchedRooms(0))).toBeVisible()
    await user.click(board.getByRole('button', { name: copy.v2.operatorManagement.clearSearch }))
    expect(search).toHaveFocus()
    expect(board.getByRole('button', { name: /贸易站.*巫恋/ })).toBeVisible()
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
  })

  it.each([undefined, '3'] as const)('compares the first shift with the last and finds departing operators without editing the result (%s)', async (version) => {
    const workflow = connect()
    const user = userEvent.setup()
    mount('/v2', version)
    const board = within(await screen.findByRole('tabpanel'))
    await user.click(board.getByRole('button', { name: copy.v2.handover }))
    await user.type(board.getByRole('searchbox'), '贸易站 巫恋')
    const room = board.getByRole('button', { name: /贸易站.*推进之王/ })
    expect(within(room).getByText(/离岗.*巫恋/)).toBeVisible()
    expect(within(room).getAllByText(copy.v2.starting).length).toBeGreaterThan(0)
    await user.click(board.getByRole('button', { name: copy.v2.handover }))
    expect(board.getByText(copy.v2.matchedRooms(0))).toBeVisible()
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
  })

  it('keeps unverified rooms distinct from unchanged teams and empty searches', async () => {
    const workflow = connect()
    const result = structuredClone(SAMPLE_RESULT)
    result.plans[1].rooms = structuredClone(result.plans[0].rooms)
    result.plans[2].rooms = structuredClone(result.plans[0].rooms)
    for (const plan of result.plans) delete plan.rooms.dormitory
    result.plans[2].rooms.trading.pop()
    result.plans[2].rooms.power[0].autofill = true
    workflow.state.historyItem = { result }
    const user = userEvent.setup()
    mount('/v2', '3')
    const board = within(screen.getByRole('tabpanel'))
    await user.click(board.getByRole('button', { name: copy.v2.handover }))
    expect(board.getByRole('status')).toHaveTextContent(/贸易站2/)
    expect(board.getByRole('status')).toHaveTextContent(/发电站1/)
    await user.type(board.getByRole('searchbox'), 'zzz')
    expect(board.getByRole('status')).toHaveTextContent(/游戏内核对/)
    await user.click(screen.getByRole('tab', { name: /第2班/ }))
    expect(board.getByRole('status')).toHaveTextContent(copy.v2.noHandover)
    await user.clear(board.getByRole('searchbox'))
    expect(board.getByRole('status')).toHaveTextContent(copy.v2.unchangedShift)
  })

  it('exposes only the current team during rapid shift changes and keeps keyboard focus on the selected tab', async () => {
    connect()
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByRole('tab', { name: /第2班/ }))
    await user.keyboard('{ArrowRight}{Home}{End}')
    const third = screen.getByRole('tab', { name: /第3班/ })
    expect(third).toHaveFocus()
    expect(third).toHaveAttribute('aria-selected', 'true')
    const board = within(screen.getByRole('tabpanel'))
    expect(board.getByRole('button', { name: /贸易站.*巫恋/ })).toBeInTheDocument()
    expect(board.queryByRole('button', { name: /贸易站.*推进之王/ })).not.toBeInTheDocument()
    expect(screen.getAllByRole('tabpanel')).toHaveLength(1)
  })

  it('keeps occupants in their slots and exposes only the latest team while animations overlap', async () => {
    connect()
    vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(0)
    const user = userEvent.setup()
    render(<MotionPreferenceProvider><MemoryRouter initialEntries={['/v2']}><V2Page /></MemoryRouter></MotionPreferenceProvider>)
    const room = within(screen.getByRole('tabpanel')).getByRole('button', { name: /贸易站.*推进之王/ })
    const slot = room.querySelector<HTMLElement>('.v2-operator')!
    const originalOccupants = new Map([...document.querySelectorAll<HTMLElement>('.v2-room-card .v2-operator')].map((element) => [element, element.dataset.operatorName]))
    await user.click(screen.getByRole('tab', { name: /第3班/ }))
    for (const [element, name] of originalOccupants) {
      if (!element.isConnected) continue
      expect(element.querySelector('.v2-operator-content:not([inert])')?.hasAttribute('data-shift-change')).toBe(element.dataset.operatorName !== name)
    }
    expect(room.querySelector('.v2-operator')).toBe(slot)
    expect(within(slot).getByRole('img', { name: '巫恋' })).toBeInTheDocument()
    expect(within(slot).queryByRole('img', { name: '但书' })).not.toBeInTheDocument()
    expect(slot.querySelector('[aria-hidden="true"]')).toHaveAttribute('inert')
    await user.click(screen.getByRole('tab', { name: /第2班/ }))
    await user.click(screen.getByRole('tab', { name: /第1班/ }))
    expect(within(slot).getByRole('img', { name: '但书' })).toBeInTheDocument()
    expect(within(slot).queryByRole('img', { name: '巫恋' })).not.toBeInTheDocument()
    expect(within(screen.getByRole('tabpanel')).getByRole('button', { name: /贸易站.*推进之王/ })).toBe(room)
  })

  it('applies the shared reduced-animation setting from V2 without generating or losing the selected team', async () => {
    // Keep CI frame delays from automatically enabling reduced motion before the manual toggle.
    vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(0)
    const user = userEvent.setup()
    render(<V3ThemeProvider><MotionPreferenceProvider><MemoryRouter initialEntries={['/v2']}><V2Page /></MemoryRouter></MotionPreferenceProvider></V3ThemeProvider>)
    await user.click(screen.getByRole('tab', { name: /第2班/ }))
    const settingsButton = screen.getByRole('button', { name: copy.v2.appearance.title })
    expect(settingsButton).toBeVisible()
    await user.click(settingsButton)
    const dialog = within(await screen.findByRole('dialog', { name: copy.v2.appearance.title }))
    await user.click(dialog.getByRole('button', { name: `${copy.common.components_ThemeSwitcher_001}：${copy.common.components_ThemeSwitcher_003}` }))
    await user.click(screen.getByRole('menuitemradio', { name: copy.common.components_ThemeSwitcher_005 }))
    expect(document.documentElement).toHaveClass('dark')
    expect(window.localStorage.getItem('maatool-theme')).toBe('dark')
    expect(dialog.getByRole('radio', { name: 'V2.5' })).toBeChecked()
    expect(window.localStorage.getItem('maatool-ui-version')).toBeNull()
    await user.click(dialog.getByRole('radio', { name: 'V3 Alpha' }))
    expect(document.documentElement).toHaveAttribute('data-ui-version', '3-alpha')
    expect(window.localStorage.getItem('maatool-ui-version')).toBe('3-alpha')
    expect(document.querySelector('.v2-room-grid')).toBeInTheDocument()
    expect(document.querySelector('.v3-duty-sheet')).not.toBeInTheDocument()
    await user.click(dialog.getByRole('radio', { name: 'V3 Beta' }))
    expect(document.querySelector('.v3-duty-sheet')).toBeInTheDocument()
    expect(document.documentElement).toHaveAttribute('data-ui-version', '3')
    expect(window.localStorage.getItem('maatool-ui-version')).toBe('3')
    await user.click(dialog.getByRole('radio', { name: 'V2.5' }))
    expect(document.documentElement).toHaveAttribute('data-ui-version', '2.5')
    expect(window.localStorage.getItem('maatool-ui-version')).toBe('2.5')
    expect(document.documentElement).toHaveClass('dark')
    const toggle = dialog.getByRole('radio', { name: copy.v2.appearance.motionModes.reduced })
    expect(toggle).not.toBeChecked()
    await user.click(toggle)
    expect(document.documentElement).toHaveAttribute('data-reduced-motion')
    expect(window.localStorage.getItem('maatool-reduce-motion')).toBe('reduced')
    await user.click(document.querySelector('[data-slot="dialog-overlay"]')!)
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(settingsButton).toHaveFocus())
    expect(screen.getByRole('tab', { name: /第2班/ })).toHaveAttribute('aria-selected', 'true')
    await user.click(screen.getByRole('button', { name: copy.v2.list }))
    expect(screen.getByRole('button', { name: copy.v2.list })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('tab', { name: /第2班/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('button', { name: `${copy.common.components_ThemeSwitcher_001}：${copy.common.components_ThemeSwitcher_005}` })).toBeVisible()
    await user.click(screen.getByRole('button', { name: copy.v2.appearance.title }))
    expect(within(await screen.findByRole('dialog')).getByRole('radio', { name: copy.v2.appearance.motionModes.reduced })).toBeChecked()
    expect(mocks.workflow).not.toHaveBeenCalled()
  })

  it('restores focus and releases the modal before reopening', async () => {
    const user = userEvent.setup()
    mount()
    const opener = screen.getByRole('button', { name: copy.v2.sidebar.editOperators })
    await user.click(opener)
    const dialog = await screen.findByRole('dialog', { name: copy.v2.operators })
    expect(dialog).toContainElement(document.activeElement as HTMLElement)
    await dismissDrawer(user)
    await waitFor(() => expect(opener).toHaveFocus())
    expect(document.body).not.toHaveAttribute('data-scroll-locked')
    await user.click(opener)
    expect(await screen.findByRole('dialog', { name: copy.v2.operators })).toBeInTheDocument()
    await dismissDrawer(user)
    await waitFor(() => expect(opener).toHaveFocus())
  })

  it('marks the correct drone target using one-based result indices in each shift', async () => {
    connect()
    const user = userEvent.setup()
    mount()
    expect(within(screen.getByRole('button', { name: /制造站.*温蒂/ })).getByTitle(copy.v2.drones)).toBeInTheDocument()
    expect(within(screen.getByRole('button', { name: /制造站.*槐琥/ })).queryByTitle(copy.v2.drones)).not.toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: /第2班/ }))
    expect(within(screen.getByRole('button', { name: /制造站.*夜烟/ })).getByTitle(copy.v2.drones)).toBeInTheDocument()
    expect(within(screen.getByRole('button', { name: /制造站.*泡泡/ })).queryByTitle(copy.v2.drones)).not.toBeInTheDocument()
  })

  it.each([summary.id, 'other'])('only shows download feedback inside the matching result drawer (%s)', async resultId => {
    const workflow = connect()
    workflow.view.downloadNotice = { resultId, format: 'maa', message: copy.inventory.maa_export_started }
    mount()
    await userEvent.click(screen.getByRole('button', { name: copy.v2.export }))
    const dialog = within(await screen.findByRole('dialog', { name: copy.v2.exportTitle }))
    const message = dialog.queryByText(copy.inventory.maa_export_started)
    if (resultId === summary.id) expect(message).toBeVisible()
    else expect(message).toBeNull()
  })

  it('exports the selected result from one drawer and preserves the selected shift on close', async () => {
    const workflow = connect()
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByRole('tab', { name: /第2班/ }))
    const opener = screen.getByRole('button', { name: copy.v2.export })
    await user.click(opener)
    const dialog = within(await screen.findByRole('dialog', { name: copy.v2.exportTitle }))
    expect(dialog.getByText(copy.v2.imageShift(SAMPLE_RESULT.plans[1].name))).toBeInTheDocument()
    await user.click(dialog.getByRole('button', { name: copy.v2.exportMaa }))
    expect(workflow.commands.handleDownloadMAA).toHaveBeenCalledOnce()
    await user.click(dialog.getByRole('button', { name: copy.domain.components_result_panel_ResultPanel_039 }))
    expect(workflow.commands.handleDownloadFullResult).toHaveBeenCalledOnce()
    expect(dialog.queryByRole('tablist')).not.toBeInTheDocument()
    await dismissDrawer(user)
    await waitFor(() => expect(opener).toHaveFocus())
    expect(screen.getByRole('tab', { name: /第2班/ })).toHaveAttribute('aria-selected', 'true')
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
  })

  it.each([
    { name: 'free', direct: false, balance: 0, loaded: true, error: null, enabled: true, mode: 'maa', message: copy.optimize.maa_export.free, available: false },
    { name: 'coupon', direct: false, balance: 1, loaded: true, error: null, enabled: true, mode: 'maa', message: copy.optimize.maa_export.coupon, available: true },
    { name: 'paid or active trial', direct: true, balance: 0, loaded: false, error: null, enabled: true, mode: 'maa', message: copy.optimize.maa_export.direct, available: true },
    { name: 'inventory loading', direct: false, balance: 0, loaded: false, error: null, enabled: true, mode: 'maa', message: copy.optimize.maa_export.checking, available: false },
    { name: 'inventory failed with stale coupon', direct: false, balance: 1, loaded: true, error: 'Inventory unavailable', enabled: true, mode: 'maa', message: copy.optimize.maa_export.failed, available: false },
    { name: 'service unavailable', direct: true, balance: 1, loaded: true, error: null, enabled: false, mode: 'maa', message: copy.optimize.maa_export.disabled, available: false },
    { name: 'rotation with export rights', direct: true, balance: 1, loaded: true, error: null, enabled: true, mode: 'rotation', message: copy.optimize.maa_export.rotation, available: false },
  ] as const)('explains $name exports before generation and inside the export drawer', async ({ direct, balance, loaded, error, enabled, mode, message, available }) => {
    const workflow = connect()
    workflow.queries.userCanExportMaaWithoutCoupon = direct
    workflow.queries.itemBalances = { maa_export_trial_coupon: balance }
    workflow.queries.inventoryLoaded = loaded
    workflow.queries.inventoryError = error
    workflow.state.activeConfig = { ...SAMPLE_CONFIG, schedule_mode: mode }
    workflow.state.historyItem = { result: { ...SAMPLE_RESULT, schedule_mode: mode } }
    mocks.features.mockReturnValue({ status: 'ready', features: { ...DEFAULT_SITE_FEATURES, maa_export: enabled }, retry: vi.fn() })
    const user = userEvent.setup()
    mount('/v2?section=generation')
    const generation = await screen.findByRole('region', { name: copy.v2.generation })
    expect(await within(generation).findByText(message)).toBeVisible()
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
    await user.click(screen.getByRole('link', { name: copy.v2.overview }))
    await user.click(screen.getByRole('button', { name: copy.v2.export }))
    const dialog = within(await screen.findByRole('dialog', { name: copy.v2.exportTitle }))
    expect(dialog.getByText(message)).toBeVisible()
    const download = dialog.queryByRole('button', { name: copy.v2.exportMaa })
    if (!enabled) expect(download).not.toBeInTheDocument()
    else if (mode === 'rotation') expect(download).toBeDisabled()
    else {
      expect(download).toBeEnabled()
      if (available) {
        await user.click(download!)
        expect(workflow.commands.handleDownloadMAA).toHaveBeenCalledOnce()
      }
    }
    if (!available) expect(workflow.commands.handleDownloadMAA).not.toHaveBeenCalled()
    expect(dialog.getByRole('button', { name: copy.domain.result_image.all })).toBeEnabled()
    expect(session.persistWorkspacePatch).not.toHaveBeenCalled()
  })

  it('opens export options from result help and restores focus without downloading', async () => {
    const workflow = connect()
    const user = userEvent.setup()
    const help = copy.v2.workspaceAssistant
    mount()
    const trigger = screen.getByRole('button', { name: help.helpTitles.result })
    await user.click(trigger)
    const panel = within(await screen.findByRole('dialog', { name: help.helpTitles.result }))
    await user.click(panel.getByRole('button', { name: help.helpTopics.result[1] }))
    await user.click(panel.getByRole('button', { name: help.openExport }))
    expect(await screen.findByRole('dialog', { name: copy.v2.exportTitle })).toBeVisible()
    expect(screen.queryByRole('dialog', { name: help.helpTitles.result })).not.toBeInTheDocument()
    expect(workflow.commands.handleDownloadMAA).not.toHaveBeenCalled()
    expect(mocks.image).not.toHaveBeenCalled()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(trigger).toHaveFocus())
  })

  it.each(['maa', 'full'] as const)('shows %s failures inside the drawer and retries the same export without losing the selected shift', async (format) => {
    const workflow = connect()
    workflow.view.exportFailure = { format, resultId: summary.id, error: new Error('连接中断，请检查网络。') }
    const user = userEvent.setup()
    const page = mount()
    await user.click(screen.getByRole('tab', { name: /第2班/ }))
    await user.click(screen.getByRole('button', { name: copy.v2.export }))
    const dialog = within(await screen.findByRole('dialog', { name: copy.v2.exportTitle }))
    expect(dialog.getByRole('alert')).toHaveTextContent('连接中断，请检查网络。')
    expect(dialog.getByRole('alert')).toHaveTextContent(copy.v2.exportRetryHelp)
    await user.click(dialog.getByRole('button', { name: copy.v2.exportRetry }))
    expect(format === 'maa' ? workflow.commands.handleDownloadMAA : workflow.commands.handleDownloadFullResult).toHaveBeenCalledOnce()
    workflow.view.exportFailure = null
    page.rerender(<MemoryRouter initialEntries={['/v2']}><V2Page /><RouteLocation /></MemoryRouter>)
    expect(dialog.queryByRole('alert')).not.toBeInTheDocument()
    expect(dialog.getByText(copy.v2.imageShift(SAMPLE_RESULT.plans[1].name))).toBeInTheDocument()
  })

  it.each([
    ['maa_export_coupon_required', 403, 'inventory', copy.v2.exportInventoryAction],
    ['result_not_found', 404, 'plans', copy.v2.exportPlansAction],
    ['full_result_export_forbidden', 403, 'pricing', copy.v2.comparePlans],
    ['maa_export_result_invalid', 422, 'generation', copy.v2.exportGenerateAction],
    ['login_required', 401, 'generation', copy.v2.exportLoginAction],
  ] as const)('offers recovery for %s without submitting another export', async (code, status, section, label) => {
    const workflow = connect()
    workflow.view.exportFailure = { format: 'maa', resultId: summary.id, error: new ApiError('本次导出失败', status, { code }, '/api/user/maa-export') }
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByRole('button', { name: copy.v2.export }))
    const dialog = within(await screen.findByRole('dialog', { name: copy.v2.exportTitle }))
    expect(dialog.getByRole('alert')).toHaveTextContent('本次导出失败')
    if (status === 401) session = { ...session, authStatus: 'anonymous', user: null }
    await user.click(dialog.getByRole('button', { name: label }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    if (status !== 401) await waitFor(() => expect(screen.getByTestId('route-location')).toHaveTextContent(`section=${section}`))
    if (status === 401) {
      expect(screen.getByTestId('route-location')).toHaveAttribute('data-pathname', '/login')
      expect(session.retryAuth).not.toHaveBeenCalled()
    }
    expect(workflow.commands.handleDownloadMAA).not.toHaveBeenCalled()
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
  })

  it('keeps failures attached to their original saved result when another result opens', async () => {
    const workflow = connect()
    workflow.view.exportFailure = { format: 'maa', resultId: 'another-result', error: new Error('另一份结果失败') }
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByRole('button', { name: copy.v2.export }))
    const dialog = within(await screen.findByRole('dialog', { name: copy.v2.exportTitle }))
    expect(dialog.queryByRole('alert')).not.toBeInTheDocument()
  })

  it.each(['service', 'permission', 'analysis', 'preview'] as const)('keeps complete calculation exports gated by %s', async (restriction) => {
    const workflow = connect()
    if (restriction === 'service') mocks.features.mockReturnValue({ status: 'ready', features: { ...DEFAULT_SITE_FEATURES, full_result_export: false }, retry: vi.fn() })
    if (restriction === 'permission') workflow.queries.userCanDownloadFullResult = false
    if (restriction === 'analysis') workflow.queries.userCanViewFullData = false
    if (restriction === 'preview') workflow.state.historyItem = { result: { ...SAMPLE_RESULT, preview_limit: { room_limit: 1, hidden_room_count: 1, notice: 'Preview' } } }
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByRole('button', { name: copy.v2.export }))
    const dialog = within(await screen.findByRole('dialog', { name: copy.v2.exportTitle }))
    expect(dialog.queryByRole('button', { name: copy.domain.components_result_panel_ResultPanel_039 })).not.toBeInTheDocument()
    expect(dialog.getByRole('button', { name: copy.domain.result_image.current })).toBeEnabled()
    expect(workflow.commands.handleDownloadFullResult).not.toHaveBeenCalled()
  })

  it('keeps image exports and execution guidance available when MAA export is unavailable', async () => {
    const workflow = connect()
    workflow.state.historyItem = { result: { ...SAMPLE_RESULT, schedule_mode: 'rotation' } }
    const user = userEvent.setup()
    const page = mount()
    await user.click(screen.getByRole('button', { name: copy.v2.export }))
    const dialog = within(await screen.findByRole('dialog', { name: copy.v2.exportTitle }))
    expect(dialog.getByRole('button', { name: copy.v2.exportMaa })).toBeDisabled()
    expect(dialog.getByText(copy.optimize.maa_export.rotation)).toBeInTheDocument()
    expect(dialog.getByRole('button', { name: copy.domain.result_image.all })).toBeEnabled()
    expect(dialog.getByText(copy.domain.components_result_panel_Guides_001)).toBeInTheDocument()
    mocks.features.mockReturnValue({ status: 'ready', features: { ...DEFAULT_SITE_FEATURES, maa_export: false }, retry: vi.fn() })
    page.rerender(<MemoryRouter initialEntries={['/v2']}><V2Page /><RouteLocation /></MemoryRouter>)
    expect(dialog.queryByRole('button', { name: copy.v2.exportMaa })).not.toBeInTheDocument()
    expect(workflow.commands.handleDownloadMAA).not.toHaveBeenCalled()
  })

  it('retries failed image exports and locks concurrent downloads without losing the selected shift', async () => {
    connect()
    mocks.image.mockRejectedValueOnce(new Error('Canvas unavailable'))
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByRole('tab', { name: /第2班/ }))
    await user.click(screen.getByRole('button', { name: copy.v2.export }))
    const dialog = within(await screen.findByRole('dialog', { name: copy.v2.exportTitle }))
    const current = dialog.getByRole('button', { name: copy.domain.result_image.current })
    const all = dialog.getByRole('button', { name: copy.domain.result_image.all })
    await user.click(current)
    expect(await dialog.findByRole('alert')).toHaveTextContent(copy.v2.exportImageCanvasFailed)
    expect(dialog.getByRole('alert')).toHaveTextContent(copy.v2.exportImageHelp)
    expect(mocks.image).toHaveBeenCalledWith(expect.objectContaining({ version: 'v2', planIndex: 1, isRotationMode: false }))
    let finish!: () => void
    mocks.image.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve }))
    await user.click(dialog.getByRole('button', { name: copy.v2.exportRetry }))
    expect(current).toBeDisabled()
    expect(all).toBeDisabled()
    expect(dialog.getByRole('status', { name: copy.domain.result_image.busy })).toHaveAttribute('aria-busy', 'true')
    await user.click(all)
    expect(mocks.image).toHaveBeenCalledTimes(2)
    await act(async () => { finish() })
    await waitFor(() => expect(all).toBeEnabled())
    expect(dialog.queryByRole('alert')).not.toBeInTheDocument()
    await user.click(all)
    expect(mocks.image).toHaveBeenLastCalledWith(expect.objectContaining({ planIndex: undefined }))
  })

  it('rejects malformed operator fields without replacing the currently displayed data', async () => {
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByRole('button', { name: copy.v2.sidebar.editOperators }))
    const dialog = await screen.findByRole('dialog')
    const input = within(dialog).getByLabelText(copy.v2.uploadMaa)
    const file = new File([JSON.stringify([{ ...SAMPLE_OPERATORS[0], name: 123 }])], 'operators.json', { type: 'application/json' })
    Object.defineProperty(file, 'text', { value: async () => JSON.stringify([{ ...SAMPLE_OPERATORS[0], name: 123 }]) })
    await user.upload(input, file)
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(copy.v2.uploadFailed)
    await user.type(within(dialog).getByRole('textbox', { name: copy.v2.searchOperators }), '但书')
    expect(within(dialog).getByText('但书')).toBeInTheDocument()
    expect(session.persistWorkspacePatch).not.toHaveBeenCalled()
    expect(mocks.workflow).not.toHaveBeenCalled()
  })

  it('imports valid operator data with additional metadata without running a calculation', async () => {
    const user = userEvent.setup()
    mount()
    await user.click(await screen.findByRole('button', { name: copy.v2.sidebar.editOperators }))
    const dialog = await screen.findByRole('dialog')
    const json = JSON.stringify([{ ...SAMPLE_OPERATORS[0], importedFrom: 'maa' }])
    const file = new File([json], 'operators.json', { type: 'application/json' })
    Object.defineProperty(file, 'text', { value: async () => json })
    await user.upload(await within(dialog).findByLabelText(copy.v2.uploadMaa), file)
    expect(await within(dialog).findByRole('status')).toBeInTheDocument()
    expect(within(dialog).getByText(SAMPLE_OPERATORS[0].name)).toBeInTheDocument()
    expect(within(dialog).queryByText(SAMPLE_OPERATORS[1].name)).not.toBeInTheDocument()
    expect(session.persistWorkspacePatch).not.toHaveBeenCalled()
    expect(mocks.workflow).not.toHaveBeenCalled()
    await dismissDrawer(user)
    expect(screen.getByRole('status')).toHaveTextContent(copy.v2.demoConfigChanged)
  })

  it('lets guests browse all three advanced result views without starting tasks or editing data', async () => {
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByRole('button', { name: copy.v2.analysisTab }))
    expect(screen.getByText(copy.v2.advancedSample.readonly)).toBeVisible()
    expect(screen.getByRole('region', { name: copy.v2.stationOutput })).toBeVisible()
    expect(screen.getByRole('region', { name: copy.v2.sanityCalculation })).toBeVisible()

    await user.click(screen.getByRole('button', { name: copy.v2.manualTab }))
    const board = within(await screen.findByRole('region', { name: copy.domain.result_board_v2.tab }))
    const shifts = board.getAllByRole('tab')
    await user.click(shifts[1])
    expect(shifts[1]).toHaveAttribute('aria-selected', 'true')
    expect(board.queryByRole('button', { name: /编辑|调整/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: copy.domain.manual_schedule.simulate })).not.toBeInTheDocument()
    expect(mocks.manual).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: copy.v2.trainingTab }))
    const single = await screen.findByRole('checkbox', { name: copy.optimize.components_UpgradeSuggestions_007 })
    await user.click(single)
    expect(screen.getAllByRole('article').length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: /加入培养/ })).not.toBeInTheDocument()
    expect(session.persistWorkspacePatch).not.toHaveBeenCalled()
    expect(mocks.workflow).not.toHaveBeenCalled()
  })

  it('keeps sample operator data read-only when searching and leaves the result unchanged', async () => {
    const user = userEvent.setup()
    mount('/v2', '3-alpha')
    await user.click(await screen.findByRole('button', { name: copy.v2.sidebar.editOperators }))
    const dialog = await screen.findByRole('dialog')
    const search = await within(dialog).findByRole('textbox', { name: copy.v2.searchOperators })
    await user.type(search, '但书')
    expect(search).toHaveFocus()
    expect(within(dialog).getByText('但书')).toBeInTheDocument()
    expect(within(dialog).queryByText('推进之王')).not.toBeInTheDocument()
    const cards = within(within(dialog).getByRole('list', { name: copy.v2.operatorManagement.list }))
    expect(cards.getByText(copy.v2.ownedLabel)).toBeInTheDocument()
    expect(cards.getByText(copy.v2.elite(0))).toBeInTheDocument()
    expect(cards.getByText(copy.v2.operatorLevel(1))).toBeInTheDocument()
    expect(within(dialog).queryByRole('checkbox')).not.toBeInTheDocument()
    expect(within(dialog).getByRole('combobox')).toHaveAccessibleName(copy.v2.operatorManagement.filterStage)
    expect(cards.queryByRole('combobox')).not.toBeInTheDocument()
    await user.tab()
    expect(within(dialog).getByRole('button', { name: copy.v2.operatorManagement.details('但书') })).toHaveFocus()
    await dismissDrawer(user)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: copy.v2.lmd })).getByText('51,745')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /第1班/ })).toBeInTheDocument()
    expect(session.persistWorkspacePatch).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: copy.v2.generateMine }))
    expect(await screen.findByRole('progressbar', { name: copy.v2.firstSchedule.title })).toHaveAttribute('value', '0')
    expect(screen.getByTestId('route-location')).toHaveTextContent('?section=generation')
    expect(screen.queryByRole('heading', { name: copy.auth.pageTitle })).not.toBeInTheDocument()
    expect(mocks.workflow).not.toHaveBeenCalled()
  })

  it('loads the result only after leaving help for the overview', async () => {
    const workflow = connect()
    const user = userEvent.setup()
    mount('/v2?section=help')
    await screen.findByRole('searchbox', { name: copy.public.faq_search_label })
    expect(workflow.commands.handleViewHistory).not.toHaveBeenCalled()
    expect(screen.queryByText(copy.v2.ownSource)).not.toBeInTheDocument()
    const navigation = screen.getByRole('navigation', { name: copy.v2.navigation })
    await user.click(within(navigation).getByRole('link', { name: sectionLabels.overview }))
    await waitFor(() => expect(workflow.commands.handleViewHistory).toHaveBeenCalledOnce())
    expect(screen.getByText(copy.v2.ownSource)).toBeInTheDocument()
  })

  it.each(['generation', 'authorize', 'save', 'read'] as const)('routes overview recovery to the failed operation (%s) without submitting', async kind => {
    const workflow = connect()
    const user = userEvent.setup()
    const selected = { ...summary, id: 'selected-A', result: SAMPLE_RESULT }
    const failedRead = { ...summary, id: 'failed-B' }
    workflow.state.historyItem = selected
    if (kind === 'read') Object.assign(workflow.view, { workspaceError: '读取失败', failedRead })
    else Object.assign(workflow.view, { inlineError: { scope: 'generate', message: '未生成',
      recoveryAction: kind === 'authorize' ? 'reauthorize' : undefined, retry: kind === 'save' ? 'save' : undefined } })
    mount()
    const alert = await screen.findByRole('alert')
    const name = { generation: copy.v2.exportGenerateAction, authorize: copy.v2.goAuthorize, save: copy.optimize.generation.retry_save, read: copy.v2.retry }[kind]
    await user.click(within(alert).getByRole('button', { name }))
    if (kind === 'authorize' || kind === 'generation') await waitFor(() => expect(screen.getByTestId('route-location')).toHaveTextContent('section=generation'))
    expect(workflow.commands.handleViewHistory.mock.calls).toEqual(kind === 'read' ? [[failedRead]] : [])
    expect(workflow.state.historyItem).toBe(selected)
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
    expect(session.retryConfigSave).toHaveBeenCalledTimes(kind === 'save' ? 1 : 0)
  })

  it('opens an existing personal result automatically but submits no new calculation on entry', async () => {
    const workflow = connect()
    mount()
    await waitFor(() => expect(workflow.commands.handleViewHistory).toHaveBeenCalledOnce())
    expect(workflow.commands.handleViewHistory).toHaveBeenCalledWith(summary)
    expect(screen.getByText(copy.v2.ownSource)).toBeInTheDocument()
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
  })

  it('lets a CDK profile generate without displaying or depending on a legacy billing quote', async () => {
    const workflow = connect()
    const user = userEvent.setup()
    workflow.queries.billingQuoteLoading = true
    workflow.queries.billingQuote = { charge: '3', available: '2', tier: null, sufficient: false }
    mount()
    await waitFor(() => expect(workflow.commands.handleViewHistory).toHaveBeenCalledOnce())
    expect(screen.queryByText(/积分/)).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: copy.metered.quote.go_to_balance })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: copy.v2.regenerate })).not.toBeDisabled()
    await user.click(screen.getByRole('button', { name: copy.v2.regenerate }))
    await waitFor(() => expect(workflow.commands.handleGenerate).toHaveBeenCalledOnce())
    expect(workflow.commands.refreshBillingQuote).not.toHaveBeenCalled()
  })

  it.each(['metered_personal', 'metered_commercial'] as const)('does not connect the scheduler or list a retired %s profile', async (kind) => {
    const workflow = connect()
    session.activeProfile!.kind = kind
    session.activeProfile!.display_name = 'Retired profile'
    const user = userEvent.setup()
    mount()
    expect(screen.getByText(copy.v2.sampleSource)).toBeInTheDocument()
    expect(mocks.workflow).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Retired profile' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).queryByRole('button', { name: /Retired profile/ })).not.toBeInTheDocument()
    expect(within(dialog).getByText(copy.v2.accountDrawer.empty)).toBeInTheDocument()
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
  })

  it('shows workflow validation errors on the page and inside the configuration drawer', async () => {
    const workflow = connect()
    workflow.view.configToast = { message: 'Invalid schedule configuration' }
    const user = userEvent.setup()
    mount()
    expect(screen.getByRole('alert')).toHaveTextContent('Invalid schedule configuration')
    await user.click(screen.getByRole('button', { name: copy.v2.sidebar.editConfig }))
    expect(within(await screen.findByRole('dialog')).getByRole('alert')).toHaveTextContent('Invalid schedule configuration')
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
  })

  it('keeps incomplete configuration feedback in the drawer without a validation toast', async () => {
    const workflow = connect()
    workflow.state.activeConfig = normalizeConfig(SAMPLE_CONFIG)
    workflow.state.activeConfig.product_requirements.manufacturing_stations['Pure Gold'] += 1
    workflow.view.configValidation = validateScheduleConfig(workflow.state.activeConfig)
    if (workflow.view.configValidation.ok) throw new Error('Expected an incomplete configuration')
    const message = workflow.view.configValidation.message
    workflow.view.configToast = { message }
    session.configSyncStatus = 'pending'
    const user = userEvent.setup()
    mount()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: copy.v2.sidebar.editConfig }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(message)).toHaveAttribute('role', 'status')
    expect(within(dialog).getAllByText(message)).toHaveLength(1)
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument()
    expect(within(dialog).queryByText(copy.v2.saveFailed)).not.toBeInTheDocument()
    expect(within(dialog).queryByText(copy.workspace.config_save_pending)).not.toBeInTheDocument()
  })

  it('retains the save retry action in the configuration drawer after a request failure', async () => {
    connect()
    session.configSyncStatus = 'failed'
    const user = userEvent.setup()
    mount('/v2?panel=config')
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: copy.workspace.config_save_failed_short }))
    expect(session.retryConfigSave).toHaveBeenCalledOnce()
  })

  it('requires layout confirmation before completing configuration', async () => {
    const user = userEvent.setup()
    mount('/v2?panel=config')
    const dialog = within(await screen.findByRole('dialog'))
    await user.click(await dialog.findByRole('button', { name: '右满252（B）' }))
    const done = dialog.getByRole('button', { name: copy.v2.configEditor.reviewLayout })
    expect(done).toHaveAccessibleDescription(copy.common.facilityLayoutRequired)
    done.focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(dialog.getByRole('button', { name: copy.common.facilityLayoutConfirm })).toHaveFocus())
    await user.keyboard('{Enter}')
    expect(done).toHaveAccessibleName(copy.v2.configEditor.reviewLayout)
    await user.click(dialog.getByRole('button', { name: copy.common.facilityLayoutConfirmCollapse }))
    expect(done).toHaveAccessibleName(copy.v2.done)
    expect(dialog.queryByText(copy.common.facilityLayoutRequired)).not.toBeInTheDocument()
    await user.click(dialog.getByRole('button', { name: copy.common.facilityLayoutEdit }))
    expect(done).toHaveAccessibleName(copy.v2.configEditor.reviewLayout)
    await user.click(dialog.getByRole('tab', { name: copy.v2.configEditor.common }))
    await user.click(dialog.getByRole('button', { name: '243 均衡' }))
    expect(done).toHaveAccessibleName(copy.v2.configEditor.reviewLayout)
    await user.click(dialog.getByRole('button', { name: copy.v2.configEditor.confirmLayout }))
    await user.click(dialog.getByRole('button', { name: copy.common.facilityLayoutConfirm }))
    await user.click(dialog.getByRole('button', { name: copy.common.facilityLayoutConfirmCollapse }))
    expect(done).toHaveAttribute('aria-disabled', 'false')
    await user.click(done)
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('writes the successfully selected profile into the route for refresh restoration', async () => {
    connect()
    const second = { ...session.activeProfile!, id: 'profile-2', display_name: 'Second Doctor' }
    session.cdkProfiles.push(second)
    vi.mocked(session.refreshProfileWorkspace).mockResolvedValue(true)
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByRole('button', { name: /My Doctor/ }))
    const profiles = within(within(await screen.findByRole('dialog')).getByRole('region', { name: copy.v2.profiles }))
    expect(profiles.getByRole('button', { name: /My Doctor/, pressed: true })).toBeVisible()
    await user.click(profiles.getByRole('button', { name: /Second Doctor/, pressed: false }))
    await waitFor(() => expect(screen.getByTestId('route-location')).toHaveTextContent('profile_id=profile-2'))
    expect(session.flushConfigSave).toHaveBeenCalledOnce()
    expect(session.refreshProfileWorkspace).toHaveBeenCalledWith(second)
    expect(mocks.session).toHaveBeenLastCalledWith('profile-2', true, true)
  })

  it.each(['overview', 'generation'])('cancels the current job from %s through the existing task controller while retaining the result', async (section) => {
    const workflow = connect()
    workflow.state.loading = true
    workflow.state.progress = { mode: 'generate', startedAt: Date.now(), jobId: 'running-job', estimatePhase: 'running' }
    const job = { id: 'running-job', canCancel: true, cancellationRequested: false }
    const cancel = vi.fn(async () => undefined)
    mocks.tasks.mockReturnValue({ jobs: [job], cancel, busyJobId: null, error: null, notice: null })
    const user = userEvent.setup()
    const view = mount(`/v2?section=${section}`)
    await act(async () => { await vi.dynamicImportSettled() })
    const progress = within(await screen.findByRole('region', { name: copy.common.components_ScheduleProgress_001 }))
    await user.click(progress.getByRole('button', { name: copy.v2.stopSchedule }))
    expect(cancel).toHaveBeenCalledWith(job)
    mocks.tasks.mockReturnValue({ jobs: [job], cancel, busyJobId: job.id, error: null, notice: null })
    view.rerender(<MemoryRouter initialEntries={[`/v2?section=${section}`]}><V2Page /><RouteLocation /></MemoryRouter>)
    const stopping = screen.getByRole('button', { name: copy.v2.stopping })
    expect(stopping).toBeDisabled()
    expect(stopping).toHaveAttribute('aria-busy', 'true')
    await user.click(stopping)
    expect(cancel).toHaveBeenCalledOnce()
    if (section === 'generation') await user.click(screen.getByRole('link', { name: copy.v2.overview }))
    await waitFor(() => expect(within(screen.getByRole('region', { name: copy.v2.lmd })).getByText('53,595')).toBeInTheDocument())
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
  })

  it('retains the last personal result while generating instead of replacing it with demo data', async () => {
    const workflow = connect()
    workflow.state.historyItem = { result: { ...SAMPLE_RESULT, daily_production: { trading: { LMD: 12345 } } } }
    const { rerender } = mount()
    await waitFor(() => expect(workflow.commands.handleViewHistory).toHaveBeenCalledOnce())
    expect(within(screen.getByRole('region', { name: copy.v2.lmd })).getByText('12,345')).toBeInTheDocument()
    workflow.state.historyItem = null as unknown as typeof workflow.state.historyItem
    workflow.state.loading = true
    await act(async () => rerender(<MemoryRouter initialEntries={['/v2']}><V2Page /></MemoryRouter>))
    expect(within(screen.getByRole('region', { name: copy.v2.lmd })).getByText('12,345')).toBeInTheDocument()
    expect(screen.queryByText(copy.v2.sampleSource)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: copy.v2.generating })).toBeDisabled()
  })

  it('shows personal ownership, elite stages and levels without allowing manual edits', async () => {
    const workflow = connect()
    workflow.state.mergedOperators = [
      { ...SAMPLE_OPERATORS[0], own: true, elite: 2, level: 90 },
      { ...SAMPLE_OPERATORS[1], own: false, elite: 0, level: 0 },
    ]
    session.license = { ...session.license!, operators: workflow.state.mergedOperators }
    const user = userEvent.setup()
    mount('/v2', '3-alpha')
    await user.click(screen.getByRole('button', { name: copy.v2.sidebar.editOperators }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(copy.v2.operatorDescription)).toBeInTheDocument()
    const cards = within(within(dialog).getByRole('list', { name: copy.v2.operatorManagement.list }))
    expect(cards.getByText(copy.v2.ownedLabel)).toBeInTheDocument()
    expect(cards.getByText(copy.v2.notOwnedLabel)).toBeInTheDocument()
    expect(cards.getByText(copy.v2.elite(2))).toBeInTheDocument()
    expect(cards.getByText(copy.v2.elite(0))).toBeInTheDocument()
    expect(within(dialog).getByText(copy.v2.operatorLevel(90))).toBeInTheDocument()
    expect(cards.getByText(copy.v2.operatorLevel(0))).toBeInTheDocument()
    expect(within(dialog).queryByRole('checkbox')).not.toBeInTheDocument()
    expect(within(dialog).getByRole('combobox')).toHaveAccessibleName(copy.v2.operatorManagement.filterStage)
    expect(cards.queryByRole('combobox')).not.toBeInTheDocument()
    await user.type(within(dialog).getByRole('textbox', { name: copy.v2.searchOperators }), 'danshu')
    expect(within(dialog).getByText('但书')).toBeInTheDocument()
    expect(within(dialog).queryByText('推进之王')).not.toBeInTheDocument()
    expect(session.persistWorkspacePatch).not.toHaveBeenCalled()
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
    await dismissDrawer(user)
    expect(screen.queryByText(copy.v2.scheduleCheck.config)).not.toBeInTheDocument()
  })

  it('imports personal operators through workspace validation without triggering calculation and clears obsolete elite overrides', async () => {
    const workflow = connect()
    const user = userEvent.setup()
    mount()
    await user.click(await screen.findByRole('button', { name: copy.v2.sidebar.editOperators }))
    const dialog = await screen.findByRole('dialog')
    const operators = SAMPLE_OPERATORS.map((operator) => operator.name === '但书' ? { ...operator, elite: 1 } : operator)
    const json = JSON.stringify(operators)
    const file = new File([json], 'operators.json', { type: 'application/json' })
    Object.defineProperty(file, 'text', { value: async () => json })
    await user.upload(await within(dialog).findByLabelText(copy.v2.uploadMaa), file)
    expect(await within(dialog).findByRole('status')).toHaveTextContent(copy.v2.importSuccess)
    await waitFor(() => expect(session.persistWorkspacePatch).toHaveBeenCalledWith({
      operators,
      elite_overrides: {},
    }))
    expect(session.flushConfigSave).toHaveBeenCalledOnce()
    expect(vi.mocked(session.flushConfigSave).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(session.persistWorkspacePatch).mock.invocationCallOrder[0])
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
    await dismissDrawer(user)
    expect(screen.queryByText(copy.v2.scheduleCheck.config)).not.toBeInTheDocument()
  })

  it('keeps personal operator data and the result unchanged when import is rejected by risk control', async () => {
    const workflow = connect()
    const user = userEvent.setup()
    vi.mocked(session.persistWorkspacePatch).mockRejectedValueOnce(new Error('干员数据异常，请核对当前游戏账号后重新导入。'))
    mount()
    await user.click(await screen.findByRole('button', { name: copy.v2.sidebar.editOperators }))
    const dialog = await screen.findByRole('dialog')
    const json = JSON.stringify([{ ...SAMPLE_OPERATORS[0], own: false, elite: 0 }])
    const file = new File([json], 'operators.json', { type: 'application/json' })
    Object.defineProperty(file, 'text', { value: async () => json })
    await user.upload(await within(dialog).findByLabelText(copy.v2.uploadMaa), file)
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('干员数据异常，请核对当前游戏账号后重新导入。')
    expect(within(dialog).queryByRole('status')).not.toBeInTheDocument()
    await user.type(within(dialog).getByRole('textbox', { name: copy.v2.searchOperators }), 'danshu')
    const cards = within(within(dialog).getByRole('list', { name: copy.v2.operatorManagement.list }))
    expect(cards.getByText(copy.v2.ownedLabel)).toBeInTheDocument()
    expect(cards.getByText(copy.v2.elite(2))).toBeInTheDocument()
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
    await dismissDrawer(user)
    expect(screen.queryByText(copy.v2.scheduleCheck.config)).not.toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: copy.v2.lmd })).getByText('53,595')).toBeInTheDocument()
  })

  it('passes configuration edits through the existing workflow without automatically generating', async () => {
    const workflow = connect()
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByRole('button', { name: copy.v2.sidebar.editConfig }))
    const dialog = await screen.findByRole('dialog')
    await user.click(await within(dialog).findByRole('button', { name: copy.common.components_ConfigEditor_007 }))
    expect(workflow.commands.updateConfig).toHaveBeenCalledOnce()
    const draft = normalizeConfig(SAMPLE_CONFIG)
    workflow.commands.updateConfig.mock.calls[0][0](draft)
    expect(draft.schedule_mode).toBe('rotation')
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
  })

  it('keeps free preset controls while preventing custom configuration and calculation detail access', async () => {
    const workflow = connect()
    session.activeProfile!.kind = 'free_preview'
    workflow.queries.permission = 'growth'
    workflow.queries.userCanEditConfig = false
    workflow.queries.userCanViewFullData = false
    workflow.queries.userCanUseUpgradeFeatures = false
    workflow.state.historyItem = { result: { ...SAMPLE_RESULT, upgrade_suggestions: undefined, upgrade_suggestions_status: undefined } }
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByRole('button', { name: copy.v2.sidebar.editConfig }))
    const dialog = await screen.findByRole('dialog')
    expect(await within(dialog).findByRole('button', { name: '243 均衡' })).not.toBeDisabled()
    expect(within(dialog).queryByRole('spinbutton', { name: /贸易站/ })).not.toBeInTheDocument()
    expect(within(dialog).queryByRole('switch', { name: /菲亚梅塔/ })).not.toBeInTheDocument()
    await dismissDrawer(user)
    expect(within(screen.getByRole('region', { name: copy.v2.lmd })).getByText('53,595')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: copy.v2.analysisTab }))
    expect(await screen.findByRole('heading', { name: copy.v2.previewAnalysisTitle })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: copy.v2.sanityCalculation })).not.toBeInTheDocument()
    for (const [tab, title] of [
      [copy.v2.analysisTab, copy.v2.previewAnalysisTitle],
      [copy.v2.manualTab, copy.optimize.paid_preview.manual_title],
      [copy.v2.trainingTab, copy.optimize.pages_tool_optimize_ResultSection_016],
    ]) {
      await user.click(screen.getByRole('button', { name: tab }))
      expect(screen.getByRole('heading', { name: title })).toBeVisible()
      expect(screen.getByText(copy.optimize.pages_tool_optimize_ResultSection_015)).toBeVisible()
      expect(screen.getByRole('link', { name: copy.optimize.pages_tool_optimize_ResultSection_019 })).toBeVisible()
    }
  })

  it.each([false, true])('uses effective trial access in the fallback workspace (trial: %s)', async (trial) => {
    connect()
    session.license = null
    session.activeProfile!.kind = 'free_preview'
    session.activeProfile!.permission = 'growth'
    session.activeProfile!.trial = trial ? {
      id: 'trial', starts_at: new Date(Date.now() - 86400000).toISOString(), ends_at: new Date(Date.now() + 30 * 86400000).toISOString(),
      active: true, effective_permission: 'advanced',
    } : null
    const user = userEvent.setup()
    mount()
    await user.click(await screen.findByRole('button', { name: copy.v2.sidebar.editConfig }))
    const dialog = within(await screen.findByRole('dialog'))
    expect(await dialog.findByRole('button', { name: '243 均衡' })).not.toBeDisabled()
    await user.click(dialog.getByRole('tab', { name: copy.v2.configEditor.strategy }))
    if (trial) expect(dialog.getByRole('switch', { name: /^菲亚梅塔$/ })).not.toBeDisabled()
    else expect(dialog.getByRole('switch', { name: /^菲亚梅塔$/ })).toBeDisabled()
    expect(session.setConfigOverride).not.toHaveBeenCalled()
    expect(session.persistWorkspacePatch).not.toHaveBeenCalled()
    await dismissDrawer(user)
    await user.click(screen.getByRole('button', { name: copy.v2.analysisTab }))
    expect(screen.getByText(copy.v2.advancedSample.readonly)).toBeVisible()
    expect(screen.getByRole('region', { name: copy.v2.sanityCalculation })).toBeInTheDocument()
    expect(mocks.workflow).not.toHaveBeenCalled()
  })

  it('shows orundum and shards in free aggregate output while keeping precise calculations gated', async () => {
    const workflow = connect()
    workflow.queries.userCanViewFullData = false
    workflow.state.activeConfig = normalizeConfig(CONFIG_PRESETS['243-1'])
    workflow.state.historyItem = { result: { ...SAMPLE_RESULT, daily_production: {
      manufacturing: { 'Originium Shard': 41.25 }, trading: { Orundum: 103.5 },
    } } }
    const user = userEvent.setup()
    const page = mount()
    expect(screen.getByRole('region', { name: copy.v2.orundum })).toHaveTextContent(`103.5${copy.v2.daily}`)
    expect(screen.getByRole('region', { name: copy.v2.orundum }).querySelector('img')).toHaveAttribute('src', '/assets/products/DIAMOND_SHD.webp')
    expect(screen.queryByRole('region', { name: copy.v2.exp })).not.toBeInTheDocument()
    expect(document.querySelectorAll('.v2-metrics section')[3]).toBe(screen.getByRole('region', { name: copy.v2.shortTermPulls }))
    expect(screen.getByRole('region', { name: copy.v2.shortTermPulls })).toHaveTextContent(`5.2${copy.v2.pullsPer30Days}`)
    expect(screen.queryByRole('region', { name: copy.v2.sanity })).not.toBeInTheDocument()
    await user.click(screen.getByText(copy.v2.contextDetails, { selector: 'summary > span' }))
    const panel = within(screen.getByRole('heading', { name: copy.v2.dailyOutput }).closest('section')!)
    expect(panel.getByText('合成玉')).toBeInTheDocument()
    expect(panel.getByText('103.5')).toBeInTheDocument()
    expect(panel.getByText('源石碎片')).toBeInTheDocument()
    workflow.state.historyItem = { result: { ...SAMPLE_RESULT, daily_production: {
      manufacturing: { 'Originium Shard': 41.25, 'Battle Record': 1 }, trading: { Orundum: 103.5 },
    } } }
    page.rerender(<MemoryRouter initialEntries={['/v2']}><V2Page /><RouteLocation /></MemoryRouter>)
    expect(screen.getByRole('region', { name: copy.v2.exp })).toHaveTextContent(`1,000${copy.v2.expUnit}`)
    expect(screen.queryByRole('region', { name: copy.v2.orundum })).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: copy.v2.shortTermPulls })).toHaveTextContent(`5.2${copy.v2.pullsPer30Days}`)
    expect(within(screen.getByRole('heading', { name: copy.v2.dailyOutput }).closest('section')!).getByText('103.5')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: copy.v2.analysisTab }))
    expect(screen.queryByRole('region', { name: copy.v2.sanityCalculation })).not.toBeInTheDocument()
  })
})

function ManualDraftStub({ onDirtyChange }: { onDirtyChange: (dirty: boolean) => void }) {
  const [draft, setDraft] = useState('original')
  return <button type="button" onClick={() => { setDraft('edited'); onDirtyChange(true) }}>Edit draft: {draft}</button>
}

describe('V2 feature continuity', () => {
  it('keeps the navigation and main loading animation until inventory data arrives', async () => {
    connect()
    let finishInventory!: (response: Response) => void
    const inventory = new Promise<Response>((resolve) => { finishInventory = resolve })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => String(url) === '/api/user/inventory' ? inventory
      : new Response(JSON.stringify({ tasks: [], notifications: [], unread_count: 0, next_cursor: null }), { status: 200 }))
    const user = userEvent.setup()
    mount()
    const navigation = screen.getByRole('navigation', { name: copy.v2.navigation })
    const topbar = document.querySelector('.v2-topbar')
    const main = screen.getByRole('main')
    await user.click(screen.getByRole('button', { name: session.activeProfile!.display_name }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: copy.inventory.nav }))
    const loading = await screen.findByRole('status', { name: copy.inventory.loading })
    expect(loading).toHaveAttribute('aria-busy', 'true')
    expect(loading.closest('main')).toBe(main)
    const shelf = main.querySelector('.v2-data-skeleton .v2-item-shelf')
    expect(shelf?.closest('[aria-hidden="true"]')).toBeInTheDocument()
    expect(shelf?.querySelector('button, a, input, [tabindex]')).toBeNull()
    expect(screen.getByRole('navigation', { name: copy.v2.navigation })).toBe(navigation)
    expect(document.querySelector('.v2-topbar')).toBe(topbar)
    expect(screen.queryByRole('textbox', { name: copy.inventory.search })).not.toBeInTheDocument()

    await act(async () => { finishInventory(new Response(JSON.stringify({ stacks: [], capacities: [], recent_events: [] }), { status: 200 })) })
    expect(await screen.findByRole('textbox', { name: copy.inventory.search })).toBeVisible()
    expect(screen.queryByRole('status', { name: copy.inventory.loading })).not.toBeInTheDocument()
    expect(main.querySelector('.v2-data-skeleton')).toBeNull()
  })

  it.each(['overview', 'manual-tool'])('exports the manual simulation instead of the original result from %s', async (section) => {
    const workflow = connect()
    session.workspace = { operators: SAMPLE_OPERATORS, config: SAMPLE_CONFIG } as V2Session['workspace']
    const result: OptimizeResult = { ...structuredClone(SAMPLE_RESULT), schedule_source: 'manual', title: 'Manual simulation' }
    result.dormitory_rule = 'maa_pure_autofill'
    result.plans[0].rooms.dormitory = [{ operators: ['杜林'], autofill: false }, { operators: ['安赛尔'], autofill: false }]
    mocks.manual.mockImplementation(({ renderExport }: ComponentProps<typeof ManualScheduleEditor>) => renderExport?.({
      result, resultId: 'manual-simulation', prepared: prepareResult(result, false, true, SAMPLE_OPERATORS), shift: 0,
    }))
    const user = userEvent.setup()
    mount(`/v2?section=${section}&profile_id=profile-1`)
    if (section === 'overview') await user.click(screen.getByRole('button', { name: copy.v2.manualTab }))
    else {
      await user.click(await screen.findByText(copy.tools.manualSchedule.blankSettings))
      await user.click(screen.getByRole('button', { name: copy.tools.manualSchedule.start }))
    }
    await user.click(await screen.findByRole('button', { name: copy.v2.export }))
    const dialog = within(await screen.findByRole('dialog', { name: copy.v2.exportTitle }))
    await user.click(dialog.getByRole('button', { name: copy.v2.exportMaa }))
    expect(workflow.commands.downloadMaaResult).toHaveBeenCalledWith('manual-simulation')
    expect(workflow.commands.handleDownloadMAA).not.toHaveBeenCalled()
    await user.click(dialog.getByRole('button', { name: copy.domain.components_result_panel_ResultPanel_039 }))
    expect(workflow.commands.downloadFullResult).toHaveBeenCalledWith('manual-simulation')
    expect(workflow.commands.handleDownloadFullResult).not.toHaveBeenCalled()
    await user.click(dialog.getByRole('button', { name: copy.domain.result_image.current }))
    await waitFor(() => expect(mocks.image).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Manual simulation', manual: true, planIndex: 0,
    })))
    const prepared = mocks.image.mock.calls[0][0].prepared
    expect(prepared.plans[0].rows.filter((row: { roomType: string }) => row.roomType === 'dormitory').map((row: { operatorText: string }) => row.operatorText)).toEqual(['杜林', '安赛尔'])
  })

  it('shows stationed dormitory operators when opening a manual history result', () => {
    const workflow = connect()
    const result: OptimizeResult = { ...structuredClone(SAMPLE_RESULT), schedule_source: 'manual', dormitory_rule: 'maa_pure_autofill' }
    result.plans[0].rooms.dormitory = [{ operators: ['杜林'], autofill: false }, { operators: ['安赛尔'], autofill: false }]
    workflow.state.historyItem = { result }
    mount()
    const dormitories = document.querySelectorAll('.v2-room-dormitory')
    expect(dormitories).toHaveLength(2)
    expect(dormitories[0]).toHaveTextContent('杜林')
    expect(dormitories[1]).toHaveTextContent('安赛尔')
    expect(screen.queryByText(copy.domain.components_result_panel_formatters_005)).not.toBeInTheDocument()
  })

  it('retains manual changes across tabs and pages and uses the selected history baseline', async () => {
    const workflow = connect()
    const baseline = normalizeConfig({ ...SAMPLE_CONFIG, desc: 'saved baseline' })
    Object.assign(workflow.state.historyItem, { id: summary.id, config: baseline })
    mocks.manual.mockImplementation(ManualDraftStub)
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByRole('button', { name: copy.v2.manualTab }))
    const edit = await screen.findByRole('button', { name: 'Edit draft: original' })
    expect(document.querySelector('.v2-result-view')).not.toBeVisible()
    await user.click(edit)
    expect(mocks.manual.mock.calls[mocks.manual.mock.calls.length - 1]?.[0]).toMatchObject({ profileId: 'profile-1', simulationBaseline: { id: summary.id, config: baseline } })
    await user.click(screen.getByRole('link', { name: copy.v2.tools }))
    expect(await screen.findByRole('link', { name: new RegExp(copy.tools.manualSchedule.title) })).toHaveAttribute('href', '/v2?section=manual-tool&profile_id=profile-1')
    await user.click(screen.getByRole('link', { name: copy.v2.overview }))
    expect(await screen.findByRole('button', { name: 'Edit draft: edited' })).toBe(edit)
    await user.click(screen.getByRole('button', { name: copy.v2.scheduleTab }))
    expect(document.querySelector('.v2-result-view')).toBeVisible()
    await user.click(screen.getByRole('button', { name: copy.v2.manualTab }))
    expect(screen.getByRole('button', { name: 'Edit draft: edited' })).toBe(edit)
    expect(session.persistWorkspacePatch).not.toHaveBeenCalled()
  })

  it.each([undefined, '3-alpha', '3'] as const)('opens schedule comparison from the tools directory with the current profile (%s)', async (version) => {
    connect()
    session.workspace = { profile_id: 'profile-1', operators: SAMPLE_OPERATORS, config: SAMPLE_CONFIG,
      elite_overrides: {}, latest_result: summary, result_history: [summary], archived_results: [], saved_configs: [],
      result_history_next_cursor: null, archived_results_next_cursor: null, free_schedule_entitlement: null, updated_at: null }
    const user = userEvent.setup()
    mount('/v2?section=tools&profile_id=profile-1', version)
    const search = await screen.findByRole('searchbox', { name: copy.tools.directory.search })
    if (version !== '3-alpha') {
      const categories = screen.getByRole('group', { name: copy.tools.directory.categories })
      await user.click(within(categories).getByRole('button', { name: /材料与仓库/ }))
      expect(screen.queryByRole('link', { name: /换布局/ })).not.toBeInTheDocument()
      expect(screen.getByRole('link', { name: /仓库价值分析/ })).toHaveAttribute('href', '/v2?section=depot&profile_id=profile-1')
    }
    await user.type(search, '找不到的用途')
    expect(screen.getByText(copy.tools.directory.noMatch)).toBeVisible()
    await user.clear(search)
    await user.type(search, '换布局')
    expect(screen.getByRole('link', { name: /换布局/ })).toHaveAttribute('href', '/v2?section=lab&profile_id=profile-1')
    await user.clear(search)
    await user.type(search, '换人')
    expect(screen.getByRole('link', { name: /换人/ })).toHaveAttribute('href', '/v2?section=manual-tool&profile_id=profile-1')
    await user.clear(search)
    await user.type(search, '两张')
    expect(screen.queryByRole('link', { name: new RegExp(copy.tools.manualSchedule.title) })).not.toBeInTheDocument()
    const link = await screen.findByRole('link', { name: new RegExp(copy.tools.scheduleComparison.title) })
    expect(link).toHaveAttribute('href', '/v2?section=schedule-comparison&profile_id=profile-1')
    await user.click(link)
    expect(await screen.findByRole('heading', { name: copy.tools.scheduleComparison.title })).toBeVisible()
    expect(await screen.findByLabelText(`${copy.tools.scheduleComparison.before} · ${copy.tools.scheduleComparison.select}`)).toBeVisible()
    expect(screen.getByRole('button', { name: copy.tools.scheduleComparison.start })).toBeDisabled()
    if (version === '3') {
      await user.click(screen.getByRole('button', { name: copy.v2.switchTool }))
      await user.click(screen.getByRole('menuitem', { name: copy.v2.backToTools }))
    } else {
      await user.click(screen.getByRole('link', { name: copy.v2.backToTools }))
    }
    expect(await screen.findByRole('link', { name: new RegExp(copy.tools.scheduleComparison.title) })).toBeVisible()
  })

  it('blocks profile switching when configuration cannot be saved', async () => {
    connect()
    const next = { ...session.activeProfile!, id: 'profile-2', display_name: 'Second Doctor' }
    session.cdkProfiles.push(next)
    vi.mocked(session.flushConfigSave).mockResolvedValue(false)
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByRole('button', { name: /My Doctor/ }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /Second Doctor/, pressed: false }))
    expect(session.refreshProfileWorkspace).not.toHaveBeenCalled()
    expect(screen.getByTestId('route-location')).not.toHaveTextContent('profile_id=profile-2')
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('requires confirmation before replacing unsaved manual changes', async () => {
    const workflow = connect()
    mocks.manual.mockImplementation(ManualDraftStub)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByRole('button', { name: copy.v2.manualTab }))
    await user.click(await screen.findByRole('button', { name: 'Edit draft: original' }))
    await user.click(screen.getByRole('button', { name: copy.v2.regenerate }))
    expect(confirm).toHaveBeenCalledWith(copy.v2.discardManual)
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
    expect(confirm).toHaveBeenCalledOnce()
    expect(session.flushConfigSave).not.toHaveBeenCalled()
    expect(screen.getByTestId('route-location')).toHaveAttribute('data-pathname', '/v2')
    confirm.mockReturnValue(true)
    await user.click(screen.getByRole('button', { name: copy.v2.regenerate }))
    expect(workflow.commands.handleGenerate).toHaveBeenCalledOnce()
  })

  it('protects a manual result draft when generation is started from the full generation page', async () => {
    const workflow = connect()
    mocks.manual.mockImplementation(ManualDraftStub)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByRole('button', { name: copy.v2.manualTab }))
    await user.click(await screen.findByRole('button', { name: 'Edit draft: original' }))
    await user.click(screen.getByRole('link', { name: copy.v2.generation }))
    await user.click(await screen.findByRole('button', { name: copy.v2.regenerate }, { timeout: 3000 }))
    expect(confirm).toHaveBeenCalledWith(copy.v2.discardManual)
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
    await user.click(screen.getByRole('link', { name: copy.v2.overview }))
    expect(await screen.findByRole('button', { name: 'Edit draft: edited' })).toBeInTheDocument()
  })

  it('keeps free-preview upload and manual-edit restrictions while allowing the standalone tool', async () => {
    const workflow = connect()
    session.activeProfile = { ...session.activeProfile!, kind: 'free_preview', permission: 'growth' }
    workflow.queries.permission = 'growth'
    workflow.queries.userCanEditConfig = false
    workflow.queries.userCanUseUpgradeFeatures = false
    workflow.state.historyItem = { result: { ...SAMPLE_RESULT, upgrade_suggestions: undefined, upgrade_suggestions_status: undefined } }
    workflow.state.activeConfig = normalizeConfig({ ...SAMPLE_CONFIG, schedule_mode: 'maa' })
    mocks.manual.mockClear()
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByRole('button', { name: copy.v2.manualTab }))
    expect(screen.getByRole('button', { name: copy.v2.manualTab })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText(copy.optimize.paid_preview.manual_description)).toBeInTheDocument()
    expect(document.querySelector('[data-locked-capability-preview]')).toHaveAttribute('aria-hidden', 'true')
    expect(screen.getByRole('link', { name: copy.optimize.pages_tool_optimize_ResultSection_018 })).toHaveAttribute('href', '/v2?section=pricing&profile_id=profile-1')
    expect(screen.getByRole('link', { name: copy.optimize.pages_tool_optimize_ResultSection_019 })).toHaveAttribute('href', '/v2?section=add-account&profile_id=profile-1')
    expect(mocks.manual).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: copy.v2.trainingTab }))
    expect(screen.getByRole('button', { name: copy.v2.trainingTab })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText(copy.optimize.pages_tool_optimize_ResultSection_017)).toBeInTheDocument()
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
    expect(workflow.commands.updateConfig).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: copy.v2.sidebar.editOperators }))
    const dialog = within(await screen.findByRole('dialog'))
    expect(dialog.getByRole('button', { name: copy.v2.operatorManagement.chooseFile })).toBeDisabled()
    expect(dialog.getByText(copy.v2.operatorManagement.previewImport)).toBeInTheDocument()
    await dismissDrawer(user)
    await user.click(screen.getByRole('button', { name: copy.v2.sidebar.editConfig }))
    const configDialog = within(await screen.findByRole('dialog'))
    expect(configDialog.getByText(/当前为 免费预览 权限/)).toBeInTheDocument()
    expect(configDialog.queryByText(/当前为 练度提升卡 权限/)).not.toBeInTheDocument()
    const fixedHours = configDialog.getByRole('combobox', { name: copy.v2.configShiftFrequency })
    expect(fixedHours).toBeEnabled()
    expect(configDialog.getByRole('option', { name: copy.common.components_ConfigEditor_091 })).toBeDisabled()
    await user.selectOptions(fixedHours, '12x3')
    expect(workflow.commands.updateConfig).toHaveBeenCalledOnce()
    await dismissDrawer(user)
    await user.click(screen.getByRole('link', { name: copy.v2.tools }))
    expect(await screen.findByRole('link', { name: new RegExp(copy.tools.manualSchedule.title) })).toHaveAttribute('href', expect.stringContaining('section=manual-tool'))
  })

  it('opens current paid entitlements from pricing while retaining the active profile without submitting a task', async () => {
    const workflow = connect()
    const user = userEvent.setup()
    mount()
    const footer = within(document.querySelector('footer.v2-footer')!)
    await user.click(footer.getByRole('link', { name: copy.v2.comparePlans }))
    expect(await screen.findByRole('heading', { name: cloneDefaultPublicContentSettings().pricing.title, level: 1 })).toBeInTheDocument()
    expect(screen.getByTestId('route-location')).toHaveTextContent('section=pricing&profile_id=profile-1')
    expect(footer.getByRole('link', { name: copy.v2.comparePlans })).toBeInTheDocument()
    await user.click(screen.getByRole('link', { name: copy.public.pricing_choice.manage_action }))
    expect(await screen.findByRole('heading', { name: sectionLabels.profiles, level: 1 })).toBeInTheDocument()
    expect(screen.getByTestId('route-location')).toHaveTextContent('section=profiles&profile_id=profile-1')
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
  })

  it.each(['free_preview', 'skland', 'schedule_generation'] as const)('disables free start on pricing when %s is closed', async (feature) => {
    mocks.features.mockReturnValue({ status: 'ready', features: { ...DEFAULT_SITE_FEATURES, [feature]: false }, retry: vi.fn() })
    mount('/v2?section=pricing')
    expect(await screen.findByRole('button', { name: copy.public.pricing_choice.free_unavailable })).toBeDisabled()
    expect(screen.queryByRole('link', { name: copy.public.pricing_choice.free_action })).not.toBeInTheDocument()
  })

  it('takes a free profile from a pricing purchase to in-place redemption without creating another profile', async () => {
    const workflow = connect()
    session.activeProfile!.kind = 'free_preview'
    session.activeProfile!.permission = 'growth'
    const content = cloneDefaultPublicContentSettings()
    content.pricing.plans.single_account_monthly.purchase_url = 'https://example.com/monthly'
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => Response.json(String(url).includes('/api/site/public-content') ? content : { notifications: [], unread_count: 0, next_cursor: null }))
    const user = userEvent.setup()
    render(<MemoryRouter initialEntries={['/v2?section=pricing&profile_id=profile-1']}><PublicContentProvider><V2Page /><RouteLocation /></PublicContentProvider></MemoryRouter>, { wrapper: MotionPreferenceProvider })
    expect(await screen.findByRole('link', { name: copy.public.purchase.upgrade_redeem })).toHaveAttribute('href', '/v2?section=add-account&profile_id=profile-1&mode=upgrade')
    await user.click(await screen.findByRole('button', { name: copy.public.pricing_purchase_labels.single_account_monthly }))
    const dialog = within(await screen.findByRole('dialog', { name: copy.public.purchase.title }))
    const redemption = dialog.getByRole('link', { name: copy.public.purchase.upgrade_redeem })
    expect(redemption).toHaveAttribute('href', '/v2?section=add-account&profile_id=profile-1&mode=upgrade')
    await user.click(redemption)
    expect(await screen.findByRole('form', { name: copy.v2.profileUpgrade.title })).toBeVisible()
    expect(screen.getByTestId('route-location')).toHaveTextContent('section=add-account&profile_id=profile-1&mode=upgrade')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(fetch.mock.calls.some(([url]) => String(url).includes('/cdk/redeem'))).toBe(false)
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
  })

  it.each(['term', 'expired'] as const)('continues from a purchase dialog to renew the same %s profile while keeping new-profile redemption explicit', async (state) => {
    connect()
    session.activeProfile!.expires_at = state === 'term' ? '2099-01-01T00:00:00Z' : '2020-01-01T00:00:00Z'
    const content = cloneDefaultPublicContentSettings()
    content.pricing.plans.single_account_monthly.purchase_url = 'https://example.com/monthly'
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => Response.json(String(url).includes('/api/site/public-content') ? content : { notifications: [], unread_count: 0, next_cursor: null }))
    const user = userEvent.setup()
    render(<MemoryRouter initialEntries={['/v2?section=pricing&profile_id=profile-1']}><PublicContentProvider><V2Page /><RouteLocation /></PublicContentProvider></MemoryRouter>, { wrapper: MotionPreferenceProvider })
    await user.click(await screen.findByRole('button', { name: copy.public.pricing_purchase_labels.single_account_monthly }))
    const dialog = within(await screen.findByRole('dialog', { name: copy.public.purchase.title }))
    expect(dialog.getByText(copy.public.purchase.renew_redeem_description('My Doctor'))).toBeVisible()
    expect(dialog.getByRole('link', { name: copy.v2.profileUpgrade.newProfile })).toHaveAttribute('href', '/v2?section=add-account&profile_id=profile-1&mode=cdk')
    const renewal = dialog.getByRole('link', { name: copy.public.pricing_choice.renew_action })
    expect(renewal).toHaveAttribute('href', '/v2?section=add-account&profile_id=profile-1&mode=renew')
    await user.click(renewal)
    expect(await screen.findByRole('form', { name: copy.v2.profileRenewal.title })).toBeVisible()
    expect(screen.getByTestId('route-location')).toHaveTextContent('section=add-account&profile_id=profile-1&mode=renew')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(fetch.mock.calls.some(([url]) => String(url).includes('/cdk/redeem'))).toBe(false)
  })

  it.each(['term', 'expired', 'lifetime', 'frozen-free'] as const)('shows current pricing entitlements and the correct account path for %s', async (state) => {
    connect()
    const profile = session.activeProfile!
    profile.expires_at = state === 'term' ? '2099-01-01T00:00:00Z' : state === 'expired' ? '2020-01-01T00:00:00Z' : null
    if (state === 'frozen-free') { profile.kind = 'free_preview'; profile.status = 'frozen' }
    mount('/v2?section=pricing&profile_id=profile-1')
    expect(await screen.findByRole('link', { name: copy.public.pricing_choice.manage_action })).toHaveAttribute('href', '/v2?section=profiles&profile_id=profile-1')
    expect(screen.queryByRole('link', { name: copy.public.pricing_choice.free_action })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: copy.public.purchase.upgrade_redeem })).not.toBeInTheDocument()
    if (state === 'term' || state === 'expired') expect(screen.getByRole('link', { name: copy.public.pricing_choice.renew_action })).toHaveAttribute('href', '/v2?section=add-account&profile_id=profile-1&mode=renew')
    if (state === 'expired') {
      expect(screen.getByRole('region', { name: copy.public.pricing_choice.current_profile })).toHaveTextContent('已于')
      expect(screen.getByText(copy.dashboard.profile_expiry.expired_status)).toBeVisible()
    }
    if (state === 'lifetime') expect(within(screen.getByRole('region', { name: copy.public.pricing_choice.current_profile })).getByText(copy.public.pricing_choice.lifetime_card)).toBeVisible()
    if (state === 'frozen-free') expect(screen.queryByRole('region', { name: copy.public.pricing_choice.current_profile })).not.toBeInTheDocument()
  })

  it.each([copy.v2.trainingTab, copy.v2.analysisTab])('explains expired access only after clicking %s and renews the same profile', async (feature) => {
    const workflow = connect()
    session.activeProfile!.expires_at = '2020-01-01T00:00:00Z'
    workflow.queries.userCanUseUpgradeFeatures = false
    workflow.queries.userCanViewFullData = false
    const user = userEvent.setup()
    mount('/v2?profile_id=profile-1')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    const opener = await screen.findByRole('button', { name: feature })
    await user.click(opener)
    const title = copy.dashboard.profile_expiry.feature_title(feature)
    expect(await screen.findByRole('dialog', { name: title })).toHaveTextContent('此功能需要「My Doctor」的付费权益')
    expect(screen.getByRole('dialog', { name: title })).toHaveTextContent('已有记录不受影响')
    await user.click(screen.getByRole('button', { name: copy.dashboard.profile_expiry.later }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(opener).toHaveFocus()
    await user.click(opener)
    await user.click(screen.getByRole('button', { name: copy.dashboard.profile_expiry.renew_now }))
    expect(await screen.findByRole('form', { name: copy.v2.profileRenewal.title })).toBeVisible()
    expect(screen.getByTestId('route-location')).toHaveTextContent('section=add-account&profile_id=profile-1&mode=renew')
    expect(session.flushConfigSave).toHaveBeenCalled()
    expect(session.refreshProfileWorkspace).toHaveBeenCalledWith(session.activeProfile)
  })

  it('checks expiry again when a paid feature is clicked without reloading the page', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const now = Date.now()
      connect()
      session.activeProfile!.expires_at = new Date(now + 60_000).toISOString()
      const user = userEvent.setup()
      mount('/v2?profile_id=profile-1')
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      vi.setSystemTime(now + 120_000)
      await user.click(screen.getByRole('button', { name: copy.v2.analysisTab }))
      expect(await screen.findByRole('dialog', { name: copy.dashboard.profile_expiry.feature_title(copy.v2.analysisTab) })).toBeInTheDocument()
    } finally { vi.useRealTimers() }
  })

  it.each([0, 1])('keeps image and coupon exports usable while explaining expired paid exports (coupons: %s)', async (coupons) => {
    const workflow = connect()
    session.activeProfile!.expires_at = '2020-01-01T00:00:00Z'
    workflow.queries.userCanExportMaaWithoutCoupon = false
    workflow.queries.userCanDownloadFullResult = false
    workflow.queries.userCanViewFullData = false
    workflow.queries.itemBalances = { maa_export_trial_coupon: coupons }
    const user = userEvent.setup()
    mount('/v2?profile_id=profile-1')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: copy.v2.export }))
    const exports = within(screen.getByRole('dialog', { name: copy.v2.exportTitle }))
    await user.click(exports.getByRole('button', { name: copy.domain.result_image.current }))
    expect(mocks.image).toHaveBeenCalledOnce()
    await user.click(exports.getByRole('button', { name: copy.v2.renewExport(copy.v2.calculationFile) }))
    expect(await screen.findByRole('dialog', { name: copy.dashboard.profile_expiry.feature_title(copy.v2.calculationFile) })).toBeInTheDocument()
    expect(workflow.commands.handleDownloadFullResult).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: copy.dashboard.profile_expiry.later }))
    await user.click(exports.getByRole('button', { name: coupons ? copy.v2.exportMaa : copy.v2.renewExport(copy.v2.maaFile) }))
    if (coupons) {
      expect(workflow.commands.handleDownloadMAA).toHaveBeenCalledOnce()
      expect(screen.queryByRole('dialog', { name: copy.dashboard.profile_expiry.feature_title(copy.v2.maaFile) })).not.toBeInTheDocument()
    } else {
      expect(await screen.findByRole('dialog', { name: copy.dashboard.profile_expiry.feature_title(copy.v2.maaFile) })).toBeInTheDocument()
      expect(workflow.commands.handleDownloadMAA).not.toHaveBeenCalled()
    }
  })

  it.each([false, true])('keeps configured maintenance purchases and unavailable plans correct (mobile: %s)', async (mobile) => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: mobile && ['(max-width: 40rem)', '(max-width: 60rem)'].includes(query), addEventListener: vi.fn(), removeEventListener: vi.fn() }))
    const content = cloneDefaultPublicContentSettings()
    content.pricing.plans.single_account_monthly.purchase_url = 'https://example.com/monthly'
    content.pricing.plans.single_account_annual.purchase_url = 'https://example.com/annual'
    content.pricing.plans.single_account_lifetime.purchase_url = 'https://example.com/lifetime'
    content.pricing.plans.single_account_half_year.purchase_url = ''
    content.pricing.lifetime_upgrade.purchase_url = 'https://example.com/upgrade'
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(content))
    const user = userEvent.setup()
    render(<MemoryRouter initialEntries={['/v2?section=pricing&profile_id=profile-1']}><PublicContentProvider><V2Page /><RouteLocation /></PublicContentProvider></MemoryRouter>, { wrapper: MotionPreferenceProvider })
    await screen.findByRole('button', { name: copy.public.pricing_purchase_labels.single_account_monthly })
    const cards = within(screen.getByRole('region', { name: copy.v2.planChoice }))
    expect(cards.getAllByRole('article')).toHaveLength(mobile ? 1 : 4)
    for (const id of ['single_account_monthly', 'single_account_annual', 'single_account_lifetime'] as const) {
      if (mobile) await user.click(screen.getByRole('radio', { name: new RegExp(copy.public.pricing_choice.term_labels[id]) }))
      const purchase = cards.getByRole('button', { name: copy.public.pricing_purchase_labels[id] })
      expect(purchase).toHaveAttribute('aria-haspopup', 'dialog')
      expect(purchase).toHaveAccessibleDescription(expect.stringContaining(content.pricing.plans[id].account_scope))
      expect(purchase).toHaveAccessibleDescription(expect.stringContaining(mobile ? copy.public.pricing_redemption.activation : copy.public.pricing_cards.purchase_terms))
      if (mobile) {
        expect(cards.getAllByRole('button')).toHaveLength(1)
        expect(cards.getByText(content.pricing.plans[id].account_scope)).toBeVisible()
        expect(cards.getByText(getSku(id).audience)).toBeVisible()
        await waitFor(() => expect(cards.getByText(content.pricing.plans[id].display_price.split('/')[0]!.trim())).toBeVisible())
      }
      await user.click(purchase)
      const dialog = within(await screen.findByRole('dialog', { name: copy.public.purchase.title }))
      expect(await dialog.findByRole('link', { name: copy.public.purchase.open })).toHaveAttribute('href', content.pricing.plans[id].purchase_url)
      expect(dialog.getByRole('heading', { name: content.pricing.plans[id].label.replace(/\s*CDK$/u, '') })).toBeVisible()
      expect(dialog.getByRole('link', { name: copy.public.purchase.redeem_action })).toHaveAttribute('href', '/v2?section=add-account&profile_id=profile-1&mode=cdk')
      expect(screen.getByTestId('route-location')).toHaveTextContent('section=pricing&profile_id=profile-1')
      await user.keyboard('{Escape}')
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      expect(purchase).toHaveFocus()
    }
    if (mobile) await user.click(screen.getByRole('radio', { name: new RegExp(copy.public.pricing_choice.term_labels.single_account_half_year) }))
    expect(cards.getByRole('button', { name: copy.public.pricing_purchase_unavailable })).toBeDisabled()
    expect(cards.queryByRole('button', { name: copy.public.pricing_purchase_labels.single_account_half_year })).not.toBeInTheDocument()
    const upgrade = screen.getByRole('button', { name: copy.public.pricing_upgrade_purchase })
    expect(upgrade).toBeVisible()
    await user.click(upgrade)
    const upgradeDialog = within(await screen.findByRole('dialog', { name: copy.public.purchase.title }))
    expect(await upgradeDialog.findByRole('link', { name: copy.public.purchase.open })).toHaveAttribute('href', 'https://example.com/upgrade')
    expect(upgradeDialog.getByText(copy.public.pricing_upgrade_process)).toBeVisible()
    expect(upgradeDialog.getByRole('link', { name: copy.public.pricing_upgrade_contact })).toBeVisible()
    await user.click(upgradeDialog.getByText(copy.public.purchase.flow_title))
    expect(upgradeDialog.getByText(copy.public.purchase.upgrade_steps[0].description)).toBeVisible()
    expect(screen.getByRole('link', { name: copy.public.purchase.check_profiles })).toBeVisible()
    expect(screen.queryByRole('link', { name: copy.public.purchase.redeem_action })).not.toBeInTheDocument()
  })

  it.each([false, true])('renders comparison rows in the saved order and still merges adjacent equal values (mobile: %s)', async (mobile) => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: mobile && ['(max-width: 40rem)', '(max-width: 60rem)'].includes(query), addEventListener: vi.fn(), removeEventListener: vi.fn() }))
    const content = cloneDefaultPublicContentSettings()
    const rows = content.pricing.comparison_rows
    const archiveIndex = rows.findIndex((row) => row.feature === copy.public.pricing_cards.archive_comparison)
    const archive = rows.splice(archiveIndex, 1)[0]!
    rows.splice(1, 0,
      { id: 'custom-benefit', feature: '每小时生成限制', free_preview: '2 次 / 6 小时', single_account_monthly: '12 次 / 小时', single_account_half_year: '需人工确认', single_account_annual: '12 次 / 小时', single_account_lifetime: '12 次 / 小时' },
      { ...archive, id: 'custom-archive', free_preview: '❌ 免费版可使用封存道具扩容' },
    )
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ ...content, defaults_revision: 18 }))
    render(<MemoryRouter initialEntries={['/v2?section=pricing']}><PublicContentProvider><V2Page /></PublicContentProvider></MemoryRouter>, { wrapper: MotionPreferenceProvider })
    const comparison = await screen.findByRole('table', { name: content.pricing.comparison_heading })
    expect(comparison).toBeVisible()
    const table = within(comparison)
    await table.findByRole('rowheader', { name: '每小时生成限制' })
    const allPlans = within(table.getByRole('rowheader', { name: '基建预设' }).closest('tr')!).getAllByRole('cell')
    expect(allPlans).toHaveLength(1)
    expect(allPlans[0]).toHaveAttribute('colspan', '5')
    const skland = within(table.getByRole('rowheader', { name: copy.publicContent.pricing_comparison_skland }).closest('tr')!).getAllByRole('cell')
    expect(skland).toHaveLength(1)
    expect(skland[0]).toHaveAttribute('colspan', '5')
    expect(table.getAllByRole('rowheader').map((header) => header.textContent)).toEqual(rows.map((row) => row.availability === 'skland_attendance' ? `${content.pricing.presentation.attendance_gift.label} ${row.feature}` : row.feature))
    const paidPlans = within(table.getByRole('rowheader', { name: 'MAA JSON 一键下载' }).closest('tr')!).getAllByRole('cell')
    expect(paidPlans).toHaveLength(2)
    expect(paidPlans[1]).toHaveAttribute('colspan', '4')
    const custom = within(table.getByRole('rowheader', { name: '每小时生成限制' }).closest('tr')!).getAllByRole('cell')
    expect(custom.map((cell) => cell.textContent)).toEqual(['2 次 / 6 小时', '12 次 / 小时', '需人工确认', '12 次 / 小时'])
    expect(custom.map((cell) => cell.getAttribute('colspan'))).toEqual(['1', '1', '1', '2'])
    expect(custom[3]).toHaveAttribute('data-label', `${copy.public.pricing_choice.term_labels.single_account_annual}、${copy.public.pricing_choice.term_labels.single_account_lifetime}`)
    const archives = within(table.getByRole('rowheader', { name: copy.public.pricing_cards.archive_comparison }).closest('tr')!).getAllByRole('cell')
    expect(archives.map((cell) => cell.textContent?.trim())).toEqual(['免费版可使用封存道具扩容', copy.public.pricing_cards.archive_gift(1), copy.public.pricing_cards.archive_gift(3)])
    expect(archives.map((cell) => cell.getAttribute('colspan'))).toEqual(['1', '3', '1'])
    expect(archives.map((cell) => cell.querySelector('[data-marker]')?.getAttribute('data-marker'))).toEqual(['❌', '✅', '✅'])
  })

  it.each([true, false])('opens CDK redemption from purchase and retains the destination through login: signed in %s', async (signedIn) => {
    const guest = session
    const workflow = connect()
    const authenticated = session
    if (!signedIn) session = guest
    const payload = { user: authenticated.user!, profiles: authenticated.profiles, active_profile: authenticated.activeProfile, workspace: null }
    vi.mocked(session.applyAuthPayload).mockImplementation(() => { session = authenticated })
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => Response.json(
      String(url) === '/api/auth/login' ? payload : { notifications: [], unread_count: 0, next_cursor: null },
    ))
    const user = userEvent.setup()
    const page = mount(signedIn ? '/v2?section=purchase&profile_id=profile-1' : '/v2?section=purchase')
    const redemption = await screen.findByRole('link', { name: copy.public.purchase.redeem_action })
    expect(redemption).toHaveAttribute('href', signedIn ? '/v2?section=add-account&profile_id=profile-1&mode=cdk' : '/v2?section=add-account&mode=cdk')
    await user.click(redemption)
    if (!signedIn) {
      const form = within((await screen.findByRole('heading', { name: copy.auth.pageTitle })).closest('section')!)
      fireEvent.change(form.getByLabelText(copy.auth.components_AuthForm_011), { target: { value: 'doctor@example.test' } })
      fireEvent.change(form.getByLabelText(copy.auth.components_AuthForm_012), { target: { value: 'password123' } })
      await user.click(form.getAllByRole('button', { name: copy.auth.components_AuthForm_020 }).find((button) => button.getAttribute('type') === 'submit')!)
      await waitFor(() => expect(session.applyAuthPayload).toHaveBeenCalledWith(payload))
      page.rerender(<MemoryRouter><V2Page /><RouteLocation /></MemoryRouter>)
    }
    expect(await screen.findByRole('textbox', { name: 'CDK' })).toBeVisible()
    expect(screen.getByRole('button', { name: copy.v2.accountCreation.cdkTitle })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('route-location')).toHaveTextContent('mode=cdk')
    expect(fetch.mock.calls.some(([url]) => String(url).includes('/cdk/redeem'))).toBe(false)
    expect(workflow.commands.handleGenerate).not.toHaveBeenCalled()
  })

  it('keeps redemption availability separate from purchase availability', async () => {
    mocks.features.mockReturnValue({ status: 'ready', features: { ...DEFAULT_SITE_FEATURES, cdk_redemption: false }, retry: vi.fn() })
    mount('/v2?section=pricing')
    expect(await screen.findByText(copy.public.pricing_redemption.unavailable)).toBeVisible()
    expect(screen.queryByRole('link', { name: copy.public.purchase.redeem_action })).not.toBeInTheDocument()
  })

  it('opens full account settings inside V2 and shares the existing animation preferences', async () => {
    connect()
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByRole('button', { name: session.activeProfile!.display_name }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: copy.v2.settings }))
    // Cold imports of the lazy settings page can exceed the default 1s wait in CI.
    expect(await screen.findByLabelText(copy.dashboard.pages_tool_dashboard_SettingsSection_018, {}, { timeout: 5_000 })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: copy.dashboard.settings.preferences }))
    expect(screen.getByRole('radio', { name: copy.v2.appearance.motionModes.reduced })).toBeInTheDocument()
    expect(screen.getByTestId('route-location')).toHaveTextContent('section=settings')
    expect(screen.queryByRole('link', { name: '返回 V1' })).not.toBeInTheDocument()
  }, 10_000)

  it('prefers free account binding while retaining CDK redemption inside V2', async () => {
    connect()
    const user = userEvent.setup()
    mount('/v2?section=add-account')
    const preview = await screen.findByRole('button', { name: copy.v2.accountCreation.freeTitle }, { timeout: 3000 })
    expect(preview).toHaveAttribute('aria-pressed', 'true')
    await user.click(screen.getByRole('button', { name: copy.v2.accountCreation.cdkTitle }))
    expect(screen.getByRole('textbox', { name: 'CDK' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /邀请有礼/ })).not.toBeInTheDocument()
    expect(session.applyAuthPayload).not.toHaveBeenCalled()
  })

  it.each(['switch', 'keep-draft', 'save-failed'])('uses the resulting account ID and protects the current workspace after adding an account: %s', async (mode) => {
    connect()
    mocks.manual.mockImplementation(ManualDraftStub)
    vi.spyOn(window, 'confirm').mockReturnValue(mode !== 'keep-draft')
    vi.mocked(session.flushConfigSave).mockResolvedValue(mode !== 'save-failed')
    const next = { ...session.activeProfile!, id: 'added-profile', display_name: 'New Doctor' }
    const payload = { user: session.user!, profiles: [...session.profiles, next], active_profile: next, workspace: { ...session.workspace, profile_id: next.id } }
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => new Response(JSON.stringify(String(url) === '/api/user/cdk/redeem' ? { redemption_type: 'profile', auth: payload } : { notifications: [], unread_count: 0, next_cursor: null }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByRole('button', { name: copy.v2.manualTab }))
    await user.click(await screen.findByRole('button', { name: 'Edit draft: original' }))
    await user.click(screen.getByRole('button', { name: session.activeProfile!.display_name }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: copy.v2.manageProfiles }))
    await user.click(await screen.findByRole('button', { name: copy.v2.addAccount }))
    await user.click(await screen.findByRole('button', { name: copy.v2.accountCreation.cdkTitle }))
    fireEvent.change(screen.getByRole('textbox', { name: 'CDK' }), { target: { value: 'MAA-NEW-ACCOUNT' } })
    await user.click(screen.getByRole('button', { name: copy.dashboard.pages_tool_dashboard_RedeemSection_015 }))
    await waitFor(() => expect(session.applyAuthPayload).toHaveBeenCalledOnce())
    const expectedProfile = mode === 'switch' ? next : session.activeProfile
    expect(session.applyAuthPayload).toHaveBeenCalledWith(expect.objectContaining({ active_profile: expectedProfile, profiles: payload.profiles }))
    await waitFor(() => expect(screen.getByTestId('route-location')).toHaveTextContent(`profile_id=${expectedProfile!.id}`))
    if (mode !== 'switch') {
      await user.click(screen.getByRole('link', { name: copy.v2.overview }))
      expect(await screen.findByRole('button', { name: 'Edit draft: edited' })).toBeInTheDocument()
    }
  })

  it.each([true, false])('opens free-profile upgrade directly from the overview, with prepared data: %s', async (prepared) => {
    connect()
    session.activeProfile!.kind = 'free_preview'
    if (!prepared) session.license = null
    const upgraded = { ...session.activeProfile!, kind: 'cdk' as const }
    const payload = { user: session.user!, profiles: [upgraded], active_profile: upgraded, workspace: session.workspace }
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => Response.json(String(url) === '/api/user/cdk/redeem'
      ? { redemption_type: 'profile', auth: payload } : { notifications: [], unread_count: 0, next_cursor: null }))
    const user = userEvent.setup()
    mount('/v2?profile_id=profile-1')
    const entry = screen.getByRole('link', { name: copy.v2.profileUpgrade.action })
    expect(entry).toHaveAttribute('href', '/v2?section=add-account&profile_id=profile-1&mode=upgrade')
    await user.click(entry)
    const form = within(await screen.findByRole('form', { name: copy.v2.profileUpgrade.title }))
    expect(form.getByRole('heading', { name: session.activeProfile!.display_name })).toBeVisible()
    expect(screen.queryByRole('textbox', { name: 'CDK' })).not.toBeInTheDocument()
    await user.type(form.getByRole('textbox', { name: copy.workspace.pages_tool_WorkspaceSetupPage_054 }), 'MAA-EXISTING')
    await user.click(form.getByRole('button', { name: copy.workspace.pages_tool_WorkspaceSetupPage_056 }))
    await waitFor(() => expect(session.applyAuthPayload).toHaveBeenCalledWith(payload))
    expect(session.flushConfigSave).toHaveBeenCalledOnce()
    const request = fetch.mock.calls.find(([url]) => String(url) === '/api/user/cdk/redeem')!
    expect(JSON.parse(request[1]!.body as string)).toEqual({ profile_id: 'profile-1', cdk: 'MAA-EXISTING', idempotency_key: expect.any(String) })
    await waitFor(() => expect(screen.getByTestId('route-location')).toHaveTextContent('section=profiles&profile_id=profile-1'))
  })

  it.each(['upgrade', 'renew'] as const)('keeps failed %s input and reuses the request key when retrying an unknown result', async (mode) => {
    connect()
    session.activeProfile!.kind = mode === 'upgrade' ? 'free_preview' : 'cdk'
    session.activeProfile!.expires_at = '2099-01-01T00:00:00Z'
    const requests: Array<Record<string, string>> = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if (String(url) !== '/api/user/cdk/redeem') return Response.json({ notifications: [], unread_count: 0, next_cursor: null })
      requests.push(JSON.parse(init!.body as string))
      return Response.json({ error: '暂时无法确认兑换结果，请重试。' }, { status: 503 })
    })
    const user = userEvent.setup()
    mount(`/v2?section=add-account&profile_id=profile-1&mode=${mode}`)
    const form = within(await screen.findByRole('form', { name: mode === 'renew' ? copy.v2.profileRenewal.title : copy.v2.profileUpgrade.title }))
    const submitName = mode === 'renew' ? copy.v2.profileRenewal.action : copy.workspace.pages_tool_WorkspaceSetupPage_056
    const input = form.getByRole('textbox', { name: mode === 'renew' ? copy.v2.profileRenewal.cdkLabel : copy.workspace.pages_tool_WorkspaceSetupPage_054 })
    await user.type(input, 'MAA-RETRY')
    for (let index = 0; index < 2; index++) {
      await user.click(form.getByRole('button', { name: submitName }))
      expect(await form.findByRole('alert')).toBeVisible()
      expect(input).toHaveValue('MAA-RETRY')
    }
    expect(requests).toHaveLength(2)
    expect(requests[0]).toEqual(requests[1])
    await user.type(input, '-CHANGED')
    await user.click(form.getByRole('button', { name: submitName }))
    await waitFor(() => expect(requests).toHaveLength(3))
    expect(requests[2].idempotency_key).not.toBe(requests[0].idempotency_key)
    expect(session.applyAuthPayload).not.toHaveBeenCalled()
  })

  it.each(['2099-01-01T00:00:00Z', '2020-01-01T00:00:00Z'])('renews the existing paid profile from pricing with expiry %s', async (expiresAt) => {
    const workflow = connect()
    session.activeProfile!.expires_at = expiresAt
    const renewed = { ...session.activeProfile!, expires_at: '2099-02-01T00:00:00Z' }
    const payload = { user: session.user!, profiles: [renewed], active_profile: renewed, workspace: session.workspace }
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => Response.json(String(url) === '/api/user/cdk/redeem'
      ? { redemption_type: 'profile', auth: payload } : { notifications: [], unread_count: 0, next_cursor: null }))
    const user = userEvent.setup()
    mount('/v2?section=pricing&profile_id=profile-1')
    await user.click(await screen.findByRole('link', { name: copy.public.pricing_choice.renew_action }))
    const form = within(await screen.findByRole('form', { name: copy.v2.profileRenewal.title }))
    expect(form.getByText(/新卡时长从/)).toBeVisible()
    expect(form.getByText(copy.v2.comparison.rollover)).toBeVisible()
    expect(screen.queryByRole('textbox', { name: 'CDK' })).not.toBeInTheDocument()
    await user.type(form.getByRole('textbox', { name: copy.v2.profileRenewal.cdkLabel }), 'MAA-RENEW')
    await user.click(form.getByRole('button', { name: copy.v2.profileRenewal.action }))
    await waitFor(() => expect(session.applyAuthPayload).toHaveBeenCalledWith(payload))
    expect(session.flushConfigSave).toHaveBeenCalledOnce()
    const request = fetch.mock.calls.find(([url]) => String(url) === '/api/user/cdk/redeem')!
    expect(workflow.commands.refreshInventory).toHaveBeenCalledOnce()
    expect(JSON.parse(request[1]!.body as string)).toEqual({ profile_id: 'profile-1', cdk: 'MAA-RENEW', idempotency_key: expect.any(String) })
    await waitFor(() => expect(screen.getByTestId('route-location')).toHaveTextContent('section=profiles&profile_id=profile-1'))
  })

  it.each(['lifetime', 'frozen', 'archived', 'disabled'] as const)('prevents the %s renewal path from creating another profile', async (state) => {
    connect()
    session.activeProfile!.expires_at = state === 'lifetime' ? null : '2099-01-01T00:00:00Z'
    if (state === 'frozen') session.activeProfile!.status = 'frozen'
    if (state === 'archived') session.activeProfile!.archived_at = '2026-01-01T00:00:00Z'
    if (state === 'disabled') mocks.features.mockReturnValue({ status: 'ready', features: { ...DEFAULT_SITE_FEATURES, cdk_redemption: false }, retry: vi.fn() })
    mount('/v2?section=add-account&profile_id=profile-1&mode=renew')
    expect(await screen.findByText(state === 'disabled' ? copy.public.pricing_redemption.unavailable : copy.v2.profileRenewal.unavailable)).toBeVisible()
    expect(screen.queryByRole('textbox', { name: 'CDK' })).not.toBeInTheDocument()
    expect(screen.queryByRole('form', { name: copy.v2.profileRenewal.title })).not.toBeInTheDocument()
  })

  it('stops upgrade when the current configuration cannot be saved', async () => {
    connect()
    session.activeProfile!.kind = 'free_preview'
    vi.mocked(session.flushConfigSave).mockResolvedValue(false)
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ notifications: [], unread_count: 0, next_cursor: null }))
    const user = userEvent.setup()
    mount('/v2?section=add-account&profile_id=profile-1&mode=upgrade')
    await user.type(await screen.findByRole('textbox', { name: copy.workspace.pages_tool_WorkspaceSetupPage_054 }), 'MAA-SAVE')
    await user.click(screen.getByRole('button', { name: copy.workspace.pages_tool_WorkspaceSetupPage_056 }))
    expect(await screen.findByRole('alert')).toHaveTextContent(copy.v2.saveFailed)
    expect(fetch.mock.calls.some(([url]) => String(url).includes('/cdk/redeem'))).toBe(false)
  })

  it('opens a single profile directly and offers search when there are multiple profiles', async () => {
    connect()
    mount('/v2?section=profiles&profile_id=profile-1', '3-alpha')
    expect(await screen.findByRole('heading', { name: 'My Doctor' })).toBeVisible()
    expect(screen.queryByLabelText(copy.v2.profileSearch)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: copy.v2.accounts.open })).toBeEnabled()
  })

  it('opens the selected free profile through the existing save and switch guards', async () => {
    connect()
    const other = { ...session.activeProfile!, id: 'other-free', kind: 'free_preview' as const, display_name: 'Other Doctor' }
    session.cdkProfiles.push(other)
    const user = userEvent.setup()
    mount('/v2?section=profiles&profile_id=profile-1', '3')
    expect(await screen.findByLabelText(copy.v2.profileSearch)).toBeVisible()
    vi.mocked(session.flushConfigSave).mockResolvedValueOnce(false)
    await user.click(await screen.findByRole('button', { name: copy.v2.openProfile(other.display_name) }))
    expect(session.refreshProfileWorkspace).not.toHaveBeenCalled()
    await user.click(await screen.findByRole('button', { name: /Other Doctor/, pressed: false }))
    expect(screen.getByRole('link', { name: copy.v2.profileUpgrade.pricing })).toHaveAttribute('href', '/v2?section=pricing&profile_id=profile-1')
    vi.mocked(session.flushConfigSave).mockResolvedValueOnce(false)
    await user.click(screen.getByRole('button', { name: copy.v2.profileUpgrade.action }))
    expect(session.refreshProfileWorkspace).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: copy.v2.profileUpgrade.action }))
    await waitFor(() => expect(session.refreshProfileWorkspace).toHaveBeenCalledWith(other))
    await waitFor(() => expect(screen.getByTestId('route-location')).toHaveTextContent('section=add-account&profile_id=other-free&mode=upgrade'))
  })

  it.each(['cdk_redemption', 'pricing'] as const)('respects the %s switch for free-profile actions', async (disabledFeature) => {
    connect()
    session.activeProfile!.kind = 'free_preview'
    mocks.features.mockReturnValue({ status: 'ready', features: { ...DEFAULT_SITE_FEATURES, [disabledFeature]: false }, retry: vi.fn() })
    mount('/v2?profile_id=profile-1')
    expect(Boolean(screen.queryByRole('link', { name: copy.v2.profileUpgrade.action }))).toBe(disabledFeature !== 'cdk_redemption')
    expect(Boolean(screen.queryByRole('link', { name: copy.v2.profileUpgrade.pricing }))).toBe(disabledFeature !== 'pricing')
  })

  it('uses the current session in the manual tool and routes operator editing back into V2', async () => {
    connect()
    session.workspace = { operators: SAMPLE_OPERATORS, config: SAMPLE_CONFIG } as V2Session['workspace']
    const user = userEvent.setup()
    mount('/v2?section=manual-tool&profile_id=profile-1')
    const edit = await screen.findByRole('link', { name: copy.tools.manualSchedule.editOperators })
    expect(edit).toHaveAttribute('href', '/v2?profile_id=profile-1&panel=operators')
    expect(mocks.session.mock.calls.every((args) => args[0] === 'profile-1')).toBe(true)
    await user.click(edit)
    expect(await screen.findByRole('dialog', { name: copy.v2.operators })).toBeInTheDocument()
    expect(screen.getByTestId('route-location')).toHaveTextContent('panel=operators')
  })

  it('keeps the manual tool draft while navigation or a failed profile save leaves the current account in place', async () => {
    connect()
    session.workspace = { operators: SAMPLE_OPERATORS, config: SAMPLE_CONFIG } as V2Session['workspace']
    const next = { ...session.activeProfile!, id: 'profile-2', display_name: 'Second Doctor' }
    session.profiles.push(next)
    session.cdkProfiles.push(next)
    mocks.manual.mockImplementation(ManualDraftStub)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    mount('/v2?section=manual-tool&profile_id=profile-1')
    await user.click(await screen.findByText(copy.tools.manualSchedule.blankSettings))
    await user.click(screen.getByRole('button', { name: copy.tools.manualSchedule.start }))
    await user.click(await screen.findByRole('button', { name: 'Edit draft: original' }))
    await user.selectOptions(screen.getByRole('combobox', { name: copy.tools.manualSchedule.profile }), next.id)
    expect(session.refreshProfileWorkspace).not.toHaveBeenCalled()
    expect(confirm).toHaveBeenCalledWith(copy.v2.discardManual)
    confirm.mockReturnValue(true)
    vi.mocked(session.flushConfigSave).mockResolvedValue(false)
    await user.selectOptions(screen.getByRole('combobox', { name: copy.tools.manualSchedule.profile }), next.id)
    await waitFor(() => expect(session.flushConfigSave).toHaveBeenCalledOnce())
    expect(session.refreshProfileWorkspace).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Edit draft: edited' })).toBeInTheDocument()
    await user.click(screen.getByRole('link', { name: copy.v2.tools }))
    await user.click(await screen.findByRole('link', { name: new RegExp(copy.tools.manualSchedule.title) }))
    expect(await screen.findByRole('button', { name: 'Edit draft: edited' })).toBeInTheDocument()
    expect(screen.getByTestId('route-location')).toHaveTextContent('profile_id=profile-1')
  })

  it('honors service switches even when a disabled tool is opened directly', async () => {
    mocks.features.mockReturnValue({ status: 'ready', features: { ...DEFAULT_SITE_FEATURES, manual_schedule: false }, retry: vi.fn() })
    mount('/v2?section=manual-tool')
    expect(await screen.findByText(copy.v2.featureUnavailable)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: copy.tools.manualSchedule.start })).not.toBeInTheDocument()
    expect(mocks.manual).not.toHaveBeenCalled()
  })
})
