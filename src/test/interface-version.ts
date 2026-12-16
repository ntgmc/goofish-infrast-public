import { createElement, type ReactNode } from 'react'
import { DEFAULT_SITE_FEATURES } from '../lib/site-features'
import { onTestFinished } from 'vitest'
import { ThemeProvider } from '../lib/theme'

const features = { ...DEFAULT_SITE_FEATURES, v3_alpha: true, v3_beta: true }

export function V3ThemeProvider({ children }: { children: ReactNode }) {
  return createElement(ThemeProvider, { features, children })
}

export function v3Wrapper(version: '3-alpha' | '3') {
  const key = 'maatool-ui-version'
  window.localStorage.setItem(key, version)
  onTestFinished(() => window.localStorage.removeItem(key))
  return V3ThemeProvider
}
