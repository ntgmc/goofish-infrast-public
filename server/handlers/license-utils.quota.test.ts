import { describe, expect, it } from 'vitest'
import { sanitizeConfigForPublicOptimize } from '../optimization/jobs/http-core'
import { CONFIG_PRESETS } from '../../src/lib/config'
import { getFacilityIds } from '../../src/lib/facility-layout'
import {
  getCdkScenarioQuotaLimit,
  resolveConfigForPermission,
  resolveFreePreviewConfig,
  validateConfig,
  type LegacyProfileCdkRecord,
  type ProfileCdkDuration,
} from './license-utils'

describe('calculation mode survives permission resolution', () => {
  it.each(['free_preview', 'recommended', 'growth', 'advanced', 'metered_advanced', 'ultimate', 'admin'] as const)('%s keeps quick mode without changing other rights', (permission) => {
    const resolve = permission === 'free_preview' ? resolveFreePreviewConfig : resolveConfigForPermission.bind(null, permission)
    for (const preset of Object.values(CONFIG_PRESETS)) {
      const saved = resolve({ ...preset, calculation_mode: 'quick' })
      if (!saved.ok) throw new Error(saved.message)
      const restored = resolve(JSON.parse(JSON.stringify(saved.config)))
      if (!restored.ok) throw new Error(restored.message)
      const quick = sanitizeConfigForPublicOptimize(restored.config, permission)
      const standard = sanitizeConfigForPublicOptimize({ ...restored.config, calculation_mode: 'standard' }, permission)
      expect(quick).toEqual({ ...standard, calculation_mode: 'quick' })
      expect(standard.calculation_mode).toBeUndefined()
    }
  })
})

describe('restricted profile presets', () => {
  it.each(['efficiency', 'inventory_balance'])('preserves the %s automatic drone mode across permission resolution', (strategy) => {
    const config = structuredClone(CONFIG_PRESETS['243'])
    config.drones!.auto_strategy = strategy
    for (const result of [resolveConfigForPermission('recommended', config), resolveFreePreviewConfig(config)]) {
      expect(result).toMatchObject({ ok: true, config: { drones: { auto_strategy: strategy } } })
    }
    config.drones!.auto_target_product = 'Pure Gold'
    expect(resolveFreePreviewConfig(config)).toMatchObject({ ok: false })
  })

  it.each(['maa', 'rotation'])('preserves imported inventory across %s permission resolution and mode changes', (scheduleMode) => {
    const config = {
      ...structuredClone(CONFIG_PRESETS['243']),
      schedule_mode: scheduleMode,
      intermediate_inventory: { 'Originium Shard': 45, 'Pure Gold': 123, 'Orirock Cube': 7658 },
      auto_balance_source: 'intermediate_inventory',
    }
    for (const resolve of [
      resolveConfigForPermission.bind(null, 'recommended'),
      resolveFreePreviewConfig,
    ]) {
      const result = resolve(config)
      expect(result).toMatchObject({ ok: true, config: {
        schedule_mode: scheduleMode,
        intermediate_inventory: config.intermediate_inventory,
        auto_balance_source: 'intermediate_inventory',
      } })
      if (!result.ok) throw new Error(result.message)
      expect(resolve({ ...result.config, schedule_mode: scheduleMode === 'maa' ? 'rotation' : 'maa' }))
        .toMatchObject({ ok: true, config: { intermediate_inventory: config.intermediate_inventory } })
    }
  })

  it.each(['243', '333', '252-full'])('preserves %s facility positions for restricted profiles and free preview', (preset) => {
    const config = {
      ...CONFIG_PRESETS[preset],
      facility_layout: getFacilityIds(CONFIG_PRESETS[preset]).reverse(),
    }
    for (const result of [validateConfig(config), resolveConfigForPermission('recommended', config), resolveFreePreviewConfig(config)]) {
      expect(result).toMatchObject({ ok: true, config: { facility_layout: config.facility_layout } })
    }
    expect(validateConfig({ ...config, facility_layout: Array(9).fill('trading_1') })).toMatchObject({ ok: false })
    expect(validateConfig({ ...config, facility_layout: [...config.facility_layout.slice(1), 'manufacture_6'] })).toMatchObject({ ok: false })
  })
  it('checks the exact 252 template, room assignments and permissions even when counts match a preset', () => {
    const station_products = { trading: ['LMD', 'LMD'], manufacture: ['Battle Record', 'Pure Gold', 'Battle Record', 'Battle Record', 'Pure Gold'] }
    const config = { ...CONFIG_PRESETS['252-1'], station_products }
    expect(validateConfig(config)).toMatchObject({ ok: true, config: { station_products } })
    expect(resolveConfigForPermission('advanced', config)).toMatchObject({ ok: true, config: { station_products } })
    expect(resolveConfigForPermission('recommended', config)).toMatchObject({ ok: false })
    expect(resolveFreePreviewConfig(config)).toMatchObject({ ok: false })
    for (const patch of [
      { layout: '2-4-3' }, { trading_station_levels: [3, 3] }, { manufacturing_station_levels: [3, 3, 3, 2, 2] },
      { manufacturing_stations_count: 4 }, { allow_product_rebalance: true }, { auto_balance_source: 'intermediate_inventory' },
      { station_products: { ...station_products, power: ['LMD'] } },
      { station_products: { ...station_products, trading: ['LMD', 'Orundum'] }, product_requirements: { ...config.product_requirements, trading_stations: { LMD: 1, Orundum: 1 } } },
      ...[['LMD'], ['LMD', 'LMD', 'LMD'], ['Pure Gold', 'LMD'], ['Unknown', 'LMD'], ['Orundum', 'LMD']].map(trading => ({ station_products: { ...station_products, trading } })),
      { product_requirements: { ...config.product_requirements, manufacturing_stations: { 'Pure Gold': 1, 'Battle Record': 4 } } },
      { station_products: undefined, product_requirements: { ...config.product_requirements, manufacturing_stations: { 'LMD': 5 } } },
    ]) expect(validateConfig({ ...config, ...patch }).ok).toBe(false)
  })

  it('accepts full-blood 252 for restricted profiles and free preview', () => {
    const config = CONFIG_PRESETS['252-full']
    for (const result of [
      validateConfig(config),
      resolveConfigForPermission('recommended', config),
      resolveFreePreviewConfig(config),
    ]) {
      expect(result).toMatchObject({
        ok: true,
        config: {
          layout: '2-5-2',
          trading_station_levels: [3, 2],
          manufacturing_station_levels: [3, 3, 3, 3, 3],
          product_requirements: { manufacturing_stations: { 'Pure Gold': 2, 'Battle Record': 3 } },
        },
      })
    }
    expect(validateConfig({ ...config, trading_station_levels: [3, 3] })).toMatchObject({ ok: false })
  })
  it.each([8, 12])('preserves the free-preview %s-hour interval', (hours) => {
    expect(resolveFreePreviewConfig({
      ...CONFIG_PRESETS['243'],
      shift_hours: [hours, hours, hours],
    })).toMatchObject({ ok: true, config: { shift_hours: [hours, hours, hours] } })
  })

  it.each([[24, 24, 24], [12, 6, 6], [8, 8], [6, 6, 6, 6]])('rejects unsupported free-preview intervals %j', (...hours) => {
    expect(resolveFreePreviewConfig({
      ...CONFIG_PRESETS['243'],
      shift_hours: hours,
    })).toMatchObject({ ok: false })
  })

  it('accepts the 333 pure money preset', () => {
    const config = CONFIG_PRESETS['333-lmd']

    expect(resolveConfigForPermission('recommended', config)).toMatchObject({ ok: true })
    expect(resolveFreePreviewConfig(config)).toMatchObject({ ok: true })
  })
})

describe('profile CDK scenario quotas', () => {
  it.each([
    ['month', 1],
    ['half_year', 3],
    ['year', 8],
    ['lifetime', null],
  ] as const)('limits %s cards to the configured successful comparisons', (duration, expected) => {
    expect(getCdkScenarioQuotaLimit(profileCdk(duration))).toBe(expected)
  })

  it('keeps legacy profile CDKs unlimited', () => {
    const record = profileCdk('lifetime')
    delete record.profile_duration
    expect(getCdkScenarioQuotaLimit(record)).toBeNull()
  })
})

function profileCdk(profileDuration: ProfileCdkDuration): LegacyProfileCdkRecord {
  return {
    version: 1,
    code_hash: 'a'.repeat(64),
    status: 'used',
    created_at: '2026-08-09T00:00:00.000Z',
    used_at: '2026-08-09T00:00:00.000Z',
    order_note: null,
    license_order_hash: null,
    operator_count: null,
    config_desc: null,
    permission: 'advanced',
    profile_duration: profileDuration,
  }
}
