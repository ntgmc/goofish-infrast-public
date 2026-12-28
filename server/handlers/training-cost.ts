import levelData from '../../src/data/training-level-data.json'
import { calculateTrainingCost } from '../../src/lib/training-ratio'
import { allocateCultivationMaterials } from '../../src/lib/cultivation-planner'
import type { LicenseOperator, UpgradeTrainingCost } from '../../src/lib/types'
import { operatorStars } from '../../src/lib/operator-rarity'
import { cachedSklandDefinition, decryptSklandCredential, sklandDefinitions, type SklandClient } from './skland-client'
import { computeEffectiveSiteFeatures } from '../../shared/site-features'
import { getSiteFeatureSettings } from '../storage/feature-settings-store'
import { getSklandSnapshot, readSnapshotItems } from '../skland-snapshot'
import type { UserGameAccountRecord } from '../storage/user-store'
import {
  EXP_ITEM_VALUES,
  getExpSanity,
  getNetLmdSanity,
  getYituliuPricing,
  round,
  type PricingState,
} from './material-value'
export { buildYituliuPriceMap } from './material-value'

type LevelData = {
  maxLevel: number[][]
  characterExpMap: number[][]
  characterUpgradeCostMap: number[][]
  evolveGoldCost: number[][]
}

type UpgradeSuggestionLike = Record<string, unknown>

type TrainingCostParams<T extends UpgradeSuggestionLike> = {
  suggestions: T[]
  operators: LicenseOperator[]
  profile?: UserGameAccountRecord | null
  offline?: boolean
}

type MaterialAmount = {
  id: string
  name: string
  count: number
  rarity?: number
  sortId?: number
  equivalent_sanity?: number | null
}

type CostBucket = {
  cash: number
  exp: number
  materials: MaterialAmount[]
  equivalent_sanity: number | null
}

type OperatorCost = {
  status: 'complete' | 'partial' | 'unavailable'
  error_code?: 'operator_not_found' | 'invalid_rarity' | 'invalid_level' | 'elite_out_of_range' | 'missing_promotion_materials'
  id: string
  name: string
  current_elite: number
  target_elite: number
  current_level: number
  target_level: number
  totals: CostBucket
  missing: CostBucket
  warnings: string[]
}

type CostTarget = {
  id: string
  name: string
  currentElite: number
  targetElite: number
}

type CultivateContext = {
  client: Pick<SklandClient, 'getCultivateCharacter'>
  calInfo: Record<string, unknown>
  calPlayer: Record<string, unknown>
  itemMeta: Record<string, unknown>
  playerItems: InventoryItem[]
  playerCharacters: Record<string, unknown>[]
}

type InventoryItem = {
  id: string
  count: number
}

type BucketSanityResult = {
  value: number | null
  unpricedItems: MaterialAmount[]
}

// ArknightsGameData zh_CN/gamedata/excel/building_data.json: workshopFormulas (F_EVOLVE, F_SKILL, F_ASC).
const WORKSHOP_RECIPES: Record<string, [number, Record<string, number>]> = {
  '30165': [1, { '4001': 400, '31094': 2, '31084': 1, '31074': 1 }],
  '30155': [1, { '4001': 400, '31064': 1, '31054': 1, '31044': 2 }],
  '30145': [1, { '4001': 400, '31034': 1, '31014': 2, '31024': 1 }],
  '30135': [1, { '4001': 400, '30084': 1, '30094': 1, '30104': 1 }],
  '30125': [1, { '4001': 400, '30064': 1, '30074': 2 }],
  '30115': [1, { '4001': 400, '30014': 1, '30044': 1, '30054': 1 }],
  '31114': [1, { '4001': 300, '30063': 1, '31103': 1, '31113': 1 }],
  '31104': [1, { '4001': 300, '30053': 1, '31093': 1, '31103': 1 }],
  '31094': [1, { '4001': 300, '31093': 1, '31083': 1, '30023': 1 }],
  '31084': [1, { '4001': 300, '31083': 1, '31073': 1, '31063': 1 }],
  '31074': [1, { '4001': 300, '31073': 1, '30033': 2, '30013': 1 }],
  '31064': [1, { '4001': 300, '31063': 1, '31043': 1, '30023': 1 }],
  '31044': [1, { '4001': 300, '31043': 1, '31053': 1, '31013': 1 }],
  '31054': [1, { '4001': 300, '31053': 1, '31033': 1, '30103': 1 }],
  '31034': [1, { '4001': 300, '31033': 2, '31013': 1, '31023': 1 }],
  '31024': [1, { '4001': 300, '30063': 1, '30093': 1, '31023': 1 }],
  '31014': [1, { '4001': 300, '30043': 1, '31013': 1, '31023': 1 }],
  '30104': [1, { '4001': 300, '30103': 1, '30013': 2, '30053': 1 }],
  '30094': [1, { '4001': 300, '30093': 1, '30043': 1, '30063': 1 }],
  '30084': [1, { '4001': 300, '30083': 2, '30033': 1, '30073': 1 }],
  '30074': [1, { '4001': 300, '30073': 1, '30023': 1, '30103': 1 }],
  '30062': [1, { '4001': 100, '30061': 3 }],
  '30063': [1, { '4001': 200, '30062': 4 }],
  '30064': [1, { '4001': 300, '30063': 1, '30013': 2, '30093': 1 }],
  '30052': [1, { '4001': 100, '30051': 3 }],
  '30053': [1, { '4001': 200, '30052': 4 }],
  '30054': [1, { '4001': 300, '30053': 2, '30023': 1, '30083': 1 }],
  '30042': [1, { '4001': 100, '30041': 3 }],
  '30043': [1, { '4001': 200, '30042': 4 }],
  '30044': [1, { '4001': 300, '30043': 2, '30063': 1, '30033': 1 }],
  '30032': [1, { '4001': 100, '30031': 3 }],
  '30033': [1, { '4001': 200, '30032': 4 }],
  '30034': [1, { '4001': 300, '30033': 2, '30053': 1, '30073': 1 }],
  '30022': [1, { '4001': 100, '30021': 3 }],
  '30023': [1, { '4001': 200, '30022': 4 }],
  '30024': [1, { '4001': 300, '30023': 2, '30043': 1, '30083': 1 }],
  '30012': [1, { '4001': 100, '30011': 3 }],
  '30013': [1, { '4001': 200, '30012': 5 }],
  '3302': [1, { '3301': 3 }],
  '3303': [1, { '3302': 3 }],
  '3231': [2, { '3261': 3 }],
  '3261': [2, { '3231': 3 }],
  '3241': [2, { '3251': 3 }],
  '3251': [2, { '3241': 3 }],
  '3211': [2, { '3271': 3 }],
  '3271': [2, { '3211': 3 }],
  '3221': [2, { '3281': 3 }],
  '3281': [2, { '3221': 3 }],
  '3232': [2, { '3262': 3 }],
  '3262': [2, { '3232': 3 }],
  '3242': [2, { '3252': 3 }],
  '3252': [2, { '3242': 3 }],
  '3212': [2, { '3272': 3 }],
  '3272': [2, { '3212': 3 }],
  '3222': [2, { '3282': 3 }],
  '3282': [2, { '3222': 3 }],
}

export async function attachTrainingCostsToUpgradeSuggestions<T extends UpgradeSuggestionLike>({
  suggestions,
  operators,
  profile,
  offline,
}: TrainingCostParams<T>): Promise<(T & { training_cost: UpgradeTrainingCost })[]> {
  if (suggestions.length === 0) return []

  const unavailable = (message: string) => suggestions.map(suggestion => ({ ...suggestion, training_cost: createUnavailableCost(message) }))
  if (offline) return unavailable('已保留练度建议，打开排班结果后可重新核算培养成本。')
  if (!profile?.skland_binding?.encrypted_cred) return unavailable('当前档案未绑定森空岛，无法读取养成库存。')

  let context: CultivateContext
  try {
    if (!profile.user_id || !computeEffectiveSiteFeatures(await getSiteFeatureSettings(), profile.user_id).skland) {
      return unavailable('当前账号无法使用森空岛，已保留练度建议，培养成本暂不可用。')
    }
    const snapshot = await getSklandSnapshot(profile, ['inventory'])
    const client = sklandDefinitions(decryptSklandCredential(profile.skland_binding.encrypted_cred), profile.skland_binding.region)
    const calInfo = cachedSklandDefinition(profile.skland_binding.region)
    context = createCultivateContext(client, calInfo, snapshot.inventory!.data)
  } catch {
    return unavailable('森空岛养成数据暂不可用，已保留练度建议。')
  }

  const pricing = await getYituliuPricing().catch(unavailablePricingState)
  const characterCostCache = new Map<string, Promise<unknown>>()

  return mapWithConcurrency(suggestions, 4, async (suggestion) => {
    try {
      const cost = await calculateSuggestionTrainingCost(
        suggestion,
        operators,
        context,
        pricing,
        characterCostCache,
      )
      return { ...suggestion, training_cost: cost }
    } catch {
      return {
        ...suggestion,
        training_cost: createUnavailableCost('该建议的材料成本暂时无法计算。'),
      }
    }
  })
}

export function calculateEliteTrainingCostForTest(params: {
  target: CostTarget
  operators: LicenseOperator[]
  calInfo: unknown
  calPlayer: unknown
  characterCost: unknown
  pricing?: PricingState
}): UpgradeTrainingCost {
  const context = createCultivateContext({} as SklandClient, params.calInfo, params.calPlayer)
  const operator = resolveOperator(params.target, params.operators)
  if (!operator) {
    const pricing = params.pricing ?? unavailablePricingState()
    return aggregateOperatorCosts([
      createOperatorUnavailableCost(params.target, '当前工作区未找到该干员。'),
    ], pricing, context.playerItems, context.itemMeta)
  }
  const playerCharacter = findPlayerCharacter(context.playerCharacters, params.target.id)
  const operatorCost = calculateOperatorCost(
    params.target,
    operator,
    playerCharacter,
    normalizeCharacterCost(params.characterCost, params.target.id),
    context,
    params.pricing ?? unavailablePricingState(),
  )
  return aggregateOperatorCosts([operatorCost], params.pricing ?? unavailablePricingState(), context.playerItems, context.itemMeta)
}

async function calculateSuggestionTrainingCost(
  suggestion: UpgradeSuggestionLike,
  operators: LicenseOperator[],
  context: CultivateContext,
  pricing: PricingState,
  characterCostCache: Map<string, Promise<unknown>>,
): Promise<UpgradeTrainingCost> {
  const targets = getSuggestionTargets(suggestion)
  if (targets.length === 0) return createUnavailableCost('练度建议缺少目标干员。')

  const operatorCosts: OperatorCost[] = []
  for (const target of targets) {
    const operator = resolveOperator(target, operators)
    if (!operator) {
      operatorCosts.push(createOperatorUnavailableCost(target, '当前工作区未找到该干员。'))
      continue
    }
    const resolvedTarget = {
      ...target,
      id: target.id || operator.id,
      name: target.name || operator.name,
    }

    if (operatorCosts.some(cost => cost.id === resolvedTarget.id)) return createUnavailableCost('组合建议中存在重复干员，无法核算费用。')
    const characterCostPromise = characterCostCache.get(resolvedTarget.id)
      ?? context.client.getCultivateCharacter(resolvedTarget.id)
    characterCostCache.set(resolvedTarget.id, characterCostPromise)
    const characterCost = await characterCostPromise

    operatorCosts.push(calculateOperatorCost(
      resolvedTarget,
      operator,
      findPlayerCharacter(context.playerCharacters, resolvedTarget.id),
      normalizeCharacterCost(characterCost, resolvedTarget.id),
      context,
      pricing,
    ))
  }

  return aggregateOperatorCosts(operatorCosts, pricing, context.playerItems, context.itemMeta)
}

function calculateOperatorCost(
  target: CostTarget,
  operator: LicenseOperator,
  playerCharacter: Record<string, unknown> | null,
  characterCost: Record<string, unknown>,
  context: CultivateContext,
  pricing: PricingState,
): OperatorCost {
  const rarity = operatorStars(operator)
  const currentElite = numberValue(playerCharacter?.evolvePhase) ?? numberValue(operator.elite)
  const currentLevel = numberValue(playerCharacter?.level) ?? (currentElite === operator.elite ? numberValue(operator.level) : null)
  if (currentElite === null || currentLevel === null || currentLevel < 1 || !Number.isInteger(currentLevel)
    || !Number.isInteger(currentElite) || currentElite < 0 || !Number.isInteger(target.targetElite) || target.targetElite < 0) {
    return createOperatorUnavailableCost(target, '干员练度或培养目标不完整，无法核算费用。', 'invalid_level')
  }
  const targetElite = Math.max(currentElite, target.targetElite)
  const targetLevel = targetElite > currentElite ? 1 : currentLevel
  const warnings: string[] = []

  const totals = emptyBucket()
  if (rarity === null) {
    warnings.push('无法确认干员星级，请核对干员资料。')
    return {
      status: 'unavailable',
      error_code: 'invalid_rarity',
      id: target.id,
      name: target.name,
      current_elite: currentElite,
      target_elite: targetElite,
      current_level: currentLevel,
      target_level: targetLevel,
      totals,
      missing: emptyBucket(),
      warnings,
    }
  }

  const maxLevels = (LEVEL.maxLevel[rarity - 1] ?? []) as number[]
  const maxEvolve = maxLevels.length - 1
  if (targetElite > maxEvolve) {
    warnings.push(`目标精英阶段超过该干员上限 E${maxEvolve}。`)
    return {
      status: 'unavailable',
      error_code: 'elite_out_of_range',
      id: target.id,
      name: target.name,
      current_elite: currentElite,
      target_elite: targetElite,
      current_level: currentLevel,
      target_level: targetLevel,
      totals,
      missing: emptyBucket(),
      warnings,
    }
  }

  if (currentLevel > maxLevels[currentElite]) return createOperatorUnavailableCost(target, '干员等级超过当前阶段上限。', 'invalid_level')
  const training = calculateTrainingCost({ rarity, currentElite, currentLevel, targetElite, targetLevel }, LEVEL)
  totals.exp = training.exp
  totals.cash = training.lmd

  const evolveCosts = Array.isArray(characterCost.evolvePhaseCost) ? characterCost.evolvePhaseCost : []
  let status: OperatorCost['status'] = 'complete'
  let errorCode: OperatorCost['error_code']
  let missingPromotionMaterials = false
  for (let phase = currentElite; phase < targetElite; phase += 1) {
    const phaseCost = evolveCosts[phase]
    if (!isRecord(phaseCost) || !Array.isArray(phaseCost.items) || !phaseCost.items.length
      || phaseCost.items.some(item => !isRecord(item) || !stringValue(item.id) || !(Number.isInteger(numberValue(item.count)) && Number(item.count) > 0))) {
      if (rarity > 3) missingPromotionMaterials = true
      continue
    }
    mergeMaterials(totals.materials, phaseCost.items, context.itemMeta)
  }
  if (missingPromotionMaterials) {
    warnings.push('森空岛未返回该干员晋升材料明细，仅能展示等级与龙门币/经验成本。')
    status = 'partial'
    errorCode = 'missing_promotion_materials'
  }

  totals.equivalent_sanity = calculateBucketSanity(totals, pricing).value
  const missing = calculateMissingBucket(totals, context.playerItems, context.itemMeta, pricing)

  return {
    status,
    ...(errorCode ? { error_code: errorCode } : {}),
    id: target.id,
    name: target.name || String(operator.name),
    current_elite: currentElite,
    target_elite: targetElite,
    current_level: currentLevel,
    target_level: targetLevel,
    totals,
    missing,
    warnings,
  }
}

function aggregateOperatorCosts(
  operatorCosts: OperatorCost[],
  pricing: PricingState,
  inventory: InventoryItem[],
  itemMeta: Record<string, unknown>,
): UpgradeTrainingCost {
  const totals = emptyBucket()
  const warnings = operatorCosts.flatMap((cost) => cost.warnings)

  for (const cost of operatorCosts) {
    totals.cash += cost.totals.cash
    totals.exp += cost.totals.exp
    mergeMaterialAmounts(totals.materials, cost.totals.materials)
  }

  const missing = calculateMissingBucket(totals, inventory, itemMeta, pricing)
  const totalSanity = calculateBucketSanity(totals, pricing)
  totals.equivalent_sanity = totalSanity.value
  const available = calculateAvailableBucket(totals, missing, inventory, pricing)

  const unpricedItems = totalSanity.unpricedItems
  const unavailableOperatorCount = operatorCosts.filter((cost) => cost.status === 'unavailable').length
  const status: UpgradeTrainingCost['status'] = operatorCosts.length === 0
    || unavailableOperatorCount === operatorCosts.length
    ? 'unavailable'
    : operatorCosts.some((cost) => cost.status !== 'complete')
      || unpricedItems.length > 0 || missing.equivalent_sanity === null
      || pricing.status === 'unavailable'
      || pricing.status === 'invalid'
      ? 'partial'
      : 'available'
  if (status !== 'available') {
    totals.equivalent_sanity = null
    missing.equivalent_sanity = null
    available.equivalent_sanity = null
  }
  return {
    status,
    target: operatorCosts.length === 1
      ? {
        id: operatorCosts[0].id,
        name: operatorCosts[0].name,
        current_elite: operatorCosts[0].current_elite,
        target_elite: operatorCosts[0].target_elite,
      }
      : undefined,
    totals,
    available,
    missing,
    equivalent_sanity: totals.equivalent_sanity,
    unpriced_items: unpricedItems,
    sources: {
      skland: 'ok',
      yituliu: pricing.status,
      pricing_snapshot_id: pricing.snapshot_id,
      pricing_fetched_at: pricing.fetched_at,
      pricing_age_ms: pricing.age_ms,
      valuation_version: pricing.valuation_version,
      lmd_exp: 'fixed_lmd_trade_gold_net_exp_36_per_10000',
    },
    warnings,
    operators: operatorCosts,
  }
}

function calculateAvailableBucket(totals: CostBucket, missing: CostBucket, inventory: InventoryItem[], pricing: PricingState): CostBucket {
  const available = emptyBucket()
  available.cash = Math.max(0, totals.cash - missing.cash)
  available.exp = Math.max(0, totals.exp - missing.exp)
  const stock = new Map(inventory.map((item) => [item.id, item.count]))
  for (const totalMaterial of totals.materials) {
    const count = Math.min(totalMaterial.count, stock.get(totalMaterial.id) ?? 0)
    if (count > 0) {
      available.materials.push({ ...totalMaterial, count })
    }
  }
  available.equivalent_sanity = calculateBucketSanity(available, pricing).value
  return available
}

function calculateMissingBucket(
  totals: CostBucket,
  inventory: InventoryItem[],
  itemMeta: Record<string, unknown>,
  pricing: PricingState,
): CostBucket {
  const byId = new Map(inventory.map((item) => [item.id, item.count]))
  let totalExp = 0
  for (const [id, value] of Object.entries(EXP_ITEM_VALUES)) {
    totalExp += (byId.get(id) ?? 0) * value
  }
  const missing = emptyBucket()
  missing.exp = Math.max(0, totals.exp - totalExp)
  const allocation = allocateCultivationMaterials(
    { ...Object.fromEntries(totals.materials.map((item) => [item.id, item.count])), '4001': totals.cash },
    Object.fromEntries(byId),
    { recipes: Object.fromEntries(Object.entries(WORKSHOP_RECIPES).map(([id, [count, items]]) => [id, { count, items }])), prices: {} },
  )
  missing.cash = allocation.missing['4001'] ?? 0
  for (const [id, count] of Object.entries(allocation.missing)) {
    if (id !== '4001') mergeMaterials(missing.materials, [{ id, count, name: totals.materials.find((item) => item.id === id)?.name }], itemMeta)
  }
  missing.equivalent_sanity = calculateBucketSanity(missing, pricing).value
  return missing
}

function calculateBucketSanity(bucket: CostBucket, pricing: PricingState): BucketSanityResult {
  let total = bucket.cash * getNetLmdSanity(pricing) + getExpSanity(bucket.exp)
  const unpricedItems: MaterialAmount[] = []
  for (const material of bucket.materials) {
    const price = pricing.prices.get(material.id)
    if (!price || !Number.isFinite(price) || price < 0) {
      if (material.count > 0) unpricedItems.push({ ...material, equivalent_sanity: null })
      continue
    }
    material.equivalent_sanity = round(price * material.count, 2)
    total += material.equivalent_sanity
  }
  if (unpricedItems.length > 0) return { value: null, unpricedItems }
  return { value: round(total, 2), unpricedItems }
}

function createCultivateContext(client: CultivateContext['client'], calInfo: unknown, calPlayer: unknown): CultivateContext {
  const calInfoRecord = unwrapDataRecord(calInfo)
  const calPlayerRecord = unwrapDataRecord(calPlayer)
  return {
    client,
    calInfo: calInfoRecord,
    calPlayer: calPlayerRecord,
    itemMeta: createItemMeta(calInfoRecord.items),
    playerItems: Object.entries(readSnapshotItems(calPlayer)).map(([id, count]) => ({ id, count })),
    playerCharacters: Array.isArray(calPlayerRecord.characters)
      ? calPlayerRecord.characters.filter(isRecord)
      : [],
  }
}

function normalizeCharacterCost(value: unknown, characterId: string): Record<string, unknown> {
  const record = unwrapDataRecord(value)
  if (Array.isArray(record.evolvePhaseCost)) return record
  for (const key of ['character', 'characterInfo', 'info', 'detail']) {
    const nested = ensureRecord(record[key])
    if (Array.isArray(nested.evolvePhaseCost)) return nested
  }
  const characters = Array.isArray(record.characters) ? record.characters : []
  const matched = characters
    .filter(isRecord)
    .find((character) => stringValue(character.id ?? character.charId ?? character.characterId) === characterId)
  if (matched && Array.isArray(matched.evolvePhaseCost)) return matched
  return record
}

function unwrapDataRecord(value: unknown): Record<string, unknown> {
  const record = ensureRecord(value)
  return isRecord(record.data) ? record.data : record
}

function getSuggestionTargets(suggestion: UpgradeSuggestionLike): CostTarget[] {
  const ops = suggestion.type === 'single' ? [suggestion] : suggestion.type === 'bundle' ? suggestion.ops : null
  if (!Array.isArray(ops)) return []
  const targets: CostTarget[] = []
  for (const op of ops) {
    if (!isRecord(op)) return []
    const id = stringValue(op.id)
    const name = stringValue(op.name)
    const targetElite = numberValue(op.target ?? op.target_elite)
    if ((!id && !name) || targetElite === null) return []
    targets.push({ id, name, currentElite: numberValue(op.current ?? op.current_elite) ?? 0, targetElite })
  }
  return targets
}

function resolveOperator(target: CostTarget, operators: LicenseOperator[]): LicenseOperator | null {
  const matches = operators.filter(operator => operator.own && (target.id ? operator.id === target.id : operator.name === target.name))
  return matches.length === 1 ? matches[0] : null
}

function findPlayerCharacter(characters: Record<string, unknown>[], id: string): Record<string, unknown> | null {
  return characters.find((character) => stringValue(character.id ?? character.charId ?? character.characterId) === id) ?? null
}

function createOperatorUnavailableCost(target: CostTarget, warning: string, error: OperatorCost['error_code'] = 'operator_not_found'): OperatorCost {
  return {
    status: 'unavailable',
    error_code: error,
    id: target.id,
    name: target.name,
    current_elite: target.currentElite,
    target_elite: target.targetElite,
    current_level: 0,
    target_level: 0,
    totals: emptyBucket(),
    missing: emptyBucket(),
    warnings: [warning],
  }
}

function createUnavailableCost(message: string): UpgradeTrainingCost {
  return {
    status: 'unavailable',
    totals: emptyBucket(),
    available: emptyBucket(),
    missing: emptyBucket(),
    equivalent_sanity: null,
    unpriced_items: [],
    sources: {
      skland: 'unavailable',
      yituliu: 'unavailable',
      pricing_snapshot_id: null,
      pricing_fetched_at: null,
      pricing_age_ms: null,
      valuation_version: null,
      lmd_exp: 'fixed_lmd_trade_gold_net_exp_36_per_10000',
    },
    warnings: [message],
    operators: [],
  }
}

function unavailablePricingState(): PricingState {
  return {
    status: 'unavailable',
    prices: new Map(),
    fetched_at: null,
    age_ms: null,
    snapshot_id: null,
    valuation_version: 'depot-v2:unavailable',
  }
}

async function mapWithConcurrency<T, R>(
  values: T[],
  maximumConcurrency: number,
  mapper: (value: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(values.length)
  let nextIndex = 0
  const workers = Array.from({ length: Math.min(maximumConcurrency, values.length) }, async () => {
    while (nextIndex < values.length) {
      const index = nextIndex
      nextIndex += 1
      results[index] = await mapper(values[index])
    }
  })
  await Promise.all(workers)
  return results
}

function emptyBucket(): CostBucket {
  return { cash: 0, exp: 0, materials: [], equivalent_sanity: 0 }
}

function mergeMaterials(target: MaterialAmount[], rawItems: unknown[], itemMeta: Record<string, unknown>): void {
  for (const rawItem of rawItems) {
    if (!isRecord(rawItem)) continue
    const id = stringValue(rawItem.id)
    const count = numberValue(rawItem.count) ?? 0
    if (!id || id === '4001' || count <= 0) continue
    const meta = isRecord(itemMeta[id]) ? itemMeta[id] : {}
    mergeMaterialAmounts(target, [{
      id,
      name: stringValue(meta.name ?? rawItem.name) || `材料 ${id}`,
      count,
      rarity: numberValue(meta.rarity) ?? undefined,
      sortId: numberValue(meta.sortId) ?? undefined,
    }])
  }
}

function mergeMaterialAmounts(target: MaterialAmount[], items: MaterialAmount[]): void {
  for (const item of items) {
    const existing = target.find((targetItem) => targetItem.id === item.id)
    if (existing) {
      existing.count += item.count
      continue
    }
    target.push({ ...item })
  }
  target.sort((a, b) => (a.sortId ?? 9999999) - (b.sortId ?? 9999999) || a.id.localeCompare(b.id))
}

function createItemMeta(value: unknown): Record<string, unknown> {
  if (Array.isArray(value)) {
    const map: Record<string, unknown> = {}
    for (const item of value) {
      if (!isRecord(item)) continue
      const id = stringValue(item.id)
      if (id) map[id] = item
    }
    return map
  }
  return ensureRecord(value)
}

function ensureRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {}
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function stringValue(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

function numberValue(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

const LEVEL = levelData as LevelData
