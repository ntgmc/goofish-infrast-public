import { readFile, writeFile } from 'node:fs/promises'
import { expect, test as base, type Page } from '@playwright/test'
import QRCode from 'qrcode'
import { buildMaaExportPayload } from '../server/optimization/jobs/maa-export'
import type { LicenseConfig, OptimizeResult, UserGameAccount } from '../src/lib/types'
import { projectOptimizeResultForCapabilities } from '../src/lib/optimize-result-projection'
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
  ['/api/user/personal-use-declaration', { accepted: true }],
  ['/api/user/inbox', { preferences: { system: true, marketing: true, important_only: false }, reminders: [] }],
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
  const state = { counts, saved: false, offline: false, conflict: false, pendingExport: Promise.resolve(),
    signedIn: true, account: { ...profile } as UserGameAccount, config: SAMPLE_CONFIG as LicenseConfig,
    submissions: [] as { config: LicenseConfig; includeUpgradeSuggestions: boolean }[], result: newResult as OptimizeResult,
    submissionKeys: new Set<string>(), historyMatch: true, coupon: false }
  const settings = { ...DEFAULT_SITE_FEATURE_SETTINGS, features: { ...DEFAULT_SITE_FEATURE_SETTINGS.features, v3_alpha: true, v3_beta: true } }
  const item = { ...latest, config: SAMPLE_CONFIG, result: newResult as OptimizeResult,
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
    if (path === '/api/site/features') return reply({ ...settings, user_id: state.signedIn ? profile.user_id : null,
      access: { ...computeFeatureAccess(settings), ai_schedule_explanation: false } })
    if (path === '/api/user/inventory' && state.coupon) return reply({ stacks: [{ item: { code: 'training_diagnosis_coupon' }, quantity: 1 }], capacities: [], recent_events: [] })
    if (path === '/api/user/skland/snapshot') {
      const fetchedAt = new Date().toISOString()
      return reply({ uid: '12345678', version: '1', retryAt: null, game: { state: 'fresh', fetchedAt, error: null },
        inventory: { state: 'fresh', fetchedAt, error: null, items: {}, lmd: 0, exp: 0 } })
    }
    if (path === '/api/auth/login') state.signedIn = true
    if (path === '/api/auth/login' || (path === '/api/auth/me' && method === 'GET') || path === '/api/user/workspace') {
      if (!state.signedIn) return reply({ user: null })
      if (path === '/api/auth/me') counts.auth++
      else counts.workspace++
      if (method === 'PATCH' && state.conflict) return reply({ code: 'config_conflict', error: 'conflict' }, 409)
      if (method === 'PATCH') state.config = request.postDataJSON().config ?? state.config
      const active = id === other.id ? other : state.account
      const saved = state.saved && active === state.account
      return reply({ ...auth, profiles: [state.account, other], active_profile: active, workspace: { ...workspace,
        config: state.conflict ? { ...SAMPLE_CONFIG, calculation_mode: 'quick' } : active === other ? SAMPLE_CONFIG : state.config,
        profile_id: active.id, latest_result: saved ? latest : null, result_history: saved ? [latest] : [] } })
    }
    if (path === jobs && method === 'POST') {
      counts.submit++
      const body = request.postDataJSON()
      if (body.kind !== 'schedule' || body.identity?.profileId !== profile.id) return reply({}, 400)
      const key = request.headers()['idempotency-key']
      if (!key) return reply({}, 400)
      state.submissionKeys.add(key)
      state.submissions.push(body)
      item.config = body.config
      item.result = projectOptimizeResultForCapabilities({ ...state.result, calculation_mode: body.config.calculation_mode ?? 'standard' },
        { ...state.account, permission: state.account.trial?.effective_permission ?? state.account.permission }, state.coupon && body.use_items?.includes('training_diagnosis_coupon'))
      return reply({ job: { ...queued, upgradeSuggestions: { requested: body.includeUpgradeSuggestions, allowed: body.includeUpgradeSuggestions } } }, 202)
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
      state.historyMatch = true
      return reply({ ...queued, status: 'succeeded', result: item.result, historyResultId: latest.id,
        executionPhase: 'terminal', calculationStage: 'completed', canCancel: false,
        estimate: { ...queued.estimate, phase: 'completed', remainingMs: 0 } })
    }
    if (path === detail && method === 'GET' && state.saved && id === profile.id) {
      counts.detail++
      return reply({ item: { ...item, result: counts.submit ? item.result : projectOptimizeResultForCapabilities(state.result, state.account),
        match_data_version: state.historyMatch ? item.match_data_version : undefined } })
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

test('sets a default without switching, respects explicit links and restores the last profile on clear', async ({ page, api, isMobile }) => {
  const account = page.locator('.v2-profile-button')
  await page.goto(generation)
  await account.click()
  const setDefault = button(page, '设为默认 · Second')
  if (isMobile) await setDefault.tap()
  else await setDefault.press('Enter')
  await expect(button(page, '取消默认 · Second')).toBeVisible()
  await expect(account).toHaveAttribute('aria-label', /Doctor/)
  expect(api.counts.workspace).toBe(0)
  await page.goto(`${origin}/v2?section=profiles`)
  await expect(account).toHaveAttribute('aria-label', /Second/)
  await page.goto(`${origin}/v2?section=profiles&profile_id=${profile.id}`)
  await expect(account).toHaveAttribute('aria-label', /Doctor/)
  const second = page.locator('.v2-account-choice').filter({ hasText: 'Second' })
  await expect(second).toContainText('默认')
  await button(page, '设为默认 · Doctor').click()
  await expect(second).not.toContainText('默认')
  await expect(page.locator('.v2-default-badge')).toHaveCount(1)
  await button(page, '取消默认 · Doctor').click()
  await page.goto(`${origin}/v2?section=profiles&profile_id=${other.id}`)
  await expect(account).toHaveAttribute('aria-label', /Second/)
  await page.goto(`${origin}/v2?section=profiles`)
  await expect(account).toHaveAttribute('aria-label', /Second/)
})

for (const version of ['2.5', '3-alpha', '3']) {
  for (const free of [false, true]) test(`calculation mode ${version} ${free ? 'preview' : 'paid'}`, async ({ page, api, isMobile }, info) => {
    if (free && isMobile) await page.setViewportSize({ width: 320, height: 740 })
    await page.addInitScript(value => localStorage.setItem('maatool-ui-version', value), version)
    api.saved = true
    api.account = { ...profile, ...(free ? { kind: 'free_preview', permission: 'growth' } as const : {}),
      skland_binding: { uid: '12345678', nickname: 'Doctor', channel_name: '官服', bound_at: profile.created_at,
        last_imported_at: profile.created_at, credential_status: 'available', credential_invalid_at: null, credential_invalid_reason: null } }
    api.result = { ...newResult, upgrade_suggestions_status: 'partial', upgrade_suggestions_candidate_count: 14,
      upgrade_suggestions_evaluated_count: 0, upgrade_suggestions_truncated_reason: 'simulation_limit', upgrade_suggestions: [] }
    await page.goto(`${generation}&panel=config`)
    await expect(page.locator('html')).toHaveAttribute('data-ui-version', version)
    await button(page, '快速计算').press('Enter')
    await expect.poll(() => api.config.calculation_mode).toBe('quick')
    await page.reload()
    await expect(button(page, '快速计算')).toHaveAttribute('aria-pressed', 'true')
    await button(page, '快速计算').scrollIntoViewIfNeeded()
    await page.screenshot({ path: info.outputPath('quick.png') })
    await page.keyboard.press('Escape')
    await button(page, '重新排班').first().click()
    await expect(page.locator('.v2-overview-metrics .v2-output-source')).toContainText('快速计算')
    expect(api.counts.auth).toBe(2)
    expect(api.submissions).toMatchObject([{ config: { calculation_mode: 'quick' }, includeUpgradeSuggestions: !free }])
    await button(page, '培养建议').click()
    if (free) await expect(page.getByRole('heading', { name: '培养建议与回本分析' })).toBeVisible()
    else {
      await expect(page.locator('.v2-training-workspace')).toContainText('已核实 0/14 项培养项目。本次复核有数量限制。暂时无法判断收益')
      await expect(page.locator('.v2-training-workspace')).not.toContainText('筛选条件')
    }
    await page.screenshot({ path: info.outputPath('review.png') })
    api.signedIn = false
    await page.goto(`${origin}/login?return_to=${encodeURIComponent(generation.slice(origin.length))}`)
    await page.locator('input[type=email]').fill('doctor@example.test')
    await page.locator('input[type=password]').fill('browser-fixture')
    await page.locator('button[type=submit]').click()
    await expect(button(page, '查看当前排班')).toBeVisible()
    await expect(page.locator('.v2-generation-preparation')).toContainText('快速计算')
    expect(api.counts.submit).toBe(1)
    if (free) {
      api.account = { ...api.account, kind: 'cdk', permission: 'advanced' }
      api.historyMatch = false
      await page.goto(generation)
      await expect(button(page, '查看上次排班')).toBeVisible()
      await expect(button(page, '查看当前排班')).toHaveCount(0)
      expect(api.counts.submit).toBe(1)
    }
    await page.goto(`${generation}&panel=config`)
    await button(page, '完整计算').press('Space')
    await expect.poll(() => api.config.calculation_mode).toBeUndefined()
    await page.keyboard.press('Escape')
    await button(page, '使用这份排班的配置').click()
    await expect.poll(() => api.config.calculation_mode).toBe('quick')
    await page.goto(`${generation}&panel=config`)
    await button(page, '完整计算').click()
    await expect.poll(() => api.config.calculation_mode).toBeUndefined()
    await page.keyboard.press('Escape')
    api.result = { ...newResult, upgrade_suggestions_status: 'partial', upgrade_suggestions_candidate_count: 7,
      upgrade_suggestions_evaluated_count: 6, upgrade_suggestions: trainingExamples() }
    await button(page, '重新排班').first().click()
    await expect(page.locator('.v2-overview-metrics .v2-output-source')).toContainText('完整计算')
    expect(api.submissions).toHaveLength(2)
    expect(api.submissionKeys.size).toBe(2)
    expect(api.submissions[1].includeUpgradeSuggestions).toBe(true)
    expect(api.submissions[1].config.calculation_mode).toBeUndefined()
    await button(page, '培养建议').click()
    const training = page.locator('.v2-training-workspace')
    await expect(training).toContainText('已核实 6/7')
    await expect(training).not.toContainText(/尚未模拟|时间上限/)
    await expect(training.getByRole('article')).toHaveCount(3)
    await expect(training).toContainText('约 100 天')
    await expect(training).toContainText('成本不完整')
    const unavailable = training.getByRole('article').filter({ hasText: '远山' })
    await expect(unavailable).toContainText('材料成本暂不可用')
    await expect(unavailable).toContainText('暂不可算')
    await training.getByRole('article').filter({ hasText: '阿米娅' }).getByRole('button', { name: '查看解释' }).click()
    await expect(training).toContainText('371,947')
    await expect(training).toContainText('239,400')
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
    await page.screenshot({ path: info.outputPath('cost.png'), fullPage: true })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.goto(`${generation}&panel=config`)
    await button(page, '快速计算').click()
    if (version === '3') await page.getByRole('button', { name: /切换预设/ }).click()
    await button(page, '243 均衡').click()
    await expect(button(page, '快速计算')).toHaveAttribute('aria-pressed', 'true')
    await button(page, '去确认房间').click()
    await button(page, '确认布局').click()
    await button(page, '确认并收起').click()
    await expect.poll(() => api.config.layout).toBe('2-4-3')
    expect(api.config.calculation_mode).toBe('quick')
    expect(api.counts.submit).toBe(2)
    await writeFile(info.outputPath('requests.json'), JSON.stringify(api.counts, null, 2))
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  })
}

for (const [permission, version, training] of [
  ['recommended', '2.5', false], ['growth', '3-alpha', true], ['expired', '3', false],
  ['trial', '2.5', true], ['coupon', '3', true],
] as const) test(`quick generation ${permission}`, async ({ page, api }, info) => {
  await page.addInitScript(value => localStorage.setItem('maatool-ui-version', value), version)
  api.saved = true
  api.coupon = permission === 'coupon'
  api.account = { ...profile, kind: permission === 'trial' || api.coupon ? 'free_preview' : 'cdk',
    permission: permission === 'recommended' ? 'recommended' : permission === 'expired' ? 'advanced' : 'growth',
    expires_at: permission === 'expired' ? '2020-01-01' : null,
    trial: permission === 'trial' ? { id: 'trial', starts_at: '2020-01-01', ends_at: '2099-01-01', active: true, effective_permission: 'advanced' } : null }
  api.result = { ...newResult, upgrade_suggestions_status: 'partial', upgrade_suggestions_candidate_count: 14,
    upgrade_suggestions_evaluated_count: 0, upgrade_suggestions_truncated_reason: 'simulation_limit', upgrade_suggestions: [] }
  await page.goto(`${generation}&panel=config`)
  await button(page, '快速计算').press('Space')
  await expect.poll(() => api.config.calculation_mode).toBe('quick')
  await page.keyboard.press('Escape')
  if (api.coupon) {
    await page.locator('.v2-generation-options summary').click()
    await page.getByRole('checkbox', { name: /练度诊断券/ }).check()
  }
  await button(page, '重新排班').first().click()
  await expect(page.locator('.v2-overview-metrics .v2-output-source')).toContainText('快速计算')
  expect(api.submissions).toMatchObject([{ config: { calculation_mode: 'quick' }, includeUpgradeSuggestions: training,
    ...(api.coupon && { use_items: ['training_diagnosis_coupon'] }) }])
  if (training) {
    await button(page, '培养建议').click()
    await expect(page.locator('.v2-training-workspace')).toContainText('已核实 0/14')
  }
  expect(api.counts.auth).toBe(1)
  await page.screenshot({ path: info.outputPath('permission.png') })
})

for (const [status, label, version, reason] of [
  ['completed', '未发现有正收益', '2.5'], ['partial', '已达到时间上限', '3-alpha', 'deadline_budget'],
  ['not_requested', '未请求培养建议', '3'], ['not_allowed', '没有培养建议权限', '2.5'],
  ['failed', '培养复核失败', '3-alpha'], [undefined, '未记录培养复核情况', '3'],
] as const) test(`saved training review ${status}`, async ({ page, api }, info) => {
  await page.addInitScript(value => localStorage.setItem('maatool-ui-version', value), version)
  api.saved = true
  api.result = { ...newResult, upgrade_suggestions: [], upgrade_suggestions_status: status,
    upgrade_suggestions_evaluated_count: status === 'completed' ? 7 : 4, upgrade_suggestions_candidate_count: 7,
    upgrade_suggestions_truncated_reason: reason }
  await page.goto(generation)
  await button(page, '查看当前排班').press('Enter')
  await button(page, '培养建议').click()
  await expect(page.locator('.v2-training-workspace')).toContainText(label)
  await page.screenshot({ path: info.outputPath('status.png'), fullPage: true })
  expect(api.counts).toMatchObject({ submit: 0, auth: 1, detail: 1 })
})

function trainingExamples(): NonNullable<OptimizeResult['upgrade_suggestions']> {
  return ([['阿米娅', 'char_002_amiya', 'available'], ['能天使', 'char_103_angel', 'partial'], ['远山', 'char_109_fmout', 'unavailable']] as const)
    .map(([name, id, status]) => {
      const empty = { cash: 0, exp: 0, materials: [], equivalent_sanity: 0 }
      const bucket = status === 'available' ? { cash: 371947, exp: 239400, materials: [{ id: '3231', name: '术师芯片', count: 4 }], equivalent_sanity: 1000 }
        : status === 'partial' ? { cash: 589841, exp: 361400, materials: [], equivalent_sanity: null }
          : { ...empty, equivalent_sanity: null }
      return { type: 'single', name, id, current: 0, target: 2, gain: 1,
        roi: { efficiency_gain: 1, daily_sanity_gain: 10, payback_days: null, payback_basis: 'missing_sanity' },
        training_cost: { status, totals: bucket, missing: bucket, available: empty,
          operators: [], warnings: [], unpriced_items: [], equivalent_sanity: bucket.equivalent_sanity,
          sources: { skland: 'ok', yituliu: 'fresh', pricing_snapshot_id: null, pricing_fetched_at: null, pricing_age_ms: null,
            valuation_version: null, lmd_exp: 'fixed_lmd_trade_gold_net_exp_36_per_10000' } } }
    })
}

test('Skland keeps the saved region until confirmation and refreshes after recovery', async ({ page, api }, info) => {
  const binding = { uid: '12345678', nickname: 'Doctor', channel_name: '官服', bound_at: profile.created_at,
    last_imported_at: profile.created_at, credential_status: 'available' as const, credential_invalid_at: null, credential_invalid_reason: null }
  api.account = { ...profile, skland_binding: { ...binding, region: 'hangzhou' } }
  let online = false
  const scans: string[] = []
  const refreshes: string[] = []
  await page.route(`${origin}/api/**`, async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    const region = api.account.skland_binding!.region
    if (path === '/api/user/skland/attendance') return route.fulfill({ json: { uid: binding.uid, settings: null, today: null,
      history: [], eligible: false, available: false, reason: null, execution_profile: null, next_at: null, retry_after: null } })
    if (path === '/api/user/skland/snapshot/refresh') {
      refreshes.push(region!)
      if (region === 'hangzhou') return route.fulfill({ status: 503, json: { error: '测试地区暂不可用' } })
      const fetchedAt = new Date().toISOString()
      return route.fulfill({ json: { uid: binding.uid, version: '2', retryAt: null, game: { state: 'fresh', fetchedAt, error: null },
        inventory: { state: 'fresh', fetchedAt, error: null, items: {}, lmd: 0, exp: 0 } } })
    }
    if (path === '/api/skland/regions') return route.fulfill(online ? { json: { regions: ['guangzhou'], default_region: 'guangzhou' } }
      : { status: 503, json: { error: '测试地区暂不可用' } })
    if (path === '/api/user/skland/login/start') {
      scans.push(request.postDataJSON().region)
      return route.fulfill({ json: { scan_id: 'fixture', qr_data_url: await QRCode.toDataURL('fixture-only'), expires_at: new Date(Date.now() + 90000).toISOString() } })
    }
    if (path === '/api/user/skland/login/complete') return route.fulfill({ json: { status: 'pending' }, status: 202 })
    if (path === '/api/user/skland/credential/preview') {
      expect(request.postDataJSON()).toMatchObject({ profile_id: profile.id, purpose: 'reauthorize', region: 'guangzhou' })
      return route.fulfill({ json: { status: 'confirm_required', confirmation_id: 'confirmation', skland_preview: { ...binding, operator_count: 0 } } })
    }
    if (path === '/api/user/skland/login/confirm') {
      expect(request.postDataJSON()).toMatchObject({ profile_id: profile.id, confirmation_id: 'confirmation' })
      api.account = { ...profile, skland_binding: { ...binding, region: 'guangzhou' } }
      return route.fulfill({ json: { ...auth, profiles: [api.account, other], active_profile: api.account } })
    }
    return route.fallback()
  })
  await page.goto(`${origin}/v2?section=skland&profile_id=${profile.id}`)
  await expect(page.getByText('测试地区暂不可用')).toBeVisible()
  await expect(page.getByText(/当前保存的是杭州|杭州不可用时/)).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('outage.png') })
  await button(page, '更换地区并重新授权').press('Enter')
  await expect(button(page, '重新读取地区')).toBeVisible()
  expect(scans).toEqual([])
  online = true
  await button(page, '重新读取地区').press('Enter')
  await expect.poll(() => scans).toEqual(['guangzhou'])
  await expect(page.getByLabel('授权与刷新地区')).toHaveValue('guangzhou')
  await expect(page.getByLabel('授权与刷新地区')).toHaveAccessibleDescription(/预选广州.*确认授权后保存所选地区/)
  await expect(page.locator('.skland-authorization-panel img')).toBeVisible()
  await page.screenshot({ path: info.outputPath('region.png') })
  await button(page, '粘贴凭据').click()
  await page.locator('#skland-manual-credential').fill('fixture-only')
  await button(page, '读取账号预览').click()
  await expect(button(page, '确认授权')).toBeVisible()
  expect(api.account.skland_binding!.region).toBe('hangzhou')
  await button(page, '确认授权').click()
  await expect.poll(() => refreshes.at(-1)).toBe('guangzhou')
  await expect(page.getByText('森空岛授权已恢复。')).toBeVisible()
  await expect(page.getByText(/当前保存的是杭州|测试地区暂不可用/)).toHaveCount(0)
  const changeRegion = button(page, '更换地区并重新授权')
  await expect(changeRegion).toBeVisible()
  await page.screenshot({ path: info.outputPath('recovered.png') })
  await changeRegion.press('Enter')
  await expect(page.getByLabel('授权与刷新地区')).toHaveValue('guangzhou')
  await expect(page.getByLabel('授权与刷新地区')).not.toHaveAttribute('aria-describedby')
  await page.keyboard.press('Escape')
  await expect(changeRegion).toBeFocused()
})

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
  await expect(page.getByRole('button', { name: /^Second Admin卡$/ })).toBeVisible()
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
  await page.getByRole('button', { name: /^Doctor Admin卡$/ }).click()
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
