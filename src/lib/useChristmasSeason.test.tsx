// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ThemeProvider, useTheme } from './theme'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  localStorage.removeItem('maatool-christmas')
})

it.each([
  [new Date(2026, 10, 30, 23, 59, 59), true],
  [new Date(2026, 11, 30, 23, 59, 59), false],
] as const)('updates a mounted workspace at local midnight after %s', (date, enabled) => {
  vi.useFakeTimers({ now: date })
  const { result, unmount } = renderHook(useTheme, { wrapper: ThemeProvider })
  expect(result.current).toMatchObject({ christmasSeason: !enabled, christmasEnabled: !enabled })
  act(() => { vi.advanceTimersByTime(1000) })
  expect(result.current).toMatchObject({ christmasSeason: enabled, christmasEnabled: enabled })
  unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('treats a previously saved always-on preference as seasonal', () => {
  vi.useFakeTimers({ now: new Date(2026, 6, 1) })
  localStorage.setItem('maatool-christmas', 'on')
  const { result } = renderHook(useTheme, { wrapper: ThemeProvider })
  expect(result.current.christmasEnabled).toBe(false)
})

it('rechecks the season after sleep and lets users opt out even when storage writes fail', () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 25) })
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Full', 'QuotaExceededError') })
  const { result } = renderHook(useTheme, { wrapper: ThemeProvider })
  expect(result.current.christmasEnabled).toBe(true)
  act(() => result.current.setChristmasEnabled(false))
  expect(result.current).toMatchObject({ christmasSeason: true, christmasEnabled: false })
  vi.setSystemTime(new Date(2027, 0, 1))
  act(() => { window.dispatchEvent(new Event('pageshow')) })
  expect(result.current.christmasSeason).toBe(false)
  vi.setSystemTime(new Date(2027, 11, 1))
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(result.current).toMatchObject({ christmasSeason: true, christmasEnabled: false })
})
