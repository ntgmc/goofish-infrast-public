// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { afterEach, expect, it } from 'vitest'
import { routesCopy } from '../copy/zh-CN/routes'

const html = readFileSync('index.html', 'utf8')
const script = readFileSync('public/deployment-refresh.js', 'utf8')

afterEach(() => document.body.replaceChildren())

it.each(['/', '/v2', '/v2/', '/v2?section=settings', '/v2?section=value-clock', '/login', '/admin'])('shows the startup screen only for workspace entries at %s', (path) => {
  const location = new URL(path, 'https://example.test')
  const parsed = new DOMParser().parseFromString(html, 'text/html')
  document.body.append(parsed.getElementById('deployment-refresh')!, parsed.getElementById('root')!)
  runInNewContext(script, { document, location, URLSearchParams, matchMedia: () => ({ matches: false }), localStorage, sessionStorage })
  const screen = document.querySelector('.v2-loading-screen')
  if (['/login', '/admin', '/v2?section=value-clock'].includes(path)) {
    expect(screen).toBeNull()
  } else {
    expect(screen).toHaveTextContent(routesCopy.v2.loading)
    expect(screen?.querySelector('img')).toHaveAttribute('alt', routesCopy.v2.brand)
  }
})
