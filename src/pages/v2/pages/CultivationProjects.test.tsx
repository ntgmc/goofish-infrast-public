// @vitest-environment jsdom
import { StrictMode } from 'react'
import { render as renderUi } from '@testing-library/react'
import { act, cleanup, render, screen, waitFor, within } from '../../../test/query-render'
import QueryProvider from '../../../lib/query-provider'
import { ToolActive } from '../../../lib/tool-active'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { copy } from '../../../copy'
import { CONFIG_PRESETS } from '../../../lib/config'
import type { CultivationData } from '../../../lib/cultivation-contract'
import type { CultivationProject } from '../../../lib/cultivation-projects'
import type { V2Session } from '../OptionsDrawer'
import CultivationProjects from './CultivationProjects'
import UpgradeSuggestions from '../../../components/UpgradeSuggestions'
import type { UpgradeSuggestion } from '../../../lib/types'

const mocks = vi.hoisted(() => ({ api: vi.fn(), result: vi.fn(), page: vi.fn(), refresh: vi.fn(), snapshot: vi.fn() }))
vi.mock('../../../hooks/useSklandSnapshot', () => ({ useSklandSnapshot: mocks.snapshot }))
vi.mock('../../../lib/api-client', async (original) => ({ ...await original<typeof import('../../../lib/api-client')>(), apiJson: mocks.api }))
vi.mock('../../tool/optimize/optimization-api', () => ({ fetchResultHistoryDetail: mocks.result, fetchResultHistoryPage: mocks.page }))
const text = { ...copy.cultivationProjects, import: copy.skland.refresh, refresh: copy.skland.refresh }
const data = (projects: CultivationProject[] = []): CultivationData => ({
  candidates: projects.map((project) => ({ operatorId: project.operatorId, key: project.operatorId, name: '测试干员',
    current: { elite: 0, level: 1, skillLevel: 1, masteries: {}, modules: {}, potential: 1 },
    target: { ...project, moduleId: null, moduleLevel: 0, potential: 1 }, skillId: 's1', items: { exp: 500, '4001': 900 },
    warnings: [], satisfied: false, frequency: 0, fixedFrequency: 0, stageCount: 0, examples: [] })),
  projectOperators: [{ id: 'char_test', name: '测试干员', rarity: 6, skills: ['s1'], maxLevels: [50, 80, 90],
    current: { elite: 0, level: 1, skillLevel: 1, masteries: {}, modules: {}, potential: 1 } }],
  inventory: {}, itemNames: { exp: '作战经验', '4001': '龙门币' }, prices: {}, recipes: {}, farms: {}, potions: [],
  stats: { homeworks: 0, owned: 1, missingOperators: 0, incomplete: 0 }, updatedAt: '2026-10-06T00:00:00Z', importedAt: '2026-10-06T00:00:00Z', pricingStatus: 'fresh', warnings: [],
})
async function chooseOperator(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: text.add }))
  await user.click(screen.getByRole('button', { name: text.operator }))
  await user.click(await within(screen.getByRole('dialog', { name: text.operator })).findByRole('button', { name: '测试干员' }))
}
async function openMaterials(user: ReturnType<typeof userEvent.setup>) {
  const summary = (await screen.findAllByText(text.goalDetails, { selector: 'summary', exact: false }))[0]
  if (!(summary.parentElement as HTMLDetailsElement).open) await user.click(summary)
}
async function openPlan(user: ReturnType<typeof userEvent.setup>, settings = false) {
  await user.click(await screen.findByRole('tab', { name: text.route }))
  const summary = screen.getByText(text.planSettings, { selector: 'summary > span' }).parentElement!
  if (settings && !(summary.parentElement as HTMLDetailsElement).open) await user.click(summary)
}
async function toggleGoal(user: ReturnType<typeof userEvent.setup>, action: string) {
  await user.click(screen.getByRole('tab', { name: text.targetList }))
  await openMaterials(user)
  await user.click(screen.getByRole('button', { name: action }))
}
function session(id = 'mine'): V2Session {
  return { user: { id: 'user1' }, authStatus: 'authenticated', authLoading: false, activeProfile: { id, display_name: id, status: 'active', skland_binding: {} },
    workspace: { profile_id: id, result_history: ['normal', 'temporary'].map((id) => ({ id, name: id, created_at: '2026-10-06T00:00:00Z', source: 'generated' })) },
    license: { permission: 'ultimate', config: CONFIG_PRESETS['243'] }, setConfigOverride: vi.fn(), configSyncStatus: 'idle',
  } as unknown as V2Session
}
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  localStorage.clear()
  mocks.refresh.mockResolvedValue({ version: 'refreshed' })
  mocks.snapshot.mockReturnValue({ data: null, busy: false, error: '', refresh: mocks.refresh, available: true, expired: false })
  mocks.api.mockImplementation(async (_url, options) => data(options.json.projects))
  mocks.result.mockImplementation(async (_profile, id) => ({ id, config: CONFIG_PRESETS['243'], result: {
    daily_production: { manufacturing: { 'Battle Record': id === 'temporary' ? 0.5 : 0.1 }, trading: { LMD: id === 'temporary' ? 100 : 300 }, net: { 'Pure Gold': 0 } },
  } }))
})
afterEach(() => { cleanup(); vi.resetAllMocks() })

it('keeps saved goals mounted while syncing and calculating their first material results', async () => {
  const goal: CultivationProject = { operatorId: 'char_test', elite: 2, level: 60, skill: 1, skillLevel: 7, paused: false, deadline: '' }
  localStorage.setItem('maatool:cultivation-projects:user1:mine', JSON.stringify([goal]))
  let finishSync!: () => void, finishCalculation!: (data: CultivationData) => void
  mocks.refresh.mockReturnValue(new Promise((resolve) => { finishSync = () => resolve({ version: 'refreshed' }) }))
  mocks.api.mockReturnValueOnce(new Promise<CultivationData>((resolve) => { finishCalculation = resolve }))
  const view = render(<MemoryRouter><CultivationProjects session={session()} onConfig={vi.fn()} /></MemoryRouter>)
  const row = view.container.querySelector('.v2-project-list > li')
  await userEvent.setup().click(screen.getByRole('button', { name: text.refresh }))
  expect(screen.getByRole('status', { name: copy.v2.dataActivity.syncing })).toBeInTheDocument()
  expect(view.container.querySelector('.v2-data-skeleton')).not.toBeInTheDocument()
  expect(mocks.api).not.toHaveBeenCalled()
  await act(async () => finishSync())
  expect(screen.getByRole('status', { name: copy.v2.dataActivity.calculating })).toBeInTheDocument()
  await act(async () => finishCalculation(data([goal])))
  expect(view.container.querySelector('.v2-project-list > li')).toBe(row)
  expect(screen.getByRole('heading', { name: /测试干员/ })).toBeInTheDocument()
  expect(screen.queryByRole('status', { name: copy.v2.dataActivity.calculating })).not.toBeInTheDocument()
})

it.each([false, true])('finishes automatic calculation when entering with a cached snapshot (StrictMode: %s)', async (strict) => {
  const goal: CultivationProject = { operatorId: 'char_test', elite: 2, level: 60, skill: 1, skillLevel: 7, paused: false, deadline: '' }
  localStorage.setItem('maatool:cultivation-projects:user1:mine', JSON.stringify([goal]))
  mocks.snapshot.mockReturnValue({ data: { version: 'cached' }, busy: false, error: '', refresh: mocks.refresh, available: true, expired: false })
  mocks.api.mockResolvedValue({ ...data([goal]), snapshotVersion: 'cached' })
  const page = <MemoryRouter><CultivationProjects session={session()} onConfig={vi.fn()} /></MemoryRouter>
  renderUi(strict ? <StrictMode><QueryProvider>{page}</QueryProvider></StrictMode> : <QueryProvider>{page}</QueryProvider>)
  await waitFor(() => {
    expect(screen.getByRole('heading', { name: /测试干员/ })).toBeInTheDocument()
    expect(mocks.api).toHaveBeenCalledOnce()
  })
  expect(screen.getByRole('button', { name: text.refresh })).toBeEnabled()
  expect(screen.queryByRole('status', { name: copy.v2.dataActivity.calculating })).not.toBeInTheDocument()
  expect(mocks.api.mock.calls[0][1].signal.aborted).toBe(false)
  expect(mocks.refresh).not.toHaveBeenCalled()
})

it('lets in-flight work finish while hidden and catches up to only the latest snapshot on return', async () => {
  let finish!: (value: CultivationData) => void
  mocks.api.mockImplementationOnce(() => new Promise(resolve => { finish = resolve })).mockResolvedValue({ ...data(), snapshotVersion: 'latest' })
  const page = (active: boolean, version: string) => {
    mocks.snapshot.mockReturnValue({ data: { version }, busy: false, error: '', available: true, expired: false })
    return <MemoryRouter><ToolActive.Provider value={active}><CultivationProjects session={session()} onConfig={vi.fn()} /></ToolActive.Provider></MemoryRouter>
  }
  const view = render(page(true, 'first'))
  await waitFor(() => expect(mocks.api).toHaveBeenCalledOnce())
  view.rerender(page(false, 'second'))
  expect(mocks.api.mock.calls[0][1].signal.aborted).toBe(false)
  await act(async () => finish({ ...data(), snapshotVersion: 'first' }))
  view.rerender(page(false, 'latest'))
  await act(async () => {})
  expect(mocks.api).toHaveBeenCalledOnce()
  view.rerender(page(true, 'latest'))
  await waitFor(() => expect(mocks.api).toHaveBeenCalledTimes(2))
})

it('resumes a cancelled snapshot calculation and ignores the old request while its replacement is loading', async () => {
  const snapshot = { data: { version: 'cached' }, busy: false, error: '', refresh: mocks.refresh, available: true, expired: false }
  mocks.snapshot.mockReturnValue(snapshot)
  let finishFirst!: (result: CultivationData) => void, finishSecond!: (result: CultivationData) => void
  mocks.api.mockReturnValueOnce(new Promise<CultivationData>(resolve => { finishFirst = resolve }))
    .mockReturnValueOnce(new Promise<CultivationData>(resolve => { finishSecond = resolve }))
  const current = session()
  const page = () => <MemoryRouter><CultivationProjects session={current} onConfig={vi.fn()} /></MemoryRouter>
  const view = render(page())
  await waitFor(() => expect(mocks.api).toHaveBeenCalledOnce())
  mocks.snapshot.mockReturnValue({ ...snapshot, available: false })
  view.rerender(page())
  expect(mocks.api.mock.calls[0][1].signal.aborted).toBe(true)
  mocks.snapshot.mockReturnValue(snapshot)
  view.rerender(page())
  await waitFor(() => expect(mocks.api).toHaveBeenCalledTimes(2))
  await act(async () => finishFirst({ ...data(), snapshotVersion: 'cached' }))
  expect(screen.getByRole('button', { name: copy.skland.refreshing })).toBeDisabled()
  expect(screen.getByRole('status', { name: copy.v2.dataActivity.calculating })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: text.add })).not.toBeInTheDocument()
  await act(async () => finishSecond({ ...data(), snapshotVersion: 'cached' }))
  expect(screen.getByRole('button', { name: text.refresh })).toBeEnabled()
  expect(screen.getByRole('button', { name: text.add })).toBeEnabled()
  expect(mocks.refresh).not.toHaveBeenCalled()
})

it('turns a selected goal into an income-linked route and changes configuration only on an explicit action', async () => {
  const user = userEvent.setup()
  const current = session()
  render(<MemoryRouter><CultivationProjects session={current} onConfig={vi.fn()} /></MemoryRouter>)
  await user.click(screen.getByRole('button', { name: text.import }))
  await user.click(await screen.findByRole('button', { name: text.add }))
  await user.click(screen.getByRole('button', { name: text.operator }))
  const picker = within(screen.getByRole('dialog', { name: text.operator }))
  const search = picker.getByRole('searchbox', { name: text.search })
  await user.type(search, 'CSGY')
  expect(await picker.findByRole('button', { name: '测试干员' })).toBeInTheDocument()
  await user.clear(search)
  await user.type(search, 'ceshi')
  await user.click(await picker.findByRole('button', { name: '测试干员' }))
  await user.click(screen.getByRole('button', { name: text.add }))
  await waitFor(() => expect(mocks.api).toHaveBeenCalledTimes(2))
  expect(mocks.refresh).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  await openPlan(user, true)
  const budget = screen.getByRole('spinbutton', { name: text.dailySanity })
  await user.clear(budget)
  await user.type(budget, '0')
  await user.selectOptions(screen.getByRole('combobox', { name: text.temporary }), 'temporary')
  expect(await screen.findByText(text.temporaryBetter(1))).toBeInTheDocument()
  await user.click(screen.getByRole('tab', { name: text.synthesis }))
  expect(screen.getByText(text.noSynthesis)).toBeInTheDocument()
  expect(current.setConfigOverride).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: text.apply }))
  expect(current.setConfigOverride).toHaveBeenCalledWith(CONFIG_PRESETS['243'])
  expect(JSON.parse(localStorage.getItem('maatool:cultivation-projects:user1:mine')!)).toMatchObject([{ operatorId: 'char_test', elite: 2, level: 60, skillLevel: 7 }])
  expect(localStorage.getItem('maatool:cultivation-projects:user1:mine')).not.toContain('inventory')
  await toggleGoal(user, text.pause)
  expect(screen.getAllByText(text.paused).length).toBeGreaterThan(0)
  await openPlan(user)
  expect(screen.queryByRole('heading', { name: text.route })).not.toBeInTheDocument()
  await toggleGoal(user, text.resume)
  await openPlan(user)
  expect(await screen.findByRole('heading', { name: text.route })).toBeInTheDocument()
})

it.each([5, 20, 21, 50])('selects and restores production from %i saved schedules including later pages', async count => {
  const user = userEvent.setup()
  const current = session()
  mocks.snapshot.mockReturnValue({ data: { version: 'cached' }, busy: false, refresh: mocks.refresh, available: true, expired: false })
  const rows = Array.from({ length: count }, (_, index) => ({ ...current.workspace!.result_history[0], id: `r${index}`, name: `来源${index}` }))
  Object.assign(current.workspace!, { result_history: rows.slice(0, 20), result_history_next_cursor: count > 20 ? '20' : null,
    archived_results: [{ ...rows[0], id: 'manual', source: 'manual' }], archived_results_next_cursor: 'archive' })
  mocks.page.mockImplementation(async (_profile, scope, cursor) => scope === 'archived'
    ? { items: [{ ...rows[0], id: 'old', name: '旧排班', archived: true }], next_cursor: null }
    : { items: [rows[0], ...rows.slice(+cursor, +cursor + 20)], next_cursor: +cursor + 20 < count ? '40' : null })
  mocks.result.mockImplementation(async (_profile, id) => ({ id, name: id === 'old' ? '旧排班' : rows.find(row => row.id === id)?.name,
    created_at: rows[0].created_at, result: { daily_production: { manufacturing: { 'Battle Record': 1 }, trading: { LMD: 300 } } } }))
  const view = <MemoryRouter><CultivationProjects session={current} onConfig={vi.fn()} /></MemoryRouter>
  const first = render(view)
  await openPlan(user, true)
  for (let page = 20; page < count; page += 20) await user.click(screen.getByRole('button', { name: text.moreHistory }))
  await user.click(screen.getByRole('button', { name: text.moreArchived }))
  const select = (name: string) => screen.getByRole('combobox', { name }) as HTMLSelectElement
  expect(select(text.normal).options).toHaveLength(count + 2)
  expect(screen.queryByRole('option', { name: /manual/ })).not.toBeInTheDocument()
  await user.selectOptions(select(text.normal), `r${count - 1}`)
  await user.selectOptions(select(text.temporary), 'old')
  expect(mocks.result).toHaveBeenCalledWith('mine', `r${count - 1}`, expect.any(AbortSignal))
  expect(mocks.result).toHaveBeenCalledWith('mine', 'old', expect.any(AbortSignal))
  first.unmount()
  render(view)
  await openPlan(user, true)
  await waitFor(() => expect(select(text.normal).selectedOptions[0]).toHaveTextContent(`来源${count - 1}`))
  expect(select(text.temporary).selectedOptions[0]).toHaveTextContent('旧排班')
  if (count === 21) {
    cleanup()
    mocks.result.mockRejectedValue(new Error('记录已删除'))
    render(view)
    await openPlan(user, true)
    expect(await screen.findByText('记录已删除')).toBeInTheDocument()
    expect(select(text.normal).selectedOptions[0]).toHaveTextContent(text.invalidSource)
    expect(select(text.normal)).toHaveValue('r20')
    expect(current.setConfigOverride).not.toHaveBeenCalled()
  }
})

it('restores route conditions after remount and keeps them isolated by profile', async () => {
  mocks.snapshot.mockReturnValue({ data: { version: 'cached' }, busy: false, error: '', refresh: mocks.refresh, available: true, expired: false })
  const user = userEvent.setup()
  const view = (id = 'mine') => <MemoryRouter><CultivationProjects session={session(id)} onConfig={vi.fn()} /></MemoryRouter>
  const first = render(view())
  await openPlan(user, true)
  const budget = screen.getByRole('spinbutton', { name: text.dailySanity })
  await user.clear(budget); await user.type(budget, '120')
  await user.clear(screen.getByLabelText(text.start)); await user.type(screen.getByLabelText(text.start), '2026-12-20')
  await user.click(screen.getByRole('checkbox', { name: text.allOpen }))
  await user.selectOptions(screen.getByRole('combobox', { name: text.normal }), 'temporary')
  await user.selectOptions(screen.getByRole('combobox', { name: text.temporary }), 'normal')
  first.unmount()
  const second = render(view())
  await openPlan(user, true)
  expect(screen.getByRole('spinbutton', { name: text.dailySanity })).toHaveValue(120)
  expect(screen.getByLabelText(text.start)).toHaveValue('2026-12-20')
  expect(screen.getByRole('checkbox', { name: text.allOpen })).toBeChecked()
  expect(screen.getByRole('combobox', { name: text.normal })).toHaveValue('temporary')
  expect(screen.getByRole('combobox', { name: text.temporary })).toHaveValue('normal')
  second.rerender(view('other'))
  await openPlan(user, true)
  expect(screen.getByRole('spinbutton', { name: text.dailySanity })).toHaveValue(240)
  expect(screen.getByRole('combobox', { name: text.temporary })).toHaveValue('')
})

it('groups Amiya forms into one choice and saves the selected profession without offering the same operator twice', async () => {
  const user = userEvent.setup()
  mocks.api.mockImplementation(async (_url, options) => {
    const result = data(options.json.projects)
    const base = { ...result.projectOperators![0], name: '阿米娅', rarity: 5, baseId: 'char_002_amiya' }
    result.projectOperators = [
      { ...base, id: 'char_1001_amiya2', profession: 'WARRIOR', skills: ['guard1', 'guard2'] },
      { ...base, id: 'char_002_amiya', profession: 'CASTER', skills: ['caster1', 'caster2', 'caster3'] },
      { ...base, id: 'char_1037_amiya3', profession: 'MEDIC', skills: ['medic1', 'medic2'] },
      ...result.projectOperators!,
    ]
    return result
  })
  render(<MemoryRouter><CultivationProjects session={session()} onConfig={vi.fn()} /></MemoryRouter>)
  await user.click(screen.getByRole('button', { name: text.import }))
  await user.click(await screen.findByRole('button', { name: text.add }))
  await user.click(screen.getByRole('button', { name: text.operator }))
  const dialog = within(screen.getByRole('dialog', { name: text.operator }))
  expect(await dialog.findAllByRole('button', { name: '阿米娅' })).toHaveLength(1)
  await user.click(dialog.getByRole('button', { name: '阿米娅' }))
  expect(screen.queryByRole('dialog', { name: text.operator })).not.toBeInTheDocument()
  expect(screen.getByRole('radio', { name: '术师' })).toBeChecked()
  await user.click(screen.getByRole('radio', { name: '医疗' }))
  await user.selectOptions(screen.getByRole('combobox', { name: text.skill }), '2')
  await user.selectOptions(screen.getByRole('combobox', { name: text.skillLevel }), '10')
  await user.click(screen.getByRole('button', { name: text.add }))
  const goals = JSON.parse(localStorage.getItem('maatool:cultivation-projects:user1:mine')!)
  expect(goals).toMatchObject([{ operatorId: 'char_1037_amiya3', skill: 2, skillLevel: 10 }])
  await waitFor(() => expect(mocks.api).toHaveBeenLastCalledWith('/api/cultivation-plan', expect.objectContaining({ json: { profile_id: 'mine', projects: goals } })))
  await user.click(screen.getByRole('button', { name: text.add }))
  await user.click(screen.getByRole('button', { name: text.operator }))
  const next = within(screen.getByRole('dialog', { name: text.operator }))
  expect(await next.findByRole('button', { name: '测试干员' })).toBeVisible()
  expect(next.queryByRole('button', { name: '阿米娅' })).not.toBeInTheDocument()
  await user.keyboard('{Escape}')
  expect(screen.getByRole('button', { name: text.operator })).toHaveFocus()
})

it('exports the latest active goals to the MAA clipboard even when production cannot be calculated', async () => {
  const user = userEvent.setup()
  const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
  const goal: CultivationProject = { operatorId: 'char_test', elite: 2, level: 60, skill: 1, skillLevel: 9, paused: false, deadline: '' }
  localStorage.setItem('maatool:cultivation-projects:user1:mine', JSON.stringify([goal, { ...goal, operatorId: 'paused', paused: true }]))
  mocks.result.mockRejectedValue(new Error('production unavailable'))
  render(<MemoryRouter><CultivationProjects session={session()} onConfig={vi.fn()} /></MemoryRouter>)
  await user.click(screen.getByText(text.maaExport))
  expect(screen.getByText(text.maaUnavailable)).toBeVisible()
  expect(screen.queryByRole('button', { name: text.maaCopy })).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: text.import }))
  const content = await screen.findByRole('textbox', { name: text.maaContent })
  expect(JSON.parse((content as HTMLTextAreaElement).value)).toEqual([
    { name: '测试干员', elite: 2, skill_level: 7, skill_mastery: [2, 0, 0] },
  ])
  expect(screen.queryByRole('heading', { name: text.route })).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: text.maaCopy }))
  expect(write).toHaveBeenCalledWith((content as HTMLTextAreaElement).value)
  expect(await screen.findByText(text.maaCopied)).toBeVisible()
  expect(JSON.parse(localStorage.getItem('maatool:cultivation-projects:user1:mine')!)[0]).toEqual(goal)
  await openMaterials(user)
  await user.click(screen.getByRole('button', { name: text.pause }))
  expect(screen.getByText(text.maaEmpty)).toBeVisible()
  expect(screen.queryByText(text.maaCopied)).not.toBeInTheDocument()
})

it('keeps MAA output available for manual copying when the browser rejects clipboard access', async () => {
  const user = userEvent.setup()
  vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('clipboard denied'))
  render(<MemoryRouter><CultivationProjects session={session()} onConfig={vi.fn()} /></MemoryRouter>)
  await user.click(screen.getByRole('button', { name: text.import }))
  await chooseOperator(user)
  await user.click(screen.getByRole('button', { name: text.add }))
  await user.click(screen.getByText(text.maaExport))
  await user.click(screen.getByRole('button', { name: text.maaCopy }))
  expect(await screen.findByRole('alert')).toHaveTextContent(text.maaCopyFailed)
  const content = screen.getByRole('textbox', { name: text.maaContent }) as HTMLTextAreaElement
  await user.click(content)
  expect(content.selectionStart).toBe(0)
  expect(content.selectionEnd).toBe(content.value.length)
  expect(content).toHaveAttribute('readonly')
})

it('calculates manual materials even when production fails, then includes crafting shortages in the route', async () => {
  const user = userEvent.setup()
  mocks.result.mockRejectedValue(new Error('production unavailable'))
  mocks.api.mockImplementation(async (_url, options) => {
    const result = data(options.json.projects)
    for (const candidate of result.candidates) candidate.items = { ...candidate.items, high: 2, book: 6 }
    return { ...result, inventory: { rock: 3 }, itemNames: { ...result.itemNames, high: '提纯源岩', rock: '固源岩', book: '技巧概要' }, recipes: { high: { count: 1, items: { rock: 3, '4001': 100 } } } }
  })
  render(<MemoryRouter><CultivationProjects session={session()} onConfig={vi.fn()} /></MemoryRouter>)
  await user.click(screen.getByRole('button', { name: text.import }))
  await chooseOperator(user)
  await user.click(screen.getByRole('button', { name: text.add }))
  await openMaterials(user)
  await screen.findByText('提纯源岩')
  const required = screen.getByRole('heading', { name: text.requiredMaterials }).closest('.v2-project-materials')! as HTMLElement
  expect(within(required).getByText(text.requiredAmount('2'))).toBeInTheDocument()
  expect(within(required).getByText('技巧概要')).toBeInTheDocument()
  const shortage = screen.getByRole('heading', { name: text.materialShortage }).closest('.v2-project-materials')! as HTMLElement
  expect(within(shortage).getByText('固源岩')).toBeInTheDocument()
  expect(within(shortage).getByText(text.requiredAmount('3'))).toBeInTheDocument()
  expect(within(shortage).getByText(text.requiredAmount('1,100'))).toBeInTheDocument()
  await openPlan(user, true)
  expect(screen.getByText('production unavailable')).toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: text.route })).not.toBeInTheDocument()
  expect(mocks.api).toHaveBeenCalledTimes(2)
  expect(mocks.refresh).toHaveBeenCalledTimes(1)
  await user.selectOptions(screen.getByRole('combobox', { name: text.normal }), '')
  const resources = await screen.findByRole('heading', { name: text.resources })
  expect(resources.parentElement).toHaveTextContent('固源岩')
  expect(resources.parentElement).toHaveTextContent('1,100')
  await user.click(screen.getByRole('tab', { name: text.synthesis }))
  const synthesis = screen.getByRole('region', { name: text.synthesis })
  expect(within(synthesis).getByRole('list', { name: text.synthesisWaiting })).toBeInTheDocument()
  const steps = within(synthesis).getAllByRole('listitem')
  expect(steps).toHaveLength(1)
  expect(within(synthesis).queryByRole('button', { name: text.viewMaterial('固源岩') })).not.toBeInTheDocument()
  expect(within(synthesis).queryByText('龙门币')).not.toBeInTheDocument()
  const output = within(steps[0]).getByRole('button', { name: text.viewMaterial('提纯源岩') })
  expect(output).toHaveTextContent(text.recipeOutput('2'))
  await user.click(output)
  expect(await screen.findByRole('dialog', { name: text.materialRoute('提纯源岩') })).toBeInTheDocument()
  await user.keyboard('{Escape}')
  await waitFor(() => expect(within(synthesis).getByRole('button', { name: text.viewMaterial('提纯源岩') })).toHaveFocus())
  await toggleGoal(user, text.pause)
  await openPlan(user)
  expect(screen.queryByRole('region', { name: text.synthesis })).not.toBeInTheDocument()
  await toggleGoal(user, text.resume)
  await openPlan(user)
  await user.click(screen.getByRole('tab', { name: text.synthesis }))
  expect(await screen.findByRole('region', { name: text.synthesis })).toHaveTextContent(text.recipeOutput('2'))
  expect(mocks.api).toHaveBeenCalledTimes(2)
})

it('shows merged output quantities across routes in dependency order and opens their recipes', async () => {
  const user = userEvent.setup()
  const goal: CultivationProject = { operatorId: 'char_test', elite: 2, level: 60, skill: 1, skillLevel: 7, paused: false, deadline: '' }
  const goals = [goal, { ...goal, operatorId: 'char_other' }]
  localStorage.setItem('maatool:cultivation-projects:user1:mine', JSON.stringify(goals))
  mocks.api.mockImplementation(async (_url, options) => {
    const result = data(options.json.projects)
    result.candidates.forEach((candidate, index) => { candidate.items = { [index ? 'right' : 'left']: 1 } })
    return { ...result, inventory: { raw: 4 }, itemNames: { raw: '固源岩', middle: '固源岩组', left: '提纯源岩', right: '炽合金块' },
      recipes: { middle: { count: 1, items: { raw: 1 } }, left: { count: 1, items: { middle: 2 } }, right: { count: 1, items: { middle: 2 } } } }
  })
  render(<MemoryRouter><CultivationProjects session={session()} onConfig={vi.fn()} /></MemoryRouter>)
  await user.click(screen.getByRole('button', { name: text.import }))
  await openPlan(user)
  await user.click(screen.getByRole('tab', { name: text.synthesis }))
  const synthesis = await screen.findByRole('region', { name: text.synthesis })
  const ready = within(synthesis).getByRole('list', { name: text.synthesisReady })
  expect(within(ready).getAllByRole('button').map((button) => button.textContent)).toEqual([
    `固源岩组${text.recipeOutput('4')}`, `提纯源岩${text.recipeOutput('1')}`, `炽合金块${text.recipeOutput('1')}`,
  ])
  expect(within(synthesis).queryByRole('list', { name: text.synthesisWaiting })).not.toBeInTheDocument()
  expect(within(synthesis).queryByRole('button', { name: text.viewMaterial('固源岩') })).not.toBeInTheDocument()
  await user.click(within(ready).getByRole('button', { name: text.viewMaterial('固源岩组') }))
  expect(await screen.findByRole('dialog', { name: text.materialRoute('固源岩组') })).toHaveTextContent(text.requiredAmount('4'))
  await user.keyboard('{Escape}')
  await waitFor(() => expect(within(ready).getByRole('button', { name: text.viewMaterial('固源岩组') })).toHaveFocus())
})

it('shows farming sources for materials and reserves income contributions for money and experience', async () => {
  const user = userEvent.setup()
  mocks.api.mockImplementation(async (_url, options) => {
    const result = data(options.json.projects)
    for (const candidate of result.candidates) candidate.items.book = 3
    return { ...result, itemNames: { ...result.itemNames, book: '技巧概要' }, farms: { book: [{ stage: 'CA-5', sanity: 6, quantity: 1, days: [1, 2, 3, 4, 5, 6, 7] }] } }
  })
  render(<MemoryRouter><CultivationProjects session={session()} onConfig={vi.fn()} /></MemoryRouter>)
  await user.click(screen.getByRole('button', { name: text.import }))
  await chooseOperator(user)
  await user.click(screen.getByRole('button', { name: text.add }))
  await openPlan(user)
  const section = (await screen.findByRole('heading', { name: text.resources })).parentElement!
  const material = within(section).getByRole('button', { name: text.viewMaterial('技巧概要') }).closest('li')!
  expect(within(material).getByText('CA-5')).toBeInTheDocument()
  expect(within(material).queryByText(text.fromBase)).not.toBeInTheDocument()
  expect(within(material).queryByText(text.remaining)).not.toBeInTheDocument()
  expect(within(material).queryByRole('img')).not.toBeInTheDocument()
  const money = within(section).getByRole('button', { name: text.viewMaterial('龙门币') }).closest('li')!
  expect(within(money).getByText(text.fromBase)).toBeInTheDocument()
  expect(within(money).getByRole('img')).toBeInTheDocument()
})

it('recalculates the latest edited target after an in-flight calculation without reusing old material costs', async () => {
  const user = userEvent.setup()
  render(<MemoryRouter><CultivationProjects session={session()} onConfig={vi.fn()} /></MemoryRouter>)
  await user.click(screen.getByRole('button', { name: text.import }))
  await chooseOperator(user)
  await user.click(screen.getByRole('button', { name: text.add }))
  await openMaterials(user)
  await screen.findByRole('heading', { name: text.requiredMaterials })
  await user.click(screen.getByRole('button', { name: `${text.edit} 测试干员` }))
  const level = screen.getByRole('spinbutton', { name: text.level })
  await user.clear(level)
  await user.type(level, '90')
  let finish!: (result: CultivationData) => void
  mocks.api.mockImplementationOnce(() => new Promise<CultivationData>((resolve) => { finish = resolve }))
  await user.click(screen.getByRole('button', { name: text.save }))
  expect(screen.queryByRole('heading', { name: text.requiredMaterials })).not.toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: text.route })).not.toBeInTheDocument()
  const latest = { ...JSON.parse(localStorage.getItem('maatool:cultivation-projects:user1:mine')!)[0], level: 80 }
  await act(async () => {
    localStorage.setItem('maatool:cultivation-projects:user1:mine', JSON.stringify([latest]))
    window.dispatchEvent(new StorageEvent('storage', { key: 'maatool:cultivation-projects:user1:mine', newValue: JSON.stringify([latest]), storageArea: localStorage }))
  })
  const stale = { ...latest, level: 90 }
  await act(async () => finish(data([stale])))
  await waitFor(() => expect(mocks.api).toHaveBeenLastCalledWith('/api/cultivation-plan', expect.objectContaining({ json: { profile_id: 'mine', projects: [latest] } })))
  await openMaterials(user)
  await screen.findByRole('heading', { name: text.requiredMaterials })
  expect(mocks.refresh).toHaveBeenCalledTimes(1)
})

it('aborts the previous profile import and isolates saved goals when the account changes', async () => {
  let finish!: (result: CultivationData) => void
  let signal: AbortSignal | undefined
  mocks.api.mockImplementationOnce((_url, options) => { signal = options.signal; return new Promise<CultivationData>((resolve) => { finish = resolve }) })
  const user = userEvent.setup()
  const view = render(<MemoryRouter><CultivationProjects session={session('first')} onConfig={vi.fn()} /></MemoryRouter>)
  await user.click(screen.getByRole('button', { name: text.import }))
  view.rerender(<MemoryRouter><CultivationProjects session={session('second')} onConfig={vi.fn()} /></MemoryRouter>)
  expect(signal?.aborted).toBe(true)
  await act(async () => finish(data()))
  expect(screen.queryByRole('button', { name: text.operator })).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: text.import })).toBeEnabled()
  expect(localStorage.getItem('maatool:cultivation-projects:user1:second')).toBeNull()
})

it('imports a bundle from training suggestions into an already mounted project page and preserves existing goals', async () => {
  const user = userEvent.setup()
  const saved: CultivationProject = { operatorId: 'char_saved', elite: 2, level: 90, skill: 3, skillLevel: 10, paused: true, deadline: '2026-11-01' }
  localStorage.setItem('maatool:cultivation-projects:user1:mine', JSON.stringify([saved]))
  const suggestion: UpgradeSuggestion = { type: 'bundle', name: '组合培养建议', gain: 1, ops: [
    { id: 'char_saved', name: '已有干员', target: 1 }, { id: 'char_test', name: '测试干员', target: 2 },
  ] }
  render(<MemoryRouter><CultivationProjects session={session()} onConfig={vi.fn()} /><UpgradeSuggestions suggestions={[suggestion]} projectScope={{ userId: 'user1', profileId: 'mine' }} /></MemoryRouter>)
  await user.click(screen.getByRole('button', { name: text.import }))
  await screen.findByRole('button', { name: text.add })
  await user.click(screen.getByRole('button', { name: text.importSuggestion }))
  expect(await screen.findByText(text.imported(1, 1))).toBeInTheDocument()
  expect(screen.getByRole('link', { name: text.openProjects })).toHaveAttribute('href', '/v2?section=cultivation-projects&profile_id=mine')
  expect(screen.getByRole('button', { name: `${text.edit} 测试干员` })).toBeInTheDocument()
  const goals = JSON.parse(localStorage.getItem('maatool:cultivation-projects:user1:mine')!)
  expect(goals).toEqual([saved, { operatorId: 'char_test', elite: 2, level: 1, skill: 1, skillLevel: 1, paused: false, deadline: '' }])
  await waitFor(() => expect(mocks.api).toHaveBeenLastCalledWith('/api/cultivation-plan', expect.objectContaining({ json: { profile_id: 'mine', projects: goals } })))
  expect(mocks.refresh).toHaveBeenCalledTimes(1)
  await user.click(screen.getByRole('button', { name: text.importSuggestion }))
  expect(await screen.findByText(text.imported(0, 2))).toBeInTheDocument()
  expect(JSON.parse(localStorage.getItem('maatool:cultivation-projects:user1:mine')!)).toEqual(goals)
})

it('keeps imports in their own account and profile and reports storage failure without losing existing data', async () => {
  const user = userEvent.setup()
  const suggestions: UpgradeSuggestion[] = [{ type: 'single', name: '测试干员', id: 'char_test', target: 2, gain: 1 }]
  const original = '[broken'
  localStorage.setItem('maatool:cultivation-projects:user1:other', original)
  render(<MemoryRouter><CultivationProjects session={session()} onConfig={vi.fn()} /><UpgradeSuggestions suggestions={suggestions} projectScope={{ userId: 'user1', profileId: 'other' }} /></MemoryRouter>)
  await user.click(screen.getByRole('button', { name: text.importSuggestion }))
  expect(await screen.findByRole('alert')).toHaveTextContent(text.importFailed)
  expect(localStorage.getItem('maatool:cultivation-projects:user1:other')).toBe(original)
  expect(localStorage.getItem('maatool:cultivation-projects:user1:mine')).toBeNull()
  localStorage.removeItem('maatool:cultivation-projects:user1:other')
  await user.click(screen.getByRole('button', { name: text.importSuggestion }))
  expect(await screen.findByText(text.imported(1, 0))).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: `${text.remove} 测试干员` })).not.toBeInTheDocument()
  expect(localStorage.getItem('maatool:cultivation-projects:user1:mine')).toBeNull()
})

it('keeps a ten-goal queue usable while editing, adding from the plan and reallocating priority', async () => {
  const user = userEvent.setup()
  const goals: CultivationProject[] = Array.from({ length: 10 }, (_, index) => ({ operatorId: `char_${index}`, elite: 2, level: 60, skill: 3, skillLevel: 10, paused: false, deadline: '' }))
  localStorage.setItem('maatool:cultivation-projects:user1:mine', JSON.stringify(goals))
  mocks.api.mockImplementation(async (_url, options) => {
    const result = data(options.json.projects)
    result.projectOperators = Array.from({ length: 11 }, (_, index) => ({ ...result.projectOperators![0], id: `char_${index}`, name: `干员 ${index + 1}`, skills: ['s1', 's2', 's3'],
      current: { elite: 2, level: 60, skillLevel: 7, masteries: { s1: 3, s2: 3, s3: 1 }, modules: {}, potential: 1 } }))
    return result
  })
  const view = render(<MemoryRouter><CultivationProjects session={session()} onConfig={vi.fn()} /></MemoryRouter>)
  await user.click(screen.getByRole('button', { name: text.import }))
  const first = (await screen.findByRole('heading', { name: '干员 1' })).closest('li')!
  const upgrades = within(first).getByRole('list', { name: text.upgrades })
  expect(upgrades).toHaveTextContent(`${text.skillName(3)}${text.skillRank(8)}${text.skillRank(10)}`)
  expect(upgrades).not.toHaveTextContent('Lv.60')
  expect(within(first).getByText(text.trainingMetDetail('精英二 Lv.60'))).toBeInTheDocument()
  const last = screen.getByRole('heading', { name: '干员 10' }).closest('li')!
  await user.click(within(last).getByRole('button', { name: `${text.edit} 干员 10` }))
  await user.selectOptions(screen.getByRole('combobox', { name: text.skillLevel }), '9')
  await user.click(screen.getByRole('button', { name: text.save }))
  expect(JSON.parse(localStorage.getItem('maatool:cultivation-projects:user1:mine')!)[9].skillLevel).toBe(9)
  await openPlan(user, true)
  await user.selectOptions(screen.getByRole('combobox', { name: text.normal }), '')
  await user.click(screen.getByRole('button', { name: text.add }))
  await user.click(screen.getByRole('button', { name: text.operator }))
  await user.click(await within(screen.getByRole('dialog', { name: text.operator })).findByRole('button', { name: '干员 11' }))
  await user.click(screen.getByRole('button', { name: text.add }))
  await waitFor(() => expect(mocks.api).toHaveBeenLastCalledWith('/api/cultivation-plan', expect.objectContaining({ json: expect.objectContaining({ projects: expect.arrayContaining([expect.objectContaining({ operatorId: 'char_10' })]) }) })))
  expect(screen.getByRole('tab', { name: text.route })).toHaveAttribute('aria-selected', 'true')
  await user.click(screen.getByRole('tab', { name: text.targetList }))
  expect(view.container.querySelectorAll('.v2-project-list > li')).toHaveLength(11)
  await user.click(within(last).getByText(text.goalDetails, { selector: 'summary', exact: false }))
  await user.click(within(last).getByRole('button', { name: text.makeMain }))
  expect(view.container.querySelector('.v2-project-list > li')).toBe(last)
  expect(within(last).getByText(text.main)).toBeInTheDocument()
  await user.click(within(last).getByRole('button', { name: text.pause }))
  expect(within(last).getAllByText(text.paused).length).toBeGreaterThan(0)
  expect(view.container.querySelector('[data-primary="true"]')).toBe(first)
  await openPlan(user, true)
  expect(screen.getByRole('combobox', { name: text.normal })).toHaveValue('')
  expect(mocks.refresh).toHaveBeenCalledTimes(1)
})
