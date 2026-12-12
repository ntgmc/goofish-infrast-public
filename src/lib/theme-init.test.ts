import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { expect, it } from 'vitest'

const script = readFileSync(new URL('../../public/theme-init.js', import.meta.url), 'utf8')

it.each([
  ['2.5', 'light', '2.5', 'light'],
  ['3-alpha', 'dark', '3-alpha', 'dark'],
  ['3', 'dark', '3', 'dark'],
  ['unknown', 'system', '2.5', 'dark'],
  [null, null, '2.5', 'dark'],
  [undefined, undefined, '2.5', 'dark'],
])('initializes %s and %s before the app renders', (version, theme, expectedVersion, expectedTheme) => {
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
  expect(root.dataset).toEqual({ uiVersion: expectedVersion })
  expect(root.style).toEqual({ colorScheme: expectedTheme })
  expect(classes).toEqual(new Set([expectedTheme]))
})
