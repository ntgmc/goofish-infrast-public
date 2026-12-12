import { onTestFinished } from 'vitest'
import { ThemeProvider } from '../lib/theme'

export function v3Wrapper(version: '3-alpha' | '3') {
  const key = 'maatool-ui-version'
  window.localStorage.setItem(key, version)
  onTestFinished(() => window.localStorage.removeItem(key))
  return ThemeProvider
}
