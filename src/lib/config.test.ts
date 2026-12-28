import { describe, expect, it } from 'vitest'
import { CONFIG_PRESETS, getRightFull252Variant, isFullBlood252Config, isRightFull252Config, normalizeConfig, normalizeDormitoryRule, parseShiftHours, resolveConfigLayout, validateConfig, validateScheduleConfig } from './config'
import { licenseConfigSchema } from './workspace-validation'
import { getFacilityIds } from './facility-layout'
import { formatPlanName } from './workspace-history'

describe('preset configs', () => {
  it('defines 333 pure LMD with three LMD trading stations and three Pure Gold factories', () => {
    const config = normalizeConfig(CONFIG_PRESETS['333-lmd'])

    expect(config).toMatchObject({
      layout: '3-3-3',
      desc: '333 纯钱流',
      trading_stations_count: 3,
      manufacturing_stations_count: 3,
      product_requirements: {
        trading_stations: { LMD: 3 },
        manufacturing_stations: { 'Pure Gold': 3 },
      },
    })
    expect(licenseConfigSchema.safeParse(config).success).toBe(true)
    expect(validateConfig(config)).toEqual({ ok: true })
  })
})

describe('layout normalization', () => {
  it('preserves quick calculation through persistence and validates its public values', () => {
    const config = normalizeConfig({ ...CONFIG_PRESETS['243'], calculation_mode: 'quick' })
    expect(config.calculation_mode).toBe('quick')
    expect(licenseConfigSchema.parse(JSON.parse(JSON.stringify(config))).calculation_mode).toBe('quick')
    expect(normalizeConfig({ ...config, calculation_mode: 'standard' }).calculation_mode).toBeUndefined()
    expect(licenseConfigSchema.safeParse({ ...config, calculation_mode: 'unsafe' }).success).toBe(false)
  })

  it.each(Object.keys(CONFIG_PRESETS))('requires and preserves a map matching %s facility counts', (id) => {
    const config = normalizeConfig(CONFIG_PRESETS[id])
    expect(validateConfig(config)).toEqual({ ok: true })
    expect(validateScheduleConfig(config).ok).toBe(false)
    config.facility_layout = getFacilityIds(config).reverse()
    const saved = licenseConfigSchema.parse(normalizeConfig(config))
    expect(saved.facility_layout).toEqual(config.facility_layout)
    expect(validateScheduleConfig(saved)).toEqual({ ok: true })
    expect(licenseConfigSchema.safeParse({ ...saved, facility_layout: getFacilityIds(CONFIG_PRESETS[config.trading_stations_count === 3 ? '243' : '333']) }).success).toBe(false)
    expect(licenseConfigSchema.safeParse({ ...saved, facility_layout: Array(9).fill('trading_1') }).success).toBe(false)
  })
  it('accepts both right-full 252 variants and full-blood 252', () => {
    for (const [variant, legacy, label] of [['252', '右满252（经验多）', '右满252（B）'], ['252-1', '右满252（赤金多）', '右满252（A）']] as const) {
      const config = normalizeConfig(CONFIG_PRESETS[variant])
      expect(config.desc).toBe(label)
      expect(formatPlanName({ ...config, desc: legacy })).toBe(label)
      expect(resolveConfigLayout(config)).toBe('2-5-2')
      expect(getRightFull252Variant(config)).toBe(variant)
      expect(isRightFull252Config(config)).toBe(true)
      expect(licenseConfigSchema.safeParse(config).success).toBe(true)
      expect(validateConfig(config)).toEqual({ ok: true })
    }

    const fullBlood = normalizeConfig(CONFIG_PRESETS['252-full'])
    expect(isFullBlood252Config(fullBlood)).toBe(true)
    expect(isRightFull252Config(fullBlood)).toBe(false)
    expect(getRightFull252Variant(fullBlood)).toBeNull()
    expect(resolveConfigLayout(fullBlood)).toBe('2-5-2')
    expect(licenseConfigSchema.safeParse(fullBlood).success).toBe(true)
    expect(validateConfig(fullBlood)).toEqual({ ok: true })
    expect(fullBlood.product_requirements.manufacturing_stations).toEqual({ 'Pure Gold': 2, 'Battle Record': 3 })
    expect(validateConfig(normalizeConfig({
      ...CONFIG_PRESETS['252-1'],
      manufacturing_station_levels: [3, 3, 3, 3, 3],
    }))).toEqual({ ok: true })

    expect(validateConfig({
      ...CONFIG_PRESETS['243'],
      trading_station_levels: [3, 2],
    })).toEqual({
      ok: false,
      message: '当前支持 3 发电站布局、右满252和满血252；其他 2 发电站布局尚未开放。',
    })
  })

  it('removes internal optimizer policy restored from history', () => {
    const config = normalizeConfig({
      ...CONFIG_PRESETS['243'],
      optimization_mode: 'fast',
      optimizer_search: { optimization_mode: 'fast', beam: true },
      Fiammetta: { enable: true, candidate_mode: 'fast' },
    })

    expect(config.optimization_mode).toBeUndefined()
    expect(config.optimizer_search).toBeUndefined()
    expect(config.Fiammetta?.candidate_mode).toBeUndefined()
  })
})

describe('dormitory rule normalization', () => {
  it('uses fixed dormitories for new presets while preserving explicit autofill', () => {
    expect(Object.values(CONFIG_PRESETS).every((preset) => preset.dormitory_rule === 'fixed')).toBe(true)
    expect(normalizeDormitoryRule(undefined)).toBe('fixed')
    expect(normalizeDormitoryRule('自动填满')).toBe('maa_autofill')
  })

  it.each(['maa_pure_autofill', 'maa-pure-autofill', 'pure_autofill', '纯自动填满'])(
    'normalizes %s without disabling Fiammetta',
    (rule) => {
      const config = normalizeConfig({
        ...CONFIG_PRESETS['243'],
        dormitory_rule: rule,
        Fiammetta: { enable: true },
      })
      expect(config.dormitory_rule).toBe('maa_pure_autofill')
      expect(config.Fiammetta?.enable).toBe(true)
    },
  )
})

describe('shift hour normalization', () => {
  it.each([
    [6, 6, 6, 6],
    [8, 8, 8],
    [12, 12, 12],
    [24, 24, 24],
    [12, 6, 6],
  ])('preserves supported MAA patterns', (...hours) => {
    const config = normalizeConfig({ ...CONFIG_PRESETS['243'], shift_hours: hours })
    expect(config.shift_hours).toEqual(hours)
    expect(validateConfig(config)).toEqual({ ok: true })
  })

  it('falls back to 8-8-8 for invalid input', () => {
    const config = normalizeConfig({ ...CONFIG_PRESETS['243'], shift_hours: [7, 7, 7] })
    expect(config.shift_hours).toEqual([8, 8, 8])
    expect(normalizeConfig({ ...CONFIG_PRESETS['243'], shift_hours: [8] }).shift_hours).toEqual([8, 8, 8])
    expect(normalizeConfig({ ...CONFIG_PRESETS['243'], shift_hours: [12, 12] }).shift_hours).toEqual([8, 8, 8])
    expect(validateConfig({ ...CONFIG_PRESETS['243'], shift_hours: [12, 12] })).toEqual({
      ok: false,
      message: 'MAA 排班表需要 3 到 6 班。间隔不同时须覆盖 24 小时，等长间隔支持每 8、12 或 24 小时换班。',
    })
  })

  it('canonicalizes equivalent patterns with the longest high-efficiency shift first', () => {
    expect(parseShiftHours([6, 12, 6])).toEqual([12, 6, 6])
    expect(normalizeConfig({ ...CONFIG_PRESETS['243'], shift_hours: [6, 6, 12] }).shift_hours).toEqual([12, 6, 6])
  })

  it.each([
    [[8, 8, 8], true],
    [[12, 12, 12], true],
    [[6, 6, 6, 6], false],
    [[24, 24, 24], false],
    [[12, 6, 6], true],
  ] as const)('sets Fiammetta availability for %j', (hours, enabled) => {
    const config = normalizeConfig({ ...CONFIG_PRESETS['243'], shift_hours: [...hours] })
    expect(config.Fiammetta?.enable).toBe(enabled)
  })

  it.each([
    { schedule_mode: 'variable' },
    { schedule_mode: 'maa', variable_shift_schedule: { enable: true } },
    { schedule_mode: 'maa', variable_shift_schedule: { enabled: true } },
  ])('disables Fiammetta for automatic variable shifts', (variableConfig) => {
    const config = normalizeConfig({
      ...CONFIG_PRESETS['243'],
      shift_hours: [8, 8, 8],
      ...variableConfig,
    })
    expect(config.Fiammetta?.enable).toBe(false)
  })
})
