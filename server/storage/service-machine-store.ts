import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { query, withTransaction } from './postgres'
import { recordAdminOperationAuditInTransaction, type AdminOperationAuditInput } from './admin-operation-audit-store'
import { isSklandRegion, type SklandRegion } from '../../shared/skland-region'

export type ServiceMachineType = 'skland_connector' | 'optimization_worker'

export type ServiceMachineRecord = {
  revision: number | null
  machine_id: string
  service_type: ServiceMachineType
  display_name: string
  region: SklandRegion | null
  endpoint_url: string | null
  capabilities: string[]
  enabled: boolean
  healthy: boolean
  probe_status: 'pending' | 'failed' | 'stale' | 'ready' | null
  last_seen_at: string | null
  build_sha: string | null
  started_at: string | null
  draining: boolean
  created_at: string
  updated_at: string
}

type ServiceMachineRow = {
  revision: number | null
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
  probe_status: ServiceMachineRecord['probe_status']
}

type ConnectorMachineSecretRow = { region: string } & (
  | { machine_id: null }
  | { machine_id: string; endpoint_url: string; encrypted_token: string; revision: number }
)

export async function listServiceMachines(): Promise<ServiceMachineRecord[]> {
  const result = await query<ServiceMachineRow>(`
    select machine_id, service_type, display_name, region, endpoint_url, capabilities, enabled,
           last_seen_at, build_sha, started_at, draining, created_at, updated_at,
           coalesce(stale_after_ms, 30000) as stale_after_ms, revision, probe_status
      from (
        select machine_id, service_type, display_name, region, endpoint_url, capabilities, enabled,
               last_seen_at, build_sha, started_at, draining, created_at, updated_at, stale_after_ms, revision,
               case when metadata->>'probe_at' is null then 'pending'
                    when (metadata->>'probe_at')::timestamptz < now() - interval '30 seconds' then 'stale'
                    when metadata->>'probe_ok' = 'true' then 'ready' else 'failed' end as probe_status
          from service_machine_registry where service_type = 'skland_connector'
        union all
        select machine.machine_id, machine.service_type, machine.display_name, null, null, runtime.capabilities,
               machine.enabled, runtime.heartbeat_at, runtime.build_sha, runtime.started_at, coalesce(runtime.draining, false),
               machine.created_at, machine.updated_at, runtime.stale_after_ms,
               case when runtime.machine_id is not null then machine.revision end, null
          from service_machine_registry machine
          left join lateral (
            select * from optimize_worker_registry worker
             where worker.machine_id = machine.machine_id or (worker.machine_id is null and worker.worker_id = machine.machine_id)
             order by (not worker.draining and worker.heartbeat_at + worker.stale_after_ms * interval '1 millisecond' > now()) desc,
                      worker.heartbeat_at desc limit 1
          ) runtime on true where machine.service_type = 'optimization_worker'
        union all
        select worker.worker_id, 'optimization_worker', worker.worker_id, null, null, worker.capabilities, true,
               worker.heartbeat_at, worker.build_sha, worker.started_at, worker.draining, worker.started_at, worker.heartbeat_at,
               worker.stale_after_ms, null, null
          from optimize_worker_registry worker
         where worker.machine_id is null and not exists (select 1 from service_machine_registry where machine_id = worker.worker_id)
      ) machines
     order by service_type, enabled desc, updated_at desc
  `)
  const now = Date.now()
  return result.rows.map((row) => ({
    machine_id: row.machine_id,
    revision: row.revision,
    service_type: row.service_type,
    display_name: row.display_name,
    region: isSklandRegion(row.region) ? row.region : null,
    endpoint_url: row.endpoint_url,
    capabilities: row.capabilities ?? [],
    enabled: row.enabled,
    probe_status: row.probe_status,
    healthy: row.enabled && !row.draining && (row.service_type === 'skland_connector' ? row.probe_status === 'ready'
      : Boolean(row.last_seen_at && now - Date.parse(String(row.last_seen_at)) <= Number(row.stale_after_ms ?? 30_000))),
    last_seen_at: normalizeTimestamp(row.last_seen_at),
    build_sha: row.build_sha,
    started_at: normalizeTimestamp(row.started_at),
    draining: row.draining,
    created_at: normalizeTimestamp(row.created_at)!,
    updated_at: normalizeTimestamp(row.updated_at)!,
  }))
}

export async function listSklandConnectorDirectory(): Promise<ConnectorMachineSecretRow[]> {
  const result = await query<ConnectorMachineSecretRow>(`
    select managed.region, machine_id, endpoint_url, encrypted_token, revision
      from skland_managed_regions managed
      left join service_machine_registry machine on machine.region = managed.region
        and machine.service_type = 'skland_connector' and machine.enabled
     order by machine.created_at, machine_id
  `)
  return result.rows
}

export async function touchServiceMachine(machineId: string, revision: number, healthy: boolean, startedAt: string): Promise<void> {
  await query(
    `update service_machine_registry set last_seen_at = case when $3 then now() else last_seen_at end,
       metadata = metadata || jsonb_build_object('probe_at', $4::timestamptz, 'probe_ok', $3::boolean)
      where machine_id = $1 and revision = $2 and enabled and service_type = 'skland_connector'
        and (metadata->>'probe_at' is null or (metadata->>'probe_at')::timestamptz <= $4)`,
    [machineId, revision, healthy, startedAt],
  )
}

type MachineChange =
  | { action: 'create_skland_connector'; operation_id: string; display_name: string; region: SklandRegion; endpoint_url: string; token: string }
  | { action: 'update'; machine_id: string; expected_revision: number; display_name?: string; region?: SklandRegion; endpoint_url?: string; token?: string; enabled?: boolean }
  | { action: 'delete'; machine_id: string; expected_revision: number }

const configColumns = 'machine_id, service_type, display_name, region, endpoint_url, enabled, revision'
type MachineConfig = Pick<ServiceMachineRecord, 'machine_id' | 'service_type' | 'display_name' | 'region' | 'endpoint_url' | 'enabled' | 'revision'>

export function changeServiceMachine(input: MachineChange, audit: Pick<AdminOperationAuditInput, 'actorUsername' | 'reason' | 'requestId' | 'clientIp'>) {
  return withTransaction(async client => {
    const id = input.action === 'create_skland_connector' ? `skland-${input.operation_id.toLowerCase()}` : input.machine_id
    let before: MachineConfig | null = null
    let after: MachineConfig | null = null
    if (input.action === 'create_skland_connector') {
      // The receipt survives deletion, so a delayed retry cannot recreate a removed connector.
      const hash = createHash('sha256').update(JSON.stringify([audit.actorUsername, input.display_name, input.region, input.endpoint_url, input.token])).digest('hex')
      const receipt = await client.query(`insert into service_machine_creations (operation_id, request_hash)
        values ($1, $2) on conflict do nothing`, [input.operation_id, hash])
      if (!receipt.rowCount) {
        const match = await client.query('select 1 from service_machine_creations where operation_id = $1 and request_hash = $2', [input.operation_id, hash])
        return match.rowCount ? { machine_id: id, replayed: true } : 'conflict' as const
      }
      after = (await client.query<MachineConfig>(`insert into service_machine_registry
        (machine_id, service_type, display_name, region, endpoint_url, encrypted_token, created_at, updated_at)
        values ($1, 'skland_connector', $2, $3, $4, $5, now(), now()) returning ${configColumns}`,
      [id, input.display_name, input.region, input.endpoint_url, encryptMachineSecret(input.token)])).rows[0]
    } else {
      before = (await client.query<MachineConfig>(`select ${configColumns} from service_machine_registry where machine_id = $1 for update`, [id])).rows[0]
      if (!before || before.revision !== input.expected_revision) return 'conflict' as const
      if (input.action === 'delete') {
        if (before.service_type !== 'skland_connector' || before.enabled) return 'disable_first' as const
        await client.query('delete from service_machine_registry where machine_id = $1', [id])
      } else {
        if (before.service_type === 'optimization_worker') {
          if (input.region || input.endpoint_url || input.token) return 'invalid' as const
          if (!(await client.query('select 1 from optimize_worker_registry where machine_id = $1 limit 1', [id])).rowCount) return 'conflict' as const
        }
        after = (await client.query<MachineConfig>(`update service_machine_registry set revision = revision + 1, updated_at = now(),
          display_name = coalesce($2, display_name), region = coalesce($3, region), endpoint_url = coalesce($4, endpoint_url),
          encrypted_token = coalesce($5, encrypted_token), enabled = coalesce($6, enabled), last_seen_at = null,
          metadata = metadata - 'probe_at' - 'probe_ok'
          where machine_id = $1 returning ${configColumns}`,
        [id, input.display_name, input.region, input.endpoint_url, input.token ? encryptMachineSecret(input.token) : null, input.enabled])).rows[0]
      }
    }
    const action = input.action === 'create_skland_connector' ? 'create' : input.action
    await recordAdminOperationAuditInTransaction(client, { ...audit, action: `service_machine.${action}`, targetType: 'service_machine', targetId: id,
      before, after: after && { ...after, token_updated: input.action !== 'delete' && Boolean(input.token) } })
    return { machine_id: id, replayed: false }
  })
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
