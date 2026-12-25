import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { query } from './postgres'
import { isSklandRegion, type SklandRegion } from '../../shared/skland-region'

export type ServiceMachineType = 'skland_connector' | 'optimization_worker'

export type ServiceMachineRecord = {
  machine_id: string
  service_type: ServiceMachineType
  display_name: string
  region: SklandRegion | null
  endpoint_url: string | null
  capabilities: string[]
  enabled: boolean
  healthy: boolean
  last_seen_at: string | null
  build_sha: string | null
  started_at: string | null
  draining: boolean
  created_at: string
  updated_at: string
}

type ServiceMachineRow = {
  machine_id: string
  service_type: ServiceMachineType
  display_name: string
  region: string | null
  endpoint_url: string | null
  capabilities: string[] | null
  enabled: boolean
  last_seen_at: string | Date | null
  build_sha: string | null
  started_at: string | Date | null
  draining: boolean
  created_at: string | Date
  updated_at: string | Date
  stale_after_ms: number | null
}

type ConnectorMachineSecretRow = {
  machine_id: string
  region: string
  endpoint_url: string
  encrypted_token: string
}

export async function listServiceMachines(): Promise<ServiceMachineRecord[]> {
  const result = await query<ServiceMachineRow>(`
    select machine_id, service_type, display_name, region, endpoint_url, capabilities, enabled,
           last_seen_at, build_sha, started_at, draining, created_at, updated_at,
           coalesce(stale_after_ms, 30000) as stale_after_ms
      from (
        select machine_id, service_type, display_name, region, endpoint_url, capabilities, enabled,
               last_seen_at, build_sha, started_at, draining, created_at, updated_at, stale_after_ms
          from service_machine_registry
        union all
        select worker.worker_id, 'optimization_worker', coalesce(machine.display_name, worker.worker_id), null,
               null, worker.capabilities, coalesce(machine.enabled, true), worker.heartbeat_at, worker.build_sha,
               worker.started_at, worker.draining, worker.started_at, worker.heartbeat_at, worker.stale_after_ms
          from optimize_worker_registry worker
          left join service_machine_registry machine on machine.machine_id = worker.worker_id
         where machine.machine_id is null
      ) machines
     order by service_type, enabled desc, updated_at desc
  `)
  const now = Date.now()
  return result.rows.map((row) => ({
    machine_id: row.machine_id,
    service_type: row.service_type,
    display_name: row.display_name,
    region: isSklandRegion(row.region) ? row.region : null,
    endpoint_url: row.endpoint_url,
    capabilities: row.capabilities ?? [],
    enabled: row.enabled,
    healthy: row.enabled && Boolean(row.last_seen_at
      && now - Date.parse(String(row.last_seen_at)) <= Number(row.stale_after_ms ?? 30_000)),
    last_seen_at: normalizeTimestamp(row.last_seen_at),
    build_sha: row.build_sha,
    started_at: normalizeTimestamp(row.started_at),
    draining: row.draining,
    created_at: normalizeTimestamp(row.created_at)!,
    updated_at: normalizeTimestamp(row.updated_at)!,
  }))
}

export async function listEnabledSklandConnectorMachines(): Promise<Array<ConnectorMachineSecretRow & { display_name: string }>> {
  const result = await query<ConnectorMachineSecretRow & { display_name: string }>(`
    select machine_id, display_name, region, endpoint_url, encrypted_token
      from service_machine_registry
     where service_type = 'skland_connector' and enabled = true
       and region is not null and endpoint_url is not null and encrypted_token is not null
     order by updated_at desc, machine_id
  `)
  return result.rows
}

export async function touchServiceMachine(machineId: string): Promise<void> {
  await query(
    `update service_machine_registry set last_seen_at = now(), updated_at = now()
      where machine_id = $1 and service_type = 'skland_connector'`,
    [machineId],
  )
}

export async function createSklandConnectorMachine(input: {
  machineId: string
  displayName: string
  region: SklandRegion
  endpointUrl: string
  token: string
}): Promise<void> {
  const now = new Date().toISOString()
  await query(
    `insert into service_machine_registry
      (machine_id, service_type, display_name, region, endpoint_url, encrypted_token, enabled, created_at, updated_at)
     values ($1, 'skland_connector', $2, $3, $4, $5, true, $6, $6)`,
    [input.machineId, input.displayName, input.region, input.endpointUrl, encryptMachineSecret(input.token), now],
  )
}

export async function updateServiceMachine(input: {
  machineId: string
  displayName?: string
  region?: SklandRegion
  endpointUrl?: string
  token?: string
  enabled?: boolean
}): Promise<boolean> {
  const fields: string[] = ['updated_at = now()']
  const values: unknown[] = []
  const add = (sql: string, value: unknown) => {
    values.push(value)
    fields.push(`${sql} = $${values.length}`)
  }
  if (input.displayName !== undefined) add('display_name', input.displayName)
  if (input.region !== undefined) add('region', input.region)
  if (input.endpointUrl !== undefined) add('endpoint_url', input.endpointUrl)
  if (input.token !== undefined) add('encrypted_token', encryptMachineSecret(input.token))
  if (input.enabled !== undefined) add('enabled', input.enabled)
  values.push(input.machineId)
  const result = await query(
    `update service_machine_registry set ${fields.join(', ')} where machine_id = $${values.length}`,
    values,
  )
  return Boolean(result.rowCount)
}

export async function deleteServiceMachine(machineId: string): Promise<boolean> {
  const result = await query(
    `delete from service_machine_registry where machine_id = $1 and service_type = 'skland_connector'`,
    [machineId],
  )
  return Boolean(result.rowCount)
}

export function decryptMachineSecret(encrypted: string): string {
  const raw = Buffer.from(encrypted.replace(/^SERVICE-MACHINE-V1:/, ''), 'base64')
  if (raw.length <= 28) throw new Error('service machine secret is invalid')
  const decipher = createDecipheriv('aes-256-gcm', machineSecretKey(), raw.subarray(0, 12))
  decipher.setAuthTag(raw.subarray(12, 28))
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8')
}

function encryptMachineSecret(secret: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', machineSecretKey(), iv)
  const encrypted = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()])
  return `SERVICE-MACHINE-V1:${Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64')}`
}

function machineSecretKey(): Buffer {
  const secret = process.env.SERVICE_MACHINE_SECRET?.trim() || process.env.SKLAND_CREDENTIAL_SECRET?.trim()
  if (!secret || secret.length < 16) throw new Error('SERVICE_MACHINE_SECRET or SKLAND_CREDENTIAL_SECRET is required')
  return createHash('sha256').update(secret).digest()
}

function normalizeTimestamp(value: string | Date | null): string | null {
  if (value === null) return null
  return value instanceof Date ? value.toISOString() : value
}
