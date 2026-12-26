import { beforeEach, expect, it, vi } from 'vitest'
import type { UserGameAccountRecord } from '../storage/user-store'
import { DEFAULT_SITE_FEATURE_SETTINGS } from '../../shared/site-features'
import type { OptimizeResult } from '../../src/lib/types'
import { buildCurrentScheduleExplanationSummary } from '../schedule-explanation'
import { attachTrainingCostsToUpgradeSuggestions } from './training-cost'
import { normalizeUpgradeSuggestions } from '../../src/pages/tool/optimize/workflow-utils'
import { getUpgradePaybackDays } from '../../src/lib/upgrade-suggestion-roi'
import { projectsFromUpgradeSuggestion } from '../../src/lib/cultivation-project-import'
import { isUpgradeSuggestionCompleted } from '../../src/lib/upgrade-suggestion-completion'

const mocks = vi.hoisted(() => ({ settings: vi.fn(), region: vi.fn(), decrypt: vi.fn(), snapshot: vi.fn(), info: vi.fn(), character: vi.fn(), workspace: vi.fn() }))
vi.mock('../storage/feature-settings-store', () => ({ getSiteFeatureSettings: mocks.settings }))
vi.mock('../storage/user-store', () => ({ getProfileWorkspace: mocks.workspace }))
vi.mock('../skland-transport', () => ({ resolveSklandBindingRegion: mocks.region }))
vi.mock('../skland-snapshot', async (load) => ({ ...await load<typeof import('../skland-snapshot')>(), getSklandSnapshot: mocks.snapshot }))
vi.mock('./skland-client', async (load) => {
  const client = await load<typeof import('./skland-client')>()
  return { ...client, decryptSklandCredential: mocks.decrypt, cachedSklandDefinition: mocks.info }
})
vi.mock('./material-value', async (load) => ({ ...await load<typeof import('./material-value')>(),
  getYituliuPricing: async () => ({ status: 'fresh', prices: new Map([['test-chip', 10]]), fetched_at: null, age_ms: 0, snapshot_id: 'test', valuation_version: 'test' }),
}))

import { SklandClient } from './skland-client'

const profile = { id: 'profile', user_id: 'user', skland_binding: { encrypted_cred: 'test' } } as UserGameAccountRecord
const params = { profile, operators: [{ id: 'char_120_hibisc', name: '测试干员', rarity: 2, elite: 0, level: 1, own: true }],
  suggestions: [{ type: 'single', id: 'char_120_hibisc', name: '测试干员', current: 0, target: 1, gain: 1 }] }

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(SklandClient.prototype, 'getCultivateCharacter').mockImplementation(mocks.character)
  mocks.region.mockResolvedValue('local')
  mocks.decrypt.mockReturnValue('test')
  mocks.settings.mockResolvedValue(DEFAULT_SITE_FEATURE_SETTINGS)
  mocks.workspace.mockResolvedValue({ operators: params.operators })
  mocks.info.mockReturnValue({ items: {} })
  mocks.character.mockResolvedValue({ evolvePhaseCost: [{ items: [] }] })
})

it.each([undefined, 'guangzhou'] as const)('checks the profile owner before cached or fresh Skland reads for region %s', async region => {
  const owner = { ...profile, skland_binding: { ...profile.skland_binding!, region } }
  const report = { plans: [], upgrade_suggestions: params.suggestions } as unknown as OptimizeResult
  mocks.snapshot.mockResolvedValue({ inventory: { data: { items: [] } } })
  mocks.settings.mockResolvedValue({ ...DEFAULT_SITE_FEATURE_SETTINGS, rollouts: { skland: { mode: 'selected', user_ids: ['admin'] } } })
  expect((await buildCurrentScheduleExplanationSummary(report, owner)).training[0].costStatus).toBe('unavailable')
  expect((await attachTrainingCostsToUpgradeSuggestions({ ...params, profile: owner }))[0].training_cost.warnings[0]).toContain('培养成本暂不可用')
  mocks.settings.mockRejectedValueOnce(new Error('settings unavailable'))
  expect((await attachTrainingCostsToUpgradeSuggestions(params))[0].training_cost.status).toBe('unavailable')
  expect(mocks.region).not.toHaveBeenCalled()
  expect(mocks.decrypt).not.toHaveBeenCalled()
  expect(mocks.snapshot).not.toHaveBeenCalled()
  mocks.settings.mockResolvedValue({ ...DEFAULT_SITE_FEATURE_SETTINGS, rollouts: { skland: { mode: 'selected', user_ids: ['user'] } } })
  expect((await attachTrainingCostsToUpgradeSuggestions({ ...params, profile: owner }))[0].training_cost.status).toBe('available')
  expect(mocks.region).toHaveBeenCalledWith(region)
  mocks.settings.mockResolvedValue({ ...DEFAULT_SITE_FEATURE_SETTINGS, features: { ...DEFAULT_SITE_FEATURE_SETTINGS.features, skland: false } })
  expect((await buildCurrentScheduleExplanationSummary(report, owner)).training[0].costStatus).toBe('unavailable')
  expect(mocks.region).toHaveBeenCalledOnce()
  expect(mocks.info).toHaveBeenCalledOnce()
  expect(mocks.character).toHaveBeenCalledOnce()
  expect(mocks.snapshot).toHaveBeenCalledOnce()
})

it('checks the inventory snapshot before looking up definitions or selecting a route', async () => {
  mocks.snapshot.mockRejectedValueOnce(new Error('expired inventory'))
  expect((await attachTrainingCostsToUpgradeSuggestions(params))[0].training_cost.status).toBe('unavailable')
  expect(mocks.region).not.toHaveBeenCalled()
  expect(mocks.info).not.toHaveBeenCalled()
})

const five = { ...params.operators[0], id: 'char_002_amiya', name: '阿米娅', rarity: 5 }
const six = { ...five, id: 'char_103_angel', name: '能天使', rarity: 6 }
const roi = { efficiency_gain: 1, daily_sanity_gain: 10, payback_days: null, payback_basis: 'missing_sanity' as const }
const promotion = { items: [{ id: 'test-chip', count: 2 }] }
const goal = ({ id, name }: typeof five) => ({ id, name, current: 0, target: 2 })

it.each([[five, 371947, 239400], [six, 589841, 361400]] as const)('prices both formats of $name with the same inventory and AI input', async (operator, cash, exp) => {
  mocks.snapshot.mockResolvedValue({ inventory: { data: { items: [{ id: '4001', count: 1000 }] } } })
  mocks.character.mockResolvedValue({ evolvePhaseCost: [promotion, promotion] })
  const suggestions = [{ ...goal(operator), type: 'single' as const, gain: 1, roi }]
  for (const rarity of [operator.rarity - 1, operator.rarity]) {
    const operators = [{ ...operator, rarity }]
    mocks.workspace.mockResolvedValue({ operators })
    const [item] = await attachTrainingCostsToUpgradeSuggestions({ profile, operators, suggestions })
    expect(item.training_cost).toMatchObject({ status: 'available', totals: { cash, exp }, missing: { cash: cash - 1000, exp },
      operators: [{ current_level: 1, target_level: 1, target_elite: 2 }] })
    const summary = await buildCurrentScheduleExplanationSummary({ plans: [], upgrade_suggestions: suggestions } as unknown as OptimizeResult, profile)
    expect(summary.training[0].materialGatheringPaybackDays).toBeCloseTo(getUpgradePaybackDays(item)!, 2)
  }
})

it('only imports a name-only goal after it resolves to one owned operator ID', async () => {
  mocks.snapshot.mockResolvedValue({ inventory: { data: { items: [] } } })
  mocks.character.mockResolvedValue({ evolvePhaseCost: [promotion, promotion] })
  const suggestions = [{ type: 'single' as const, name: five.name, current: 0, target: 2, gain: 1 }]
  expect(projectsFromUpgradeSuggestion(normalizeUpgradeSuggestions(suggestions)[0])).toEqual([])
  const priced = await attachTrainingCostsToUpgradeSuggestions({ profile, operators: [five], suggestions })
  expect(projectsFromUpgradeSuggestion(normalizeUpgradeSuggestions(priced)[0])).toMatchObject([{ operatorId: five.id, elite: 2, level: 1 }])
})

it('allocates inventory once per bundle, imports the same goals and never estimates partial payback', async () => {
  mocks.snapshot.mockResolvedValue({ inventory: { data: { items: [{ id: 'test-chip', count: 5 }] } } })
  mocks.character.mockResolvedValue({ evolvePhaseCost: [promotion, promotion] })
  const suggestions = [{ type: 'bundle' as const, ops: [goal(five), goal(six)], gain: 1, roi }]
  const calculate = async (second: typeof six) => (await attachTrainingCostsToUpgradeSuggestions({ profile, operators: [five, second], suggestions }))[0]
  const item = await calculate(six)
  expect(item.training_cost).toMatchObject({ status: 'available', totals: { cash: 961788, exp: 600800 }, missing: { materials: [{ count: 3 }] } })
  expect(projectsFromUpgradeSuggestion(item)).toMatchObject([five, six].map(op => ({ operatorId: op.id, elite: 2, level: 1 })))
  for (const second of [{ ...six, own: false }, { ...six, id: 'new' }, { ...six, rarity: 3 }, { ...six, level: 0 }]) {
    const partial = await calculate(second)
    expect(partial.training_cost.status).toBe('partial')
    expect(getUpgradePaybackDays(partial)).toBeNull()
  }
  for (const op of [goal(five), { id: six.id, name: six.name }]) {
    const [invalid] = await attachTrainingCostsToUpgradeSuggestions({ profile, operators: [five, six],
      suggestions: [{ ...suggestions[0], ops: [goal(five), op] }] })
    expect(invalid.training_cost.status).toBe('unavailable')
    expect(getUpgradePaybackDays(invalid)).toBeNull()
  }
  mocks.character.mockResolvedValue({ evolvePhaseCost: [promotion, { items: [{ id: 'unknown', count: 1 }] }] })
  const unpriced = await calculate(six)
  expect(unpriced.training_cost).toMatchObject({ status: 'partial', equivalent_sanity: null, missing: { equivalent_sanity: null } })
  expect(getUpgradePaybackDays(unpriced)).toBeNull()
})

it('reuses the current shared inventory and normalizes counts exactly as the backpack does', async () => {
  mocks.snapshot.mockResolvedValue({ inventory: { data: { items: [], characters: [] } } })
  const [before] = await attachTrainingCostsToUpgradeSuggestions(params)
  expect(before.training_cost).toMatchObject({ status: 'available', sources: { skland: 'ok' } })
  expect(before.training_cost.missing.cash).toBeGreaterThan(0)
  mocks.snapshot.mockResolvedValue({ inventory: { data: { data: {
    items: [{ itemId: '4001', have: '500000' }, { id: '4001', quantity: 500000 }, { itemId: '2004', quantity: '1000000' }],
    characters: [],
  } } } })
  const [after] = await attachTrainingCostsToUpgradeSuggestions(params)
  expect(after.training_cost).toMatchObject({ status: 'available', missing: { cash: 0, exp: 0, materials: [], equivalent_sanity: 0 } })
  expect(mocks.snapshot).toHaveBeenLastCalledWith(profile, ['inventory'])
  expect(params.suggestions[0]).not.toHaveProperty('training_cost')
})

it('includes current cached inventory and payback in AI input when the saved report has no training costs', async () => {
  const report = { author: 'test', title: '', description: '', buildingType: 243, plans: [], upgrade_suggestions: [{
    ...params.suggestions[0], roi: { efficiency_gain: 1, daily_sanity_gain: 10, payback_days: null, payback_basis: 'missing_sanity' },
  }] } as OptimizeResult
  const previous = structuredClone(report)
  mocks.snapshot.mockResolvedValue({ inventory: { data: { items: [
    { id: '4001', count: 1_000_000 }, { id: '2004', count: 1_000_000 },
  ], characters: [] } } })
  const summary = await buildCurrentScheduleExplanationSummary(report, profile)
  expect(summary.training[0]).toMatchObject({ costStatus: 'available', stockCoversTraining: true,
    missingSanity: 0, materialGatheringPaybackDays: 0 })
  expect(summary.training[0].totalCostSanity).toBeGreaterThan(0)
  expect(summary.training[0].totalCostPaybackDays).toBeCloseTo(summary.training[0].totalCostSanity! / 10, 2)
  expect(mocks.workspace).toHaveBeenCalledWith(profile.id)
  expect(mocks.snapshot).toHaveBeenLastCalledWith(profile, ['inventory'])
  expect(report).toEqual(previous)
  expect(JSON.stringify(summary)).not.toMatch(/encrypted_cred|user_id|char_120_hibisc/)
  mocks.snapshot.mockResolvedValueOnce({ inventory: { data: { items: [],
    characters: [{ id: 'char_120_hibisc', evolvePhase: 1, level: 1 }],
  } } })
  expect((await buildCurrentScheduleExplanationSummary(report, profile)).training).toEqual([])
  mocks.snapshot.mockRejectedValueOnce(new Error('库存过期'))
  const unavailable = await buildCurrentScheduleExplanationSummary(report, profile)
  expect(unavailable.training[0]).toMatchObject({ costStatus: 'unavailable', stockCoversTraining: null,
    missingSanity: null, materialGatheringPaybackDays: null, totalCostPaybackDays: null })
})

it.each([1, 2])('recognizes refreshed elite %s as completing an old elite-one suggestion', async (elite) => {
  mocks.snapshot.mockResolvedValue({ inventory: { data: { items: [],
    characters: [{ id: 'char_109_fmout', evolvePhase: elite, level: 1 }],
  } } })
  const [result] = await attachTrainingCostsToUpgradeSuggestions({ ...params,
    suggestions: [{ ...params.suggestions[0], id: 'char_109_fmout' }],
    operators: [{ ...params.operators[0], id: 'char_109_fmout', rarity: 3 }] })
  expect(result.training_cost.operators[0]).toMatchObject({ current_elite: elite, totals: { cash: 0, exp: 0, materials: [] } })
  expect(isUpgradeSuggestionCompleted(result)).toBe(true)
})

it.each(['expired', 'malformed'])('keeps %s inventory unavailable instead of treating it as empty stock', async (reason) => {
  if (reason === 'expired') mocks.snapshot.mockRejectedValueOnce(new Error('库存过期'))
  else mocks.snapshot.mockResolvedValueOnce({ inventory: { data: { items: [{ id: '4001', count: -1 }] } } })
  const [result] = await attachTrainingCostsToUpgradeSuggestions(params)
  expect(result.training_cost).toMatchObject({ status: 'unavailable', sources: { skland: 'unavailable' } })
  expect(mocks.character).not.toHaveBeenCalled()
})
