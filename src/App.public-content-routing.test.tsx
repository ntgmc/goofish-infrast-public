// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, MemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { copy } from './copy'
import { cloneDefaultPublicContentSettings } from './lib/public-content'
import { DEFAULT_SITE_FEATURE_SETTINGS, type SiteFeatureKey } from './lib/site-features'

const apiJson = vi.hoisted(() => vi.fn())
const apiVoid = vi.hoisted(() => vi.fn())
vi.mock('./lib/api-client', async (importOriginal) => ({
  ...await importOriginal<typeof import('./lib/api-client')>(),
  apiJson,
  apiVoid,
}))
vi.mock('./pages/AdminSetupPage', () => ({ default: () => null }))
vi.mock('./pages/AdminPage', () => ({ default: () => null }))
vi.mock('./pages/v2/V2Page', () => ({ default: () => <main>V2 test workspace</main> }))

import App from './App'

describe('App public content routing', () => {
  beforeEach(() => {
    apiVoid.mockReset().mockResolvedValue(undefined)
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
    apiJson.mockReset().mockImplementation(async (url: string) => {
      if (url === '/api/site/features') return DEFAULT_SITE_FEATURE_SETTINGS
      if (url === '/api/site/public-content') return cloneDefaultPublicContentSettings()
      throw new Error(`Unexpected request: ${url}`)
    })
  })

  afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.localStorage.removeItem('maatool-ui-version') })

  it.each([
    '/reset-password',
    '/account-safety',
    '/admin/setup',
    '/admin/features',
  ])('does not load public content for non-content route %s', async (route) => {
    render(<MemoryRouter initialEntries={[route]}><App /></MemoryRouter>)
    await waitFor(() => expect(apiJson).toHaveBeenCalledWith('/api/site/features', expect.any(Object)))
    expect(apiJson.mock.calls.some(([url]) => url === '/api/site/public-content')).toBe(false)
  })

  it.each([
    '/',
    '/v2',
    '/v2/benchmarks',
    '/v1',
    '/tool/profiles',
    '/tools/depot-value',
    '/changelog',
    '/faq',
    '/support',
    '/pricing',
    '/thanks',
    '/privacy',
    '/terms',
    '/disclaimer',
    '/status',
  ])('loads public content for content route %s', async (route) => {
    render(<MemoryRouter initialEntries={[route]}><App /></MemoryRouter>)
    await waitFor(() => expect(apiJson.mock.calls.some(([url]) => url === '/api/site/public-content')).toBe(true))
  })

  it('loads the unlisted value clock directly without mounting the workspace or requesting personal data', async () => {
    const section = 'value-clock'
    const original = apiJson.getMockImplementation()!
    apiJson.mockImplementation((url: string) => {
      if (url === '/api/site/features') return Promise.resolve({ ...DEFAULT_SITE_FEATURE_SETTINGS, features: { ...DEFAULT_SITE_FEATURE_SETTINGS.features, base_value_dashboard: true } })
      if (url.startsWith('/api/site/value-clock')) return Promise.resolve({
        schema_version: 1, view: section === 'value-clock' ? 'production' : 'gain', series_id: 'production-v1', metric_version: 'production-sanity-v1', revision: 0,
        tracking_started_at: null, server_now: '2026-11-22T00:00:00Z', as_of: '2026-11-22T00:00:00Z', valid_until: null,
        day_started_at: '2026-11-21T16:00:00Z', day_ends_at: '2026-11-22T16:00:00Z', totals: null, today_totals: null, rates_per_second: null, active_accounts: 0, status: section === 'value-clock' ? 'not_started' : 'empty',
        comparison: { baseline_kind: 'previous_plan', has_recorded_comparison: false, active_comparable_accounts: 0, active_production_accounts: 1, current_daily_sanity: 0, baseline_daily_sanity: 0, daily_gain_sanity: 0, gain_ratio: null },
      })
      return original(url)
    })
    render(<MemoryRouter initialEntries={[`/v2?section=${section}`]}><App /></MemoryRouter>)
    expect(await screen.findByRole('heading', { name: copy.valueClock.title })).toBeVisible()
    expect((await screen.findAllByText(copy.valueClock.notStarted))[0]).toBeVisible()
    expect(screen.queryByText('V2 test workspace')).not.toBeInTheDocument()
    expect(apiJson.mock.calls.some(([url]) => url === '/api/site/public-content' || url.startsWith('/api/auth/') || url.startsWith('/api/user/'))).toBe(false)
  })

  it('does not open the closed optimization gain clock route', async () => {
    apiJson.mockImplementation(async (url: string) => {
      if (url === '/api/site/features') return { ...DEFAULT_SITE_FEATURE_SETTINGS, features: { ...DEFAULT_SITE_FEATURE_SETTINGS.features, base_value_dashboard: true } }
      if (url === '/api/site/public-content') return cloneDefaultPublicContentSettings()
      throw new Error(`Unexpected request: ${url}`)
    })
    render(<MemoryRouter initialEntries={['/v2?section=optimization-gain-clock']}><App /></MemoryRouter>)
    expect(await screen.findByText('V2 test workspace')).toBeVisible()
    expect(apiJson.mock.calls.some(([url]) => url.includes('value-clock'))).toBe(false)
  })

  it('uses the V2 loading screen and workspace from the first homepage render', async () => {
    let resolveFeatures!: (value: typeof DEFAULT_SITE_FEATURE_SETTINGS) => void
    apiJson.mockImplementation(() => new Promise((resolve) => { resolveFeatures = resolve }))
    render(<MemoryRouter initialEntries={['/']}><App /></MemoryRouter>)
    expect(screen.getByRole('status', { name: copy.v2.loading })).toHaveAttribute('aria-busy', 'true')
    await waitFor(() => expect(document.querySelector('.v2-data-skeleton .v2-metrics')).toBeInTheDocument())
    expect(screen.queryByText('V2 test workspace')).not.toBeInTheDocument()
    expect(apiJson.mock.calls.map(([url]) => url)).toEqual(['/api/site/features'])
    expect(screen.queryByRole('heading', { name: copy.public.pages_LandingPage_023 })).not.toBeInTheDocument()
    await act(async () => resolveFeatures(DEFAULT_SITE_FEATURE_SETTINGS))
    expect(await screen.findByText('V2 test workspace')).toBeInTheDocument()
    await waitFor(() => expect(apiJson.mock.calls.some(([url]) => url === '/api/site/public-content')).toBe(true))
  })

  it.each([
    ['/v1', '/v2'], ['/tool/profiles', '/v2?section=profiles'],
    ['/tool/setup/config?profile_id=profile-1', '/v2?profile_id=profile-1&panel=config'],
    ['/tool/optimize/plans?profile_id=profile-1#saved', '/v2?section=plans&profile_id=profile-1#saved'],
    ['/tools/depot-value?profile_id=profile-1', '/v2?section=depot&profile_id=profile-1'],
    ['/tool/missing', '/v2?section=profiles'],
  ])('opens retired route %s in the corresponding V2 page', async (route, target) => {
    const router = createMemoryRouter([{ path: '*', element: <App /> }], { initialEntries: [route] })
    render(<RouterProvider router={router} />)
    expect(await screen.findByText('V2 test workspace')).toBeInTheDocument()
    expect(router.state.location.pathname + router.state.location.search + router.state.location.hash).toBe(target)
  })

  it('reuses loaded public content across public navigation and history', async () => {
    const router = createMemoryRouter([{ path: '*', element: <App /> }], { initialEntries: ['/faq'] })
    render(<RouterProvider router={router} />)
    await waitFor(() => expect(apiJson.mock.calls.filter(([url]) => url === '/api/site/public-content')).toHaveLength(1))

    await act(async () => router.navigate('/privacy'))
    await waitFor(() => expect(document.title).toContain('隐私'))
    await act(async () => router.navigate(-1))
    await waitFor(() => expect(router.state.location.pathname).toBe('/faq'))

    expect(apiJson.mock.calls.filter(([url]) => url === '/api/site/public-content')).toHaveLength(1)
  })

  it('keeps the existing V2 route accessible without indexing it', async () => {
    render(<MemoryRouter initialEntries={['/v2']}><App /></MemoryRouter>)
    expect(await screen.findByText('V2 test workspace')).toBeInTheDocument()
    await waitFor(() => expect(document.head.querySelector('meta[name="robots"]')).toHaveAttribute('content', 'noindex, nofollow'))
  })

  it('opens the public benchmark in the V2 shell with indexable metadata', async () => {
    render(<MemoryRouter initialEntries={['/v2/benchmarks?sample=A01&layout=S2&site=yituliu']}><App /></MemoryRouter>)
    expect(await screen.findByText('V2 test workspace')).toBeInTheDocument()
    expect(document.title).toBe(copy.siteBenchmark.metadataTitle)
    expect(document.head.querySelector('meta[name="robots"]')).toHaveAttribute('content', 'index, follow')
  })

  it.each(['/', '/v2'])('keeps V2 service-state failures and retries in the V2 loading screen at %s', async (route) => {
    let requests = 0
    const original = apiJson.getMockImplementation()!
    apiJson.mockImplementation((url: string) => {
      if (url === '/api/site/features' && ++requests === 1) return Promise.reject(new Error('offline'))
      return original(url)
    })
    render(<MemoryRouter initialEntries={[route]}><App /></MemoryRouter>)
    expect(await screen.findByRole('alert')).toHaveTextContent('暂时无法确认服务状态，相关功能当前不可用，请稍后重试。')
    expect(document.querySelector('.v2-loading-screen')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '暂时无法获取服务状态' })).not.toBeInTheDocument()
    await act(async () => screen.getByRole('button', { name: '重新获取' }).click())
    expect(await screen.findByText('V2 test workspace')).toBeInTheDocument()
  })

  it.each([
    ['/', 'v2'], ['/v2', 'v2'], ['/v2/benchmarks', 'v2'], ['/tool/profiles', 'v2'], ['/tools/manual-schedule', 'v2'],
    ['/faq', 'faq'], ['/support', 'support'], ['/pricing', 'pricing'], ['/changelog', 'changelog'],
    ['/thanks', 'thanks'], ['/status', 'service_status'],
  ] satisfies Array<[string, SiteFeatureKey]>)('blocks direct visits to the disabled page %s', async (route, feature) => {
    const original = apiJson.getMockImplementation()!
    apiJson.mockImplementation((url: string) => url === '/api/site/features'
      ? Promise.resolve({ ...DEFAULT_SITE_FEATURE_SETTINGS,
        features: { ...DEFAULT_SITE_FEATURE_SETTINGS.features, [feature]: false } })
      : original(url))
    render(<MemoryRouter initialEntries={[route]}><App /></MemoryRouter>)
    expect(await screen.findByRole('heading', { name: '该功能暂未开放' })).toBeInTheDocument()
    expect(screen.queryByText('V2 test workspace')).not.toBeInTheDocument()
    if (feature === 'v2') expect(apiJson.mock.calls.some(([url]) => url === '/api/site/public-content')).toBe(false)
  })

  it('restores a saved Beta selection only while it is available to the current account', async () => {
    window.localStorage.setItem('maatool-ui-version', '3')
    const original = apiJson.getMockImplementation()!
    let beta = false
    apiJson.mockImplementation((url: string) => url === '/api/site/features'
      ? Promise.resolve({ ...DEFAULT_SITE_FEATURE_SETTINGS, features: { ...DEFAULT_SITE_FEATURE_SETTINGS.features, v3_alpha: true, v3_beta: beta } })
      : original(url))
    const router = createMemoryRouter([{ path: '*', element: <App /> }], { initialEntries: ['/v2'] })
    render(<RouterProvider router={router} />)
    expect(await screen.findByText('V2 test workspace')).toBeVisible()
    expect(document.documentElement.dataset.uiVersion).toBe('2.5')
    beta = true
    await act(async () => router.navigate('/v2?section=tools'))
    await waitFor(() => expect(document.documentElement.dataset.uiVersion).toBe('3'))
    beta = false
    await act(async () => router.navigate('/v2'))
    await waitFor(() => expect(document.documentElement.dataset.uiVersion).toBe('2.5'))
    expect(window.localStorage.getItem('maatool-ui-version')).toBe('3')
  })

  it('hides disabled V2 and public page links while preserving legal pages', async () => {
    window.localStorage.setItem('maatool-ui-version', '3-alpha')
    const original = apiJson.getMockImplementation()!
    apiJson.mockImplementation((url: string) => url === '/api/site/features'
      ? Promise.resolve({ ...DEFAULT_SITE_FEATURE_SETTINGS, features: { ...DEFAULT_SITE_FEATURE_SETTINGS.features,
        v2: false, v3_alpha: true, pricing: false, changelog: false, thanks: false, service_status: false, faq: false } })
      : original(url))
    render(<MemoryRouter initialEntries={['/privacy']}><App /></MemoryRouter>)
    await screen.findByRole('heading', { level: 1 })
    for (const href of ['/pricing', '/changelog', '/thanks', '/status', '/faq']) {
      expect(document.querySelector(`a[href="${href}"]`)).toBeNull()
    }
    expect(document.querySelector('a[href="/privacy"]')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('main')).toHaveFocus())
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: copy.v2.navigationMore }))
    expect(await screen.findByRole('menuitem', { name: copy.public.components_PublicFooter_002 })).toHaveAttribute('href', '/terms')
    expect(screen.queryByRole('menuitem', { name: copy.public.components_PublicFooter_009 })).not.toBeInTheDocument()
  })
})
