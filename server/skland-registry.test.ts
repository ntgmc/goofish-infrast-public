import { describe, expect, it } from 'vitest'
import {
  getDynamicSklandConnectorConfigurations,
  initializeSklandConnectorRegistry,
  invalidateSklandConnectorRegistry,
  setSklandConnectorRegistryLoader,
} from './skland-registry'

describe('Skland connector registry', () => {
  it('loads multiple machines without restarting the process', async () => {
    let entries = [{ machineId: 'skland-a', region: 'guangzhou' as const, url: 'https://a.example/', token: 'a' }]
    setSklandConnectorRegistryLoader(async () => entries)
    await initializeSklandConnectorRegistry()
    expect(getDynamicSklandConnectorConfigurations('guangzhou')).toEqual([{ machineId: 'skland-a', url: 'https://a.example/', token: 'a' }])

    entries = [
      entries[0],
      { machineId: 'skland-b', region: 'guangzhou', url: 'https://b.example/', token: 'b' },
    ]
    invalidateSklandConnectorRegistry()
    await initializeSklandConnectorRegistry()
    expect(getDynamicSklandConnectorConfigurations('guangzhou')).toHaveLength(2)
  })
})
