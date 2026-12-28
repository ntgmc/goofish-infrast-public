import { describe, expect, it } from 'vitest'
import { readSklandFacilityConfig, readSklandFacilityRooms } from './skland-facilities'
import { CONFIG_PRESETS, normalizeConfig, validateScheduleConfig } from '../../src/lib/config'
import { getFacilityIds, hasConfirmedFacilityLayout, SKLAND_PRODUCTION_SLOTS } from '../../src/lib/facility-layout'
import { copy } from '../../src/copy'

function playerInfo() {
  return { data: { building: {
    tradings: [{ slotId: 'slot_25', level: 1, strategy: 'O_GOLD' }, { slotId: 'slot_24', level: 3, strategy: 'O_DIAMOND' }],
    manufactures: [
      { slotId: 'slot_5', level: 2, formulaId: '4' }, { slotId: 'slot_16', level: 3, formulaId: '3' },
      { slotId: 'slot_26', level: 2, formulaId: '4' }, { slotId: 'slot_14', level: 2, formulaId: '13' }, { slotId: 'slot_15', level: 3, formulaId: '14' },
    ],
    powers: [{ slotId: 'slot_7', level: 3 }, { slotId: 'slot_6', level: 3 }],
  } } }
}

describe('Skland facility positions', () => {
  it('orders all nine rooms by game position instead of API array order', () => {
    expect(readSklandFacilityRooms(playerInfo())).toEqual([
      { type: 'trading', level: 3 }, { type: 'trading', level: 1 }, { type: 'manufacture', level: 2 },
      { type: 'manufacture', level: 2 }, { type: 'manufacture', level: 3 }, { type: 'manufacture', level: 3 },
      { type: 'manufacture', level: 2 }, { type: 'power', level: 3 }, { type: 'power', level: 3 },
    ])
  })
  it('imports counts, canonical levels, map positions and actual production together', () => {
    const config = readSklandFacilityConfig(playerInfo())
    expect(config).toMatchObject({ layout: '2-5-2', trading_stations_count: 2, manufacturing_stations_count: 5,
      trading_station_levels: [3, 1], manufacturing_station_levels: [2, 2, 3, 3, 2],
      product_requirements: { trading_stations: { LMD: 1, Orundum: 1 }, manufacturing_stations: { 'Pure Gold': 2, 'Battle Record': 1, 'Originium Shard': 2 } } })
    expect(config.facility_layout).toEqual(['trading_1', 'trading_2', 'manufacture_1', 'manufacture_2', 'manufacture_3', 'manufacture_4', 'manufacture_5', 'power_1', 'power_2'])
    expect(config.station_products).toEqual({ trading: ['Orundum', 'LMD'], manufacture: ['Pure Gold', 'Originium Shard', 'Originium Shard', 'Battle Record', 'Pure Gold'] })
    expect(validateScheduleConfig(normalizeConfig(config))).toEqual({ ok: true })
  })
  it('imports and preserves a three-power map in game order', () => {
    const info = playerInfo()
    const building = info.data.building
    building.tradings.forEach((room) => { room.level = 3 })
    const removed = building.manufactures.shift()!
    building.manufactures.forEach((room) => { room.level = 3 })
    building.powers.push({ slotId: removed.slotId, level: 3 })
    const config = normalizeConfig(readSklandFacilityConfig(info))
    expect(config.layout).toBe('2-4-3')
    expect(config.facility_layout).toEqual(['trading_1', 'trading_2', 'manufacture_1', 'manufacture_2', 'manufacture_3', 'manufacture_4', 'power_1', 'power_2', 'power_3'])
    expect(hasConfirmedFacilityLayout(config)).toBe(true)
    expect(validateScheduleConfig(config)).toEqual({ ok: true })
  })
  it.each(Object.keys(CONFIG_PRESETS))('recognizes the %s preset from production while preserving different room positions', (id) => {
    const preset = CONFIG_PRESETS[id]
    const facilityIds = getFacilityIds(preset).reverse()
    const tradingProducts = Object.entries(preset.product_requirements.trading_stations).flatMap(([product, count]) => Array<string>(count).fill(product))
    const manufacturingProducts = Object.entries(preset.product_requirements.manufacturing_stations).flatMap(([product, count]) => Array<string>(count).fill(product))
    const rooms = facilityIds.map((facility, position) => {
      const [type, number] = facility.split('_')
      const index = Number(number) - 1
      const levels = type === 'trading' ? preset.trading_station_levels : preset.manufacturing_station_levels
      return { type, slotId: SKLAND_PRODUCTION_SLOTS[position], level: type === 'power' ? 3 : levels?.[index] ?? 3,
        strategy: tradingProducts[index] === 'LMD' ? 'O_GOLD' : 'O_DIAMOND',
        formulaId: manufacturingProducts[index] === 'Pure Gold' ? '4' : manufacturingProducts[index] === 'Battle Record' ? '3' : '13' }
    })
    const config = readSklandFacilityConfig({ data: { building: {
      tradings: rooms.filter((room) => room.type === 'trading'),
      manufactures: rooms.filter((room) => room.type === 'manufacture'),
      powers: rooms.filter((room) => room.type === 'power'),
    } } })
    expect(config.desc).toBe(preset.desc)
    expect(config.station_products).toBeUndefined()
    expect(config.product_requirements).toEqual(preset.product_requirements)
    expect(config.facility_layout).not.toEqual(getFacilityIds(preset))
    expect(config.facility_layout?.map((facility) => facility.split('_')[0])).toEqual(facilityIds.map((facility) => facility.split('_')[0]))
    expect(validateScheduleConfig(normalizeConfig(config))).toEqual({ ok: true })
  })
  it('keeps non-preset production separate from a matching room-count and level template', () => {
    expect(readSklandFacilityConfig(playerInfo()).desc).toBe(copy.skland.importedConfig)
  })
  it('rejects unsupported layouts and products instead of guessing a usable configuration', () => {
    const unsupported = playerInfo()
    unsupported.data.building.tradings[0].level = 2
    unsupported.data.building.manufactures[0].level = 1
    expect(() => readSklandFacilityConfig(unsupported)).toThrow('暂不支持')
    for (const id of ['5', '0', '999', '']) {
      const unknown = playerInfo()
      unknown.data.building.manufactures[0].formulaId = id
      expect(() => readSklandFacilityConfig(unknown)).toThrow('生产类型')
      expect(readSklandFacilityRooms(unknown)).toHaveLength(9)
    }
  })
  it('rejects incomplete, duplicate, unknown positions and invalid levels', () => {
    const missing = playerInfo()
    missing.data.building.powers.pop()
    const duplicate = playerInfo()
    duplicate.data.building.powers[0].slotId = 'slot_6'
    const unknown = playerInfo()
    unknown.data.building.powers[0].slotId = 'slot_99'
    const level = playerInfo()
    level.data.building.tradings[0].level = 0
    for (const value of [{}, missing, duplicate, unknown, level]) {
      expect(() => readSklandFacilityRooms(value)).toThrow()
    }
  })
})
