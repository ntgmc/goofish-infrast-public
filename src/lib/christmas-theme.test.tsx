// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ChristmasSnow from '../components/ChristmasSnow'
import AppearanceSettings from '../pages/v2/AppearanceSettings'
import { MotionPreferenceProvider } from './motion-preference'
import { ThemeProvider, useOptionalTheme } from './theme'

vi.mock('../pages/v2/useAdminPreviewSession', () => ({ useAdminPreviewSession: () => false }))

const THEME_KEY = 'maatool-theme'
const SKIN_KEY = 'maatool-christmas-skin'
const SKIN_NOTICE_KEY = 'maatool-christmas-skin-notice:2026'
const SNOW_KEY = 'maatool-christmas-snow'
const SNOW_NOTICE_KEY = 'maatool-christmas-snow-notice:2026'
const REDUCE_MOTION_KEY = 'maatool-reduce-motion'

function useSeasonTime(date = new Date(2026, 11, 19, 12, 0, 0)) {
  vi.useFakeTimers()
  vi.setSystemTime(date)
}

function Probe() {
  const theme = useOptionalTheme()
  return <>
    <output aria-label="resolved theme">{theme?.resolvedTheme}</output>
    <output aria-label="christmas skin">{String(theme?.christmasSkin)}</output>
  </>
}

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  window.localStorage.removeItem(THEME_KEY)
  window.localStorage.removeItem(SKIN_KEY)
  window.localStorage.removeItem(SKIN_NOTICE_KEY)
  window.localStorage.removeItem(SNOW_KEY)
  window.localStorage.removeItem(SNOW_NOTICE_KEY)
  window.localStorage.removeItem(REDUCE_MOTION_KEY)
  document.documentElement.className = ''
  delete document.documentElement.dataset.uiVersion
  document.documentElement.style.colorScheme = ''
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  window.localStorage.removeItem(THEME_KEY)
  window.localStorage.removeItem(SKIN_KEY)
  window.localStorage.removeItem(SKIN_NOTICE_KEY)
  window.localStorage.removeItem(SNOW_KEY)
  window.localStorage.removeItem(SNOW_NOTICE_KEY)
  window.localStorage.removeItem(REDUCE_MOTION_KEY)
})

describe('christmas skin window', () => {
  it('applies the christmas skin by default during the season without changing the base theme preference', () => {
    useSeasonTime()
    window.localStorage.setItem(THEME_KEY, 'dark')
    render(<ThemeProvider><Probe /></ThemeProvider>)
    expect(screen.getByLabelText('resolved theme')).toHaveTextContent('dark')
    expect(screen.getByLabelText('christmas skin')).toHaveTextContent('true')
    expect(document.documentElement.classList.contains('christmas')).toBe(true)
    expect(document.documentElement.classList.contains('light')).toBe(true)
    expect(document.documentElement.classList.contains('dark')).toBe(false)
    expect(document.documentElement.style.colorScheme).toBe('light')
    expect(window.localStorage.getItem(THEME_KEY)).toBe('dark')
  })

  it('yields the skin when the base theme is explicitly switched to dark', () => {
    useSeasonTime()
    function Switch() {
      const theme = useOptionalTheme()
      return <button type="button" onClick={() => theme?.setPreference('dark')}>dark</button>
    }
    render(<ThemeProvider><Switch /><Probe /></ThemeProvider>)
    expect(screen.getByLabelText('christmas skin')).toHaveTextContent('true')
    fireEvent.click(screen.getByRole('button', { name: 'dark' }))
    expect(window.localStorage.getItem(THEME_KEY)).toBe('dark')
    expect(window.localStorage.getItem(SKIN_KEY)).toBe('off')
    expect(screen.getByLabelText('christmas skin')).toHaveTextContent('false')
    expect(document.documentElement.classList.contains('christmas')).toBe(false)
    expect(document.documentElement.classList.contains('dark')).toBe(true)
  })

  it('keeps the skin when the base theme is switched to light or system', () => {
    useSeasonTime()
    function Switch({ value }: { value: 'light' | 'system' }) {
      const theme = useOptionalTheme()
      return <button type="button" onClick={() => theme?.setPreference(value)}>{value}</button>
    }
    render(<ThemeProvider><Switch value="light" /><Switch value="system" /><Probe /></ThemeProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'light' }))
    expect(screen.getByLabelText('christmas skin')).toHaveTextContent('true')
    fireEvent.click(screen.getByRole('button', { name: 'system' }))
    expect(screen.getByLabelText('christmas skin')).toHaveTextContent('true')
    expect(window.localStorage.getItem(SKIN_KEY)).toBeNull()
  })

  it('returns to the saved base theme when the skin is turned off', () => {
    useSeasonTime()
    window.localStorage.setItem(THEME_KEY, 'dark')
    function Toggle() {
      const theme = useOptionalTheme()
      return <button type="button" onClick={() => theme?.setChristmasSkin(false)}>skin off</button>
    }
    render(<ThemeProvider><Toggle /><Probe /></ThemeProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'skin off' }))
    expect(window.localStorage.getItem(SKIN_KEY)).toBe('off')
    expect(screen.getByLabelText('christmas skin')).toHaveTextContent('false')
    expect(document.documentElement.classList.contains('christmas')).toBe(false)
    expect(document.documentElement.classList.contains('dark')).toBe(true)
    expect(document.documentElement.classList.contains('light')).toBe(false)
    expect(document.documentElement.style.colorScheme).toBe('dark')
  })

  it.each([
    ['2026-12-31 00:00', new Date(2026, 11, 31, 0, 0, 0)],
    ['2026-11-30 23:59', new Date(2026, 10, 30, 23, 59, 59)],
  ])('does not apply or toggle the skin outside the season (%s)', (_label, date) => {
    useSeasonTime(date)
    window.localStorage.setItem(THEME_KEY, 'light')
    function Toggle() {
      const theme = useOptionalTheme()
      return <button type="button" onClick={() => theme?.setChristmasSkin(true)}>skin on</button>
    }
    render(<ThemeProvider><Toggle /><Probe /></ThemeProvider>)
    expect(screen.getByLabelText('christmas skin')).toHaveTextContent('false')
    expect(document.documentElement.classList.contains('christmas')).toBe(false)
    expect(document.documentElement.classList.contains('light')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'skin on' }))
    expect(window.localStorage.getItem(SKIN_KEY)).toBeNull()
    expect(screen.getByLabelText('christmas skin')).toHaveTextContent('false')
  })
})

describe('christmas skin switch in appearance settings', () => {
  it('turns the skin on and off from the appearance settings during the season', () => {
    useSeasonTime()
    render(<ThemeProvider><AppearanceSettings /></ThemeProvider>)
    const toggle = screen.getByRole('switch', { name: '圣诞皮肤' })
    expect(toggle).toBeChecked()
    expect(screen.getByText(/12 月 1 日至 30 日套用白雪与红色点缀的圣诞皮肤/)).toBeInTheDocument()
    fireEvent.click(toggle)
    expect(window.localStorage.getItem(SKIN_KEY)).toBe('off')
    expect(toggle).not.toBeChecked()
    expect(document.documentElement.classList.contains('christmas')).toBe(false)
    fireEvent.click(toggle)
    expect(window.localStorage.getItem(SKIN_KEY)).toBe('on')
    expect(toggle).toBeChecked()
    expect(document.documentElement.classList.contains('christmas')).toBe(true)
  })

  it('hides the skin switch outside the season', () => {
    useSeasonTime(new Date(2026, 11, 31, 0, 0, 0))
    render(<ThemeProvider><AppearanceSettings /></ThemeProvider>)
    expect(screen.queryByRole('switch', { name: '圣诞皮肤' })).not.toBeInTheDocument()
  })
})

function mountSite() {
  return render(
    <MotionPreferenceProvider>
      <ThemeProvider>
        <ChristmasSnow />
      </ThemeProvider>
    </MotionPreferenceProvider>,
  )
}

describe('christmas skin toast', () => {
  it('shows its own one-time toast even when the snowfall is not playing', () => {
    useSeasonTime()
    // 飘雪被精简动画禁用，皮肤仍然生效，提示只来自皮肤并单独记录。
    window.localStorage.setItem(REDUCE_MOTION_KEY, 'reduced')
    const first = mountSite()
    expect(first.container.querySelectorAll('canvas.christmas-snow')).toHaveLength(0)
    expect(screen.getAllByRole('status')).toHaveLength(1)
    expect(screen.getByRole('status')).toHaveTextContent('圣诞皮肤已开启，可在左下角「外观与动画」中关闭。')
    expect(window.localStorage.getItem(SKIN_NOTICE_KEY)).toBe('seen')
    expect(window.localStorage.getItem(SNOW_NOTICE_KEY)).toBeNull()
    first.unmount()

    mountSite()
    expect(screen.queryByText(/圣诞皮肤已开启/)).not.toBeInTheDocument()
  })

  it('can be dismissed early and hides itself after nine seconds otherwise', () => {
    useSeasonTime()
    // 只保留皮肤提示，验证它自己的关闭按钮与计时。
    window.localStorage.setItem(REDUCE_MOTION_KEY, 'reduced')
    const page = mountSite()
    fireEvent.click(screen.getByRole('button', { name: '关闭提示' }))
    expect(screen.queryByText(/圣诞皮肤已开启/)).not.toBeInTheDocument()
    page.unmount()

    window.localStorage.removeItem(SKIN_NOTICE_KEY)
    mountSite()
    expect(screen.getByText(/圣诞皮肤已开启/)).toBeInTheDocument()
    act(() => { vi.advanceTimersByTime(9000) })
    expect(screen.queryByText(/圣诞皮肤已开启/)).not.toBeInTheDocument()
  })

  it('shows both toasts separately when snow and skin are both active', () => {
    useSeasonTime()
    const page = mountSite()
    const statuses = screen.getAllByRole('status')
    expect(statuses).toHaveLength(2)
    expect(statuses.map((node) => node.textContent)).toEqual([
      expect.stringContaining('圣诞飘雪已开启，可在左下角「外观与动画」中关闭。'),
      expect.stringContaining('圣诞皮肤已开启，可在左下角「外观与动画」中关闭。'),
    ])
    expect(page.container.querySelectorAll('canvas.christmas-snow')).toHaveLength(2)
    expect(window.localStorage.getItem(SNOW_NOTICE_KEY)).toBe('seen')
    expect(window.localStorage.getItem(SKIN_NOTICE_KEY)).toBe('seen')
  })

  it('does not show the skin toast when the skin is turned off or outside the season', () => {
    useSeasonTime()
    window.localStorage.setItem(SKIN_KEY, 'off')
    window.localStorage.setItem(REDUCE_MOTION_KEY, 'reduced')
    const page = mountSite()
    expect(screen.queryByText(/圣诞皮肤已开启/)).not.toBeInTheDocument()
    expect(window.localStorage.getItem(SKIN_NOTICE_KEY)).toBeNull()
    page.unmount()

    useSeasonTime(new Date(2026, 11, 31, 0, 0, 0))
    window.localStorage.removeItem(SKIN_KEY)
    mountSite()
    expect(screen.queryByText(/圣诞皮肤已开启/)).not.toBeInTheDocument()
    expect(window.localStorage.getItem(SKIN_NOTICE_KEY)).toBeNull()
  })
})
