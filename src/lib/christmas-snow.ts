import { useEffect, useState } from 'react'

const CHRISTMAS_SNOW_STORAGE_KEY = 'maatool-christmas-snow'
const CHRISTMAS_SNOW_SPEED_STORAGE_KEY = 'maatool-christmas-snow-speed'
const SNOW_NOTICE_STORAGE_KEY = 'maatool-christmas-snow-notice'
const SKIN_NOTICE_STORAGE_KEY = 'maatool-christmas-skin-notice'
const SNOW_CHANGE_EVENT = 'maatool:christmas-snow-change'

export type ChristmasSnowSpeed = 'slow' | 'normal' | 'fast'

const SNOW_SPEED_FACTORS: Record<ChristmasSnowSpeed, number> = {
  slow: 0.6,
  normal: 1,
  fast: 1.8,
}

/**
 * 圣诞飘雪在 12 月 1 日至 12 月 30 日（本地时间）显示。
 * 圣诞节（12 月 25 日）过后再保留 5 天，12 月 31 日零点起自动结束。
 */
export function isChristmasSnowSeason(now: Date = new Date()): boolean {
  return now.getMonth() === 11 && now.getDate() >= 1 && now.getDate() <= 30
}

// Storage can be unavailable (private windows, blocked cookies); keep the latest choice for this visit.
let memoryDisabled: boolean | undefined
let memorySpeed: ChristmasSnowSpeed | undefined

function isSnowSpeed(value: string | null): value is ChristmasSnowSpeed {
  return value === 'slow' || value === 'normal' || value === 'fast'
}

function readStoredDisabled(): boolean | null {
  try {
    return window.localStorage.getItem(CHRISTMAS_SNOW_STORAGE_KEY) === 'off'
  } catch {
    return null
  }
}

function isChristmasSnowDisabled(): boolean {
  const stored = readStoredDisabled()
  if (stored !== null) return stored
  return memoryDisabled ?? false
}

export function setChristmasSnowDisabled(disabled: boolean): void {
  memoryDisabled = disabled
  try {
    window.localStorage.setItem(CHRISTMAS_SNOW_STORAGE_KEY, disabled ? 'off' : 'on')
  } catch {
    // The in-memory preference keeps the switch working for this visit.
  }
  window.dispatchEvent(new Event(SNOW_CHANGE_EVENT))
}

/** 当前浏览器保存的飘雪速度，默认「标准」。 */
function getChristmasSnowSpeed(): ChristmasSnowSpeed {
  try {
    const stored = window.localStorage.getItem(CHRISTMAS_SNOW_SPEED_STORAGE_KEY)
    return isSnowSpeed(stored) ? stored : 'normal'
  } catch {
    return memorySpeed ?? 'normal'
  }
}

export function setChristmasSnowSpeed(speed: ChristmasSnowSpeed): void {
  memorySpeed = speed
  try {
    window.localStorage.setItem(CHRISTMAS_SNOW_SPEED_STORAGE_KEY, speed)
  } catch {
    // The in-memory preference keeps the speed working for this visit.
  }
  window.dispatchEvent(new Event(SNOW_CHANGE_EVENT))
}

/** 把速度档位换算成动画倍率，供画布逐帧使用。 */
export function christmasSnowSpeedFactor(speed: ChristmasSnowSpeed): number {
  return SNOW_SPEED_FACTORS[speed]
}

function useSnowPreference<T>(read: () => T): T {
  const [value, setValue] = useState(read)
  useEffect(() => {
    const sync = () => setValue(read())
    window.addEventListener(SNOW_CHANGE_EVENT, sync)
    window.addEventListener('storage', sync)
    return () => {
      window.removeEventListener(SNOW_CHANGE_EVENT, sync)
      window.removeEventListener('storage', sync)
    }
  }, [read])
  return value
}

/** 是否在外观与动画中关闭了圣诞飘雪。 */
export function useChristmasSnowDisabled(): boolean {
  return useSnowPreference(isChristmasSnowDisabled)
}

export function useChristmasSnowSpeed(): ChristmasSnowSpeed {
  return useSnowPreference(getChristmasSnowSpeed)
}

function hasSeenAnnualNotice(storageKey: string, now: Date): boolean {
  try {
    return window.localStorage.getItem(`${storageKey}:${now.getFullYear()}`) === 'seen'
  } catch {
    return false
  }
}

function markAnnualNoticeSeen(storageKey: string, now: Date): void {
  try {
    window.localStorage.setItem(`${storageKey}:${now.getFullYear()}`, 'seen')
  } catch {
    // The notice is still dismissed for this page load through component state.
  }
}

export function hasSeenChristmasSnowNotice(now: Date = new Date()): boolean {
  return hasSeenAnnualNotice(SNOW_NOTICE_STORAGE_KEY, now)
}

export function markChristmasSnowNoticeSeen(now: Date = new Date()): void {
  markAnnualNoticeSeen(SNOW_NOTICE_STORAGE_KEY, now)
}

/** 圣诞皮肤的首次提示独立于飘雪，各自按年记录一次。 */
export function hasSeenChristmasSkinNotice(now: Date = new Date()): boolean {
  return hasSeenAnnualNotice(SKIN_NOTICE_STORAGE_KEY, now)
}

export function markChristmasSkinNoticeSeen(now: Date = new Date()): void {
  markAnnualNoticeSeen(SKIN_NOTICE_STORAGE_KEY, now)
}
