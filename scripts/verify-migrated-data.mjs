import { stat, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import pg from 'pg'
import { missingResultDependencies } from '../server/result-read-contract.mjs'
import databaseSchemaContract from '../server/database-schema-contract.json' with { type: 'json' }
import {
  MIGRATION_STORES,
  createStoreDigest,
  TARGET_SCHEMA_CHECKSUM,
  validateMigrationExport,
} from './migration-verifier-lib.mjs'

const startedAt = Date.now()
const databaseUrl = String(process.env.DATABASE_URL ?? '').trim()
if (!databaseUrl) throw new Error('[verify-migrated-data] DATABASE_URL is required')

const argumentsMap = parseArguments(process.argv.slice(2))
const exportPath = argumentsMap.export || process.env.MIGRATION_EXPORT_PATH || ''
if (exportPath && (await stat(resolve(exportPath))).size > 32 * 1024 * 1024) throw new Error('legacy migration export exceeds 32 MiB')
const expected = exportPath
  ? validateMigrationExport(JSON.parse(await readFile(resolve(exportPath), 'utf8')))
  : null
const allowAdditionalRows = process.env.MIGRATION_ALLOW_ADDITIONAL_ROWS === 'true'
const connectionTimeoutMs = readPositiveInteger('MIGRATION_VERIFY_CONNECTION_TIMEOUT_MS', 10_000)
const statementTimeoutMs = readPositiveInteger('MIGRATION_VERIFY_STATEMENT_TIMEOUT_MS', 30_000)
const overallTimeoutMs = readPositiveInteger('MIGRATION_VERIFY_OVERALL_TIMEOUT_MS', 120_000)
const deadline = startedAt + overallTimeoutMs
const client = new pg.Client({
  connectionString: databaseUrl,
  application_name: 'goofish-infrast-v1-verify',
  connectionTimeoutMillis: Math.min(connectionTimeoutMs, overallTimeoutMs),
  statement_timeout: statementTimeoutMs,
  query_timeout: statementTimeoutMs + 5_000,
  idle_in_transaction_session_timeout: overallTimeoutMs,
})

const report = {
  ok: false,
  schema_version: databaseSchemaContract.version,
  checksum_version: 2,
  comparison: expected ? 'export' : 'internal_only',
  counts: {},
  key_sha256: {},
  content_sha256: {},
  invalid_credential_formats: 0,
  unvalidated_constraints: 0,
  sequences: 0,
}

try {
  await client.connect()
  await query('begin isolation level repeatable read read only')
  const snapshotStart = Date.now()
  await assertSchemaIdentity()
  await assertCriticalTablesAndPrimaryKeys()
  const dependencies = await query(missingResultDependencies)
  if (dependencies.rows.length) throw new Error(`Missing result dependencies: ${dependencies.rows.map(row => row.name).join(', ')}`)
  await assertBusinessReferences()
  for (const [storeName, definition] of Object.entries(MIGRATION_STORES)) {
    const digest = await readStoreRows(storeName, definition, expected?.[storeName])
    report.counts[storeName] = digest.count
    report.key_sha256[storeName] = digest.keys
    report.content_sha256[storeName] = digest.content
  }
  const inconsistentCdks = await query(
    `select count(*)::int as count from cdk_records
      where code_hash is distinct from record_json->>'code_hash'
         or cdk_type is distinct from coalesce(record_json->>'cdk_type', 'profile')
         or status is distinct from record_json->>'status'
         or permission is distinct from record_json->>'permission'
         or license_order_hash is distinct from record_json->>'license_order_hash'`,
  )
  if (inconsistentCdks.rows[0].count > 0) throw new Error('CDK typed columns do not match their JSON records')
  report.unvalidated_constraints = await assertIndexesAndConstraints()
  report.invalid_credential_formats = await countInvalidCredentialFormats()
  if (report.invalid_credential_formats > 0) throw new Error('stored Skland credentials contain an invalid encrypted format')
  report.sequences = await countSequences()
  await query('commit')
  report.elapsed_ms = Date.now() - startedAt
  report.snapshot_ms = Date.now() - snapshotStart
  report.ok = true
  console.log(JSON.stringify({ type: 'migration_verification', ...report }))
} finally {
  await client.end()
}

async function assertSchemaIdentity() {
  const result = await query(
    `select checksum, minimum_app_version, status
       from goofish_schema_migrations
      where version = $1`,
    [databaseSchemaContract.version],
  )
  const migration = result.rows[0]
  if (!migration || migration.status !== 'completed' || migration.checksum !== TARGET_SCHEMA_CHECKSUM
    || migration.minimum_app_version !== databaseSchemaContract.minimum_app_version) {
    throw new Error(`database schema ${databaseSchemaContract.version} is not fully applied`)
  }
}

async function assertCriticalTablesAndPrimaryKeys() {
  const tables = [
    'admin_users', 'announcements', 'cdk_records', 'cdk_redemption_idempotency',
    'goofish_schema_migrations', 'usage_events', 'user_accounts', 'user_game_accounts',
    'detail_retention_control', 'detail_retention_holds',
  ]
  const result = await query(
    `select required.name, to_regclass('public.' || required.name) is not null as exists,
            exists (
              select 1 from pg_constraint item_constraint
               where item_constraint.conrelid = to_regclass('public.' || required.name)
                 and item_constraint.contype = 'p'
            ) as has_primary_key
       from unnest($1::text[]) as required(name)`,
    [tables],
  )
  const invalid = result.rows.filter((row) => !row.exists || !row.has_primary_key)
  if (invalid.length > 0) throw new Error(`missing critical table or primary key: ${invalid.map((row) => row.name).join(', ')}`)
}

async function readStoreRows(storeName, definition, expectedRows) {
  const primaryKey = quoteIdentifier(definition.primaryKey)
  const jsonColumn = quoteIdentifier(definition.jsonColumn)
  const table = quoteIdentifier(storeName)
  const all = createStoreDigest()
  const unmatched = new Map(expectedRows?.map(row => [row.primaryKey, row]))
  const exported = createStoreDigest()
  const selected = createStoreDigest()
  await query(`declare records no scroll cursor for select ${primaryKey} as "primaryKey", ${jsonColumn} as value
    from ${table} order by ${primaryKey} collate "C"`)
  for (;;) {
    const page = await query('fetch forward 256 from records')
    for (const row of page.rows) {
      all.add(row)
      if (unmatched.has(row.primaryKey)) {
        exported.add(unmatched.get(row.primaryKey))
        selected.add(row)
        unmatched.delete(row.primaryKey)
      }
    }
    if (page.rowCount < 256) break
  }
  await query('close records')
  const result = all.finish()
  if (unmatched.size) throw new Error(`${storeName} is missing ${unmatched.size} exported primary keys`)
  if (expectedRows && !allowAdditionalRows && result.count !== expectedRows.length) throw new Error(`${storeName} row count differs from export`)
  if (expectedRows && exported.finish().content !== selected.finish().content) throw new Error(`${storeName} content checksum does not match the migration export`)
  return result
}

async function assertBusinessReferences() {
  const checks = {
    retention_control: `select 1 where not exists (select 1 from detail_retention_control where singleton)`,
    retained_events: `select 1 from inbox_profile_events e where details_cleared_at is not null and
      (retention_managed is not true or processed_at is null or details_cleared_at < processed_at + interval '2160 hours'
       or before_json is not null or after_json <> '{}' or exists (select 1 from detail_retention_holds where event_id=e.id))`,
    retained_letters: `select 1 from optimization_dead_letters l left join optimize_jobs j on j.id=l.job_id
      where l.details_cleared_at is not null and (j.retention_managed is not true or j.status <> 'dead_lettered'
        or l.status not in ('resolved','discarded','replayed') or l.resolved_at is null or l.details_cleared_at < l.resolved_at + interval '720 hours'
        or j.payload_json <> '{}' or j.result_json is not null or j.result_in_history or exists (select 1 from detail_retention_holds where letter_id=l.id))`,
    history_results: `select 1 from optimize_jobs j where j.result_in_history
      and jsonb_typeof(optimization_job_result(j)) is distinct from 'object'`,
    reservations: `with holds as (
      select user_id, amount from user_balance_reservations where status='reserved'
      union all select user_id, points_amount from ai_schedule_usage where status='pending' and points_amount>0 and user_id is not null
    ) select 1 from user_balance_accounts full join (select user_id,sum(amount) total from holds group by user_id) h using(user_id)
      where coalesce(reserved,0) <> coalesce(total,0)`,
    schedule_debits: `select 1 from user_balance_reservations r where status='consumed' and not exists (
      select 1 from user_balance_transactions t where t.user_id=r.user_id and t.kind='schedule_debit'
        and t.reference_type='optimization_job' and t.reference_id=r.job_id and t.amount=-r.amount)`,
    ai_debits: `select 1 from ai_schedule_usage u where status='succeeded' and points_amount>0 and user_id is not null and not exists (
      select 1 from user_balance_transactions t where t.user_id=u.user_id and t.kind='ai_debit'
        and t.reference_type='ai_service' and t.reference_id=u.id and t.amount=-u.points_amount)`,
  }
  const metrics = ['lmd_net','lmd_spent','lmd_received','sanity','shards_consumed','shards_produced','gold_consumed','gold_produced','orundum','experience_points']
  checks.clock_totals = `with sums as (select view,day,${metrics.map(key => `sum(${key}*extract(epoch from (ends_at-started_at))/86400) as ${key}`).join(',')}
    from value_clock_days group by view, day) select 1 from sums s full join value_clock_daily_totals t using(view,day)
    where ${metrics.map(key => `coalesce(s.${key},0)<>coalesce(t.${key},0)`).join(' or ')}`
  for (const [table, column, sequence] of [
    ['optimization_result_history','position','optimization_result_history_position_seq'], ['skland_snapshots','version','skland_snapshot_version_seq'],
    ['website_notification_events','sequence','website_notification_events_sequence_seq'], ['inbox_profile_events','id','inbox_profile_events_id_seq'],
  ]) checks[sequence] = `select 1 from ${sequence} where last_value::numeric + is_called::int <= (select max(${column}) from ${table})`
  for (const [key, sql] of Object.entries(checks)) {
    if ((await query(`${sql} limit 1`)).rowCount) throw new Error(`migration consistency check failed: ${key}`)
  }
}

async function assertIndexesAndConstraints() {
  const requiredIndexes = [
    'idx_cdk_records_status',
    'idx_cdk_records_license_order_hash',
    'uq_cdk_records_license_order_hash',
    'idx_usage_events_date',
    'idx_usage_events_event',
    'uq_user_game_accounts_cdk_code_hash',
  ]
  const indexes = await query(
    `select indexname from pg_indexes where schemaname = 'public' and indexname = any($1::text[])`,
    [requiredIndexes],
  )
  const found = new Set(indexes.rows.map((row) => row.indexname))
  const missing = requiredIndexes.filter((name) => !found.has(name))
  if (missing.length > 0) throw new Error(`missing required migration indexes: ${missing.join(', ')}`)

  const requiredConstraints = [
    'cdk_records_permission_check',
    'cdk_records_status_check',
    'cdk_records_type_payload_check',
    'user_game_accounts_permission_check',
    'user_game_accounts_status_check',
    'user_game_accounts_kind_check',
    'detail_retention_holds_quote_id_fkey', 'detail_retention_holds_event_id_fkey', 'detail_retention_holds_letter_id_fkey',
  ]
  const constraints = await query(
    `select item_constraint.conname, item_constraint.convalidated
       from pg_constraint item_constraint
       join pg_namespace namespace on namespace.oid = item_constraint.connamespace
      where namespace.nspname = 'public' and item_constraint.conname = any($1::text[])`,
    [requiredConstraints],
  )
  const validConstraints = new Set(constraints.rows.filter((row) => row.convalidated).map((row) => row.conname))
  const missingConstraints = requiredConstraints.filter((name) => !validConstraints.has(name))
  if (missingConstraints.length > 0) throw new Error(`missing or unvalidated critical constraints: ${missingConstraints.join(', ')}`)

  const unvalidated = await query(
    `select count(*)::int as count
       from pg_constraint item_constraint
       join pg_namespace namespace on namespace.oid = item_constraint.connamespace
      where namespace.nspname = 'public' and not item_constraint.convalidated`,
  )
  return unvalidated.rows[0].count
}

async function countInvalidCredentialFormats() {
  const result = await query(
    `select count(*)::int as count
       from user_game_accounts
      where record_json #>> '{skland_binding,encrypted_cred}' is not null
        and record_json #>> '{skland_binding,encrypted_cred}' !~ '^SKLAND-V(1:|2:[A-Za-z0-9_-]{1,64}:)[A-Za-z0-9+/=]+$'`,
  )
  return result.rows[0].count
}

async function countSequences() {
  const result = await query("select count(*)::int as count from pg_sequences where schemaname = 'public'")
  return result.rows[0].count
}

async function query(text, values = []) {
  const remaining = deadline - Date.now()
  if (remaining <= 0) throw new Error('migration verification exceeded its overall deadline')
  let timer
  try {
    return await Promise.race([
      client.query({ text, values, query_timeout: Math.min(statementTimeoutMs + 5_000, remaining) }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('migration verification exceeded its overall deadline')), remaining)
        timer.unref?.()
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

function parseArguments(values) {
  const parsed = {}
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index]
    if (value === '--require-database') continue
    if (value === '--export' && values[index + 1]) {
      parsed.export = values[index + 1]
      index += 1
      continue
    }
    if (!value.startsWith('--') && !parsed.export) {
      parsed.export = value
      continue
    }
    throw new Error(`unknown migration verifier argument: ${value}`)
  }
  return parsed
}

function readPositiveInteger(name, fallback) {
  const value = String(process.env[name] ?? '').trim()
  if (!value) return fallback
  if (!/^\d+$/.test(value) || Number(value) <= 0) throw new Error(`${name} must be a positive integer`)
  return Number(value)
}

function quoteIdentifier(value) {
  if (!/^[a-z_][a-z0-9_]*$/.test(value)) throw new Error(`unsafe SQL identifier: ${value}`)
  return `"${value}"`
}
