import { SKLAND_REGIONS, type SklandRegion, type SklandRegionOptions } from '../shared/skland-region'

const REQUEST_TIMEOUT_MS = 25_000
const HEALTH_TIMEOUT_MS = 3_000
const HEALTH_CACHE_MS = 10_000

export const SKLAND_UPSTREAM_ORIGINS = ['https://as.hypergryph.com', 'https://zonai.skland.com'] as const

export function getConfiguredSklandRegions(): SklandRegion[] {
  const configured = SKLAND_REGIONS.filter((region) => region !== 'local' && (
    process.env[`SKLAND_CONNECTOR_${region.toUpperCase()}_URL`] || process.env[`SKLAND_CONNECTOR_${region.toUpperCase()}_TOKEN`]
    || region === 'hangzhou' && (process.env.SKLAND_CONNECTOR_URL || process.env.SKLAND_CONNECTOR_TOKEN)
  ))
  return configured.length ? configured : ['local']
}

function defaultRegion(regions: SklandRegion[]) {
  return regions.find((region) => region === 'guangzhou' || region === 'hangzhou' || region === 'local') ?? null
}

export function getDefaultSklandRegion(): SklandRegion {
  const region = defaultRegion(getConfiguredSklandRegions())
  if (!region) throw new SklandConnectorError()
  return region
}

export async function getSklandRegionOptions(): Promise<SklandRegionOptions> {
  const configured = getConfiguredSklandRegions()
  const ready = await Promise.all(configured.map(isRegionReady))
  const regions = configured.filter((_, index) => ready[index])
  return { regions, default_region: defaultRegion(regions) }
}

// Resolve before the first request only. Scans and pending confirmations stay pinned to their original region.
export async function resolveSklandBindingRegion(region?: SklandRegion): Promise<SklandRegion> {
  const options = await getSklandRegionOptions()
  if (!region && options.default_region) return options.default_region
  if (region && options.regions.includes(region)) return region
  if (region === 'hangzhou' && options.regions.includes('guangzhou')) return 'guangzhou'
  throw new SklandConnectorError()
}

export function getSklandConnectorConfiguration(region: SklandRegion = getDefaultSklandRegion()): { url: string; token: string } | null {
  if (region === 'local') {
    if (!getConfiguredSklandRegions().includes('local')) throw new Error('本地出口仅适用于未配置连接服务的环境。')
    return null
  }
  const prefix = `SKLAND_CONNECTOR_${region.toUpperCase()}`
  const useLegacy = region === 'hangzhou' && !process.env[`${prefix}_URL`] && !process.env[`${prefix}_TOKEN`]
  const url = process.env[useLegacy ? 'SKLAND_CONNECTOR_URL' : `${prefix}_URL`]?.trim()
  const token = process.env[useLegacy ? 'SKLAND_CONNECTOR_TOKEN' : `${prefix}_TOKEN`]?.trim()
  if (!url || !token || token.length < 32 || /\s/.test(token)) throw new Error('森空岛连接服务配置无效。')
  const parsed = new URL(url)
  if (parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/'
    || (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(parsed.hostname)))) {
    throw new Error('森空岛连接服务必须使用 HTTPS 或本机加密隧道。')
  }
  return { url: parsed.origin, token }
}

export class SklandConnectorError extends Error {
  constructor() {
    super('当前森空岛地区暂不可用，请稍后重试，或在重新授权时选择其他可用地区。')
    this.name = 'SklandConnectorError'
  }
}

export async function fetchSkland(url: string, init: RequestInit, region: SklandRegion = getDefaultSklandRegion()): Promise<Response> {
  let connector: ReturnType<typeof getSklandConnectorConfiguration>
  try { connector = getSklandConnectorConfiguration(region) } catch { throw new SklandConnectorError() }
  if (!connector) return fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
  try {
    const response = await fetch(`${connector.url}/request`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${connector.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, method: init.method, headers: Object.fromEntries(new Headers(init.headers)), body: init.body }),
      redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS + 3_000),
    })
    // Connector authentication failures must never invalidate a user's Skland credential.
    if (response.headers.get('X-Skland-Upstream') !== 'true') {
      await response.body?.cancel()
      throw new SklandConnectorError()
    }
    return response
  } catch {
    throw new SklandConnectorError()
  }
}

const connectorHealth = new Map<SklandRegion, { key: string; expiresAt: number; promise: Promise<boolean> }>()

export async function isSklandConnectorReady(): Promise<boolean> {
  return (await getSklandRegionOptions()).regions.length > 0
}

async function isRegionReady(region: SklandRegion): Promise<boolean> {
  try {
    const connector = getSklandConnectorConfiguration(region)
    const key = connector ? `${connector.url}\n${connector.token}` : 'local'
    const cached = connectorHealth.get(region)
    if (cached?.key === key && cached.expiresAt > Date.now()) return cached.promise
    const promise = connector ? fetch(`${connector.url}/health/ready`, {
      headers: { Authorization: `Bearer ${connector.token}` },
      redirect: 'error',
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS + 1_000),
    }).then(async (response) => {
      if (!response.ok) return false
      const data = await response.json()
      return data?.ok === true && data?.role === 'skland-connector'
    }).catch(() => false) : checkSklandUpstreams()
    connectorHealth.set(region, { key, expiresAt: Date.now() + HEALTH_CACHE_MS, promise })
    return promise
  } catch {
    return false
  }
}

export async function checkSklandUpstreams(): Promise<boolean> {
  const results = await Promise.all(SKLAND_UPSTREAM_ORIGINS.map(async (origin) => {
    try {
      // Unauthenticated probes check connectivity without creating a login or touching an account.
      const response = await fetch(origin, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) })
      await response.body?.cancel()
      return response.status < 500 && response.status !== 429
    } catch {
      return false
    }
  }))
  return results.every(Boolean)
}
