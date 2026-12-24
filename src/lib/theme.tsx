import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react'

import { DEFAULT_SITE_FEATURES, type SiteFeatures } from './site-features'
import { useChristmasSeason } from './useChristmasSeason'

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
const CHRISTMAS_STORAGE_KEY = 'maatool-christmas'
const DARK_MODE_QUERY = '(prefers-color-scheme: dark)'

interface ThemeContextValue {
  version: InterfaceVersion
  versions: VersionOption[]
  setVersion: (version: InterfaceVersion) => void
  preference: ThemePreference
  resolvedTheme: ResolvedTheme
  setPreference: (preference: ThemePreference) => void
  christmasSeason: boolean
  christmasEnabled: boolean
  setChristmasEnabled: (enabled: boolean) => void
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

function resolveTheme(preference: ThemePreference, systemPrefersDark: boolean): ResolvedTheme {
  return preference === 'system' ? (systemPrefersDark ? 'dark' : 'light') : preference
}

function applyTheme(theme: ResolvedTheme, root: HTMLElement = document.documentElement) {
  root.classList.toggle('dark', theme === 'dark')
  root.classList.toggle('light', theme === 'light')
  root.style.colorScheme = theme
}

export function ThemeProvider({ children, features = DEFAULT_SITE_FEATURES }: { children: ReactNode; features?: SiteFeatures }) {
  const [preferredVersion, setVersionState] = useState(() => readPreference(VERSION_STORAGE_KEY))
  const versions = useMemo(() => INTERFACE_VERSIONS.filter(({ feature }) => !feature || features[feature]), [features])
  const version = versions.find(option => option.value === preferredVersion)?.value ?? '2.5'
  const [preference, setPreferenceState] = useState<ThemePreference>(() => {
    const value = readPreference(THEME_STORAGE_KEY)
    return isThemePreference(value) ? value : 'system'
  })
  const christmasSeason = useChristmasSeason()
  const [christmasEnabled, setChristmasState] = useState(() => readPreference(CHRISTMAS_STORAGE_KEY) !== 'off')
  const [systemPrefersDark, setSystemPrefersDark] = useState(() => getSystemPrefersDark())
  const resolvedTheme = resolveTheme(preference, systemPrefersDark)

  useLayoutEffect(() => {
    applyTheme(resolvedTheme)
    document.documentElement.dataset.uiVersion = version
  }, [resolvedTheme, version])

  useEffect(() => {
    if (preference !== 'system' || typeof window === 'undefined' || !window.matchMedia) return
    const mediaQuery = window.matchMedia(DARK_MODE_QUERY)
    const handleChange = (event: MediaQueryListEvent) => setSystemPrefersDark(event.matches)
    setSystemPrefersDark(mediaQuery.matches)
    mediaQuery.addEventListener('change', handleChange)
    return () => mediaQuery.removeEventListener('change', handleChange)
  }, [preference])

  const value = useMemo<ThemeContextValue>(() => ({
    preference, resolvedTheme, version, versions, christmasSeason, christmasEnabled: christmasSeason && christmasEnabled,
    setChristmasEnabled(enabled) {
      setChristmasState(enabled)
      savePreference(CHRISTMAS_STORAGE_KEY, enabled ? 'auto' : 'off')
    },
    setPreference(next) {
      setPreferenceState(next)
      savePreference(THEME_STORAGE_KEY, next)
    },
    setVersion(next) {
      if (!versions.some(option => option.value === next)) return
      setVersionState(next)
      savePreference(VERSION_STORAGE_KEY, next)
    },
  }), [preference, resolvedTheme, version, versions, christmasSeason, christmasEnabled])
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
