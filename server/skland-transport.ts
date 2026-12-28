import { SKLAND_REGIONS, type SklandRegion, type SklandRegionOptions } from '../shared/skland-region'
import { createBackgroundWorker } from './background-worker-runtime'
import {
  getDynamicSklandConnectorConfigurations,
  isSklandDirectoryAvailable,
  getPreferredSklandConnector,
  refreshSklandConnectorRegistry,
  setPreferredSklandConnector,
  touchSklandConnectorMachine,
  type SklandConnectorConfiguration,
} from './skland-registry'

export { initializeSklandConnectorRegistry, invalidateSklandConnectorRegistry } from './skland-registry'

const REQUEST_TIMEOUT_MS = 25_000
const HEALTH_TIMEOUT_MS = 3_000
const HEALTH_CACHE_MS = 10_000
export const SKLAND_UPSTREAM_ORIGINS = ['https://as.hypergryph.com', 'https://zonai.skland.com'] as const

export function getConfiguredSklandRegions(): SklandRegion[] {
  const mode = process.env.SKLAND_EGRESS_MODE?.trim()
  if (!isSklandDirectoryAvailable() || (mode && mode !== 'remote' && mode !== 'local')) return []
  let managed = false
  const configured = SKLAND_REGIONS.filter(region => {
    if (region === 'local') return false
    const machines = getDynamicSklandConnectorConfigurations(region)
    if (machines) {
      managed = true
      return machines.length > 0
    }
    return process.env[`SKLAND_CONNECTOR_${region.toUpperCase()}_URL`] || process.env[`SKLAND_CONNECTOR_${region.toUpperCase()}_TOKEN`]
      || region === 'hangzhou' && (process.env.SKLAND_CONNECTOR_URL || process.env.SKLAND_CONNECTOR_TOKEN)
  })
  if (configured.length || managed) return mode === 'local' ? [] : configured
  return mode === 'local' || (!mode && process.env.NODE_ENV !== 'production') ? ['local'] : []
}

function defaultRegion(regions: SklandRegion[]) {
  return (['guangzhou', 'hangzhou', 'local'] as const).find(region => regions.includes(region)) ?? null
}

export function getDefaultSklandRegion(): SklandRegion {
  const region = defaultRegion(getConfiguredSklandRegions())
  if (!region) throw new SklandConnectorError()
  return region
}

export async function getSklandRegionOptions(): Promise<SklandRegionOptions> {
  await refreshSklandConnectorRegistry()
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

export function getSklandConnectorConfiguration(region: SklandRegion = getDefaultSklandRegion()): SklandConnectorConfiguration | null {
  if (!getConfiguredSklandRegions().includes(region)) throw new SklandConnectorError()
  if (region === 'local') return null
  const dynamic = getDynamicSklandConnectorConfigurations(region)
  if (dynamic?.length) return getPreferredSklandConnector(region) ?? dynamic[0]
  const prefix = `SKLAND_CONNECTOR_${region.toUpperCase()}`
  const useLegacy = region === 'hangzhou' && !process.env[`${prefix}_URL`] && !process.env[`${prefix}_TOKEN`]
  const url = process.env[useLegacy ? 'SKLAND_CONNECTOR_URL' : `${prefix}_URL`]?.trim()
  const token = process.env[useLegacy ? 'SKLAND_CONNECTOR_TOKEN' : `${prefix}_TOKEN`]?.trim()
  if (!url || !token || token.length < 32 || /\s/.test(token)) throw new Error('森空岛连接服务配置无效。')
  return { url: validateConnectorUrl(url), token }
}

export class SklandConnectorError extends Error {
  constructor() {
    super('当前森空岛地区暂不可用，请稍后重试，或在重新授权时选择其他可用地区。')
    this.name = 'SklandConnectorError'
  }
}

export async function fetchSkland(url: string, init: RequestInit, region?: SklandRegion): Promise<Response> {
  await refreshSklandConnectorRegistry()
  region ??= getDefaultSklandRegion()
  let connector: ReturnType<typeof getSklandConnectorConfiguration>
  try { connector = getSklandConnectorConfiguration(region) } catch { throw new SklandConnectorError() }
  if (!connector) return fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
  const dynamic = getDynamicSklandConnectorConfigurations(region)
  // Only game reads are replayable. A lost write or login response needs business-level verification.
  const retryable = init.method === 'GET' && url.startsWith('https://zonai.skland.com/api/v1/game/')
  const connectors = retryable && dynamic?.length
    ? [connector, ...dynamic.filter((candidate) => candidate.machineId !== connector.machineId)]
    : [connector]
  for (const candidate of connectors) {
    try {
      const response = await fetch(`${candidate.url}/request`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${candidate.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, method: init.method, headers: Object.fromEntries(new Headers(init.headers)), body: init.body }),
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS + 3_000),
      })
      // Connector authentication failures must never invalidate a user's Skland credential.
      if (response.headers.get('X-Skland-Upstream') === 'true') return response
      await response.body?.cancel()
    } catch {
      // Only the safe read path has another candidate.
    }
  }
  throw new SklandConnectorError()
}

const connectorHealth = new Map<SklandRegion, { key: string; expiresAt: number; promise: Promise<boolean> }>()

export async function isSklandConnectorReady(): Promise<boolean> {
  return (await getSklandRegionOptions()).regions.length > 0
}

export const sklandMachineProbes = createBackgroundWorker({
  name: 'skland_machine_probes',
  intervalMs: HEALTH_CACHE_MS,
  run: async () => {
    await refreshSklandConnectorRegistry()
    // Only managed connectors need idle probes. Leave local and environment egress on demand.
    await Promise.all(getConfiguredSklandRegions().filter(region => getDynamicSklandConnectorConfigurations(region)?.length).map(isRegionReady))
  },
})

async function isRegionReady(region: SklandRegion): Promise<boolean> {
  try {
    const connector = getSklandConnectorConfiguration(region)
    const machines = getDynamicSklandConnectorConfigurations(region)
    const key = machines ? JSON.stringify(machines.map(machine => [machine.machineId, machine.revision]))
      : connector ? `${connector.url}\n${connector.token}` : 'local'
    const cached = connectorHealth.get(region)
    if (cached?.key === key && cached.expiresAt > Date.now()) return cached.promise
    const promise = connector ? checkConfiguredConnectors(region) : checkSklandUpstreams()
    connectorHealth.set(region, { key, expiresAt: Date.now() + HEALTH_CACHE_MS, promise })
    return promise
  } catch {
    return false
  }
}

async function checkConfiguredConnectors(region: SklandRegion): Promise<boolean> {
  const connectors = getDynamicSklandConnectorConfigurations(region) ?? [getSklandConnectorConfiguration(region)!]
  let preferred: SklandConnectorConfiguration | undefined
  for (let i = 0; i < connectors.length; i += 2) {
    const batch = connectors.slice(i, i + 2)
    const ready = await Promise.all(batch.map(probeConnector))
    preferred ??= batch.find((_, index) => ready[index])
  }
  if (preferred) setPreferredSklandConnector(region, preferred)
  return Boolean(preferred)
}

async function probeConnector(connector: SklandConnectorConfiguration): Promise<boolean> {
  const startedAt = new Date().toISOString()
  let healthy = false
  try {
    const response = await fetch(`${connector.url}/health/ready`, {
      headers: { Authorization: `Bearer ${connector.token}` },
      redirect: 'error',
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS + 1_000),
    })
    const data = response.ok ? await response.json() : null
    if (!response.ok) await response.body?.cancel()
    healthy = data?.ok === true && data?.role === 'skland-connector'
  } catch {
    // A failed probe is independent of other machines in the same region.
  }
  await touchSklandConnectorMachine(connector, healthy, startedAt)
  return healthy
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

export function validateConnectorUrl(value: string): string {
  const parsed = new URL(value)
  if (parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/'
    || (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(parsed.hostname)))) {
    throw new Error('森空岛连接服务必须使用 HTTPS 或本机加密隧道。')
  }
  return parsed.origin
}
