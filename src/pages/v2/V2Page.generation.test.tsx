// @vitest-environment jsdom
import { StrictMode } from 'react'
import { webcrypto } from 'node:crypto'
import { scheduleOperatorDigest } from '../../lib/crypto'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '../../test/query-render'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import AuthPage from './AuthPage'
import { TaskDraftProvider } from '../../lib/task-drafts'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { v3Wrapper } from '../../test/interface-version'
import { apiJson } from '../../lib/api-client'
import { copy } from '../../copy'
import { APP_BUILD_META } from '../../lib/build-meta'
import { FIRST_SCHEDULE_INTENT_KEY } from '../../lib/first-schedule'
import { MotionPreferenceProvider } from '../../lib/motion-preference'
import type { OptimizationJobSnapshot } from '../../lib/optimization-contracts'
import type { AuthSuccessResponse, UserGameAccount, UserWorkspace } from '../../lib/types'
import { accepted, auth, latest, newResult, previous, profile, queued, workspace } from './test-fixtures/generation'
import { createAccountLicense } from '../tool/tool-utils'
import { buildOptimizeJobStorageKey, writeActiveOptimizeJob } from '../tool/optimize/job-progress'
import { buildOptimizeSignature } from '../tool/optimize/workflow-utils'
import { SAMPLE_CONFIG, SAMPLE_OPERATORS, SAMPLE_RESULT } from './test-fixtures/sample-252'
import V2Page from './V2Page'

vi.mock('./ScheduleExplanation', () => ({ default: () => null }))
vi.mock('../../lib/skland-region-query', () => ({ sklandRegionsQueryOptions: {
  queryKey: ['public', 'skland-regions'], queryFn: async () => ({ regions: ['local'], default_region: 'local' }),
} }))

vi.mock('../../lib/api-client', async (original) => ({
  ...await original<typeof import('../../lib/api-client')>(),
  apiJson: vi.fn(),
}))

async function confirmLayout() {
  await userEvent.click(screen.getByRole('button', { name: copy.v2.configEditor.confirmLayout }))
  await userEvent.click(screen.getByRole('button', { name: copy.common.facilityLayoutConfirm }))
  await userEvent.click(screen.getByRole('button', { name: copy.common.facilityLayoutConfirmCollapse }))
}

beforeEach(() => {
  window.localStorage.setItem('maatool-reduce-motion', 'true')
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
})

afterEach(() => {
  cleanup()
  window.sessionStorage.clear()
  window.localStorage.removeItem('maatool-reduce-motion')
  window.localStorage.removeItem(FIRST_SCHEDULE_INTENT_KEY)
  window.localStorage.removeItem('maatool:v2:last-profile:user-1')
  vi.resetAllMocks()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it.each([false, true])('continues from login and Skland import through saved configuration to the first generation (mobile: %s)', async (mobile) => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: mobile && ['(max-width: 40rem)', '(max-width: 60rem)'].includes(query), addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  const user = userEvent.setup()
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ generated_at: new Date().toISOString(), status: 'unavailable', components: [] }, { status: 503 })))
  const firstWorkspace = { ...workspace, latest_result: null, result_history: [] }
  const firstProfile: UserGameAccount = { ...profile, kind: 'free_preview', permission: 'growth', skland_binding: { uid: '12345678', nickname: '首次博士', channel_name: '官服',
    bound_at: profile.created_at, last_imported_at: profile.created_at, credential_status: 'available', credential_invalid_at: null, credential_invalid_reason: null } }
  const firstAuth = { ...auth, active_profile: firstProfile, profiles: [firstProfile], workspace: firstWorkspace }
  let signedIn = false
  let saveConfig!: (payload: AuthSuccessResponse) => void
  const configSave = new Promise<AuthSuccessResponse>((resolve) => { saveConfig = resolve })
  vi.mocked(apiJson).mockImplementation(async (url, options) => {
    if (url === '/api/auth/me') return signedIn ? { ...auth, profiles: [], active_profile: null, workspace: null } : { user: null }
    if (url === '/api/auth/login') { signedIn = true; return { ...auth, profiles: [], active_profile: null, workspace: null } }
    if (url.startsWith('/api/user/personal-use-declaration')) return { accepted: true }
    if (url.startsWith('/api/user/notifications')) return { notifications: [], unread_count: 0, next_cursor: null }
    if (url === '/api/user/skland/free-preview/credential/preview') return { status: 'confirm_required', confirmation_id: 'first-import',
      skland_preview: { uid: '12345678', nickname: '首次博士', channel_name: '官服', operator_count: SAMPLE_OPERATORS.length } }
    if (url === '/api/user/skland/free-preview/login/confirm') return firstAuth
    if (url === '/api/user/workspace' && options?.method === 'PATCH') return configSave
    if (url.startsWith('/api/user/status?')) return {}
    if (url.startsWith('/api/optimization/jobs?')) return { jobs: [], nextCursor: null }
    if (url === '/api/optimization/jobs' && options?.method === 'POST') return { job: queued }
    if (url === '/api/optimization/jobs/new-job') return new Promise(() => {})
    if (url === '/api/user/inventory') return { stacks: [], capacities: [], recent_events: [] }
    throw new Error(`Unexpected API request: ${url}`)
  })
  render(<MemoryRouter initialEntries={['/']}><TaskDraftProvider><MotionPreferenceProvider><Routes><Route path="/login" element={<AuthPage />} /><Route path="*" element={<V2Page />} /></Routes></MotionPreferenceProvider></TaskDraftProvider></MemoryRouter>, { wrapper: v3Wrapper('3') })
  // The guest dashboard also loads on demand on a cold visit.
  await user.click(await screen.findByRole('button', { name: copy.v2.generateMine }, { timeout: 5_000 }))
  const tutorial = await screen.findByRole('region', { name: copy.v2.firstSchedule.title })
  expect(within(tutorial).getByRole('progressbar')).toHaveAttribute('value', '0')
  expect(within(tutorial).getByRole('progressbar')).toBeVisible()
  expect(screen.queryByLabelText(copy.auth.components_AuthForm_011)).not.toBeInTheDocument()
  await user.click(within(tutorial).getByRole('link', { name: copy.v2.guestAccount.firstSchedule }))
  expect(await screen.findByRole('heading', { name: copy.auth.pageTitle })).toBeVisible()
  fireEvent.change(screen.getByLabelText(copy.auth.components_AuthForm_011), { target: { value: 'doctor@example.test' } })
  fireEvent.change(screen.getByLabelText(copy.auth.components_AuthForm_012), { target: { value: 'password123' } })
  await user.click(document.querySelector('button[type="submit"]')!)
  // Cold imports of the lazy account and generation pages can exceed the default 1s wait in CI.
  const importAction = await screen.findByRole('button', { name: copy.v2.firstSchedule.importAction }, { timeout: 5_000 })
  const guide = screen.getByRole('complementary', { name: copy.v2.firstSchedule.title }).querySelector('details')!
  expect(guide.open).toBe(false)
  await user.click(guide.querySelector('summary')!)
  expect(within(guide).getByText(copy.v2.firstSchedule.configHelp)).toBeVisible()
  await user.click(guide.querySelector('summary')!)
  expect(guide.querySelector('summary')).toHaveTextContent(copy.v2.firstSchedule.progress(2))
  expect(screen.getByRole('progressbar', { name: copy.v2.firstSchedule.title })).toHaveAttribute('value', '1')
  expect(screen.getByRole('progressbar', { name: copy.v2.firstSchedule.title })).toBeVisible()
  await user.click(importAction)
  await user.click(await screen.findByRole('button', { name: copy.workspace.components_SklandBindingDialog_004 }))
  fireEvent.change(screen.getByPlaceholderText(copy.workspace.components_SklandBindingDialog_037), { target: { value: 'test-credential' } })
  await user.click(screen.getByRole('button', { name: copy.workspace.components_SklandBindingDialog_038 }))
  await user.click(await screen.findByRole('button', { name: copy.workspace.components_SklandBindingDialog_024 }))
  const configAction = await screen.findByRole('button', { name: copy.v2.firstSchedule.configAction }, { timeout: 5_000 })
  expect(screen.getByRole('progressbar', { name: copy.v2.firstSchedule.title })).toHaveAttribute('value', '2')
  await user.click(configAction)
  const dialog = within(await screen.findByRole('dialog'))
  await user.click(await dialog.findByRole('button', { name: /切换预设/, expanded: false }))
  await user.click(await dialog.findByRole('button', { name: copy.common.components_ConfigEditor_035 }))
  await confirmLayout()
  await user.click(dialog.getByRole('button', { name: copy.v2.firstSchedule.confirmConfig }))
  expect(screen.getByRole('button', { name: copy.v2.firstSchedule.confirming })).toBeDisabled()
  expect(vi.mocked(apiJson).mock.calls.some(([url, options]) => url === '/api/optimization/jobs' && options?.method === 'POST')).toBe(false)
  const patch = vi.mocked(apiJson).mock.calls.find(([url, options]) => url === '/api/user/workspace' && options?.method === 'PATCH')![1]!.json as { config: typeof SAMPLE_CONFIG }
  await act(async () => saveConfig({ ...firstAuth, workspace: { ...firstWorkspace, config: patch.config } }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(screen.getByRole('complementary', { name: copy.v2.firstSchedule.title }).querySelector('[aria-current="step"]')).toHaveTextContent(copy.v2.firstSchedule.generate)
  expect(screen.getByRole('progressbar', { name: copy.v2.firstSchedule.title })).toHaveAttribute('value', '3')
  expect(await screen.findByText(copy.optimize.maa_export.free)).toBeVisible()
  expect(await screen.findByText(/任务会排队等待服务恢复/)).toBeVisible()
  await user.click(await screen.findByRole('button', { name: copy.v2.execute }))
  await waitFor(() => expect(apiJson).toHaveBeenCalledWith('/api/optimization/jobs', expect.objectContaining({ method: 'POST' })))
  expect(await screen.findByText(`${copy.common.components_ScheduleProgress_036}${queued.id}`)).toBeVisible()
  expect(screen.getByRole('link', { name: copy.v2.scheduleActivity.overview })).toBeVisible()
  expect(screen.queryByText(copy.v2.prepare)).not.toBeInTheDocument()
  expect(screen.queryByText(copy.optimize.pages_tool_optimize_GenerateControlBar_003)).not.toBeInTheDocument()
  expect(screen.queryByText(copy.v2.firstSchedule.generateHelp)).not.toBeInTheDocument()
  expect(screen.queryByText(/任务会排队等待服务恢复/)).not.toBeInTheDocument()
  expect(vi.mocked(apiJson).mock.calls.filter(([url, options]) => url === '/api/optimization/jobs' && options?.method === 'POST')).toHaveLength(1)
}, 15_000)

it('edits another profile without opening it and ignores its late workspace after an explicit switch', async () => {
  const other = { ...profile, id: 'profile-2', display_name: 'Second' }
  const third = { ...profile, id: 'profile-3', display_name: 'Third' }
  const profiles = [profile, other, third]
  const edited = { ...other, display_name: 'Renamed', note: 'updated' }
  let resolveLate!: (response: AuthSuccessResponse) => void
  const late = new Promise<AuthSuccessResponse>(resolve => { resolveLate = resolve })
  let saves = 0
  vi.mocked(apiJson).mockImplementation(async url => {
    if (url.startsWith('/api/auth/me')) return { ...auth, profiles }
    if (url === '/api/user/profiles') return ++saves === 1 ? { ...auth, profiles: [profile, edited, third],
      active_profile: edited, workspace: { ...workspace, profile_id: edited.id } } : late
    if (url === '/api/user/workspace?profile_id=profile-3') return { ...auth, profiles: [profile, edited, third],
      active_profile: third, workspace: { ...workspace, profile_id: third.id } }
    if (url.startsWith('/api/optimization/jobs?')) return { jobs: [], nextCursor: null }
    if (url === '/api/user/inventory') return { stacks: [], capacities: [], recent_events: [] }
    if (url.startsWith('/api/user/status?')) return {}
    throw new Error(`Unexpected request ${url}`)
  })
  function Location() { return <output data-testid="url">{useLocation().search}</output> }
  const user = userEvent.setup()
  render(<MemoryRouter initialEntries={['/v2?section=profiles&profile_id=profile-1']}><MotionPreferenceProvider><V2Page /><Location /></MotionPreferenceProvider></MemoryRouter>)
  await user.click(await screen.findByRole('button', { name: /Second/ }))
  const edit = async (name: string) => {
    await user.click(screen.getByRole('button', { name: copy.dashboard.pages_tool_dashboard_ProfilesSection_011 }))
    fireEvent.change(screen.getByLabelText(copy.dashboard.pages_tool_dashboard_ProfilesSection_012), { target: { value: name } })
    await user.click(screen.getByRole('button', { name: copy.dashboard.pages_tool_dashboard_ProfilesSection_015 }))
  }
  await edit(edited.display_name)
  expect(await screen.findByRole('heading', { name: edited.display_name })).toBeVisible()
  const recent = () => window.localStorage.getItem('maatool:v2:last-profile:user-1')
  expect(recent()).toBe(profile.id)
  expect(screen.getByTestId('url')).toHaveTextContent('profile_id=profile-1')
  await edit('Late')
  await user.click(screen.getByRole('button', { name: /Third/ }))
  await user.click(screen.getByRole('button', { name: copy.v2.accounts.open }))
  await waitFor(() => expect(recent()).toBe(third.id))
  expect(saves).toBe(2)
  await act(async () => resolveLate({ ...auth, profiles: [profile, { ...edited, display_name: 'Late' }], active_profile: other }))
  expect(recent()).toBe(third.id)
  expect(screen.getByTestId('url')).toHaveTextContent('profile_id=profile-3')
})

it('follows another tab’s first schedule through the profile list without submitting or assuming matching inputs', async () => {
  const first = { ...auth, workspace: { ...workspace, latest_result: null, result_history: [] } }
  let completed = false
  vi.mocked(apiJson).mockImplementation(async url => {
    if (url === '/api/auth/me') return first
    if (url.startsWith('/api/optimization/jobs?')) return { jobs: [
      { ...queued, id: 'comparison', kind: 'scenario_comparison' },
      { ...queued, id: 'manual', feature: 'manual_schedule' },
      { ...queued, id: 'existing', feature: 'schedule_comparison' },
      completed ? { ...queued, status: 'succeeded', canCancel: false, resultAvailable: true, historyResultId: latest.id } : queued,
    ], nextCursor: null }
    if (url.startsWith('/api/user/results/new-result?')) return { item: { ...latest, config: SAMPLE_CONFIG, result: newResult } }
    if (url === '/api/user/inventory') return { stacks: [], capacities: [], recent_events: [] }
    if (url.startsWith('/api/user/status?')) return {}
    throw new Error(`Unexpected request: ${url}`)
  })
  const user = userEvent.setup()
  render(<MemoryRouter initialEntries={['/v2?section=generation']}><MotionPreferenceProvider><V2Page /></MotionPreferenceProvider></MemoryRouter>)
  const jobLabel = `${copy.common.components_ScheduleProgress_036}${queued.id}`
  expect(await screen.findByText(jobLabel)).toBeVisible()
  expect(screen.queryByText(copy.v2.firstSchedule.configAction)).not.toBeInTheDocument()
  await user.click(screen.getByRole('link', { name: copy.v2.scheduleActivity.overview }))
  expect(await screen.findByRole('button', { name: copy.v2.stopSchedule })).toBeVisible()
  expect(screen.getByText(jobLabel)).toBeVisible()
  expect(screen.queryByText(copy.v2.sampleSource)).not.toBeInTheDocument()
  expect(screen.queryByText(copy.v2.dataPending)).not.toBeInTheDocument()
  completed = true
  await user.click(screen.getByRole('button', { name: new RegExp(copy.optimize.pages_tool_optimize_OptimizationTaskCenter_033) }))
  await screen.findByText(copy.v2.scheduleActivity.completed)
  await user.keyboard('{Escape}')
  await user.click(await screen.findByRole('button', { name: copy.optimize.pages_tool_optimize_OptimizationTaskCenter_037 }))
  expect(await screen.findByRole('region', { name: copy.v2.lmd })).toHaveTextContent('12,345')
  expect(screen.queryByText(copy.v2.scheduleActivity.completed)).not.toBeInTheDocument()
  expect(vi.mocked(apiJson).mock.calls.some(([url]) => url === '/api/optimization/jobs')).toBe(false)
})

it.each([false, true])('loads the saved schedule on entry without a retry (StrictMode: %s)', async (strict) => {
  let restoreHistory!: (payload: { item: typeof previous & { config: typeof SAMPLE_CONFIG; result: typeof newResult } }) => void
  const historyResponse = new Promise<Parameters<typeof restoreHistory>[0]>((resolve) => { restoreHistory = resolve })
  vi.mocked(apiJson).mockImplementation(async (url) => {
    if (url === '/api/auth/me') return auth
    if (url.startsWith('/api/user/results/previous-result?')) return historyResponse
    if (url.startsWith('/api/optimization/jobs?')) {
      await historyResponse
      return { jobs: [], nextCursor: null }
    }
    if (url.startsWith('/api/user/status?')) return {}
    if (url === '/api/user/inventory') return { stacks: [], capacities: [], recent_events: [] }
    throw new Error(`Unexpected API request: ${url}`)
  })
  const page = <MemoryRouter initialEntries={['/']}><MotionPreferenceProvider><V2Page /></MotionPreferenceProvider></MemoryRouter>
  render(strict ? <StrictMode>{page}</StrictMode> : page)
  await waitFor(() => expect(apiJson).toHaveBeenCalledWith(
    '/api/user/results/previous-result?profile_id=profile-1', expect.anything(),
  ))
  expect(screen.getByText(copy.v2.loading)).toBeInTheDocument()
  expect(document.querySelector('.v2-data-skeleton[data-layout="overview"]')).toBeInTheDocument()
  expect(screen.queryByText(copy.v2.scheduleActivity.checking)).not.toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(screen.queryByText(copy.v2.sampleSource)).not.toBeInTheDocument()

  await act(async () => restoreHistory({ item: { ...previous, config: SAMPLE_CONFIG, result: newResult } }))
  expect(await screen.findByText(copy.v2.ownSource)).toBeInTheDocument()
  expect(await screen.findByRole('region', { name: copy.v2.lmd })).toHaveTextContent('12,345')
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(vi.mocked(apiJson).mock.calls.filter(([url]) => url.startsWith('/api/user/results/previous-result?'))).toHaveLength(1)
  expect(vi.mocked(apiJson).mock.calls.some(([_url, options]) => options?.method === 'POST')).toBe(false)
})

it('waits for login and saved-result detail, then retries a failed read without showing example data', async () => {
  let restoreAuth!: (payload: AuthSuccessResponse) => void
  const authResponse = new Promise<AuthSuccessResponse>((resolve) => { restoreAuth = resolve })
  let failHistory!: (error: Error) => void
  const firstHistory = new Promise<never>((_resolve, reject) => { failHistory = reject })
  let restoreHistory!: (payload: { item: typeof previous & { config: typeof SAMPLE_CONFIG; result: typeof newResult } }) => void
  const secondHistory = new Promise<Parameters<typeof restoreHistory>[0]>((resolve) => { restoreHistory = resolve })
  let historyReads = 0
  vi.mocked(apiJson).mockImplementation(async (url) => {
    if (url === '/api/auth/me') return authResponse
    if (url.startsWith('/api/user/results/previous-result?')) return ++historyReads === 1 ? firstHistory : secondHistory
    if (url.startsWith('/api/optimization/jobs?')) return { jobs: [], nextCursor: null }
    if (url.startsWith('/api/user/status?')) return {}
    if (url === '/api/user/inventory') return { stacks: [], capacities: [], recent_events: [] }
    throw new Error(`Unexpected API request: ${url}`)
  })
  render(<MemoryRouter initialEntries={['/v2']}><MotionPreferenceProvider><V2Page /></MotionPreferenceProvider></MemoryRouter>)
  const overviewSkeleton = () => document.querySelector('.v2-data-skeleton[data-layout="overview"]')
  expect(overviewSkeleton()).toBeInTheDocument()
  expect(screen.getByRole('status')).toHaveTextContent(copy.v2.loading)
  expect(screen.queryByText(copy.v2.sampleSource)).not.toBeInTheDocument()

  await act(async () => restoreAuth(auth))
  await waitFor(() => expect(historyReads).toBe(1))
  expect(overviewSkeleton()).toBeInTheDocument()
  expect(screen.getByText(copy.v2.loading)).toBeInTheDocument()
  expect(screen.queryByText(copy.v2.sampleSource)).not.toBeInTheDocument()
  expect(screen.queryByRole('region', { name: copy.v2.lmd })).not.toBeInTheDocument()

  await act(async () => failHistory(new Error('Cannot read saved schedule')))
  expect(await screen.findByRole('alert')).toHaveTextContent('Cannot read saved schedule')
  expect(screen.queryByText(copy.v2.sampleSource)).not.toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: copy.v2.retry }))
  expect(overviewSkeleton()).toBeInTheDocument()
  expect(screen.getByText(copy.v2.loading)).toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()

  await act(async () => restoreHistory({ item: { ...previous, config: SAMPLE_CONFIG, result: newResult } }))
  expect(await screen.findByText(copy.v2.ownSource)).toBeInTheDocument()
  expect(await screen.findByRole('region', { name: copy.v2.lmd })).toHaveTextContent('12,345')
  expect(overviewSkeleton()).toBeNull()
  expect(screen.queryByText(copy.v2.loading)).not.toBeInTheDocument()
  expect(screen.queryByText(copy.v2.sampleSource)).not.toBeInTheDocument()
  expect(historyReads).toBe(2)
  expect(vi.mocked(apiJson).mock.calls.some(([_url, options]) => options?.method === 'POST')).toBe(false)
})

it.each(['generation', 'overview'])('shows a failed configuration save beside the %s action and retries without starting a task or losing input', async (section) => {
  const user = userEvent.setup()
  let failSave!: (error: Error) => void
  const firstSave = new Promise<never>((_resolve, reject) => { failSave = reject })
  let failRetry!: (error: Error) => void
  const failedRetry = new Promise<never>((_resolve, reject) => { failRetry = reject })
  let finishRetry!: (payload: AuthSuccessResponse) => void
  const successfulRetry = new Promise<AuthSuccessResponse>((resolve) => { finishRetry = resolve })
  const patches: Array<{ config: typeof SAMPLE_CONFIG }> = []
  vi.mocked(apiJson).mockImplementation(async (url, options) => {
    if (url === '/api/auth/me') return auth
    if (url.startsWith('/api/user/results/previous-result?')) return { item: { ...previous, config: SAMPLE_CONFIG, result: SAMPLE_RESULT } }
    if (url === '/api/user/workspace' && options?.method === 'PATCH') {
      patches.push(options.json as { config: typeof SAMPLE_CONFIG })
      return patches.length === 1 ? firstSave : patches.length === 2 ? failedRetry : successfulRetry
    }
    if (url.startsWith('/api/optimization/jobs?')) return { jobs: [], nextCursor: null }
    if (url === '/api/optimization/jobs' && options?.method === 'POST') return { job: queued }
    if (url === '/api/optimization/jobs/new-job') return new Promise(() => {})
    if (url.startsWith('/api/user/status?')) return {}
    if (url === '/api/user/inventory') return { stacks: [], capacities: [], recent_events: [] }
    throw new Error(`Unexpected API request: ${url}`)
  })
  const submissions = () => vi.mocked(apiJson).mock.calls.filter(([url, options]) => url === '/api/optimization/jobs' && options?.method === 'POST')
  render(<MemoryRouter initialEntries={[`/v2?section=${section}`]}><MotionPreferenceProvider><V2Page /></MotionPreferenceProvider></MemoryRouter>)
  await screen.findByRole('button', { name: copy.v2.regenerate })
  await user.click(screen.getByRole('button', { name: copy.v2.sidebar.editConfig }))
  await user.click(await within(await screen.findByRole('dialog')).findByRole('button', { name: copy.common.components_ConfigEditor_030 }))
  await confirmLayout()
  await user.click(screen.getByRole('button', { name: copy.v2.done }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  await waitFor(() => expect(patches).toHaveLength(1))
  const generateLabel = copy.v2.regenerate
  await user.click(screen.getByRole('button', { name: generateLabel }))
  expect(submissions()).toHaveLength(0)
  const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  await act(async () => failSave(new Error('Configuration save unavailable')))
  const alert = await screen.findByRole('alert')
  expect(alert).toBeVisible()
  expect(alert).toHaveTextContent(copy.optimize.generation.save_failed)
  const actionArea = section === 'generation' ? document.querySelector('.v2-generation-execution')!
    : screen.getByRole('button', { name: generateLabel }).closest('.v2-overview-heading')!.parentElement!
  expect(actionArea).toContainElement(alert)
  expect(patches[0]!.config.layout).toBe('2-4-3')
  expect(submissions()).toHaveLength(0)

  await user.click(within(alert).getByRole('button', { name: copy.optimize.generation.retry_save }))
  await waitFor(() => expect(patches).toHaveLength(2))
  expect(within(alert).getByRole('button', { name: copy.optimize.generation.saving })).toBeDisabled()
  expect(alert).toHaveTextContent(copy.optimize.generation.save_failed)
  expect(submissions()).toHaveLength(0)
  await act(async () => failRetry(new Error('Configuration save still unavailable')))
  errors.mockRestore()
  await user.click(within(alert).getByRole('button', { name: copy.optimize.generation.retry_save }))
  await waitFor(() => expect(patches).toHaveLength(3))
  expect(patches.map((patch) => patch.config)).toEqual([patches[0]!.config, patches[0]!.config, patches[0]!.config])
  await act(async () => finishRetry({ ...auth, workspace: { ...workspace, config: patches[0]!.config } }))
  await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  expect(submissions()).toHaveLength(0)
  await user.click(screen.getByRole('button', { name: generateLabel }))
  await waitFor(() => expect(submissions()).toHaveLength(1))
  expect(submissions()[0]![1]!.json).toEqual(expect.objectContaining({ config: patches[0]!.config }))
}, 15_000)

it.each(['succeeded', 'failed'] as const)('updates the configuration reminder through a %s reschedule', async (status) => {
  const user = userEvent.setup()
  let stored = workspace
  let completeJob!: (job: OptimizationJobSnapshot) => void
  const completion = new Promise<OptimizationJobSnapshot>((resolve) => { completeJob = resolve })
  vi.mocked(apiJson).mockImplementation(async (url, options) => {
    if (url === '/api/auth/me' || url.startsWith('/api/user/workspace?')) return { ...auth, workspace: stored }
    if (url === '/api/user/workspace' && options?.method === 'PATCH') {
      stored = { ...stored, config: (options.json as { config: typeof SAMPLE_CONFIG }).config }
      return { ...auth, workspace: stored }
    }
    if (url.startsWith('/api/user/results/previous-result?')) return { item: { ...previous, config: SAMPLE_CONFIG, result: SAMPLE_RESULT } }
    if (url.startsWith('/api/user/results/new-result?')) return { item: { ...latest, config: stored.config, result: newResult } }
    if (url.startsWith('/api/optimization/jobs?')) return { jobs: [], nextCursor: null }
    if (url === '/api/optimization/jobs' && options?.method === 'POST') return { job: queued }
    if (url === '/api/optimization/jobs/new-job') return completion
    if (url.startsWith('/api/user/status?')) return {}
    if (url === '/api/user/inventory') return { stacks: [], capacities: [], recent_events: [] }
    throw new Error(`Unexpected API request: ${url}`)
  })
  const page = () => <MemoryRouter initialEntries={['/v2']}><MotionPreferenceProvider><V2Page /></MotionPreferenceProvider></MemoryRouter>
  const view = render(page())
  await screen.findByText(copy.v2.ownSource)
  await user.click(screen.getByRole('button', { name: copy.v2.sidebar.editConfig }))
  await user.click(await within(await screen.findByRole('dialog')).findByRole('button', { name: copy.common.components_ConfigEditor_030 }))
  await confirmLayout()
  await user.click(screen.getByRole('button', { name: copy.v2.done }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(await screen.findByText(copy.v2.scheduleCheck.config)).toBeVisible()
  await user.click(screen.getByRole('button', { name: copy.v2.regenerate }))
  await waitFor(() => expect(apiJson).toHaveBeenCalledWith('/api/optimization/jobs/new-job', expect.anything()))
  expect(screen.queryByText(copy.v2.scheduleCheck.config)).not.toBeInTheDocument()
  const output = document.querySelector('.v2-overview-metrics .v2-output-source')!
  expect(output).toHaveTextContent(copy.v2.previousOutput)
  expect(output).toHaveTextContent(SAMPLE_CONFIG.layout)
  expect(output).not.toHaveTextContent(stored.config!.layout)
  if (status === 'succeeded') stored = { ...stored, latest_result: latest, result_history: [latest, previous] }
  await act(async () => completeJob(status === 'succeeded' ? {
    ...queued, status, executionPhase: 'terminal', canCancel: false,
    result: newResult, historyResultId: latest.id, calculationStage: 'completed',
    estimate: { ...queued.estimate, phase: 'completed', remainingMs: 0 },
  } : {
    ...queued, status, executionPhase: 'terminal', canCancel: false,
    error: { code: 'fixture_failure', message: '排班失败，请重试。', recoveryAction: 'retry', retryable: true, attemptCount: 1, supportReference: 'fixture' },
  }))
  if (status === 'failed') {
    await waitFor(() => expect(screen.getByRole('button', { name: copy.v2.regenerate })).toBeEnabled())
    expect(screen.getAllByRole('alert').some((alert) => alert.textContent?.includes('排班失败，请重试。'))).toBe(true)
    expect(screen.getByText(copy.v2.scheduleCheck.config)).toBeVisible()
  } else {
    await waitFor(() => expect(screen.queryByRole('button', { name: copy.v2.regenerate })).toBeNull())
    expect(within(screen.getByRole('region', { name: copy.v2.lmd })).getByText('12,345')).toBeVisible()
    expect(screen.queryByText(copy.v2.scheduleCheck.config)).not.toBeInTheDocument()
    view.unmount()
    render(page())
    await screen.findByText(copy.v2.ownSource)
    expect(screen.queryByText(copy.v2.scheduleCheck.config)).not.toBeInTheDocument()
  }
}, 15_000)

it('recovers a job authorization failure in place and offers an explicit retry after authorization', async () => {
  const boundProfile: UserGameAccount = { ...profile, skland_binding: { uid: '12345678', nickname: 'Doctor', channel_name: '官服',
    bound_at: profile.created_at, last_imported_at: profile.created_at, credential_status: 'available', credential_invalid_at: null, credential_invalid_reason: null } }
  const boundAuth = { ...auth, active_profile: boundProfile, profiles: [boundProfile] }
  const failed: OptimizationJobSnapshot = { ...queued, status: 'failed', executionPhase: 'terminal', error: {
    code: 'skland_credential_invalid', message: '请重新授权森空岛。', recoveryAction: 'reauthorize', retryable: false, attemptCount: 1, supportReference: 'fixture',
  } }
  vi.mocked(apiJson).mockImplementation(async (url, options) => {
    if (url === '/api/auth/me') return boundAuth
    if (url.startsWith('/api/user/results/previous-result?')) return { item: { ...previous, config: SAMPLE_CONFIG, result: SAMPLE_RESULT } }
    if (url === '/api/optimization/jobs' && options?.method === 'POST') return { job: queued }
    if (url === '/api/optimization/jobs/new-job') return failed
    if (url.startsWith('/api/optimization/jobs?')) return { jobs: [], nextCursor: null }
    if (url.startsWith('/api/user/status?')) return {}
    if (url === '/api/user/inventory') return { stacks: [], capacities: [], recent_events: [] }
    if (url === '/api/user/skland/login/start') return { scan_id: 'scan', qr_data_url: 'data:image/png;base64,AA==' }
    if (url === '/api/user/skland/credential/preview') return { status: 'confirm_required', confirmation_id: 'confirm', skland_preview: { uid: '12345678', nickname: 'Doctor', channel_name: '官服', operator_count: 0 } }
    if (url === '/api/user/skland/login/confirm') return boundAuth
    throw new Error(`Unexpected API request: ${url}`)
  })
  render(<MemoryRouter initialEntries={['/v2?section=generation']}><MotionPreferenceProvider><V2Page /></MotionPreferenceProvider></MemoryRouter>)
  await screen.findByRole('button', { name: copy.v2.regenerate })
  await userEvent.click(await screen.findByRole('button', { name: copy.v2.regenerate }))
  const recover = await screen.findByRole('button', { name: copy.skland.reauthorize })
  await userEvent.click(recover)
  const dialog = within(await screen.findByRole('dialog', { name: copy.skland.authorizationTitle }))
  expect(dialog.getByRole('region', { name: copy.skland.authorizationAccount })).toHaveTextContent('UID 12345678')
  await userEvent.click(dialog.getByRole('button', { name: copy.workspace.components_SklandBindingDialog_004 }))
  fireEvent.change(dialog.getByPlaceholderText(copy.workspace.components_SklandBindingDialog_037), { target: { value: 'fixture-cred' } })
  await userEvent.click(dialog.getByRole('button', { name: copy.workspace.components_SklandBindingDialog_038 }))
  await userEvent.click(await dialog.findByRole('button', { name: copy.skland.confirmAuthorization }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(screen.getByRole('button', { name: copy.v2.generationPage.retry })).toBeEnabled()
  expect(vi.mocked(apiJson).mock.calls.filter(([url, options]) => url === '/api/optimization/jobs' && options?.method === 'POST')).toHaveLength(1)
})

function mockReturnVisit(saved: UserWorkspace, readDetail: (url: string) => unknown) {
  vi.mocked(apiJson).mockImplementation(async url => {
    if (url === '/api/auth/me') return { ...auth, workspace: saved }
    if (url.startsWith('/api/user/results/')) return readDetail(url)
    if (url.startsWith('/api/optimization/jobs?')) return { jobs: [], nextCursor: null }
    if (url === '/api/user/inventory') return { stacks: [], capacities: [], recent_events: [] }
    if (url.startsWith('/api/user/status?')) return {}
    throw new Error(`Unexpected request: ${url}`)
  })
}

it('keeps a manually selected older schedule when opening history directly on return', async () => {
  const manual = { ...previous, source: 'manual' as const, name: '手动调整的早班' }
  const reads: string[] = []
  mockReturnVisit({ ...workspace, latest_result: latest, result_history: [latest, manual] }, url => {
    reads.push(url)
    return { item: url.includes(manual.id) ? { ...manual, config: SAMPLE_CONFIG, result: SAMPLE_RESULT } : { ...latest, config: SAMPLE_CONFIG, result: newResult } }
  })
  render(<MemoryRouter initialEntries={['/v2?section=plans']}><MotionPreferenceProvider><V2Page /></MotionPreferenceProvider></MemoryRouter>)
  const row = await screen.findByRole('article', { name: manual.name }, { timeout: 5000 })
  await userEvent.click(within(row).getByRole('button', { name: copy.optimize.pages_tool_optimize_PlansSection_030 }))
  await screen.findByRole('region', { name: copy.v2.lmd })
  await userEvent.click(screen.getByRole('link', { name: copy.v2.generation }))
  expect(reads).toEqual([`/api/user/results/${manual.id}?profile_id=${profile.id}`])
  expect(await screen.findByRole('button', { name: copy.v2.generationPage.viewSelected })).toBeVisible()
  expect(within(screen.getByRole('region', { name: copy.v2.generation })).getByText(copy.v2.scheduleCheck.manual)).toBeVisible()
  expect(vi.mocked(apiJson).mock.calls.some(([url]) => url === '/api/optimization/jobs')).toBe(false)
})

it.each([
  ['elite', '干员数据已变化'],
  ['config', '基建配置已变化'],
  ['both', '干员数据和基建配置均已变化'],
  ['removed-job', '无法核对'],
  ['different-version', '无法核对'],
  ['no-crypto', '无法核对'],
  ['missing-config', '无法核对'],
  ['manual', '手动排班'],
] as const)('explains the saved result on both pages and lets the player view it without a job (%s)', async (scenario, reason) => {
  vi.stubGlobal('crypto', webcrypto)
  const operator = SAMPLE_OPERATORS.find(op => op.own && op.elite === 2)!
  const changedConfig: typeof SAMPLE_CONFIG = { ...SAMPLE_CONFIG, calculation_mode: SAMPLE_CONFIG.calculation_mode === 'quick' ? 'standard' : 'quick' }
  const saved: UserWorkspace = { ...workspace,
    config: scenario === 'config' || scenario === 'both' ? changedConfig : SAMPLE_CONFIG,
    elite_overrides: scenario === 'elite' || scenario === 'both' ? { [operator.id]: 1 } : {},
  }
  const item = { ...previous, config: scenario === 'missing-config' ? null : SAMPLE_CONFIG, result: SAMPLE_RESULT,
    source: scenario === 'manual' ? 'manual' : 'generated',
    ...(scenario !== 'removed-job' && { operator_digest: await scheduleOperatorDigest(SAMPLE_OPERATORS),
      match_data_version: scenario === 'different-version' ? 'other' : APP_BUILD_META.data_version }),
  }
  if (scenario === 'no-crypto') vi.stubGlobal('crypto', { randomUUID: () => webcrypto.randomUUID() })
  mockReturnVisit(saved, () => ({ item }))
  render(<MemoryRouter initialEntries={['/v2?section=generation']}><MotionPreferenceProvider><V2Page /></MotionPreferenceProvider></MemoryRouter>)
  const view = await screen.findByRole('button', { name: '查看上次排班' }, { timeout: 3000 })
  const status = document.querySelector('.v2-generation-state')!
  expect(status).toHaveTextContent(reason)
  expect(status).not.toHaveTextContent(/产量|增产|减产/)
  expect(status).not.toHaveTextContent(operator.name)
  if (scenario !== 'both' && scenario !== 'config') expect(status).not.toHaveTextContent(/配置.*(变|调|改)/)
  if (scenario === 'removed-job') expect(status).toHaveTextContent('仍可查看')
  expect(screen.getByRole('button', { name: copy.v2.regenerate })).toBeEnabled()
  expect(screen.queryByRole('button', { name: copy.v2.generationPage.viewCurrent })).toBeNull()
  view.focus()
  await userEvent.keyboard('{Enter}')
  expect(await screen.findByRole('region', { name: copy.v2.lmd })).toBeVisible()
  expect(document.querySelector('.v2-overview-stale')).toHaveTextContent(reason)
  expect(document.querySelector('.v2-output-source')).toHaveTextContent(copy.v2.previousOutput)
  expect(vi.mocked(apiJson).mock.calls.filter(([url]) => url.startsWith('/api/user/results/'))).toHaveLength(1)
  expect(vi.mocked(apiJson).mock.calls.some(([url]) => url === '/api/optimization/jobs')).toBe(false)
})

it('keeps reading, read failure and retry separate from generation on return', async () => {
  vi.stubGlobal('crypto', webcrypto)
  let fail!: (error: Error) => void
  const first = new Promise<never>((_, reject) => { fail = reject })
  let reads = 0
  mockReturnVisit(workspace, async () => ++reads === 1 ? first : { item: { ...previous,
    config: SAMPLE_CONFIG, result: SAMPLE_RESULT, operator_digest: await scheduleOperatorDigest(SAMPLE_OPERATORS), match_data_version: APP_BUILD_META.data_version } })
  render(<MemoryRouter initialEntries={['/v2?section=generation']}><MotionPreferenceProvider><V2Page /></MotionPreferenceProvider></MemoryRouter>)
  expect(await screen.findByText(copy.v2.loadingResult)).toBeVisible()
  expect(screen.queryByRole('button', { name: copy.v2.execute })).toBeNull()
  await act(async () => fail(new Error('历史详情暂时不可用')))
  expect(await screen.findByRole('alert')).toHaveTextContent('历史详情暂时不可用')
  expect(screen.queryByRole('button', { name: copy.v2.execute })).toBeNull()
  screen.getByRole('button', { name: copy.v2.retry }).focus()
  await userEvent.keyboard('{Enter}')
  expect(await screen.findByRole('button', { name: copy.v2.generationPage.viewCurrent })).toBeEnabled()
  expect(reads).toBe(2)
  expect(vi.mocked(apiJson).mock.calls.some(([url]) => url === '/api/optimization/jobs')).toBe(false)
})

it.each(['2.5', '3-alpha', '3'] as const)('opens verified history without submitting another job in %s', async (version) => {
  vi.stubGlobal('crypto', webcrypto)
  const operator_digest = await scheduleOperatorDigest(SAMPLE_OPERATORS)
  mockReturnVisit(workspace, () => ({ item: { ...previous, config: SAMPLE_CONFIG, result: SAMPLE_RESULT, operator_digest, match_data_version: APP_BUILD_META.data_version } }))
  render(<MemoryRouter initialEntries={['/v2?section=generation']}><MotionPreferenceProvider><V2Page /></MotionPreferenceProvider></MemoryRouter>, version === '2.5' ? {} : { wrapper: v3Wrapper(version) })
  await screen.findByRole('button', { name: copy.v2.generationPage.viewCurrent })
  expect(screen.queryByRole('button', { name: copy.v2.regenerate })).toBeNull()
  if (version === '3') {
    await userEvent.click(screen.getByRole('button', { name: copy.v2.generationPage.prepareRecompute }))
    expect(screen.getByRole('button', { name: copy.v2.regenerate })).toBeEnabled()
  }
  screen.getByRole('button', { name: copy.v2.generationPage.viewCurrent }).focus()
  await userEvent.keyboard('{Enter}')
  await waitFor(() => expect(screen.getByRole('region', { name: copy.v2.lmd })).toBeVisible())
  expect(vi.mocked(apiJson).mock.calls.some(([url]) => url === '/api/optimization/jobs')).toBe(false)
})

it.each(['submitted', 'restored'])('automatically displays a %s job result and keeps generation and overview freshness in sync', async (mode) => {
  let completeJob!: (job: OptimizationJobSnapshot) => void
  const completion = new Promise<OptimizationJobSnapshot>((resolve) => { completeJob = resolve })
  let refreshWorkspace!: (payload: AuthSuccessResponse) => void
  const workspaceRefresh = new Promise<AuthSuccessResponse>((resolve) => { refreshWorkspace = resolve })
  vi.mocked(apiJson).mockImplementation(async (url, options) => {
    if (url === '/api/auth/me') return auth
    if (url === '/api/user/workspace' && options?.method === 'PATCH') return { ...auth, workspace: { ...workspace,
      config: (options.json as { config: typeof SAMPLE_CONFIG }).config, latest_result: latest, result_history: [latest, previous] } }
    if (url === '/api/optimization/jobs' && options?.method === 'POST') return { job: queued }
    if (url === '/api/optimization/jobs/new-job') return completion
    if (url.startsWith('/api/optimization/jobs?')) return { jobs: [], nextCursor: null }
    if (url.startsWith('/api/user/workspace?')) return workspaceRefresh
    if (url.startsWith('/api/user/results/previous-result?')) return { item: { ...previous, config: SAMPLE_CONFIG, result: SAMPLE_RESULT } }
    if (url.startsWith('/api/user/results/new-result?')) return { item: { ...latest, config: SAMPLE_CONFIG, result: newResult } }
    if (url.startsWith('/api/user/status?')) return {}
    if (url === '/api/user/inventory') return { stacks: [], capacities: [], recent_events: [] }
    throw new Error(`Unexpected API request: ${url}`)
  })
  if (mode === 'restored') {
    const license = createAccountLicense(profile, SAMPLE_OPERATORS, SAMPLE_CONFIG)
    writeActiveOptimizeJob(buildOptimizeJobStorageKey(profile.id, license.order_hash,
      buildOptimizeSignature(SAMPLE_OPERATORS, SAMPLE_CONFIG), 'generate'), accepted)
  }
  render(<MemoryRouter initialEntries={['/v2']}><MotionPreferenceProvider><V2Page /></MotionPreferenceProvider></MemoryRouter>, { wrapper: v3Wrapper('3') })
  await screen.findByText(copy.v2.ownSource)
  if (mode === 'submitted') {
    await waitFor(() => expect(screen.getByRole('button', { name: copy.v2.regenerate })).not.toBeDisabled())
    fireEvent.click(screen.getByRole('button', { name: copy.v2.regenerate }))
  }
  await waitFor(() => expect(apiJson).toHaveBeenCalledWith('/api/optimization/jobs/new-job', expect.anything()))
  expect(within(screen.getByRole('region', { name: copy.v2.lmd })).getByText('53,595')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: copy.v2.sidebar.editConfig }))
  const configDialog = await screen.findByRole('dialog')
  expect(within(configDialog).getByRole('group', { name: copy.common.components_ConfigEditor_021 })).toBeDisabled()
  fireEvent.click(within(configDialog).getByRole('button', { name: copy.v2.done }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  await act(async () => completeJob({
    ...queued, status: 'succeeded', result: newResult, historyResultId: latest.id,
    executionPhase: 'terminal', calculationStage: 'completed', canCancel: false,
    estimate: { ...queued.estimate, phase: 'completed', remainingMs: 0 },
  }))
  await waitFor(() => expect(within(screen.getByRole('region', { name: copy.v2.lmd })).getByText('12,345')).toBeInTheDocument())
  expect(screen.queryByText(copy.common.components_ScheduleProgress_060)).not.toBeInTheDocument()
  await act(async () => refreshWorkspace({ ...auth, workspace: { ...workspace, latest_result: latest, result_history: [latest, previous] } }))
  await waitFor(() => expect(screen.getByRole('region', { name: copy.v2.lmd })).toHaveTextContent('-41,249.99'))
  await waitFor(() => expect(screen.queryByText(copy.v2.scheduleCheck.config)).not.toBeInTheDocument())
  await userEvent.click(screen.getByRole('link', { name: copy.v2.generation }))
  await userEvent.click(await screen.findByRole('button', { name: copy.v2.generationPage.viewCurrent }))
  expect(await screen.findByRole('region', { name: copy.v2.lmd })).toHaveTextContent('12,345')
  expect(screen.queryByText(copy.v2.scheduleCheck.config)).not.toBeInTheDocument()
  expect(screen.queryByRole('region', { name: copy.v2.productionChanges })).not.toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: copy.v2.comparePrevious }))
  const comparison = within(await screen.findByRole('dialog', { name: copy.v2.resultComparison }))
  const changes = within(comparison.getByRole('region', { name: copy.v2.productionChanges }))
  await changes.findByText('-41,249.99 龙门币 / 天')
  expect(changes.getByText('-42,426.6 经验 / 天')).toBeInTheDocument()
  expect(comparison.getByRole('region', { name: copy.v2.resultConfigChanges })).toHaveTextContent(copy.v2.resultConfigUnchanged)
  fireEvent.click(comparison.getByRole('button', { name: copy.v2.close }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(screen.getByRole('button', { name: copy.v2.comparePrevious })).toHaveFocus()
  expect(screen.queryByRole('button', { name: copy.v2.regenerate })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: copy.v2.sidebar.editConfig }))
  const unlockedDialog = await screen.findByRole('dialog')
  expect(within(unlockedDialog).getByRole('group', { name: copy.common.components_ConfigEditor_021 })).toBeEnabled()
  fireEvent.click(within(unlockedDialog).getByRole('button', { name: /切换预设/, expanded: false }))
  fireEvent.click(within(unlockedDialog).getByRole('button', { name: copy.common.components_ConfigEditor_030 }))
  await confirmLayout()
  fireEvent.click(within(unlockedDialog).getByRole('button', { name: copy.v2.done }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  await waitFor(() => expect(apiJson).toHaveBeenCalledWith('/api/user/workspace', expect.objectContaining({ method: 'PATCH' })))
  expect(await screen.findByText(copy.v2.scheduleCheck.config)).toBeVisible()
  await userEvent.click(screen.getByRole('link', { name: copy.v2.generation }))
  expect(await screen.findByRole('button', { name: copy.v2.regenerate })).toBeEnabled()
  await userEvent.click(screen.getByRole('link', { name: copy.v2.overview }))
  expect(screen.getByText(copy.v2.scheduleCheck.config)).toBeVisible()
  expect(vi.mocked(apiJson).mock.calls.filter(([url, options]) => url === '/api/optimization/jobs' && options?.method === 'POST'))
    .toHaveLength(mode === 'submitted' ? 1 : 0)
  expect(vi.mocked(apiJson).mock.calls.filter(([url]) => url.startsWith('/api/user/results/new-result?'))).toHaveLength(1)
  await userEvent.click(screen.getByRole('link', { name: copy.v2.history }))
  // History is loaded lazily on its first navigation.
  const previousCard = await screen.findByRole('article', { name: 'Previous schedule' }, { timeout: 5_000 })
  fireEvent.click(within(previousCard).getByRole('button', { name: copy.optimize.pages_tool_optimize_PlansSection_030 }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  await waitFor(() => expect(within(screen.getByRole('region', { name: copy.v2.lmd })).getByText('53,595')).toBeInTheDocument(), { timeout: 5_000 })
  expect(vi.mocked(apiJson).mock.calls.filter(([url]) => url.startsWith('/api/user/results/new-result?'))).toHaveLength(1)
}, 15_000)
