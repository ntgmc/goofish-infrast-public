import type { DormitoryRule, IntermediateProduct, LicenseConfig } from './types'
import { commonCopy } from '../copy/zh-CN/common'
import { domainCopy } from '../copy/zh-CN/domain'
import { hasConfirmedFacilityLayout, MANUFACTURING_PRODUCTS, stationProductsSchema, TRADING_PRODUCTS } from './facility-layout'

const copy = { common: commonCopy, domain: domainCopy }

export const SCHEDULE_MODE_LABELS: Record<string, string> = {
  maa: copy.domain.lib_config_006,
  rotation: copy.domain.lib_config_007,
  variable: copy.domain.lib_config_008,
}

const DEFAULT_SHIFT_HOURS = [8, 8, 8]
const MIN_MAA_SHIFT_COUNT = 3
const MAX_MAA_SHIFT_COUNT = 6
const FIXED_MAA_SHIFT_INTERVALS = [8, 12, 24]
const FULL_BLOOD_252_LEVELS = { trading: [3, 2], manufacturing: [3, 3, 3, 3, 3] }
const RIGHT_FULL_252_LEVELS = {
  '252': { trading: [3, 1], manufacturing: [2, 2, 3, 3, 2] },
  '252-1': { trading: [3, 2], manufacturing: [3, 2, 3, 2, 2] },
} as const

export const CONFIG_PRESETS: Record<string, LicenseConfig> = {
  '243': {
    layout: '2-4-3',
    desc: copy.domain.lib_config_016,
    schedule_mode: 'maa',
    dormitory_rule: 'fixed',
    trading_stations_count: 2,
    manufacturing_stations_count: 4,
    product_requirements: {
      trading_stations: { LMD: 2 },
      manufacturing_stations: { 'Pure Gold': 2, 'Battle Record': 2 },
    },
    Fiammetta: { enable: true },
    drones: { enable: true, auto: true, order: 'pre', targets: ['LMD', 'Pure Gold', 'LMD'] },
  },
  '243-1': {
    layout: '2-4-3',
    desc: copy.domain.lib_config_017,
    schedule_mode: 'maa',
    dormitory_rule: 'fixed',
    trading_stations_count: 2,
    manufacturing_stations_count: 4,
    product_requirements: {
      trading_stations: { LMD: 1, Orundum: 1 },
      manufacturing_stations: { 'Pure Gold': 2, 'Originium Shard': 2 },
    },
    Fiammetta: { enable: true },
    drones: { enable: true, auto: true, order: 'pre', targets: ['LMD', 'Pure Gold', 'LMD'] },
  },
  '252': {
    layout: '2-5-2',
    desc: copy.domain.lib_config_039,
    schedule_mode: 'maa',
    dormitory_rule: 'fixed',
    trading_stations_count: 2,
    manufacturing_stations_count: 5,
    trading_station_levels: [...RIGHT_FULL_252_LEVELS['252'].trading],
    manufacturing_station_levels: [...RIGHT_FULL_252_LEVELS['252'].manufacturing],
    product_requirements: {
      trading_stations: { LMD: 2 },
      manufacturing_stations: { 'Pure Gold': 2, 'Battle Record': 3 },
    },
    Fiammetta: { enable: true },
    drones: { enable: true, auto: true, order: 'pre', targets: ['LMD', 'Pure Gold', 'Battle Record'] },
  },
  '252-full': {
    layout: '2-5-2',
    desc: copy.domain.lib_config_042,
    schedule_mode: 'maa',
    dormitory_rule: 'fixed',
    trading_stations_count: 2,
    manufacturing_stations_count: 5,
    trading_station_levels: [...FULL_BLOOD_252_LEVELS.trading],
    manufacturing_station_levels: [...FULL_BLOOD_252_LEVELS.manufacturing],
    product_requirements: {
      trading_stations: { LMD: 2 },
      manufacturing_stations: { 'Pure Gold': 2, 'Battle Record': 3 },
    },
    Fiammetta: { enable: true },
    drones: { enable: true, auto: true, order: 'pre', targets: ['LMD', 'Pure Gold', 'Battle Record'] },
  },
  '252-1': {
    layout: '2-5-2',
    desc: copy.domain.lib_config_040,
    schedule_mode: 'maa',
    dormitory_rule: 'fixed',
    trading_stations_count: 2,
    manufacturing_stations_count: 5,
    trading_station_levels: [...RIGHT_FULL_252_LEVELS['252-1'].trading],
    manufacturing_station_levels: [...RIGHT_FULL_252_LEVELS['252-1'].manufacturing],
    product_requirements: {
      trading_stations: { LMD: 2 },
      manufacturing_stations: { 'Pure Gold': 2, 'Battle Record': 3 },
    },
    Fiammetta: { enable: true },
    drones: { enable: true, auto: true, order: 'pre', targets: ['LMD', 'Pure Gold', 'Battle Record'] },
  },
  '333-lmd': {
    layout: '3-3-3',
    desc: copy.domain.lib_config_041,
    schedule_mode: 'maa',
    dormitory_rule: 'fixed',
    trading_stations_count: 3,
    manufacturing_stations_count: 3,
    product_requirements: {
      trading_stations: { LMD: 3 },
      manufacturing_stations: { 'Pure Gold': 3 },
    },
    Fiammetta: { enable: true },
    drones: { enable: true, auto: true, order: 'pre', targets: ['LMD', 'Pure Gold', 'LMD'] },
  },
  '333': {
    layout: '3-3-3',
    desc: copy.domain.lib_config_018,
    schedule_mode: 'maa',
    dormitory_rule: 'fixed',
    trading_stations_count: 3,
    manufacturing_stations_count: 3,
    product_requirements: {
      trading_stations: { LMD: 2, Orundum: 1 },
      manufacturing_stations: { 'Pure Gold': 2, 'Originium Shard': 1 },
    },
    Fiammetta: { enable: true },
    drones: { enable: true, auto: true, order: 'pre', targets: ['LMD', 'Pure Gold', 'LMD'] },
  },
}

export function presetMatches(config: LicenseConfig, preset: LicenseConfig): boolean {
  const arraysMatch = (actual: number[] | undefined, expected: number[] | undefined) =>
    !actual && !expected || actual?.length === expected?.length && actual?.every((value, index) => value === expected?.[index]) === true
  const countsMatch = (actual: Record<string, number>, expected: Record<string, number>) =>
    [...new Set([...Object.keys(actual), ...Object.keys(expected)])].every((key) => (actual[key] ?? 0) === (expected[key] ?? 0))
  return config.station_products === undefined && preset.station_products === undefined
    && config.layout === preset.layout
    && config.trading_stations_count === preset.trading_stations_count
    && config.manufacturing_stations_count === preset.manufacturing_stations_count
    && arraysMatch(config.trading_station_levels, preset.trading_station_levels)
    && arraysMatch(config.manufacturing_station_levels, preset.manufacturing_station_levels)
    && countsMatch(config.product_requirements.trading_stations, preset.product_requirements.trading_stations)
    && countsMatch(config.product_requirements.manufacturing_stations, preset.product_requirements.manufacturing_stations)
}

export function cloneConfig(config: LicenseConfig): LicenseConfig {
  return JSON.parse(JSON.stringify(config)) as LicenseConfig
}

export function normalizeScheduleMode(mode: unknown): 'maa' | 'rotation' | 'variable' {
  const modeText = String(mode ?? 'maa').trim().toLowerCase()
  if (['rotation', 'rotate', 'game_rotation', 'in_game_rotation', copy.domain.lib_config_019, copy.domain.lib_config_020, copy.domain.lib_config_021].includes(modeText)) {
    return 'rotation'
  }
  if (['variable', 'variable_shift', 'variable-shift', 'variable_shift_schedule', copy.domain.lib_config_022, copy.domain.lib_config_023, copy.domain.lib_config_024].includes(modeText)) {
    return 'variable'
  }
  return 'maa'
}

export function isVariableShiftScheduleEnabled(config: Pick<LicenseConfig, 'schedule_mode' | 'variable_shift_schedule'>): boolean {
  return normalizeScheduleMode(config.schedule_mode) === 'variable'
    || config.variable_shift_schedule?.enable === true
    || config.variable_shift_schedule?.enabled === true
}

export function normalizeDormitoryRule(rule: unknown): DormitoryRule {
  const ruleText = String(rule ?? 'fixed').trim().toLowerCase()
  if (['maa_pure_autofill', 'maa-pure-autofill', 'pure_autofill', 'pure-autofill', copy.domain.lib_config_037, copy.domain.lib_config_038].includes(ruleText)) {
    return 'maa_pure_autofill'
  }
  return ['maa_autofill', 'maa-autofill', 'autofill', 'auto', copy.domain.lib_config_025, copy.domain.lib_config_026].includes(ruleText)
    ? 'maa_autofill'
    : 'fixed'
}

export function parseShiftHours(value: unknown): number[] | null {
  const items = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[-,，、\s]+/).filter(Boolean)
      : null
  if (!items) return null
  const hours = items.map((item) => Number(item))
  if (hours.length === 0 || hours.length > MAX_MAA_SHIFT_COUNT) return null
  if (hours.some((hour) => !Number.isFinite(hour) || hour <= 0)) return null
  return hours
    .map((hour) => Math.round(hour * 100) / 100)
    .sort((left, right) => right - left)
}

export function isValidShiftHours(hours: number[]): boolean {
  if (hours.length < MIN_MAA_SHIFT_COUNT || hours.length > MAX_MAA_SHIFT_COUNT) return false
  const total = hours.reduce((sum, hour) => sum + hour, 0)
  if (Math.abs(total - 24) <= 0.0001) return true
  const fixedInterval = hours.every((hour) => Math.abs(hour - hours[0]!) <= 0.0001)
  return fixedInterval && FIXED_MAA_SHIFT_INTERVALS.some((interval) => Math.abs(hours[0]! - interval) <= 0.0001)
}

export function isFiammettaShiftHoursSupported(value: unknown): boolean {
  const hours = parseShiftHours(value)
  if (!hours || hours.length !== 3) return false
  const total = hours.reduce((sum, hour) => sum + hour, 0)
  if (hours.every((hour) => Math.abs(hour - 12) <= 0.0001)) return true
  return Math.abs(total - 24) <= 0.0001 && (
    Math.abs(Math.max(...hours) - 12) <= 0.0001 || hours.every((hour) => Math.abs(hour - 8) <= 0.0001)
  )
}

function sumCounts(counts: Record<string, number> | undefined): number {
  return Object.values(counts ?? {}).reduce((sum, value) => sum + (Number.isFinite(value) ? value : 0), 0)
}

function levelsMatch(actual: number[] | undefined, expected: readonly number[]): boolean {
  return Array.isArray(actual) && actual.length === expected.length && actual.every((level, index) => level === expected[index])
}

export function getRightFull252Variant(config: Pick<LicenseConfig, 'trading_stations_count' | 'manufacturing_stations_count' | 'trading_station_levels' | 'manufacturing_station_levels'>): '252' | '252-1' | null {
  if (config.trading_stations_count !== 2 || config.manufacturing_stations_count !== 5) return null
  if (levelsMatch(config.trading_station_levels, RIGHT_FULL_252_LEVELS['252'].trading)
    && levelsMatch(config.manufacturing_station_levels, RIGHT_FULL_252_LEVELS['252'].manufacturing)) return '252'
  if (levelsMatch(config.trading_station_levels, RIGHT_FULL_252_LEVELS['252-1'].trading)
    && levelsMatch(config.manufacturing_station_levels, RIGHT_FULL_252_LEVELS['252-1'].manufacturing)) return '252-1'
  return null
}

export function isFullBlood252Config(config: Pick<LicenseConfig, 'layout' | 'trading_stations_count' | 'manufacturing_stations_count' | 'trading_station_levels' | 'manufacturing_station_levels'>): boolean {
  return String(config.layout ?? '').replace(/-/g, '') === '252'
    && config.trading_stations_count === 2
    && config.manufacturing_stations_count === 5
    && levelsMatch(config.trading_station_levels, FULL_BLOOD_252_LEVELS.trading)
    && levelsMatch(config.manufacturing_station_levels, FULL_BLOOD_252_LEVELS.manufacturing)
}

export function isRightFull252Config(config: Pick<LicenseConfig, 'layout' | 'trading_stations_count' | 'manufacturing_stations_count' | 'trading_station_levels' | 'manufacturing_station_levels'>): boolean {
  return String(config.layout ?? '').replace(/-/g, '') === '252'
    && getRightFull252Variant(config) !== null
}

export function resolveConfigLayout(config: Pick<LicenseConfig, 'trading_stations_count' | 'manufacturing_stations_count' | 'trading_station_levels' | 'manufacturing_station_levels'>): string {
  return getRightFull252Variant(config) !== null
    || (config.trading_stations_count === 2 && config.manufacturing_stations_count === 5
      && levelsMatch(config.trading_station_levels, FULL_BLOOD_252_LEVELS.trading)
      && levelsMatch(config.manufacturing_station_levels, FULL_BLOOD_252_LEVELS.manufacturing))
    ? '2-5-2'
    : `${config.trading_stations_count}-${config.manufacturing_stations_count}-3`
}

type StationProducts = NonNullable<LicenseConfig['station_products']>

export function get252Products(config: LicenseConfig): StationProducts {
  if (config.station_products) return config.station_products
  // Legacy counts use the scheduler's factory order. Only the first trading station is level 3.
  const expand = (counts: Record<string, number>, order: string[]) => order.flatMap(product =>
    Array.from({ length: Math.min(5, counts[product] ?? 0) }, () => product))
  return {
    trading: expand(config.product_requirements.trading_stations, ['Orundum', 'LMD']),
    manufacture: expand(config.product_requirements.manufacturing_stations, ['Pure Gold', 'Originium Shard', 'Battle Record']),
  }
}

export function set252Products(config: LicenseConfig, products: StationProducts): void {
  const counts = (values: string[]) => {
    const result: Record<string, number> = {}
    for (const value of values) result[value] = (result[value] ?? 0) + 1
    return result
  }
  config.station_products = products
  config.product_requirements = { trading_stations: counts(products.trading), manufacturing_stations: counts(products.manufacture) }
  config.allow_product_rebalance = false
  config.auto_balance_source = 'limited_config'
  const variant = getRightFull252Variant(config) ?? '252-full'
  config.desc = copy.domain.custom252(CONFIG_PRESETS[variant].desc)
}

export function valid252Products(config: LicenseConfig): boolean {
  if (config.station_products === undefined && config.trading_stations_count + config.manufacturing_stations_count !== 7 && !['2-5-2', '252'].includes(config.layout)) return true
  // Matching the whole preset fixes power usage, including the right side and dormitories.
  if (!['2-5-2', '252'].includes(config.layout) || (!isRightFull252Config(config) && !isFullBlood252Config(config))) return false
  if (config.station_products !== undefined && (config.allow_product_rebalance || config.auto_balance_source === 'intermediate_inventory')) return false
  const products = stationProductsSchema.safeParse(get252Products(config))
  if (!products.success || products.data.trading.some((product, index) => product === 'Orundum' && config.trading_station_levels?.[index] !== 3)) return false
  const matches = (actual: string[], counts: Record<string, number>, allowed: readonly string[]) =>
    Object.keys(counts).every(product => allowed.includes(product)) &&
    allowed.every(product => (counts[product] ?? 0) === actual.filter(value => value === product).length)
  return matches(products.data.trading, config.product_requirements.trading_stations, TRADING_PRODUCTS)
    && matches(products.data.manufacture, config.product_requirements.manufacturing_stations, MANUFACTURING_PRODUCTS)
}

export function allowsInventoryProductRebalance(config: LicenseConfig, canEditConfig: boolean): boolean {
  if (config.station_products) return false
  return config.allow_product_rebalance ?? (!canEditConfig && config.auto_balance_source !== 'limited_config')
}

export function normalizeDroneAutoStrategy(strategy: string | undefined): 'efficiency' | 'inventory_balance' {
  return ['inventory_balance', 'trading_priority', 'manufacture_product'].includes(strategy ?? '')
    ? 'inventory_balance'
    : 'efficiency'
}

export function normalizeConfig(config: LicenseConfig): LicenseConfig {
  const next = cloneConfig(config)
  delete next.optimization_mode
  if (next.calculation_mode !== 'quick') delete next.calculation_mode
  delete next.optimizer_search
  if (next.Fiammetta) delete next.Fiammetta.candidate_mode
  const parsedShiftHours = parseShiftHours(next.shift_hours)
  next.product_requirements = {
    trading_stations: { ...(next.product_requirements?.trading_stations ?? {}) },
    manufacturing_stations: { ...(next.product_requirements?.manufacturing_stations ?? {}) },
  }
  next.trading_stations_count = Number.isFinite(next.trading_stations_count) ? next.trading_stations_count : 2
  next.manufacturing_stations_count = Number.isFinite(next.manufacturing_stations_count) ? next.manufacturing_stations_count : 4
  next.schedule_mode = normalizeScheduleMode(next.schedule_mode ?? next.mode)
  next.dormitory_rule = normalizeDormitoryRule(next.dormitory_rule)
  next.shift_hours = parsedShiftHours && isValidShiftHours(parsedShiftHours)
    ? parsedShiftHours
    : [...DEFAULT_SHIFT_HOURS]
  next.layout = next.layout || resolveConfigLayout(next)
  next.desc = next.desc || `${next.layout}${copy.domain.lib_config_027}`
  next.Fiammetta = next.Fiammetta ?? { enable: false }
  if (
    isVariableShiftScheduleEnabled(next) ||
    !isFiammettaShiftHoursSupported(next.shift_hours)
  ) {
    next.Fiammetta = { ...next.Fiammetta, enable: false }
  }
  next.drones = {
    enable: next.drones?.enable ?? false,
    auto: next.drones?.auto ?? false,
    auto_strategy: normalizeDroneAutoStrategy(next.drones?.auto_strategy),
    order: next.drones?.order ?? 'pre',
    targets: Array.isArray(next.drones?.targets) ? next.drones.targets : [],
  }
  next.intermediate_inventory = normalizeIntermediateInventory(next.intermediate_inventory)
  return next
}

export function validateScheduleConfig(config: LicenseConfig): { ok: true } | { ok: false; message: string } {
  if (!hasConfirmedFacilityLayout(config)) {
    return { ok: false, message: copy.common.facilityLayoutRequired }
  }
  return validateConfig(config)
}

export function validateConfig(config: LicenseConfig): { ok: true } | { ok: false; message: string } {
  if (config.facility_layout && !hasConfirmedFacilityLayout(config)) return { ok: false, message: copy.common.facilityLayoutRequired }
  const rotationMode = normalizeScheduleMode(config.schedule_mode) === 'rotation'
  const tradingCount = config.trading_stations_count
  const manufacturingCount = config.manufacturing_stations_count
  const hasFacilityLevels = config.trading_station_levels !== undefined || config.manufacturing_station_levels !== undefined
  if (!Number.isInteger(tradingCount) || !Number.isInteger(manufacturingCount)) {
    return { ok: false, message: copy.domain.lib_config_029 }
  }
  if (tradingCount < 1 || manufacturingCount < 1 || (!isRightFull252Config(config) && !isFullBlood252Config(config) && (tradingCount + manufacturingCount !== 6 || hasFacilityLevels))) {
    return { ok: false, message: copy.domain.lib_config_030 }
  }
  if (!valid252Products(config)) return { ok: false, message: copy.domain.invalid252Products }
  const tradingTotal = sumCounts(config.product_requirements.trading_stations)
  if (tradingTotal !== tradingCount) {
    return { ok: false, message: `${copy.domain.lib_config_031}${tradingTotal}${copy.domain.lib_config_032}${tradingCount}。` }
  }
  const manufacturingTotal = sumCounts(config.product_requirements.manufacturing_stations)
  if (manufacturingTotal !== manufacturingCount) {
    return { ok: false, message: `${copy.domain.lib_config_033}${manufacturingTotal}${copy.domain.lib_config_034}${manufacturingCount}。` }
  }
  const shiftHours = parseShiftHours(config.shift_hours)
  if (!rotationMode && (!shiftHours || !isValidShiftHours(shiftHours))) {
    return { ok: false, message: copy.domain.lib_config_035 }
  }
  if (!rotationMode && config.drones?.enable && !config.drones.auto && (!Array.isArray(config.drones.targets) || config.drones.targets.length === 0)) {
    return { ok: false, message: copy.domain.lib_config_036 }
  }
  return { ok: true }
}

function normalizeIntermediateInventory(value: unknown): Record<IntermediateProduct, number> & { LMD?: number } {
  const source = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const next: Record<IntermediateProduct, number> & { LMD?: number } = {
    'Originium Shard': 0,
    'Pure Gold': 0,
    'Orirock Cube': 0,
    ...(source.LMD !== undefined ? { LMD: 0 } : {}),
  }
  for (const product of Object.keys(next) as Array<IntermediateProduct | 'LMD'>) {
    const count = Number(source[product])
    next[product] = Number.isFinite(count) ? Math.max(0, Math.round(count * 100) / 100) : 0
  }
  return next
}
