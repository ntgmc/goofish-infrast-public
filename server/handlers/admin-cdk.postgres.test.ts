import { randomUUID } from 'node:crypto'
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { closePool, query, withTransaction } from '../storage/postgres'
import { claimCdkRecord } from '../storage/cdk-store'
import { migrateDatabaseSchema } from '../storage/schema'
import admin from './admin-cdk'

const auth = vi.hoisted(() => ({ username: 'issuer' }))
vi.mock('./admin-auth', () => ({ authenticateAdminRequest: async () => ({ ok: true, username: auth.username }) }))
let container: StartedPostgreSqlContainer
beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start()
  vi.stubEnv('DATABASE_URL', container.getConnectionUri())
  vi.stubEnv('CDK_HASH_SECRET', randomUUID())
  await migrateDatabaseSchema()
})
afterAll(async () => { await closePool(); await container.stop(); vi.unstubAllEnvs() })

const url = 'http://localhost/api/admin/cdk'
const write = (body: object, method = 'POST') => admin(new Request(url, {
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
}))
const read = async (id: string) => (await admin(new Request(`${url}?view=batch&operation_id=${id}`))).json()

it('recovers a lost batch response by owner and operation without returning or reissuing codes', async () => {
  const operation_id = randomUUID()
  const params = { operation_id, cdk_type: 'balance', amount: '10', count: 3 }
  expect((await write({ ...params, operation_id: undefined })).status).toBe(400)
  const initial = await write(params)
  expect(initial.status).toBe(200)
  const retry = await write(params)
  expect(await retry.json()).toEqual({ operation_id, replayed: true, count: 3 })
  expect((await write({ ...params, amount: '11' })).status).toBe(409)
  const { batch } = await read(operation_id)
  expect(batch.codes).toHaveLength(3)
  expect(batch.codes[0]).toEqual({ id: expect.stringMatching(/^[a-f0-9]{12}$/), status: 'unused' })
  const stored = await query(`select * from cdk_issuance_batches where operation_id=$1`, [operation_id])
  const evidence = JSON.stringify([stored.rows, batch, (await query('select * from admin_operation_audit where target_id=$1', [operation_id])).rows])
  for (const { code } of (await initial.json()).cdks) expect(evidence).not.toContain(code)
  expect((await query('select key from cdk_records')).rowCount).toBe(3)
  const cancel = () => write({ operation_id, action: 'void_unused_batch', reason: 'delivery failed' }, 'DELETE')
  auth.username = 'other'
  expect(await read(operation_id)).toEqual({ batch: null })
  expect((await cancel()).status).toBe(404)
  expect((await write(params)).status).toBe(409)
  auth.username = 'issuer'
  const keys = stored.rows[0].code_hashes.map((hash: string) => `cdk/${hash}.json`)
  await query(`update cdk_records set status='used', record_json=record_json||'{"status":"used"}' where key=$1`, [keys[0]])
  const [claimed, cancelled] = await Promise.all([withTransaction(client => claimCdkRecord(client, keys[1])), cancel()])
  expect(await cancelled.json()).toEqual({ voided: claimed ? 1 : 2 })
  expect((await read(operation_id)).batch.codes.map((code: {status: string}) => code.status)).toEqual(['used', claimed ? 'claiming' : 'revoked', 'revoked'])
  expect(await (await cancel()).json()).toEqual({ voided: 0 })
  expect((await query('select id from admin_operation_audit where target_id=$1', [operation_id])).rowCount).toBe(2)
  expect(await (await write(params)).json()).toEqual({ operation_id, replayed: true, count: 3 })
})

it('serializes concurrent first submissions even when relative item expiry would change', async () => {
  const operation_id = randomUUID()
  const params = { operation_id, cdk_type: 'item', item_code: 'limited_profile_voucher', item_validity_mode: 'days', item_validity_days: 7, count: 2 }
  const results = await Promise.all([write(params), write(params)])
  const bodies = await Promise.all(results.map(response => response.json()))
  expect(bodies.filter(body => body.cdks?.length === 2)).toHaveLength(1)
  expect(bodies.filter(body => body.replayed)).toHaveLength(1)
  expect((await query(`select key from cdk_records where cdk_type='item'`)).rowCount).toBe(2)
})
