import { normalizeDroneAutoStrategy } from '../../src/lib/config'
import type { LicenseConfig } from '../../src/lib/types'
import { getEffectiveProfilePermission, isFreePreviewTrialActive } from '../free-preview-trial'
import { isFreePreviewProfile, type UserGameAccountRecord } from '../storage/user-store'
import { resolveConfigForPermission, resolveFreePreviewConfig, validateConfig } from './license-utils'
import type { IntermediateInventory } from './skland-client'

const DEFAULT_SKLAND_CONFIG: LicenseConfig = {
  layout: '2-4-3',
  desc: '243 均衡流 (2赤金/2经验)',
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
}

export function resolveSklandImportConfig(
  profile: UserGameAccountRecord,
  existingConfig: LicenseConfig | null,
  inventory: IntermediateInventory | undefined,
): { config: LicenseConfig | null; warning?: string } {
  if (!inventory) return { config: null }

  const candidates = [
    ...(existingConfig ? [existingConfig] : []),
    ...(!existingConfig?.station_products ? [DEFAULT_SKLAND_CONFIG] : []),
  ]
  let lastMessage = ''
  for (const candidate of candidates) {
    const next = applyIntermediateInventoryToConfig(cloneConfig(candidate), inventory)
    const configCheck = validateConfig(next)
    if (!configCheck.ok) {
      lastMessage = configCheck.message
      continue
    }
    const permissionCheck = isFreePreviewProfile(profile) && !isFreePreviewTrialActive(profile)
      ? resolveFreePreviewConfig(configCheck.config)
      : resolveConfigForPermission(getEffectiveProfilePermission(profile), configCheck.config)
    if (permissionCheck.ok) return { config: permissionCheck.config }
    lastMessage = permissionCheck.message
  }

  return {
    config: null,
    warning: lastMessage
      ? `森空岛库存已读取，但基建配置未自动保存：${lastMessage}`
      : '森空岛库存已读取，但基建配置未自动保存。',
  }
}

function applyIntermediateInventoryToConfig(config: LicenseConfig, inventory: IntermediateInventory): LicenseConfig {
  config.intermediate_inventory = {
    'Originium Shard': normalizeInventoryCount(inventory['Originium Shard']),
    'Pure Gold': normalizeInventoryCount(inventory['Pure Gold']),
    'Orirock Cube': normalizeInventoryCount(inventory['Orirock Cube']),
    LMD: normalizeInventoryCount(inventory.LMD),
  }
  config.auto_balance_source = config.station_products ? 'limited_config' : 'intermediate_inventory'
  config.drones = {
    ...(config.drones ?? { order: 'pre', targets: [] }),
    enable: true,
    auto: true,
    auto_strategy: normalizeDroneAutoStrategy(config.drones?.auto_strategy ?? 'inventory_balance'),
    auto_target_product: undefined,
    order: config.drones?.order ?? 'pre',
    targets: Array.isArray(config.drones?.targets) ? config.drones.targets : [],
  }
  return config
}

function cloneConfig(config: LicenseConfig): LicenseConfig {
  return JSON.parse(JSON.stringify(config)) as LicenseConfig
}

function normalizeInventoryCount(value: unknown): number {
  const count = Number(value)
  return Number.isFinite(count) ? Math.max(0, Math.round(count * 100) / 100) : 0
}
