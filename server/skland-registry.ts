import { isSklandRegion, type SklandRegion } from '../shared/skland-region'

export type SklandConnectorConfiguration = { url: string; token: string; machineId?: string }
type RegistryEntry = SklandConnectorConfiguration & { region: SklandRegion }
type RegistryLoader = () => Promise<RegistryEntry[]>
type RegistryToucher = (machineId: string) => Promise<void>

const REGISTRY_CACHE_MS = 10_000
let loader: RegistryLoader | null = null
let configurations = new Map<SklandRegion, SklandConnectorConfiguration[]>()
let loaded = false
let expiresAt = 0
let refreshPromise: Promise<void> | null = null
let toucher: RegistryToucher | null = null
const preferred = new Map<SklandRegion, SklandConnectorConfiguration>()

export function setSklandConnectorRegistryLoader(next: RegistryLoader): void {
  loader = next
}

export function setSklandConnectorMachineToucher(next: RegistryToucher): void {
  toucher = next
}

export function touchSklandConnectorMachine(machineId: string): void {
  void toucher?.(machineId).catch(() => undefined)
}

export function invalidateSklandConnectorRegistry(): void {
  expiresAt = 0
  loaded = false
  preferred.clear()
}

export function getDynamicSklandConnectorRegions(): SklandRegion[] {
  return [...configurations.keys()]
}

export function getDynamicSklandConnectorConfigurations(region: SklandRegion): SklandConnectorConfiguration[] | undefined {
  return configurations.get(region)
}

export function getPreferredSklandConnector(region: SklandRegion): SklandConnectorConfiguration | undefined {
  return preferred.get(region)
}

export function setPreferredSklandConnector(region: SklandRegion, connector: SklandConnectorConfiguration): void {
  preferred.set(region, connector)
}

export async function initializeSklandConnectorRegistry(): Promise<void> {
  await refreshSklandConnectorRegistry(true)
}

export async function refreshSklandConnectorRegistry(force = false): Promise<void> {
  if (!loader || !force && loaded && expiresAt > Date.now()) return
  if (refreshPromise) return refreshPromise
  refreshPromise = (async () => {
    try {
      const next = new Map<SklandRegion, SklandConnectorConfiguration[]>()
      for (const entry of await loader!()) {
        if (!isSklandRegion(entry.region) || entry.region === 'local') continue
        const connectors = next.get(entry.region) ?? []
        connectors.push({ url: entry.url, token: entry.token, machineId: entry.machineId })
        next.set(entry.region, connectors)
      }
      configurations = next
      loaded = true
      expiresAt = Date.now() + REGISTRY_CACHE_MS
      for (const [region, connector] of preferred) {
        if (!next.get(region)?.some((candidate) => candidate.machineId === connector.machineId)) preferred.delete(region)
      }
    } catch {
      // Keep the last known configuration during a transient database failure.
    } finally {
      refreshPromise = null
    }
  })()
  return refreshPromise
}
