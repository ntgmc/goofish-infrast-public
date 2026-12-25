import { randomUUID } from 'node:crypto'
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { closePool, query } from './postgres'
import { ensureDatabaseSchema } from './schema'
import { changeServiceMachine, decryptMachineSecret, listServiceMachines, touchServiceMachine } from './service-machine-store'

let container: StartedPostgreSqlContainer
beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start()
  vi.stubEnv('DATABASE_URL', container.getConnectionUri())
  vi.stubEnv('SERVICE_MACHINE_SECRET', 'synthetic-machine-test-key')
  await ensureDatabaseSchema()
})
afterAll(async () => {
  await closePool()
  await container?.stop()
  vi.unstubAllEnvs()
})

const audit = { actorUsername: 'test', reason: 'configuration change', requestId: 'test' }
const create = { action: 'create_skland_connector', operation_id: randomUUID(), display_name: 'primary',
  region: 'guangzhou', endpoint_url: 'https://test.invalid', token: randomUUID() } as const

it('serializes creation, edits and deletion while heartbeats leave revisions unchanged', async () => {
  const machine_id = `skland-${create.operation_id}`
  const saves = await Promise.all([changeServiceMachine(create, audit), changeServiceMachine(create, audit)])
  expect(saves).toEqual(expect.arrayContaining([{ machine_id, replayed: false }, { machine_id, replayed: true }]))
  expect(await changeServiceMachine({ ...create, token: randomUUID() }, audit)).toBe('conflict')
  await touchServiceMachine(machine_id)
  expect(await listServiceMachines()).toMatchObject([{ machine_id, healthy: true, revision: 1 }])
  const remove = { action: 'delete', machine_id, expected_revision: 1 } as const
  expect(await changeServiceMachine(remove, audit)).toBe('disable_first')
  const changes = await Promise.all(['A', 'B'].map(display_name => changeServiceMachine({ action: 'update', machine_id,
    display_name, expected_revision: 1, enabled: false }, { ...audit, actorUsername: display_name })))
  expect(changes.filter(result => result === 'conflict')).toHaveLength(1)
  const encrypted = (await query('select encrypted_token from service_machine_registry where machine_id = $1', [machine_id])).rows[0].encrypted_token
  expect(decryptMachineSecret(encrypted)).toBe(create.token)
  expect(await changeServiceMachine(remove, audit)).toBe('conflict')
  await expect(changeServiceMachine({ ...remove, expected_revision: 2 }, { ...audit, reason: '' })).rejects.toThrow(/audit reason/)
  expect(await listServiceMachines()).toMatchObject([{ machine_id, enabled: false, revision: 2 }])
  await changeServiceMachine({ ...remove, expected_revision: 2 }, audit)
  expect(await changeServiceMachine(create, audit)).toEqual({ machine_id, replayed: true })
  expect(await listServiceMachines()).toEqual([])
  const rows = (await query('select action, before_json, after_json from admin_operation_audit where target_id = $1 order by action', [machine_id])).rows
  expect(rows).toMatchObject([{ after_json: { revision: 1 } }, { before_json: { revision: 2, enabled: false }, after_json: null },
    { before_json: { revision: 1 }, after_json: { revision: 2 } }])
  expect(JSON.stringify(rows)).not.toContain(encrypted)
  expect(JSON.stringify(rows)).not.toContain(create.token)
})

it('rolls back both the creation receipt and configuration when the audit fails', async () => {
  const input = { ...create, operation_id: randomUUID() }
  await expect(changeServiceMachine(input, { ...audit, reason: '' })).rejects.toThrow(/audit reason/)
  expect(await listServiceMachines()).toEqual([])
  expect(await changeServiceMachine(input, audit)).toMatchObject({ replayed: false })
})
