import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react'

import { isChristmasSnowSeason } from './christmas-snow'
import { DEFAULT_SITE_FEATURES, type SiteFeatures } from './site-features'

export type ThemePreference = 'system' | 'light' | 'dark'
export type ResolvedTheme = Exclude<ThemePreference, 'system'>

// Keep the stored '3' value for users who opted into the current (Beta) workspace.
const INTERFACE_VERSIONS = [
  { value: '2.5', feature: null },
  { value: '3-alpha', feature: 'v3_alpha' },
  { value: '3', feature: 'v3_beta' },
] as const
type VersionOption = typeof INTERFACE_VERSIONS[number]
type InterfaceVersion = VersionOption['value']
const VERSION_STORAGE_KEY = 'maatool-ui-version'
const THEME_STORAGE_KEY = 'maatool-theme'
const CHRISTMAS_SKIN_STORAGE_KEY = 'maatool-christmas-skin'
const DARK_MODE_QUERY = '(prefers-color-scheme: dark)'

interface ThemeContextValue {
  version: InterfaceVersion
  versions: VersionOption[]
  setVersion: (version: InterfaceVersion) => void
  preference: ThemePreference
  resolvedTheme: ResolvedTheme
  setPreference: (preference: ThemePreference) => void
  /** 活动期内是否可用圣诞皮肤。 */
  christmasSkinAvailable: boolean
  /** 当前是否套用了圣诞皮肤（只覆盖显示配色，不改动保存的界面主题偏好）。 */
  christmasSkin: boolean
  setChristmasSkin: (enabled: boolean) => void
}

const ThemeContext = createContext<ThemeContextValue | null>(null)

function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'system' || value === 'light' || value === 'dark'
}

function readPreference(key: string) {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

function savePreference(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // The in-memory preference remains usable when storage is unavailable.
  }
}

function readChristmasSkin(): boolean {
  try {
    return window.localStorage.getItem(CHRISTMAS_SKIN_STORAGE_KEY) !== 'off'
  } catch {
    return true
  }
}

function resolveTheme(preference: ThemePreference, systemPrefersDark: boolean): ResolvedTheme {
  return preference === 'system' ? (systemPrefersDark ? 'dark' : 'light') : preference
}

function applyTheme(theme: ResolvedTheme, christmasSkin: boolean, root: HTMLElement = document.documentElement) {
  // 圣诞皮肤是白雪与红色点缀的浅色皮肤，开启时覆盖基础主题的深浅色类。
  root.classList.toggle('christmas', christmasSkin)
  root.classList.toggle('dark', !christmasSkin && theme === 'dark')
  root.classList.toggle('light', christmasSkin || theme === 'light')
  root.style.colorScheme = !christmasSkin && theme === 'dark' ? 'dark' : 'light'
}

export function ThemeProvider({ children, features = DEFAULT_SITE_FEATURES }: { children: ReactNode; features?: SiteFeatures }) {
  const [preferredVersion, setVersionState] = useState(() => readPreference(VERSION_STORAGE_KEY))
  const versions = useMemo(() => INTERFACE_VERSIONS.filter(({ feature }) => !feature || features[feature]), [features])
  const version = versions.find(option => option.value === preferredVersion)?.value ?? '2.5'
  const [preference, setPreferenceState] = useState<ThemePreference>(() => {
    const value = readPreference(THEME_STORAGE_KEY)
    return isThemePreference(value) ? value : 'system'
  })
  // 圣诞皮肤与飘雪同一活动期（12 月 1 日至 30 日），默认开启，可在外观与动画中单独关闭。
  const [christmasSkinAvailable] = useState(() => isChristmasSnowSeason())
  const [christmasSkinEnabled, setChristmasSkinEnabled] = useState(readChristmasSkin)
  const christmasSkin = christmasSkinAvailable && christmasSkinEnabled
  const [systemPrefersDark, setSystemPrefersDark] = useState(() => getSystemPrefersDark())
  const resolvedTheme = resolveTheme(preference, systemPrefersDark)

  useLayoutEffect(() => {
    applyTheme(resolvedTheme, christmasSkin)
    document.documentElement.dataset.uiVersion = version
  }, [resolvedTheme, christmasSkin, version])

  useEffect(() => {
    if (preference !== 'system' || typeof window === 'undefined' || !window.matchMedia) return
    const mediaQuery = window.matchMedia(DARK_MODE_QUERY)
    const handleChange = (event: MediaQueryListEvent) => setSystemPrefersDark(event.matches)
    setSystemPrefersDark(mediaQuery.matches)
    mediaQuery.addEventListener('change', handleChange)
    return () => mediaQuery.removeEventListener('change', handleChange)
  }, [preference])

  const value = useMemo<ThemeContextValue>(() => ({
    preference, resolvedTheme, version, versions, christmasSkin, christmasSkinAvailable,
    setPreference(next) {
      setPreferenceState(next)
      savePreference(THEME_STORAGE_KEY, next)
      // 圣诞皮肤是浅色皮肤，会盖住深色。用户在主题下拉里显式选「深色」时让出皮肤，
      // 否则这个选项点了没反应；皮肤仍可在「外观与动画」里单独重新打开。
      if (next === 'dark' && christmasSkin) {
        setChristmasSkinEnabled(false)
        savePreference(CHRISTMAS_SKIN_STORAGE_KEY, 'off')
      }
    },
    setChristmasSkin(enabled) {
      if (!christmasSkinAvailable) return
      setChristmasSkinEnabled(enabled)
      savePreference(CHRISTMAS_SKIN_STORAGE_KEY, enabled ? 'on' : 'off')
    },
    setVersion(next) {
      if (!versions.some(option => option.value === next)) return
      setVersionState(next)
      savePreference(VERSION_STORAGE_KEY, next)
    },
  }), [preference, resolvedTheme, version, versions, christmasSkin, christmasSkinAvailable])
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}

export function useTheme() {
  const context = useOptionalTheme()
  if (!context) throw new Error('useTheme must be used within ThemeProvider')
  return context
}

export function useOptionalTheme() {
  return useContext(ThemeContext)
}

export function useInterfaceVersion() {
  return useOptionalTheme()?.version ?? '2.5'
}

function getSystemPrefersDark() {
  return typeof window !== 'undefined' && Boolean(window.matchMedia?.(DARK_MODE_QUERY).matches)
}
