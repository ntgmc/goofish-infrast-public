// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ChristmasSnow from '../components/ChristmasSnow'
import AppearanceSettings from '../pages/v2/AppearanceSettings'
import { isChristmasSnowSeason } from './christmas-snow'
import { MotionPreferenceProvider } from './motion-preference'

vi.mock('../pages/v2/useAdminPreviewSession', () => ({ useAdminPreviewSession: () => false }))

const STORAGE_KEY = 'maatool-christmas-snow'
const SPEED_KEY = 'maatool-christmas-snow-speed'
const NOTICE_KEY = 'maatool-christmas-snow-notice:2026'

function useSeasonTime(date = new Date(2026, 11, 19, 12, 0, 0)) {
  vi.useFakeTimers()
  vi.setSystemTime(date)
}

function mountChristmas() {
  return render(<MotionPreferenceProvider><ChristmasSnow /></MotionPreferenceProvider>)
}

function mountSettings() {
  return render(<MotionPreferenceProvider><AppearanceSettings /><ChristmasSnow /></MotionPreferenceProvider>)
}

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  window.localStorage.removeItem(STORAGE_KEY)
  window.localStorage.removeItem(SPEED_KEY)
  window.localStorage.removeItem(NOTICE_KEY)
  window.localStorage.removeItem('maatool-reduce-motion')
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  window.localStorage.removeItem(STORAGE_KEY)
  window.localStorage.removeItem(SPEED_KEY)
  window.localStorage.removeItem(NOTICE_KEY)
  window.localStorage.removeItem('maatool-reduce-motion')
})

describe('isChristmasSnowSeason', () => {
  it.each([
    [new Date(2026, 10, 30, 23, 59, 59), false],
    [new Date(2026, 11, 1, 0, 0, 0), true],
    [new Date(2026, 11, 25, 12, 0, 0), true],
    [new Date(2026, 11, 30, 23, 59, 59), true],
    [new Date(2026, 11, 31, 0, 0, 0), false],
    [new Date(2027, 0, 1, 0, 0, 0), false],
  ])('shows snow from December 1 through December 30 only (%s)', (date, expected) => {
    expect(isChristmasSnowSeason(date)).toBe(expected)
  })
})

describe('ChristmasSnow', () => {
  it('renders both snow layers and shows the one-time notice during the season', () => {
    useSeasonTime()
    const first = mountChristmas()
    expect(first.container.querySelectorAll('canvas.christmas-snow--back')).toHaveLength(1)
    expect(first.container.querySelectorAll('canvas.christmas-snow--front')).toHaveLength(1)
    expect(screen.getByRole('status')).toHaveTextContent('圣诞飘雪已开启，可在左下角「外观与动画」中关闭。')
    expect(window.localStorage.getItem(NOTICE_KEY)).toBe('seen')
    first.unmount()

    mountChristmas()
    expect(document.querySelectorAll('canvas.christmas-snow')).toHaveLength(2)
    expect(screen.queryByText(/圣诞飘雪已开启/)).not.toBeInTheDocument()
  })

  it('keeps the notice dismissed after the toast close button is used and auto-hides otherwise', () => {
    useSeasonTime()
    const page = mountChristmas()
    fireEvent.click(screen.getByRole('button', { name: '关闭提示' }))
    expect(screen.queryByText(/圣诞飘雪已开启/)).not.toBeInTheDocument()
    page.unmount()

    window.localStorage.removeItem(NOTICE_KEY)
    mountChristmas()
    expect(screen.getByText(/圣诞飘雪已开启/)).toBeInTheDocument()
    act(() => { vi.advanceTimersByTime(9000) })
    expect(screen.queryByText(/圣诞飘雪已开启/)).not.toBeInTheDocument()
  })

  it('turns the snowfall off and on from the appearance settings switch', () => {
    useSeasonTime()
    const page = mountSettings()
    const toggle = screen.getByRole('switch', { name: '圣诞飘雪' })
    expect(toggle).toBeChecked()

    fireEvent.click(toggle)
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('off')
    expect(toggle).not.toBeChecked()
    expect(page.container.querySelectorAll('canvas.christmas-snow')).toHaveLength(0)
    expect(screen.queryByText(/圣诞飘雪已开启/)).not.toBeInTheDocument()

    fireEvent.click(toggle)
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('on')
    expect(toggle).toBeChecked()
    expect(page.container.querySelectorAll('canvas.christmas-snow')).toHaveLength(2)
    expect(screen.queryByText(/圣诞飘雪已开启/)).not.toBeInTheDocument()
  })

  it('lets the snowfall speed be chosen and remembers it per browser', () => {
    useSeasonTime()
    const page = mountSettings()
    expect(screen.getByRole('radiogroup', { name: '飘雪速度' })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: '标准' })).toBeChecked()
    fireEvent.click(screen.getByRole('radio', { name: '快' }))
    expect(window.localStorage.getItem(SPEED_KEY)).toBe('fast')
    expect(screen.getByRole('radio', { name: '快' })).toBeChecked()
    page.unmount()

    render(<MotionPreferenceProvider><AppearanceSettings /></MotionPreferenceProvider>)
    expect(screen.getByRole('radio', { name: '快' })).toBeChecked()
    fireEvent.click(screen.getByRole('radio', { name: '慢' }))
    expect(window.localStorage.getItem(SPEED_KEY)).toBe('slow')
    expect(screen.getByRole('radio', { name: '慢' })).toBeChecked()

    fireEvent.click(screen.getByRole('switch', { name: '圣诞飘雪' }))
    expect(screen.getByRole('radio', { name: '慢' })).toBeDisabled()
  })

  it('stays off when animation is reduced and explains why in the settings', () => {
    useSeasonTime()
    window.localStorage.setItem('maatool-reduce-motion', 'reduced')
    const page = mountSettings()
    expect(page.container.querySelectorAll('canvas.christmas-snow')).toHaveLength(0)
    expect(screen.queryByText(/圣诞飘雪已开启/)).not.toBeInTheDocument()
    expect(window.localStorage.getItem(NOTICE_KEY)).toBeNull()
    expect(screen.getByRole('switch', { name: '圣诞飘雪' })).toBeChecked()
    expect(screen.getByText('当前动画效果为精简或关闭，飘雪不会播放；切换为「完整」后生效。')).toBeInTheDocument()
  })

  it('disappears outside the season, including from the appearance settings', () => {
    useSeasonTime(new Date(2026, 11, 31, 0, 0, 0))
    const page = mountSettings()
    expect(page.container.querySelectorAll('canvas.christmas-snow')).toHaveLength(0)
    expect(screen.queryByText(/圣诞飘雪已开启/)).not.toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: '圣诞飘雪' })).not.toBeInTheDocument()
    expect(screen.queryByRole('radiogroup', { name: '飘雪速度' })).not.toBeInTheDocument()
  })
})
