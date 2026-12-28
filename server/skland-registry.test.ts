import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchSkland, getSklandRegionOptions, resolveSklandBindingRegion, SklandConnectorError } from './skland-transport'
import { runAttendanceAttempt } from './skland-attendance-attempt'
import { SklandClient } from './handlers/skland-client'
import {
  getDynamicSklandConnectorConfigurations,
  initializeSklandConnectorRegistry,
  invalidateSklandConnectorRegistry,
  setSklandConnectorRegistryLoader,
} from './skland-registry'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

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

  it('blocks legacy and local egress on cold and warm directory failures and recovers after refresh', async () => {
    vi.useFakeTimers()
    vi.stubEnv('SKLAND_CONNECTOR_URL', 'https://legacy.invalid')
    vi.stubEnv('SKLAND_CONNECTOR_TOKEN', 'x'.repeat(32))
    const send = vi.fn(async () => Response.json({ ok: true, role: 'skland-connector' }))
    vi.stubGlobal('fetch', send)
    let failed = true
    setSklandConnectorRegistryLoader(async () => {
      if (failed) throw new Error('offline')
      return [{ region: 'hangzhou' as const, machineId: 'a', url: 'https://new.invalid', token: 'x'.repeat(32) }]
    })
    for (let i = 0; i < 2; i++) {
      send.mockClear()
      await vi.advanceTimersByTimeAsync(10_001)
      expect(await getSklandRegionOptions()).toEqual({ regions: [], default_region: null })
      await expect(fetchSkland('https://test.invalid', {}, 'hangzhou')).rejects.toBeInstanceOf(SklandConnectorError)
      await expect(fetchSkland('https://test.invalid', {}, 'local')).rejects.toBeInstanceOf(SklandConnectorError)
      expect(send).not.toHaveBeenCalled()
      failed = false
      await vi.advanceTimersByTimeAsync(10_001)
      expect(await resolveSklandBindingRegion()).toBe('hangzhou')
      failed = true
    }
  })

  it.each(['lost', 'unmarked', 'unverifiable'])('verifies an uncertain attendance write before any retry (%s)', async mode => {
    setSklandConnectorRegistryLoader(async () => ['a', 'b'].map(machineId => ({
      machineId, region: 'guangzhou', url: `https://${machineId}.invalid`, token: 'x'.repeat(32),
    })))
    const calls: string[] = []
    const upstream = (data: unknown) => Response.json({ code: 0, message: 'OK', data }, { headers: { 'X-Skland-Upstream': 'true' } })
    let accepted = false
    vi.stubGlobal('fetch', vi.fn(async (endpoint: string, init: RequestInit) => {
      const { method, url } = JSON.parse(String(init.body))
      if (url.endsWith('/auth/refresh')) return upstream({ token: 'test' })
      const machine = new URL(endpoint).hostname[0]
      calls.push(`${machine} ${method}`)
      if (method === 'POST') {
        accepted = true
        if (mode === 'unmarked') return Response.json({}, { status: 502 })
        throw new Error('response lost')
      }
      if (accepted && (machine === 'a' || mode === 'unverifiable')) throw new Error('cannot read status')
      return upstream({ already: accepted, awards: null })
    }))
    const client = new SklandClient('test', 'guangzhou')
    const attempt = runAttendanceAttempt(async () => await client.getAttendance('test') as { already: boolean; awards: null },
      async () => { await client.attend('test'); return { already: true, awards: null } }, async () => {}, 'guangzhou')
    if (mode === 'unverifiable') await expect(attempt).rejects.toMatchObject({ uncertain: true, diagnostic: { verification: 'unavailable' } })
    else await expect(attempt).resolves.toMatchObject({ already: true, diagnostic: { verification: 'signed' } })
    expect(calls).toEqual(['a GET', 'a POST', 'a GET', 'b GET'])
  })

  it('prefers Guangzhou across mixed sources and requires an explicit overseas selection', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, role: 'skland-connector' })))
    vi.stubEnv('SKLAND_CONNECTOR_GUANGZHOU_URL', 'https://gz.invalid')
    vi.stubEnv('SKLAND_CONNECTOR_GUANGZHOU_TOKEN', 'x'.repeat(32))
    const overseas = { region: 'seoul' as const, machineId: 'b', url: 'https://seoul.invalid', token: 'x'.repeat(32) }
    setSklandConnectorRegistryLoader(async () => [overseas, { ...overseas, region: 'hangzhou', machineId: 'c' }])
    expect(await resolveSklandBindingRegion()).toBe('guangzhou')
    expect(await resolveSklandBindingRegion('seoul')).toBe('seoul')
    setSklandConnectorRegistryLoader(async () => [overseas, { region: 'guangzhou' }, { region: 'hangzhou' }])
    await expect(resolveSklandBindingRegion()).rejects.toBeInstanceOf(SklandConnectorError)
    expect(await resolveSklandBindingRegion('seoul')).toBe('seoul')
  })
})
