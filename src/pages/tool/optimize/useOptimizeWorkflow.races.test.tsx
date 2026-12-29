// @vitest-environment jsdom
import { webcrypto } from 'node:crypto'
import { scheduleOperatorDigest } from '../../../lib/crypto'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '../../../test/query-render'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { CONFIG_PRESETS, normalizeConfig } from '../../../lib/config'
import { getFacilityIds } from '../../../lib/facility-layout'
import type { AuthSuccessResponse, OptimizeJobAccepted, UserGameAccount, UserWorkspace, WorkspaceResultHistoryItem, WorkspaceResultHistorySummary } from '../../../lib/types'
import { copy } from '../../../copy'
import * as siteFeatures from '../../../lib/site-feature-context'
import { DEFAULT_SITE_FEATURES } from '../../../lib/site-features'
import { APP_BUILD_META } from '../../../lib/build-meta'
import { useToolSession } from '../useToolSession'
import { createAccountLicense } from '../tool-utils'
import Comparison from '../../v2/pages/Comparison'
import type { V2Workflow } from '../../v2/WorkspaceSections'
import { SAMPLE_RESULT } from '../../v2/test-fixtures/sample-252'
import { useOptimizeWorkflow, type Props } from './useOptimizeWorkflow'
import { buildOptimizeJobStorageKey, writeActiveOptimizeJob } from './job-progress'
import { buildOptimizeSignature } from './workflow-utils'

const config = normalizeConfig({ ...CONFIG_PRESETS['243'], facility_layout: getFacilityIds(CONFIG_PRESETS['243']) })
const operators = [{ id: 'char_002_amiya', name: '阿米娅', own: true, elite: 2, rarity: 4, level: 80 }]
const profile: UserGameAccount = { id: 'race-profile', user_id: 'user', kind: 'cdk', permission: 'advanced', status: 'active',
  cdk_order_hash: 'order', display_name: 'Doctor', note: '', operator_count: 1, updated_at: null, created_at: '2026-10-01T00:00:00Z' }
const workspace = { profile_id: profile.id, operators, config, elite_overrides: {}, saved_configs: [], result_history: [], archived_results: [],
  result_history_next_cursor: null, archived_results_next_cursor: null, latest_result: null, free_schedule_entitlement: null, updated_at: null } as UserWorkspace
const payload = (stored = config): AuthSuccessResponse => ({ user: { id: profile.user_id }, profiles: [profile], active_profile: profile,
  workspace: { ...workspace, config: stored }, announcement_unread_count: 0 } as AuthSuccessResponse)
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((done) => { resolve = done }); return { promise, resolve } }
function propsFor(selected = profile): Props {
  return { profileId: selected.id, profile: selected, license: createAccountLicense(selected, operators, config), workspace,
    eliteOverrides: {}, configOverride: null, setConfigOverride: vi.fn(), configSyncStatus: 'idle', flushConfigSave: vi.fn(async () => true),
    getSavedWorkspace: () => workspace,
    retryConfigSave: vi.fn(), onWorkspacePatch: vi.fn(), onWorkspaceUpdated: vi.fn(), onSectionChange: vi.fn(),
    }
}
function detail(id: string): WorkspaceResultHistoryItem & WorkspaceResultHistorySummary {
  return { id, name: id, created_at: '2026-10-01T00:00:00Z', operator_count: 1, source: 'generated', archived: false,
    schedule_mode: 'maa', maa_exportable: true, has_config: true, config: { ...config, desc: id }, result: SAMPLE_RESULT }
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); localStorage.clear(); sessionStorage.clear() })

it('reports a direct download for the requested result and clears it on profile change', async () => {
  vi.stubGlobal('fetch', vi.fn(async input => String(input) === '/api/user/maa-export'
    ? json({ result_id: 'saved', result: SAMPLE_RESULT, consumed_coupon: false })
    : json({ stacks: [], capacities: [], balances: [] })))
  vi.stubGlobal('URL', class extends URL { static createObjectURL() { return 'blob:test' }; static revokeObjectURL() {} })
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  const hook = renderHook((props: Props) => useOptimizeWorkflow(props), { initialProps: propsFor() })
  await act(async () => { await hook.result.current.commands.downloadMaaResult('saved') })
  expect(click).toHaveBeenCalledOnce()
  expect(hook.result.current.view.downloadNotice).toEqual({ resultId: 'saved', format: 'maa', message: copy.inventory.maa_export_started })
  hook.rerender(propsFor({ ...profile, id: 'another-profile' }))
  expect(hook.result.current.view.downloadNotice).toBeNull()
})

it.each(['late', 'ordered', 'view', 'leave'])('keeps the latest history choice and auto-saved configuration (%s)', async (mode) => {
  const older = deferred<Response>(), newer = deferred<Response>()
  const patches: Array<{ config: { desc: string } }> = []
  vi.stubGlobal('fetch', vi.fn(async (input, init) => {
    const path = String(input)
    if (path.startsWith('/api/auth/me')) return json(payload())
    if (path.startsWith('/api/user/results/older')) return older.promise
    if (path.startsWith('/api/user/results/newer')) return newer.promise
    if (init?.method === 'PATCH') { const patch = JSON.parse(String(init.body)); patches.push(patch); return json(payload(patch.config)) }
    return json({ stacks: [], capacities: [], balances: [] })
  }))
  const props = propsFor()
  const { result, rerender } = renderHook(({ id }) => {
    const session = useToolSession(profile.id, false, false)
    const workflow = useOptimizeWorkflow({ ...props, profileId: id, license: session.license ?? props.license, workspace: session.workspace,
      configOverride: session.configOverride, setConfigOverride: session.setConfigOverride, onWorkspacePatch: session.persistWorkspacePatch })
    return { session, workflow }
  }, { initialProps: { id: profile.id } })
  await waitFor(() => expect(result.current.session.authStatus).toBe('authenticated'))
  vi.useFakeTimers()
  let first!: Promise<void>, second!: Promise<void>
  act(() => { first = result.current.workflow.commands.handleUseHistoryConfig(detail('older')) })
  if (mode === 'ordered') await act(async () => { older.resolve(json({ item: detail('older') })); await first })
  if (mode === 'leave') rerender({ id: 'other-profile' })
  else {
    act(() => { second = mode === 'view' ? result.current.workflow.commands.handleViewHistory(detail('newer')) : result.current.workflow.commands.handleUseHistoryConfig(detail('newer')) })
    await act(async () => { newer.resolve(json({ item: detail('newer') })); await second })
  }
  if (mode !== 'ordered') await act(async () => { older.resolve(json({ item: detail('older') })); await first })
  await act(async () => { await vi.advanceTimersByTimeAsync(700) })
  if (mode === 'leave') {
    expect(result.current.session.configOverride).toBeNull()
    expect(result.current.workflow.state.historyItem).toBeNull()
    expect(patches).toEqual([])
  } else {
    expect(result.current.workflow.state.historyItem?.id).toBe('newer')
    expect(patches.map((patch) => patch.config.desc)).toEqual(mode === 'view' ? [] : ['newer'])
    expect(result.current.workflow.state.activeConfig.desc).toBe(mode === 'view' ? config.desc : 'newer')
  }
})

it('compares changes with the displayed result and keeps missing configuration separate from a change', async () => {
  vi.stubGlobal('crypto', webcrypto)
  const matching = { ...detail('older'), match_data_version: APP_BUILD_META.data_version, operator_digest: await scheduleOperatorDigest(operators), config: { ...config, allow_product_rebalance: false, auto_balance_source: 'limited_config' } }
  const unknown = { ...detail('legacy'), config: null }
  vi.stubGlobal('fetch', vi.fn(async (input) => {
    const path = String(input)
    if (path.startsWith('/api/user/results/older')) return json({ item: matching })
    if (path.startsWith('/api/user/results/legacy')) return json({ item: unknown })
    return json({ stacks: [], capacities: [], balances: [] })
  }))
  const props: Props = { ...propsFor(), workspace: { ...workspace, latest_result: detail('newer') } }
  const hook = renderHook((input) => useOptimizeWorkflow(input), { initialProps: props })
  await act(async () => { await hook.result.current.commands.handleViewHistory(matching) })
  expect(hook.result.current.view.configDiffRows).toEqual([])
  expect(hook.result.current.view.resultConfigChanged).toBe(false)
  await waitFor(() => expect(hook.result.current.view.resultIsCurrent).toBe(true))
  hook.rerender({ ...props, eliteOverrides: { [operators[0].id]: 1 } })
  expect(hook.result.current.view.resultIsCurrent).toBe(false)
  const changed = { ...config, Fiammetta: { enable: !config.Fiammetta?.enable } }
  hook.rerender({ ...props, configOverride: changed })
  expect(hook.result.current.view.resultConfigChanged).toBe(true)
  expect(hook.result.current.view.resultIsCurrent).toBe(false)
  hook.rerender({ ...props, license: createAccountLicense(profile, operators, changed) })
  expect(hook.result.current.view.resultConfigChanged).toBe(true)
  hook.rerender({ ...props, license: createAccountLicense(profile, operators, { ...config, calculation_mode: 'quick' }) })
  expect(hook.result.current.view.configDiffRows).toEqual([{ label: '计算方式', before: '完整计算', after: '快速计算' }])
  expect(hook.result.current.view.resultConfigChanged).toBe(true)
  hook.rerender(props)
  expect(hook.result.current.view.resultConfigChanged).toBe(false)
  await act(async () => { await hook.result.current.commands.handleViewHistory(unknown) })
  expect(hook.result.current.view.resultConfigChanged).toBe(false)
  expect(hook.result.current.view.resultIsCurrent).toBe(false)
})

it('waits for comparison allowance before allowing an included calculation', async () => {
  const fetch = vi.fn(async () => json({ stacks: [], capacities: [], jobs: [] }))
  vi.stubGlobal('fetch', fetch)
  const hook = renderHook(() => useOptimizeWorkflow({ ...propsFor({ ...profile, permission: 'advanced' }) }))
  await waitFor(() => expect(hook.result.current.queries.inventoryLoaded).toBe(true))
  render(<MemoryRouter><Comparison workflow={hook.result.current as V2Workflow} onConfig={() => {}} /></MemoryRouter>)
  expect(await screen.findByRole('button', { name: copy.v2.comparison.run })).toBeDisabled()
})

it.each([
  { kind: 'free_preview', permission: 'recommended' },
  { kind: 'free_preview', trial: { id: 'trial', active: true, starts_at: '2020-01-01', ends_at: '2099-01-01', effective_permission: 'advanced' } },
  { expires_at: '2020-01-01' },
  { status: 'frozen' },
] as const)('keeps ineligible profiles in read-only comparison even with a coupon (%j)', async patch => {
  vi.stubGlobal('fetch', vi.fn(async () => json({ stacks: [{ item: { code: 'scenario_simulation_coupon' }, quantity: 1 }], capacities: [], jobs: [] })))
  const hook = renderHook(() => useOptimizeWorkflow(propsFor({ ...profile, ...patch })))
  await waitFor(() => expect(hook.result.current.queries.inventoryLoaded).toBe(true))
  render(<MemoryRouter><Comparison workflow={hook.result.current as V2Workflow} onConfig={() => {}} /></MemoryRouter>)
  expect(await screen.findByRole('button', { name: new RegExp(copy.v2.comparison.run) })).toBeDisabled()
  expect(screen.queryByRole('checkbox', { name: new RegExp(copy.inventory.scenario_coupon) })).toBeNull()
  expect(screen.queryByLabelText(copy.v2.comparison.unlimitedRuns)).toBeNull()
})

it('allows included comparisons with server-side quota validation when inventory is switched off', async () => {
  vi.spyOn(siteFeatures, 'useSiteFeatures').mockReturnValue({ status: 'ready', features: { ...DEFAULT_SITE_FEATURES, inventory: false }, updatedAt: null, retry: vi.fn() })
  vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'paused' }, 403)))
  const hook = renderHook(() => useOptimizeWorkflow(propsFor()))
  render(<MemoryRouter><Comparison workflow={hook.result.current as V2Workflow} onConfig={() => {}} /></MemoryRouter>)
  expect(await screen.findByRole('button', { name: copy.v2.comparison.run })).toBeEnabled()
  expect(screen.queryByLabelText(copy.v2.comparison.unlimitedRuns)).toBeNull()
})

it('requires explicit coupon selection and preserves included entitlements', async () => {
  for (const permission of ['recommended', 'advanced'] as const) {
    const requests: Array<{ use_items?: string[] }> = []
    vi.stubGlobal('fetch', vi.fn(async (input, init) => {
      if (String(input) === '/api/optimization/jobs' && init?.method === 'POST') {
        requests.push(JSON.parse(String(init.body)))
        return json({ error: { message: 'fixture submission failed', code: 'fixture' } }, 503)
      }
      return json({ stacks: [{ item: { code: 'scenario_simulation_coupon' }, quantity: 1 }], capacities: [{ profile_id: profile.id, scenario_comparison_remaining: null }], balances: [], jobs: [] })
    }))
    const props = { ...propsFor({ ...profile, permission }) }
    const hook = renderHook(() => useOptimizeWorkflow(props))
    await waitFor(() => expect(hook.result.current.queries.inventoryLoaded).toBe(true))
    expect(hook.result.current.queries.scenarioCouponRequired).toBe(permission === 'recommended')
    const page = render(<MemoryRouter><Comparison workflow={hook.result.current as V2Workflow} onConfig={() => {}} /></MemoryRouter>)
    const run = await screen.findByRole('button', { name: copy.v2.comparison.run })
    if (permission === 'recommended') {
      expect(run).toBeDisabled()
      expect(screen.getByText(copy.v2.comparison.couponDelivery)).toBeVisible()
      expect(screen.queryByText(copy.v2.comparison.pointsDelivery)).toBeNull()
      const coupon = screen.getByRole('checkbox', { name: new RegExp(copy.inventory.scenario_coupon) })
      fireEvent.click(coupon)
      expect(run).toBeEnabled()
      fireEvent.click(coupon)
      expect(run).toBeDisabled()
      expect(requests).toHaveLength(0)
      fireEvent.click(coupon)
    } else {
      expect(screen.queryByRole('checkbox', { name: new RegExp(copy.inventory.scenario_coupon) })).toBeNull()
      expect(screen.getByLabelText(copy.v2.comparison.unlimitedRuns)).toBeVisible()
      expect(screen.queryByText(copy.v2.comparison.couponDelivery)).toBeNull()
    }
    fireEvent.click(run)
    await waitFor(() => expect(requests).toHaveLength(1))
    expect(requests[0]!.use_items).toEqual(permission === 'recommended' ? ['scenario_simulation_coupon'] : undefined)
    page.unmount(); hook.unmount(); sessionStorage.clear()
  }
})

it('shares priority inventory reads, clears unsafe selections, and refreshes once after a failed submission', async () => {
  const inventory = { stacks: [{ item: { code: 'priority_compute_coupon' }, quantity: 1, permanent: 1, next_expiry_at: null }], capacities: [], recent_events: [] }
  let inventoryAvailable = true
  const submit = vi.fn(async (input, init) => {
    if (String(input) === '/api/user/inventory') return inventoryAvailable ? json(inventory) : json({ error: { message: 'Inventory unavailable' } }, 503)
    if (String(input) === '/api/optimization/jobs' && init?.method === 'POST') return json({ error: { message: 'Submission unavailable' } }, 503)
    return json({})
  })
  vi.stubGlobal('fetch', submit)
  const hook = renderHook((props) => useOptimizeWorkflow(props), { initialProps: propsFor() })
  await waitFor(() => expect(hook.result.current.queries.priorityCouponBalance?.available).toBe(1))
  act(() => hook.result.current.commands.setUsePriorityCoupon(true))
  inventoryAvailable = false
  await act(async () => { await hook.result.current.commands.refreshInventory() })
  await waitFor(() => expect(hook.result.current.state.usePriorityCoupon).toBe(false))
  expect(hook.result.current.queries.inventoryError).toBe('Inventory unavailable')
  expect(hook.result.current.queries.priorityCouponBalance?.available).toBe(1)
  inventoryAvailable = true
  await act(async () => { await hook.result.current.commands.refreshInventory() })
  act(() => hook.result.current.commands.setUsePriorityCoupon(true))
  await act(async () => { await hook.result.current.commands.handleGenerate() })
  const submissions = submit.mock.calls.filter(([url, init]) => url === '/api/optimization/jobs' && init?.method === 'POST')
  expect(submissions).toHaveLength(1)
  expect(JSON.parse(String(submissions[0][1]?.body)).use_items).toEqual(['priority_compute_coupon'])
  expect(submit.mock.calls.filter(([url]) => url === '/api/user/inventory')).toHaveLength(4)
  expect(submit.mock.calls.some(([url]) => String(url).includes('priority-coupon-balance'))).toBe(false)
  act(() => hook.result.current.commands.setUsePriorityCoupon(true))
  hook.rerender(propsFor({ ...profile, id: 'another-profile' }))
  expect(hook.result.current.state.usePriorityCoupon).toBe(false)
})

const accepted: OptimizeJobAccepted = { job_id: 'race-job', status: 'queued', priority: 'paid', priority_label: 'paid', queue_position: 1,
  submitted_at: '2026-10-01T00:00:00Z', poll_after_ms: 500, estimated_duration_ms: 1000, estimate_bucket: 'maa_plain', estimate_source: 'fallback_p95',
  estimate_sample_count: 0, estimated_remaining_ms: 1000, estimated_total_ms: 1000, estimate_phase: 'queued', estimate_updated_at: '2026-10-01T00:00:00Z',
  calculation_stage: null, calculation_stage_updated_at: null, upgrade_suggestions_requested: false, upgrade_suggestions_allowed: false }

it.each(['handleGenerate', 'handleIncrementalRecompute'] as const)('waits for configuration save and preserves the draft when %s cannot start', async (action) => {
  const save = deferred<boolean>()
  const props = propsFor()
  props.configOverride = { ...config, desc: 'Unsaved draft' }
  props.workspace = { ...workspace, latest_result: detail('previous') }
  props.configSyncStatus = 'saving'
  props.flushConfigSave = vi.fn(() => save.promise)
  const submit = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => json({ stacks: [], capacities: [], balances: [] }))
  vi.stubGlobal('fetch', submit)
  const hook = renderHook((current) => useOptimizeWorkflow(current), { initialProps: props })
  await waitFor(() => expect(hook.result.current.state.licenseSyncing).toBe(false))
  let generation!: Promise<void>
  act(() => {
    generation = hook.result.current.commands[action]()
    void hook.result.current.commands[action]()
  })
  await waitFor(() => expect(props.flushConfigSave).toHaveBeenCalledOnce())
  expect(hook.result.current.state.loading).toBe(true)
  expect(hook.result.current.state.progress).toBeNull()
  expect(submit.mock.calls.some(([url, options]) => url === '/api/optimization/jobs' && options?.method === 'POST')).toBe(false)
  await act(async () => { save.resolve(false); await generation })
  hook.rerender({ ...props, configSyncStatus: 'failed' })
  expect(hook.result.current.view.inlineError).toEqual({ scope: 'generate', message: copy.optimize.generation.save_failed, retry: 'save' })
  expect(hook.result.current.state.loading).toBe(false)
  expect(hook.result.current.state.progress).toBeNull()
  expect(hook.result.current.state.activeConfig.desc).toBe('Unsaved draft')
  expect(props.setConfigOverride).not.toHaveBeenCalled()
  expect(submit.mock.calls.some(([url, options]) => url === '/api/optimization/jobs' && options?.method === 'POST')).toBe(false)
  hook.rerender({ ...props, configSyncStatus: 'idle' })
  expect(hook.result.current.view.inlineError).toBeNull()
})

it('submits the merged workspace and stores the recovery key for that exact input', async () => {
  const props = propsFor()
  const updated = [{ ...operators[0], level: 81 }]
  let submitted: { config: typeof config; operators: typeof operators } | undefined
  vi.stubGlobal('fetch', vi.fn(async (input, init) => {
    const path = String(input)
    if (path.startsWith('/api/auth/me')) return json(payload())
    if (init?.method === 'PATCH') {
      const merged = payload({ ...JSON.parse(String(init.body)).config, Fiammetta: { enable: false } })
      merged.workspace!.operators = updated
      return json(merged)
    }
    if (path === '/api/optimization/jobs') {
      submitted = JSON.parse(String(init?.body))
      return json({ job: { id: 'merged', kind: 'schedule', status: 'queued', priority: { kind: 'paid' },
        timestamps: { submittedAt: accepted.submitted_at }, estimate: { phase: 'queued' }, upgradeSuggestions: {} } })
    }
    return json({ stacks: [], capacities: [], balances: [] })
  }))
  const hook = renderHook(() => {
    const session = useToolSession(profile.id, false, false)
    const flow = useOptimizeWorkflow({ ...props, license: session.license ?? props.license, workspace: session.workspace,
      configOverride: session.configOverride, setConfigOverride: session.setConfigOverride,
      getSavedWorkspace: session.getSavedWorkspace, flushConfigSave: session.flushConfigSave })
    return { ...flow, authStatus: session.authStatus }
  })
  await waitFor(() => expect(hook.result.current.authStatus).toBe('authenticated'))
  await waitFor(() => expect(hook.result.current.state.licenseSyncing).toBe(false))
  act(() => hook.result.current.commands.updateConfig(draft => { draft.drones!.enable = false }))
  act(() => { void hook.result.current.commands.handleGenerate() })
  await waitFor(() => expect(submitted).toMatchObject({ operators: updated, config: { drones: { enable: false }, Fiammetta: { enable: false } } }))
  const key = buildOptimizeJobStorageKey(profile.id, props.license.order_hash, buildOptimizeSignature(updated, submitted!.config), 'generate')
  expect(JSON.parse(sessionStorage.getItem(key)!).job.job_id).toBe('merged')
  hook.unmount()
})

it('does not submit a task when the profile changes while its configuration is saving', async () => {
  const save = deferred<boolean>()
  const props: Props = { ...propsFor(), flushConfigSave: vi.fn(() => save.promise) }
  const requests: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (input) => { requests.push(String(input)); return json({ stacks: [], capacities: [], balances: [] }) }))
  const hook = renderHook((current) => useOptimizeWorkflow(current), { initialProps: props })
  await waitFor(() => expect(hook.result.current.state.licenseSyncing).toBe(false))
  let generation!: Promise<void>
  act(() => { generation = hook.result.current.commands.handleGenerate() })
  await waitFor(() => expect(props.flushConfigSave).toHaveBeenCalledOnce())
  hook.rerender(propsFor({ ...profile, id: 'other-profile' }))
  await act(async () => { save.resolve(true); await generation })
  expect(requests).not.toContain('/api/optimization/jobs')
  expect(hook.result.current.state.loading).toBe(false)
  expect(hook.result.current.view.inlineError).toBeNull()
})

it.each(['restore', 'generate'])('unlocks %s immediately and discards superseded background workspace reads', async (source) => {
  for (const leave of ['unmount', 'profile', 'edit', 'none']) {
    vi.useFakeTimers()
    const props = propsFor()
    if (source === 'restore') writeActiveOptimizeJob(buildOptimizeJobStorageKey(profile.id, props.license.order_hash, buildOptimizeSignature(operators, config), 'generate'), accepted)
    const refresh = deferred<Response>()
    const reads: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input, init) => {
      const path = String(input); reads.push(path)
      if (path.startsWith('/api/user/workspace')) return refresh.promise
      const job = { id: accepted.job_id, kind: 'schedule', status: init?.method === 'POST' ? 'queued' : 'succeeded', priority: { kind: 'paid', label: 'paid' },
        timestamps: { submittedAt: accepted.submitted_at }, pollAfterMs: 500, estimate: { phase: init?.method === 'POST' ? 'queued' : 'completed' },
        upgradeSuggestions: { requested: false, allowed: false }, result: init?.method === 'POST' ? null : SAMPLE_RESULT }
      if (path === '/api/optimization/jobs') return json({ job })
      if (path === '/api/optimization/jobs/race-job') return json(job)
      return json({ stacks: [], capacities: [], balances: [] })
    }))
    const hook = renderHook((current) => useOptimizeWorkflow(current), { initialProps: props })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    if (source === 'generate') act(() => { void hook.result.current.commands.handleGenerate() })
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
    expect(hook.result.current.state.progress?.estimatePhase).toBe('completed')
    expect(hook.result.current.state.loading).toBe(false)
    expect(hook.result.current.state.currentResult).toEqual(SAMPLE_RESULT)
    expect(props.onSectionChange).toHaveBeenCalledExactlyOnceWith('result')
    if (leave === 'unmount') hook.unmount()
    if (leave === 'profile') hook.rerender(propsFor({ ...profile, id: 'other' }))
    if (leave === 'edit') hook.rerender({ ...props, workspace: { ...workspace, updated_at: '2026-10-02T00:00:00Z' } })
    await act(async () => { refresh.resolve(json(payload())); await vi.advanceTimersByTimeAsync(0) })
    expect(props.onWorkspaceUpdated).toHaveBeenCalledTimes(leave === 'none' ? 1 : 0)
    expect(reads.filter((path) => path.startsWith('/api/user/workspace'))).toHaveLength(1)
    hook.unmount(); sessionStorage.clear(); vi.useRealTimers()
  }
})
