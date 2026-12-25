import { randomUUID } from 'node:crypto'
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { initializeSklandServiceConfiguration } from './skland-config'
import { fetchSkland, getConfiguredSklandRegions, SklandConnectorError } from './skland-transport'
import { closePool, query } from './storage/postgres'
import { ensureDatabaseSchema } from './storage/schema'
import { changeServiceMachine } from './storage/service-machine-store'

let container: StartedPostgreSqlContainer
beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start()
  vi.stubEnv('DATABASE_URL', container.getConnectionUri())
  vi.stubEnv('SERVICE_MACHINE_SECRET', 'synthetic-machine-test-key')
  await ensureDatabaseSchema()
})
afterEach(() => vi.unstubAllGlobals())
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
