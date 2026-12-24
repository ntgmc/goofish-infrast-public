import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { expect, it } from 'vitest'

const script = readFileSync(new URL('../../public/theme-init.js', import.meta.url), 'utf8')

function stubDate(month: number, day: number) {
  return function FakeDate() {
    return { getMonth: () => month, getDate: () => day }
  }
}

function runInit(options: { version?: string | null; theme?: string | null; skin?: string | null; month?: number; day?: number; storage?: boolean }) {
  const classes = new Set<string>()
  const root = { classList: classes, dataset: {} as Record<string, unknown>, style: {} as Record<string, unknown> }
  const stored = new Map<string, string | null | undefined>([
    ['maatool-ui-version', options.version],
    ['maatool-theme', options.theme],
    ['maatool-christmas-skin', options.skin],
  ])
  runInNewContext(script, {
    Date: stubDate(options.month ?? 11, options.day ?? 19),
    document: { documentElement: root },
    matchMedia: () => ({ matches: true }),
    localStorage: {
      getItem(key: string) {
        if (options.storage === false) throw new Error('Storage unavailable')
        return stored.get(key)
      },
    },
  })
  return { classes, root }
}

it.each([
  ['2.5', 'light', ['light'], 'light'],
  ['3-alpha', 'dark', ['dark'], 'dark'],
  ['3', 'dark', ['dark'], 'dark'],
  ['unknown', 'system', ['dark'], 'dark'],
  [null, null, ['dark'], 'dark'],
  [undefined, undefined, ['dark'], 'dark'],
])('defers version %s and applies theme %s before feature access is known', (version, theme, expectedClasses, expectedColorScheme) => {
  const { classes, root } = runInit({ version, theme, skin: 'off', storage: version !== undefined })
  expect(root.dataset).toEqual({ uiVersion: '2.5' })
  expect(root.style).toEqual({ colorScheme: expectedColorScheme })
  expect(classes).toEqual(new Set(expectedClasses))
})

it.each([
  [11, 19, undefined, ['light', 'christmas'], 'light'],
  [11, 19, null, ['light', 'christmas'], 'light'],
  [11, 19, 'on', ['light', 'christmas'], 'light'],
  [10, 30, undefined, ['dark'], 'dark'],
  [11, 31, undefined, ['dark'], 'dark'],
  [0, 1, undefined, ['dark'], 'dark'],
  [11, 19, 'off', ['dark'], 'dark'],
])('applies the christmas skin only during the season by default (month %s, day %s, skin %s)', (month, day, skin, expectedClasses, expectedColorScheme) => {
  const { classes, root } = runInit({ version: '2.5', theme: 'dark', skin, month, day })
  expect(root.dataset).toEqual({ uiVersion: '2.5' })
  expect(root.style).toEqual({ colorScheme: expectedColorScheme })
  expect(classes).toEqual(new Set(expectedClasses))
})
