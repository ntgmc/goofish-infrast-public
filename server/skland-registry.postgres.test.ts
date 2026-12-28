import { randomUUID } from 'node:crypto'
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { initializeSklandServiceConfiguration } from './skland-config'
import { fetchSkland, getConfiguredSklandRegions, getSklandRegionOptions, sklandMachineProbes, SklandConnectorError } from './skland-transport'
import { closePool, query } from './storage/postgres'
import { ensureDatabaseSchema } from './storage/schema'
import { changeServiceMachine, listServiceMachines, touchServiceMachine } from './storage/service-machine-store'

let container: StartedPostgreSqlContainer
beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start()
  vi.stubEnv('DATABASE_URL', container.getConnectionUri())
  vi.stubEnv('SERVICE_MACHINE_SECRET', 'synthetic-machine-test-key')
  await ensureDatabaseSchema()
})
afterEach(async () => {
  sklandMachineProbes.stop()
  await sklandMachineProbes.waitForIdle()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
afterAll(async () => {
  await closePool()
  await container?.stop()
  vi.unstubAllEnvs()
})

const audit = { actorUsername: 'test', reason: 'change connector', requestId: 'change' }
const create = { action: 'create_skland_connector', display_name: 'primary', region: 'guangzhou',
  endpoint_url: 'https://primary.invalid', token: randomUUID() } as const

it('keeps managed regions closed across invalid secrets, relocation, disabling, deletion and reload', async () => {
  const send = vi.fn()
  vi.stubGlobal('fetch', send)
  vi.stubEnv('SKLAND_CONNECTOR_GUANGZHOU_URL', 'https://legacy.invalid')
  vi.stubEnv('SKLAND_CONNECTOR_GUANGZHOU_TOKEN', randomUUID())
  const operation_id = randomUUID()
  const machine_id = `skland-${operation_id}`
  await changeServiceMachine({ ...create, operation_id }, audit)
  await query('update service_machine_registry set encrypted_token = $1 where machine_id = $2', ['invalid', machine_id])
  const assertClosed = async () => {
    await initializeSklandServiceConfiguration()
    expect(getConfiguredSklandRegions()).toEqual([])
    for (const region of ['guangzhou', 'local'] as const) {
      await expect(fetchSkland('https://test.invalid', {}, region)).rejects.toBeInstanceOf(SklandConnectorError)
    }
    expect(send).not.toHaveBeenCalled()
  }
  await assertClosed()
  await changeServiceMachine({ action: 'update', machine_id, expected_revision: 1, region: 'hangzhou', token: randomUUID() }, audit)
  await initializeSklandServiceConfiguration()
  expect(getConfiguredSklandRegions()).toEqual(['hangzhou'])
  await changeServiceMachine({ action: 'update', machine_id, expected_revision: 2, enabled: false }, audit)
  await assertClosed()
  await changeServiceMachine({ action: 'delete', machine_id, expected_revision: 3 }, audit)
  vi.stubEnv('SKLAND_CONNECTOR_GUANGZHOU_URL', '')
  vi.stubEnv('SKLAND_CONNECTOR_GUANGZHOU_TOKEN', '')
  await assertClosed()
})

it('probes idle standbys, switches after failure and refreshes the same ID across API instances', async () => {
  const first = randomUUID()
  const standby = randomUUID()
  const machine_id = `skland-${first}`
  await changeServiceMachine({ ...create, operation_id: first }, audit)
  await changeServiceMachine({ ...create, operation_id: standby, endpoint_url: 'https://standby.invalid' }, audit)
  const sent: string[] = []
  let failed = false
  const send = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith('/request')) {
      sent.push(url)
      return Response.json({}, { headers: { 'X-Skland-Upstream': 'true' } })
    }
    if (failed && url.startsWith(create.endpoint_url)) throw new Error('offline')
    return Response.json({ ok: !!init.headers, role: 'skland-connector' })
  })
  vi.stubGlobal('fetch', send)
  await initializeSklandServiceConfiguration()
  await sklandMachineProbes.initialize()
  expect((await listServiceMachines()).filter(row => row.healthy)).toHaveLength(2)
  const request = () => fetchSkland('https://test.invalid', { method: 'GET' }, 'guangzhou')
  await request()
  expect(sent.pop()).toBe('https://primary.invalid/request')
  vi.resetModules()
  const second = await import('./skland-transport')
  const db = await import('./storage/postgres')
  try {
    await (await import('./skland-config')).initializeSklandServiceConfiguration()
    await second.getSklandRegionOptions()
    failed = true
    sklandMachineProbes.stop()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    await sklandMachineProbes.initialize()
    for (let round = 0; round < 3; round++) {
      await vi.advanceTimersByTimeAsync(11_000)
      await sklandMachineProbes.waitForIdle()
    }
    const rows = await listServiceMachines()
    expect(rows.find(row => row.machine_id === machine_id)).toMatchObject({ revision: 1, probe_status: 'failed', healthy: false })
    expect(rows.find(row => row.machine_id !== machine_id)).toMatchObject({ probe_status: 'ready', healthy: true })
    expect(send.mock.calls.filter(([url]) => url === 'https://standby.invalid/health/ready').length).toBeGreaterThanOrEqual(4)
    await request()
    expect(sent.pop()).toBe('https://standby.invalid/request')
    const token = randomUUID()
    await changeServiceMachine({ action: 'update', machine_id, expected_revision: 1, token, endpoint_url: 'https://new.invalid' }, audit)
    await touchServiceMachine(machine_id, 1, true, new Date().toISOString())
    expect((await listServiceMachines()).find(row => row.machine_id === machine_id)).toMatchObject({ revision: 2, probe_status: 'pending' })
    await second.fetchSkland('https://test.invalid', { method: 'GET' }, 'guangzhou')
    expect(sent).toEqual(['https://new.invalid/request'])
    expect(send.mock.calls.at(-1)?.[1]?.headers).toMatchObject({ Authorization: `Bearer ${token}` })
    await vi.advanceTimersByTimeAsync(11_000)
    await sklandMachineProbes.waitForIdle()
    await getSklandRegionOptions()
    expect((await listServiceMachines()).find(row => row.machine_id === machine_id)?.healthy).toBe(true)
    await query(`update service_machine_registry set metadata = metadata || jsonb_build_object('probe_at', now() - interval '31 seconds')
      where machine_id = $1`, [machine_id])
    expect((await listServiceMachines()).find(row => row.machine_id === machine_id)?.probe_status).toBe('stale')
  } finally {
    vi.useRealTimers()
    await db.closePool()
  }
})
