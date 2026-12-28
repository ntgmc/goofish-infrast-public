import type { QueryClient } from './postgres'
import { recordAdminOperationAuditInTransaction } from './admin-operation-audit-store'
import { filterSearch } from '../../src/lib/search'
import { query, withTransaction } from './postgres'
import { ensureDatabaseSchema as ensureSchema } from './schema'
import {
  getCdkBalanceAmount,
  getCdkItemCode,
  getCdkItemExpiresAt,
  getCdkScenarioQuotaLimit,
  getCdkProfileExpiresAt,
  getCdkType,
  isProfileCdkRecord,
  type CdkRecord,
  type CdkRecordStore,
  type OperatorFingerprint,
} from '../cdk-record'
import { normalizeRuntimePermission } from '../../src/lib/product-catalog'


export class CdkScenarioQuotaExceededError extends Error {
  readonly code = 'subscription_scenario_quota_exceeded' as const

  constructor(readonly limit: number) {
    super(limit ? `当前周期卡的场景对比额度已用完（${limit} 次），请升级方案。` : '维护卡已变更或到期，请刷新档案后重试。')
    this.name = 'CdkScenarioQuotaExceededError'
  }
}

export async function settleCdkScheduleQuota(jobId: string, now = new Date().toISOString()): Promise<boolean> {
  await ensureSchema()
  return withTransaction(async (client) => {
    const effect = await client.query<{ metadata_json: Record<string, unknown> }>(
      `select metadata_json from optimization_job_effects
       where job_id = $1 and effect_type = 'cdk_schedule_quota'
       for update`,
      [jobId],
    )
    const metadata = effect.rows[0]?.metadata_json
    if (!metadata || typeof metadata.key !== 'string') return false
    // A completion effect can be retried after the quota settlement itself
    // succeeded (for example, if behavior-event recording failed). Treat any
    // existing quota effect as already handled so the legacy fallback counter
    // cannot double-count the same successful job.
    if (metadata.status !== 'reserved') return true
    const selected = await client.query<{ record_json: CdkRecord }>(
      'select record_json from cdk_records where key = $1 for update', [metadata.key],
    )
    const record = selected.rows[0]?.record_json
    if (!record) throw new Error('CDK schedule quota record is missing.')
    const reserved = Math.max(0, Math.floor((record as CdkRecord & { schedule_generate_reserved_count?: number }).schedule_generate_reserved_count ?? 0))
    const next = {
      ...record,
      schedule_generate_reserved_count: Math.max(0, reserved - 1),
      schedule_generate_count: Math.max(0, Math.floor(record.schedule_generate_count ?? 0)) + 1,
    }
    await updateStoredCdkRecordInTransaction(client, metadata.key, next)
    await client.query(
      `update optimization_job_effects
          set metadata_json = metadata_json || $2::jsonb, applied_at = $3
        where job_id = $1 and effect_type = 'cdk_schedule_quota'`,
      [jobId, JSON.stringify({ status: 'applied' }), now],
    )
    return true
  })
}

export async function releaseCdkScheduleQuotaInTransaction(
  client: QueryClient,
  jobId: string,
  now = new Date().toISOString(),
): Promise<boolean> {
  const effect = await client.query<{ metadata_json: Record<string, unknown> }>(
    `select metadata_json from optimization_job_effects
     where job_id = $1 and effect_type = 'cdk_schedule_quota'
       and coalesce(metadata_json->>'status', 'reserved') = 'reserved'
     for update`,
    [jobId],
  )
  const metadata = effect.rows[0]?.metadata_json
  if (!metadata || typeof metadata.key !== 'string') return false
  const selected = await client.query<{ record_json: CdkRecord }>(
    'select record_json from cdk_records where key = $1 for update', [metadata.key],
  )
  const record = selected.rows[0]?.record_json
  if (record) {
    const reserved = Math.max(0, Math.floor((record as CdkRecord & { schedule_generate_reserved_count?: number }).schedule_generate_reserved_count ?? 0))
    await updateStoredCdkRecordInTransaction(client, metadata.key, {
      ...record,
      schedule_generate_reserved_count: Math.max(0, reserved - 1),
    })
  }
  await client.query(
    `update optimization_job_effects
        set metadata_json = metadata_json || $2::jsonb, applied_at = $3
      where job_id = $1 and effect_type = 'cdk_schedule_quota'`,
    [jobId, JSON.stringify({ status: 'released' }), now],
  )
  return true
}

export async function carryScenarioQuota(client: QueryClient, oldKey: string, previous: CdkRecord, nextKey: string) {
  const limit = getCdkScenarioQuotaLimit(previous)
  if (limit === null) return {}
  // Move outstanding reservations with the unused quota. Old effects keep their original key.
  await updateStoredCdkRecordInTransaction(client, oldKey, {
    ...previous, scenario_quota_successor: nextKey, scenario_comparison_reserved_count: 0,
  })
  return {
    scenario_quota_carried: Math.max(0, limit - (previous.scenario_comparison_count ?? 0)),
    scenario_comparison_reserved_count: previous.scenario_comparison_reserved_count ?? 0,
  }
}

async function lockScenarioQuota(client: QueryClient, key: string) {
  for (;;) {
    const result = await client.query<{ record_json: CdkRecord }>(
      'select record_json from cdk_records where key = $1 for update', [key],
    )
    const record = result.rows[0]?.record_json
    if (!record?.scenario_quota_successor) return { key, record }
    key = record.scenario_quota_successor
  }
}

export async function reserveCdkScenarioQuotaInTransaction(
  client: QueryClient,
  input: { jobId: string; codeHash: string; now?: string },
): Promise<boolean> {
  const key = `cdk/${input.codeHash}.json`
  const selected = await client.query<{ record_json: CdkRecord }>(
    `select record_json from cdk_records where key = $1 and status = 'used' for update`, [key],
  )
  const record = selected.rows[0]?.record_json
  if (!record) throw new Error('CDK scenario quota record is missing.')
  const limit = getCdkScenarioQuotaLimit(record)
  if (limit === null) return false
  const expiry = getCdkProfileExpiresAt(record)
  if (expiry && Date.parse(expiry) <= Date.now()) throw new CdkScenarioQuotaExceededError(0)
  const completed = Math.max(0, Math.floor(record.scenario_comparison_count ?? 0))
  const reserved = Math.max(0, Math.floor(record.scenario_comparison_reserved_count ?? 0))
  if (completed + reserved >= limit) throw new CdkScenarioQuotaExceededError(limit)
  const effect = await client.query(
    `insert into optimization_job_effects (job_id, effect_type, metadata_json, applied_at)
     values ($1, 'cdk_scenario_quota', $2::jsonb, $3)
     on conflict (job_id, effect_type) do nothing returning job_id`,
    [input.jobId, JSON.stringify({ key, limit, status: 'reserved' }), input.now ?? new Date().toISOString()],
  )
  if (!effect.rowCount) return true
  await updateStoredCdkRecordInTransaction(client, key, {
    ...record,
    scenario_comparison_reserved_count: reserved + 1,
  })
  return true
}

export async function settleCdkScenarioQuotaInTransaction(
  client: QueryClient,
  jobId: string,
  now = new Date().toISOString(),
): Promise<boolean> {
  const effect = await client.query<{ metadata_json: Record<string, unknown> }>(
    `select metadata_json from optimization_job_effects
       where job_id = $1 and effect_type = 'cdk_scenario_quota'
         and coalesce(metadata_json->>'status', 'reserved') = 'reserved' for update`, [jobId],
  )
  const metadata = effect.rows[0]?.metadata_json
  if (!metadata || typeof metadata.key !== 'string') return false
  const { key, record } = await lockScenarioQuota(client, metadata.key)
  if (!record) throw new Error('CDK scenario quota record is missing.')
  await updateStoredCdkRecordInTransaction(client, key, {
    ...record,
    scenario_comparison_reserved_count: Math.max(0, Math.floor(record.scenario_comparison_reserved_count ?? 0) - 1),
    scenario_comparison_count: Math.max(0, Math.floor(record.scenario_comparison_count ?? 0)) + 1,
  })
  await client.query(
    `update optimization_job_effects
        set metadata_json = metadata_json || $2::jsonb, applied_at = $3
      where job_id = $1 and effect_type = 'cdk_scenario_quota'`,
    [jobId, JSON.stringify({ status: 'applied' }), now],
  )
  return true
}

export async function releaseCdkScenarioQuotaInTransaction(
  client: QueryClient,
  jobId: string,
  now = new Date().toISOString(),
): Promise<boolean> {
  const effect = await client.query<{ metadata_json: Record<string, unknown> }>(
    `select metadata_json from optimization_job_effects
       where job_id = $1 and effect_type = 'cdk_scenario_quota'
         and coalesce(metadata_json->>'status', 'reserved') = 'reserved' for update`, [jobId],
  )
  const metadata = effect.rows[0]?.metadata_json
  if (!metadata || typeof metadata.key !== 'string') return false
  const { key, record } = await lockScenarioQuota(client, metadata.key)
  if (record) {
    await updateStoredCdkRecordInTransaction(client, key, {
      ...record,
      scenario_comparison_reserved_count: Math.max(0, Math.floor(record.scenario_comparison_reserved_count ?? 0) - 1),
    })
  }
  await client.query(
    `update optimization_job_effects
        set metadata_json = metadata_json || $2::jsonb, applied_at = $3
      where job_id = $1 and effect_type = 'cdk_scenario_quota'`,
    [jobId, JSON.stringify({ status: 'released' }), now],
  )
  return true
}

export async function listCdkRecordsByKeys(keys: string[]): Promise<Map<string, CdkRecord>> {
  if (keys.length === 0) return new Map()
  await ensureSchema()
  const result = await query<{ key: string; record_json: CdkRecord }>(
    'select key, record_json from cdk_records where key = any($1::text[])',
    [keys],
  )
  return new Map(result.rows.map((row) => [row.key, row.record_json]))
}

export async function claimCdkRecord(client: QueryClient, key: string): Promise<CdkRecord | null> {
  const result = await client.query<{ record_json: CdkRecord }>(
    `update cdk_records
     set status = 'claiming', record_revision = record_revision + 1, updated_at = now(),
         record_json = jsonb_set(record_json, '{status}', '"claiming"'::jsonb)
     where key = $1 and status = 'unused'
     returning record_json`,
    [key],
  )
  return result.rows[0]?.record_json ?? null
}

export async function completeCdkRedemption(client: QueryClient, key: string, record: CdkRecord): Promise<void> {
  const storedRecord = normalizeCdkRecordForPersistence(record)
  const result = await client.query(
    `update cdk_records
     set status = 'used', cdk_type = $2, permission = $3, balance_amount = $4::numeric,
         item_code = $5, item_expires_at = $6, license_order_hash = $7, record_json = $8::jsonb,
         record_revision = record_revision + 1, updated_at = now()
     where key = $1 and status = 'claiming'`,
    [key, getCdkType(storedRecord), storedRecord.permission, getCdkBalanceAmount(storedRecord), getCdkItemCode(storedRecord), getCdkItemExpiresAt(storedRecord), storedRecord.license_order_hash, JSON.stringify(storedRecord)],
  )
  if (result.rowCount !== 1) throw new Error('CDK redemption claim was lost before completion')
}

export async function recordOperatorFingerprintInTransaction(
  client: QueryClient,
  record: CdkRecord,
  fingerprint: OperatorFingerprint,
): Promise<CdkRecord> {
  const key = `cdk/${record.code_hash}.json`
  const selected = await client.query<{ record_json: CdkRecord }>(
    "select record_json from cdk_records where key = $1 and status = 'used' for update",
    [key],
  )
  const current = selected.rows[0]?.record_json
  if (!current) return record
  const baseline = current.baseline_operator_fingerprint ?? fingerprint
  if (
    current.baseline_operator_fingerprint?.hash === baseline.hash
    && current.latest_operator_fingerprint?.hash === fingerprint.hash
  ) return current
  const next = normalizeCdkRecordForPersistence({
    ...current,
    baseline_operator_fingerprint: baseline,
    latest_operator_fingerprint: fingerprint,
  })
  const updated = await client.query<{ record_json: CdkRecord }>(
    `update cdk_records
     set record_json = $2::jsonb, record_revision = record_revision + 1, updated_at = now()
     where key = $1 and status = 'used'
     returning record_json`,
    [key, JSON.stringify(next)],
  )
  if (updated.rowCount !== 1 || !updated.rows[0]) {
    throw new Error('CDK record changed before its operator fingerprint could be updated')
  }
  return updated.rows[0].record_json
}

export async function getCdkIssuanceBatch(id: string, admin: string) {
  await ensureSchema()
  const result = await query<{ operation_id: string; created_at: Date; codes: Array<{ id: string; status: string }> }>(
    `select b.operation_id, b.created_at,
       jsonb_agg(jsonb_build_object('id',left(h.hash,12),'status',coalesce(c.status,'missing')) order by h.position) as codes
     from cdk_issuance_batches b cross join lateral unnest(b.code_hashes) with ordinality h(hash,position)
     left join cdk_records c on c.key='cdk/'||h.hash||'.json'
     where b.operation_id=$1 and b.admin_username=$2 group by b.operation_id`, [id, admin],
  )
  return result.rows[0] ?? null
}

export async function voidUnusedBatchCodes(id: string, admin: string, reason: string) {
  await ensureSchema()
  return withTransaction(async client => {
    const batch = await client.query<{ code_hashes: string[] }>(
      'select code_hashes from cdk_issuance_batches where operation_id=$1 and admin_username=$2 for update', [id, admin],
    )
    if (!batch.rows[0]) return null
    const updated = await client.query<{ code_hash: string }>(`update cdk_records set status='revoked',
      record_json=record_json||jsonb_build_object('status','revoked','revoked_at',now()),
      record_revision=record_revision+1, updated_at=now()
      where key=any($1::text[]) and status='unused' returning code_hash`, [batch.rows[0].code_hashes.map(hash => `cdk/${hash}.json`)])
    if (updated.rowCount) await recordAdminOperationAuditInTransaction(client, {
      actorUsername: admin, action: 'cdk_batch.void_unused', targetType: 'cdk_batch', targetId: id, reason,
      requestId: id, after: { voided: updated.rows.map(row => row.code_hash.slice(0, 12)) },
    })
    return updated.rowCount ?? 0
  })
}

export function createPostgresCdkRecordStore(): CdkRecordStore {
  return {
    get: async (key) => {
      await ensureSchema()
      const result = await query<{ record_json: CdkRecord }>(
        'select record_json from cdk_records where key = $1',
        [key],
      )
      return result.rows[0]?.record_json ?? null
    },
    create: async (key, record) => {
      await ensureSchema()
      await insertCdkRecord({ query }, key, record)
    },
    createBatch: async (entries, operation) => {
      if (entries.length === 0) return
      await ensureSchema()
      return withTransaction(async (client) => {
        if (operation) {
          const { id, admin, requestHash } = operation
          const inserted = await client.query(`insert into cdk_issuance_batches(operation_id,admin_username,request_hash,code_hashes)
            values ($1,$2,$3,$4) on conflict (operation_id) do nothing`, [id, admin, requestHash, entries.map(entry => entry.record.code_hash)])
          if (!inserted.rowCount) {
            const match = await client.query(`select 1 from cdk_issuance_batches
              where operation_id=$1 and admin_username=$2 and request_hash=$3`, [id, admin, requestHash])
            return match.rowCount ? 'replayed' as const : 'conflict' as const
          }
          await recordAdminOperationAuditInTransaction(client, {
            actorUsername: admin, action: 'cdk_batch.issue', targetType: 'cdk_batch', targetId: id,
            reason: '生成兑换码', requestId: id, after: { count: entries.length, cdk_type: getCdkType(entries[0].record) },
          })
        }
        for (const entry of entries) {
          await insertCdkRecord(client, entry.key, entry.record)
        }
      })
    },
    mutate: async (key, mutate, options) => {
      await ensureSchema()
      return withTransaction(async (client) => {
        const selected = await client.query<{ record_json: CdkRecord }>(
          'select record_json from cdk_records where key = $1 for update',
          [key],
        )
        const current = selected.rows[0]
        if (!current) return null
        if (current.record_json.status === 'revoked') return current.record_json
        if (options?.allowedStatuses && !options.allowedStatuses.includes(current.record_json.status)) return current.record_json

        const mutated = mutate(current.record_json)
        if (!mutated) return current.record_json
        if (mutated.status !== current.record_json.status) {
          const isValidTransition = (
            (current.record_json.status === 'used' && mutated.status === 'frozen')
            || (current.record_json.status === 'frozen' && mutated.status === 'used')
            || ((current.record_json.status === 'used' || current.record_json.status === 'frozen') && mutated.status === 'revoked')
          ) && options?.allowedStatuses?.includes(current.record_json.status)
          if (!isValidTransition) {
            throw new Error('CDK status transition requires an explicit allowed source status')
          }
        }

        const next = normalizeCdkRecordForPersistence(mutated)
        const result = await client.query<{ record_json: CdkRecord }>(
          `update cdk_records
           set status = $2, cdk_type = $3, permission = $4, balance_amount = $5::numeric,
               item_code = $6, item_expires_at = $7, license_order_hash = $8, record_json = $9::jsonb,
               record_revision = record_revision + 1, updated_at = now()
           where key = $1 and status <> 'revoked'
           returning record_json`,
          [key, next.status, getCdkType(next), next.permission, getCdkBalanceAmount(next), getCdkItemCode(next),
            getCdkItemExpiresAt(next), next.license_order_hash, JSON.stringify(next)],
        )
        if (result.rowCount !== 1 || !result.rows[0]) throw new Error('CDK record changed before it could be updated')
        const linked = await syncLinkedProfileAuthorization(client, key, next)
        options?.onProfileSync?.(linked)
        return result.rows[0].record_json
      })
    },
    incrementScheduleGenerateCount: async (key, jobId) => {
      await ensureSchema()
      if (jobId) {
        return withTransaction(async (client) => {
          const effect = await client.query(
            `insert into optimization_job_effects (job_id, effect_type, metadata_json, applied_at)
             values ($1, 'cdk_schedule_generate', $2::jsonb, now())
             on conflict (job_id, effect_type) do nothing
             returning job_id`,
            [jobId, JSON.stringify({ key, status: 'applied' })],
          )
          if (!effect.rowCount) return true
          const result = await client.query(
            `update cdk_records
             set record_json = jsonb_set(
                   record_json,
                   '{schedule_generate_count}',
                   to_jsonb(coalesce(nullif(record_json->>'schedule_generate_count', '')::integer, 0) + 1),
                   true
                 ),
                 record_revision = record_revision + 1,
                 updated_at = now()
             where key = $1 and status = 'used'`,
            [key],
          )
          if (result.rowCount === 1) return true
          await client.query(
            `delete from optimization_job_effects where job_id = $1 and effect_type = 'cdk_schedule_generate'`,
            [jobId],
          )
          return false
        })
      }
      const result = await query(
        `update cdk_records
         set record_json = jsonb_set(
               record_json,
               '{schedule_generate_count}',
               to_jsonb(coalesce(nullif(record_json->>'schedule_generate_count', '')::integer, 0) + 1),
               true
             ),
             record_revision = record_revision + 1,
             updated_at = now()
         where key = $1 and status = 'used'`,
        [key],
      )
      return result.rowCount === 1
    },
    deleteUnused: async (key) => {
      await ensureSchema()
      const result = await query("delete from cdk_records where key = $1 and status = 'unused' returning key", [key])
      return result.rowCount === 1
    },
    list: async (prefix) => {
      await ensureSchema()
      const result = await query<{ record_json: CdkRecord }>(
        'select record_json from cdk_records where key like $1 order by created_at desc nulls last, key asc',
        [`${prefix}%`],
      )
      return result.rows.map((row) => row.record_json)
    },
    listAdminPage: async (options) => {
      await ensureSchema()
      const values: unknown[] = []
      const conditions = ["key like 'cdk/%'"]
      const add = (value: unknown) => {
        values.push(value)
        return `$${values.length}`
      }
      if (options.status !== 'all') conditions.push(`status = ${add(options.status)}`)
      if (options.permission !== 'all') conditions.push(`permission = ${add(options.permission)}`)
      if (options.cdkType !== 'all') conditions.push(`cdk_type = ${add(options.cdkType)}`)
      const riskExpression = `(status = 'frozen' or jsonb_array_length(coalesce(record_json->'risk_events', '[]'::jsonb)) > 0)`
      const generatedExpression = `coalesce(nullif(record_json->>'schedule_generate_count', '')::integer, 0) > 0`
      if (options.riskOnly) conditions.push(riskExpression)
      if (options.risk !== 'all') conditions.push(options.risk === 'yes' ? riskExpression : `not ${riskExpression}`)
      if (options.generated !== 'all') conditions.push(options.generated === 'yes' ? generatedExpression : `not (${generatedExpression})`)

      if (options.search.trim()) {
        // ponytail: scan searchable fields before pagination; add a stored pinyin index if CDK volume warrants it.
        const candidates = await query<{ key: string; search_text: string }>(
          `select key, concat_ws(' ', code_hash, license_order_hash, record_json->>'order_note') as search_text
           from cdk_records where ${conditions.join(' and ')}`,
          values,
        )
        conditions.push(`key = any(${add(filterSearch(candidates.rows, options.search, (row) => row.search_text).map((row) => row.key))}::text[])`)
      }
      const where = conditions.join(' and ')
      const countResult = await query<{ total: string }>(`select count(*)::text as total from cdk_records where ${where}`, values)
      const total = Number(countResult.rows[0]?.total ?? 0)
      const totalPages = total === 0 ? 0 : Math.ceil(total / options.pageSize)
      const page = totalPages === 0 ? 1 : Math.min(options.page, totalPages)
      const limit = add(options.pageSize)
      const offset = add((page - 1) * options.pageSize)
      const result = await query<{ record_json: CdkRecord; linked: boolean }>(
        `select record_json, key in (select cdk_key from user_game_accounts where cdk_key is not null) as linked from cdk_records where ${where}
         order by created_at desc nulls last, key asc limit ${limit} offset ${offset}`,
        values,
      )
      const linkedHashes = new Set(result.rows.filter(row => row.linked).map(row => row.record_json.code_hash))
      return { records: result.rows.map((row) => row.record_json), linkedHashes, total, page, totalPages }
    },
  }
}

async function insertCdkRecord(client: QueryClient, key: string, record: CdkRecord): Promise<void> {
  const storedRecord = normalizeCdkRecordForPersistence(record)
  const result = await client.query(
    `insert into cdk_records
      (key, code_hash, cdk_type, status, permission, balance_amount, item_code, item_expires_at, license_order_hash, record_json, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6::numeric, $7, $8, $9, $10::jsonb, $11, now())
     on conflict (key) do nothing`,
    [
      key,
      storedRecord.code_hash,
      getCdkType(storedRecord),
      storedRecord.status,
      storedRecord.permission,
      getCdkBalanceAmount(storedRecord),
      getCdkItemCode(storedRecord),
      getCdkItemExpiresAt(storedRecord),
      storedRecord.license_order_hash,
      JSON.stringify(storedRecord),
      storedRecord.created_at || null,
    ],
  )
  if (result.rowCount !== 1) throw new Error('CDK record already exists')
}

async function updateStoredCdkRecordInTransaction(
  client: QueryClient,
  key: string,
  record: CdkRecord,
): Promise<void> {
  const storedRecord = normalizeCdkRecordForPersistence(record)
  const result = await client.query(
    `update cdk_records
        set status = $2, cdk_type = $3, permission = $4, balance_amount = $5::numeric,
            item_code = $6, item_expires_at = $7, license_order_hash = $8,
            record_json = $9::jsonb, record_revision = record_revision + 1, updated_at = now()
      where key = $1`,
    [key, storedRecord.status, getCdkType(storedRecord), storedRecord.permission,
      getCdkBalanceAmount(storedRecord), getCdkItemCode(storedRecord), getCdkItemExpiresAt(storedRecord),
      storedRecord.license_order_hash, JSON.stringify(storedRecord)],
  )
  if (result.rowCount !== 1) throw new Error('CDK record changed before its schedule quota could be updated')
}

function normalizeCdkRecordForPersistence(record: CdkRecord): CdkRecord {
  if (!isProfileCdkRecord(record)) return record
  return { ...record, permission: normalizeRuntimePermission(record.permission) }
}

async function syncLinkedProfileAuthorization(client: QueryClient, cdkKey: string, record: CdkRecord): Promise<boolean> {
  if (!isProfileCdkRecord(record) || !['used', 'frozen', 'revoked'].includes(record.status)) return false
  const permission = normalizeRuntimePermission(record.permission)
  const status = record.status === 'used' ? 'active' : record.status
  const updatedAt = new Date().toISOString()
  const patch = JSON.stringify({ permission, status, updated_at: updatedAt })
  const result = await client.query(
    `update user_game_accounts
        set permission = $2,
            status = $3,
            updated_at = $4,
            record_json = record_json || $5::jsonb
      where cdk_key = $1`,
    [cdkKey, permission, status, updatedAt, patch],
  )
  return Boolean(result.rowCount)
}
