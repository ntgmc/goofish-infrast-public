import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { expect, it } from 'vitest'

const script = readFileSync(new URL('../../public/theme-init.js', import.meta.url), 'utf8')

it.each([
  ['2.5', 'light', 'light'],
  ['3-alpha', 'dark', 'dark'],
  ['3', 'dark', 'dark'],
  ['unknown', 'system', 'dark'],
  [null, null, 'dark'],
  [undefined, undefined, 'dark'],
])('defers version %s and applies theme %s before feature access is known', (version, theme, expectedTheme) => {
  const classes = new Set<string>()
  const root = { classList: classes, dataset: {}, style: {} }
  const stored = new Map([['maatool-ui-version', version], ['maatool-theme', theme]])
  runInNewContext(script, {
    document: { documentElement: root },
    matchMedia: () => ({ matches: true }),
    localStorage: { getItem(key: string) {
      if (version === undefined) throw new Error('Storage unavailable')
      return stored.get(key)
    } },
  })
  expect(root.dataset).toEqual({ uiVersion: '2.5' })
  expect(root.style).toEqual({ colorScheme: expectedTheme })
  expect(classes).toEqual(new Set([expectedTheme]))
})
