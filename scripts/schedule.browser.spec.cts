import { readFile, writeFile } from 'node:fs/promises'
import { expect, test as base, type Page } from '@playwright/test'
import { buildMaaExportPayload } from '../server/optimization/jobs/maa-export'
import { APP_BUILD_META } from '../src/lib/build-meta'
import { scheduleOperatorDigest } from '../src/lib/crypto'
import { cloneDefaultPublicContentSettings } from '../src/lib/public-content'
import { computeFeatureAccess, DEFAULT_SITE_FEATURE_SETTINGS } from '../src/lib/site-features'
import { auth, latest, newResult, profile, queued, workspace } from '../src/pages/v2/test-fixtures/generation'
import { SAMPLE_CONFIG, SAMPLE_OPERATORS, SAMPLE_RESULT } from '../src/pages/v2/test-fixtures/sample-252'

const origin = 'https://schedule.test'
const generation = `${origin}/v2?section=generation&profile_id=${profile.id}`
const other = { ...profile, id: 'profile-2', display_name: 'Second' }
const maa = buildMaaExportPayload(SAMPLE_RESULT)
const jobs = '/api/optimization/jobs'
const poll = `${jobs}/${queued.id}`
const detail = `/api/user/results/${latest.id}`
const download = '/api/user/maa-export'
const common = new Map<string, unknown>([
  ['/api/site/features', { ...DEFAULT_SITE_FEATURE_SETTINGS, user_id: profile.user_id,
    access: { ...computeFeatureAccess(DEFAULT_SITE_FEATURE_SETTINGS), ai_schedule_explanation: false } }],
  ['/api/site/public-content', cloneDefaultPublicContentSettings()],
  ['/api/announcement', { banner: null, popups: [] }],
  ['/api/health', { build_meta: APP_BUILD_META }], ['/api/admin/session', { authenticated: false }],
  ['/api/user/behavior-risk/engagement', {}],
  ['/api/user/notifications', { notifications: [], unread_count: 0, next_cursor: null }],
  ['/api/user/inventory', { stacks: [], capacities: [], recent_events: [] }],
  ['/api/user/status', {}], ['/api/status', { status: 'available', components: [] }], ['/api/usage-stats', {}],
])

const test = base.extend<{ api: Awaited<ReturnType<typeof mockApi>> }>({
  api: async ({ page }, use, info) => {
    const api = await mockApi(page)
    await use(api)
    if (info.status !== info.expectedStatus || api.counts.unexpected || api.counts.pageErrors) {
      await writeFile(info.outputPath('requests.json'), JSON.stringify(api.counts, null, 2))
      await page.screenshot({ path: info.outputPath('viewport.png'), mask: [page.locator('input, textarea, .v2-profile-button, .v2-account-profiles')] })
    }
    expect(api.counts).toMatchObject({ unexpected: 0, pageErrors: 0 })
  },
})

async function mockApi(page: Page) {
  const counts = { auth: 0, workspace: 0, submit: 0, list: 0, poll: 0, offline: 0, detail: 0, export: 0, downloads: 0, unexpected: 0, pageErrors: 0,
    requests: [] as string[] }
  const state = { counts, saved: false, offline: false, conflict: false, pendingExport: Promise.resolve() }
  const item = { ...latest, config: SAMPLE_CONFIG, result: newResult,
    operator_digest: await scheduleOperatorDigest(SAMPLE_OPERATORS), match_data_version: APP_BUILD_META.data_version }
  page.on('download', () => counts.downloads++)
  page.on('pageerror', () => counts.pageErrors++)
  await page.context().route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== origin) return route.abort()
    const path = url.pathname
    if (!path.startsWith('/api/')) return route.fulfill({ path: request.isNavigationRequest() ? 'dist/index.html' : `dist${path}` })
    const id = url.searchParams.get('profile_id')
    const method = request.method()
    const reply = (json: unknown, status = 200) => {
      const endpoint = path === poll ? `${jobs}/:id` : path === detail ? '/api/user/results/:id' : path
      counts.requests.push(`${method} ${endpoint} ${status}`)
      return route.fulfill({ status, json })
    }
    if ((path === '/api/auth/me' && method === 'GET') || path === '/api/user/workspace') {
      if (path === '/api/auth/me') counts.auth++
      else counts.workspace++
      if (method === 'PATCH' && state.conflict) return reply({ code: 'config_conflict', error: 'conflict' }, 409)
      const active = id === other.id ? other : profile
      const saved = state.saved && active === profile
      return reply({ ...auth, profiles: [profile, other], active_profile: active, workspace: { ...workspace,
        config: state.conflict ? { ...SAMPLE_CONFIG, calculation_mode: 'quick' } : SAMPLE_CONFIG,
        profile_id: active.id, latest_result: saved ? latest : null, result_history: saved ? [latest] : [] } })
    }
    if (path === jobs && method === 'POST') {
      counts.submit++
      const body = request.postDataJSON()
      if (body.kind !== 'schedule' || body.identity?.profileId !== profile.id) return reply({}, 400)
      return reply({ job: queued }, 202)
    }
    if (path === jobs && method === 'GET') {
      counts.list++
      return reply({ jobs: [], nextCursor: null })
    }
    if (path === poll && method === 'GET' && counts.submit) {
      counts.poll++
      if (state.offline) {
        counts.offline++
        counts.requests.push(`GET ${jobs}/:id offline`)
        return route.abort('internetdisconnected')
      }
      state.saved = true
      return reply({ ...queued, status: 'succeeded', result: newResult, historyResultId: latest.id,
        executionPhase: 'terminal', calculationStage: 'completed', canCancel: false,
        estimate: { ...queued.estimate, phase: 'completed', remainingMs: 0 } })
    }
    if (path === detail && method === 'GET' && state.saved && id === profile.id) {
      counts.detail++
      return reply({ item })
    }
    if (path === download && method === 'POST' && state.saved) {
      counts.export++
      const body = request.postDataJSON()
      if (body.profile_id !== profile.id || body.result_id !== latest.id) return reply({}, 404)
      await state.pendingExport
      return reply({ result: maa, result_id: latest.id, filename: `maa_schedule_${latest.id}.json`, consumed_coupon: false })
    }
    if (common.has(path)) return reply(common.get(path))
    counts.unexpected++
    return route.fulfill({ status: 404, json: {} })
  })
  return state
}

function button(page: Page, name: string) {
  return page.getByRole('button', { name, exact: true })
}

async function submit(page: Page) {
  await page.goto(generation)
  await button(page, '核对基建配置').click()
  await button(page, '确认配置并继续').click()
  await button(page, '生成排班').click()
}

async function exportMaa(page: Page) {
  await button(page, '导出').click()
  await button(page, '下载 MAA JSON').click()
}

test('first schedule downloads all three MAA shifts', async ({ page, api }) => {
  await submit(page)
  const [file] = await Promise.all([page.waitForEvent('download'), exportMaa(page)])
  const content = JSON.parse(await readFile(await file.path(), 'utf8'))
  expect(content.plans.map((plan: typeof maa.plans[number]) => [plan.name, plan.rooms.hire?.[0].operators])).toEqual([
    ['第1班', ['斥罪']], ['第2班', ['艾雅法拉']], ['第3班', ['艾雅法拉']],
  ])
  expect(content).toEqual(maa)
  expect(api.counts).toMatchObject({ submit: 1, export: 1, downloads: 1 })
})

test('matched return opens the saved schedule without computing', async ({ page, api, isMobile }) => {
  api.saved = true
  await page.goto(generation)
  const view = button(page, '查看当前排班')
  if (isMobile) await view.tap()
  else await view.press('Enter')
  await expect(page.getByRole('region', { name: '预计龙门币' })).toContainText('12,345')
  expect(api.counts).toMatchObject({ detail: 1, submit: 0 })
})

test('offline refresh resumes the same job and retains the conflicting draft', async ({ page, api }) => {
  api.offline = true
  await submit(page)
  const reconnecting = page.getByRole('status').filter({ hasText: /^连接恢复中$/ })
  await reconnecting.waitFor()
  // Another tab changed the saved configuration. Restore the submitted mode as a local draft.
  api.conflict = true
  await page.goto(`${generation}&panel=config`)
  await button(page, '完整计算').click()
  const conflict = page.getByRole('alert').filter({ hasText: '本页草稿尚未保存' })
  await conflict.waitFor()
  const failures = api.counts.offline
  await page.reload()
  await expect(conflict).toBeVisible()
  await expect(button(page, '完整计算')).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Escape')
  await reconnecting.waitFor()
  await expect.poll(() => api.counts.offline, { timeout: 12_000 }).toBeGreaterThan(failures)
  api.offline = false
  await expect(button(page, '导出')).toBeVisible({ timeout: 15_000 })
  expect(api.counts.submit).toBe(1)
})

test('Christmas decorations preserve dark mode and leave the profile picker usable on first visit', async ({ page, api }) => {
  api.saved = true
  await page.clock.setFixedTime(new Date('2026-12-25T12:00:00Z'))
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto(generation)
  await expect(page.locator('html')).toHaveClass(/\bdark\b/)
  await expect(page.locator('.v2-christmas-station > span')).toBeVisible()
  await button(page, profile.display_name).click()
  await expect(page.getByRole('button', { name: /Second/ })).toBeVisible()
})

test('the Christmas switch remembers opting out and disappears with the decorations after the season', async ({ page, api, isMobile }) => {
  api.saved = true
  await page.clock.setFixedTime(new Date('2026-12-25T12:00:00Z'))
  await page.goto(generation)
  const station = page.locator('.v2-christmas-station')
  const toggle = page.getByRole('switch', { name: '圣诞主题' })
  async function openAppearance() {
    if (isMobile) await button(page, '展开导航').tap()
    await button(page, '外观与动画').click()
  }
  await openAppearance()
  await expect(toggle).toBeChecked()
  if (isMobile) await toggle.tap()
  else await toggle.press('Space')
  await expect(station).toHaveCount(0)
  await page.reload()
  await openAppearance()
  await expect(toggle).not.toBeChecked()
  await expect(station).toHaveCount(0)
  await toggle.click()
  await expect(station).toHaveCount(1)
  await page.clock.setFixedTime(new Date('2027-01-01T12:00:00Z'))
  await page.evaluate(() => window.dispatchEvent(new Event('pageshow')))
  await expect(toggle).toHaveCount(0)
  await expect(station).toHaveCount(0)
  await expect(page.getByRole('dialog')).toBeVisible()
})

test('switching profiles discards the pending export and allows a new download', async ({ page, api }) => {
  api.saved = true
  await page.goto(`${origin}/v2?profile_id=${other.id}`)
  await button(page, other.display_name).click()
  await page.getByRole('button', { name: /Doctor/ }).click()
  await button(page, profile.display_name).waitFor()
  const gate = Promise.withResolvers<void>()
  api.pendingExport = gate.promise
  await Promise.all([page.waitForRequest(`${origin}${download}`), exportMaa(page)])
  // The profile picker is disabled during export. Back switches profiles within the same document.
  await page.goBack()
  await button(page, other.display_name).waitFor()
  const late = page.waitForResponse(`${origin}${download}`)
  gate.resolve()
  const response = await late
  expect(response.ok()).toBe(true)
  expect(await response.finished()).toBeNull()
  await page.goForward()
  await button(page, profile.display_name).waitFor()
  expect(api.counts.downloads).toBe(0)
  await Promise.all([page.waitForEvent('download'), exportMaa(page)])
  expect(api.counts).toMatchObject({ export: 2, downloads: 1, submit: 0 })
})
