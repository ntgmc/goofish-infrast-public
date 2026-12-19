import { useEffect, useState } from 'react'

const CHRISTMAS_SNOW_STORAGE_KEY = 'maatool-christmas-snow'
const SNOW_NOTICE_STORAGE_KEY = 'maatool-christmas-snow-notice'
const SNOW_CHANGE_EVENT = 'maatool:christmas-snow-change'

/**
 * 圣诞飘雪在 12 月 1 日至 12 月 30 日（本地时间）显示。
 * 圣诞节（12 月 25 日）过后再保留 5 天，12 月 31 日零点起自动结束。
 */
export function isChristmasSnowSeason(now: Date = new Date()): boolean {
  return now.getMonth() === 11 && now.getDate() >= 1 && now.getDate() <= 30
}

function readStoredDisabled(): boolean | null {
  try {
    return window.localStorage.getItem(CHRISTMAS_SNOW_STORAGE_KEY) === 'off'
  } catch {
    return null
  }
}

// Storage can be unavailable (private windows, blocked cookies); keep the latest choice for this visit.
let memoryDisabled: boolean | undefined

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

/** 当前浏览器里是否已经显示过本次活动窗口的首次提示。 */
export function useChristmasSnowDisabled(): boolean {
  const [disabled, setDisabled] = useState(isChristmasSnowDisabled)
  useEffect(() => {
    const sync = () => setDisabled(isChristmasSnowDisabled())
    window.addEventListener(SNOW_CHANGE_EVENT, sync)
    window.addEventListener('storage', sync)
    return () => {
      window.removeEventListener(SNOW_CHANGE_EVENT, sync)
      window.removeEventListener('storage', sync)
    }
  }, [])
  return disabled
}

function noticeKey(now: Date = new Date()): string {
  return `${SNOW_NOTICE_STORAGE_KEY}:${now.getFullYear()}`
}

export function hasSeenChristmasSnowNotice(now: Date = new Date()): boolean {
  try {
    return window.localStorage.getItem(noticeKey(now)) === 'seen'
  } catch {
    return false
  }
}

export function markChristmasSnowNoticeSeen(now: Date = new Date()): void {
  try {
    window.localStorage.setItem(noticeKey(now), 'seen')
  } catch {
    // The notice is still dismissed for this page load through component state.
  }
}
