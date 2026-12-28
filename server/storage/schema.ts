import { createHash } from 'node:crypto'
import type { PoolClient, QueryResult, QueryResultRow } from 'pg'
import { resolveAppRole, type AppRole } from '../process-role'
import { getPool, query, resolvePostgresHealthQueryTimeoutMs } from './postgres'
import { createDrizzleExecutor } from './drizzle-executor'
import { CURRENT_PERSONAL_USE_DECLARATION } from '../personal-use-declaration'
import databaseSchemaContract from '../database-schema-contract.json'
import { syncValueClockHistory } from './value-clock-sync'
import { missingResultDependencies } from '../result-read-contract.mjs'
import { BASELINE_SCHEMA_SQL } from './schema-baseline'

const MIGRATION_PHASE_SEPARATOR = '-- goofish:migration-phase'
const RETRIABLE_MIGRATION_CODES = new Set(['40P01', '40001', '55P03'])
const MIGRATION_PHASE_MAX_ATTEMPTS = 5
const MIGRATION_RETRY_BASE_MS = 1_000
const MIGRATION_ADVISORY_LOCK_KEY = 774_006_153
const MIGRATION_STATEMENT_TIMEOUT_MS = 300_000
export const DATABASE_SCHEMA_VERSION = databaseSchemaContract.version
export const DATABASE_SCHEMA_MINIMUM_APP_VERSION = databaseSchemaContract.minimum_app_version

// Append migrations in release order. Each checksum covers the SQL prefix for that release.
const migrations = [
  { version: '2026-12-09.1', minimum: '2.0.0', sql: BASELINE_SCHEMA_SQL },
  {
    version: '2026-12-12.1', minimum: '2.0.0',
    sql: `CREATE INDEX IF NOT EXISTS idx_user_game_accounts_value_clock_identity
      ON user_game_accounts (value_clock_identity(id, record_json));`,
  },
  {
    version: '2026-12-15.1', minimum: '2.0.0',
    sql: `ALTER TABLE optimize_jobs ADD COLUMN IF NOT EXISTS result_in_history boolean NOT NULL DEFAULT false;
    CREATE OR REPLACE FUNCTION optimization_job_result(job optimize_jobs) RETURNS jsonb
    LANGUAGE sql STABLE AS $$
      SELECT CASE WHEN job.result_in_history THEN (
        SELECT h.result_json - 'operator_digest' FROM optimization_result_history h
        WHERE h.profile_id = job.profile_id AND h.id = job.id AND h.job_id = job.id
      ) ELSE job.result_json END
    $$;
    CREATE OR REPLACE FUNCTION preserve_optimization_job_result() RETURNS trigger
    LANGUAGE plpgsql AS $$
    BEGIN
      UPDATE optimize_jobs SET result_json = OLD.result_json - 'operator_digest', result_in_history = false
        WHERE id = OLD.job_id AND profile_id = OLD.profile_id AND result_in_history;
      RETURN NULL;
    END $$;
    DROP TRIGGER IF EXISTS preserve_job_result ON optimization_result_history;
    CREATE TRIGGER preserve_job_result AFTER DELETE OR UPDATE OF profile_id, id, job_id, result_json
      ON optimization_result_history FOR EACH ROW WHEN (OLD.job_id = OLD.id)
      EXECUTE FUNCTION preserve_optimization_job_result();`,
  },
  {
    version: '2026-12-25.1', minimum: '2.0.0',
    sql: `CREATE TABLE IF NOT EXISTS service_machine_registry (
      machine_id TEXT PRIMARY KEY,
      service_type TEXT NOT NULL CHECK (service_type IN ('skland_connector', 'optimization_worker')),
      display_name TEXT NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 120),
      region TEXT,
      endpoint_url TEXT,
      encrypted_token TEXT,
      capabilities TEXT[] NOT NULL DEFAULT '{}',
      enabled BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL,
      last_seen_at TIMESTAMPTZ,
      build_sha TEXT,
      started_at TIMESTAMPTZ,
      heartbeat_interval_ms INTEGER,
      stale_after_ms INTEGER,
      draining BOOLEAN NOT NULL DEFAULT FALSE,
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      CONSTRAINT service_machine_registry_config_check CHECK (
        service_type = 'optimization_worker' OR (region IS NOT NULL AND endpoint_url IS NOT NULL AND encrypted_token IS NOT NULL)
      )
    );
    CREATE INDEX IF NOT EXISTS idx_service_machine_registry_type_enabled
      ON service_machine_registry(service_type, enabled, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_service_machine_registry_heartbeat
      ON service_machine_registry(service_type, last_seen_at DESC);`,
  },
  {
    version: '2026-12-25.2', minimum: '2.0.0',
    sql: `ALTER TABLE service_machine_registry ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 1;
    CREATE TABLE IF NOT EXISTS service_machine_creations (
      operation_id uuid PRIMARY KEY,
      request_hash text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );`,
  },
  {
    version: '2026-12-25.3', minimum: '2.0.0',
    sql: `ALTER TABLE optimize_worker_registry ADD COLUMN IF NOT EXISTS machine_id text REFERENCES service_machine_registry(machine_id);
    CREATE INDEX IF NOT EXISTS idx_worker_machine_heartbeat ON optimize_worker_registry(machine_id, heartbeat_at DESC);`,
  },
  {
    version: '2026-12-25.4', minimum: '2.0.0',
    sql: `CREATE TABLE IF NOT EXISTS skland_managed_regions (region text PRIMARY KEY);
    CREATE OR REPLACE FUNCTION claim_skland_machine_region() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      INSERT INTO skland_managed_regions(region) VALUES (NEW.region) ON CONFLICT DO NOTHING;
      RETURN NEW;
    END $$;
    DROP TRIGGER IF EXISTS claim_connector_region ON service_machine_registry;
    CREATE TRIGGER claim_connector_region AFTER INSERT OR UPDATE OF region ON service_machine_registry
      FOR EACH ROW WHEN (NEW.service_type = 'skland_connector') EXECUTE FUNCTION claim_skland_machine_region();
    INSERT INTO skland_managed_regions(region) SELECT DISTINCT region FROM service_machine_registry
      WHERE service_type = 'skland_connector' ON CONFLICT DO NOTHING;`,
  },
  {
    version: '2026-12-26.1', minimum: '2.0.0',
    sql: `ALTER TABLE behavior_risk_cases ADD COLUMN IF NOT EXISTS evidence_expires_at timestamptz;
    ALTER TABLE behavior_risk_review_audit ADD COLUMN IF NOT EXISTS evidence_expires_at timestamptz;
    CREATE INDEX IF NOT EXISTS idx_risk_review_evidence_expiry ON behavior_risk_review_audit(evidence_expires_at)
      WHERE evidence_expires_at IS NOT NULL;`,
  },
  {
    version: '2026-12-27.1', minimum: '2.0.0',
    sql: `CREATE TABLE IF NOT EXISTS optimize_autoscaler_state (
      instance_id text primary key,
      idle_since timestamptz,
      operation text check (operation in ('start', 'stop')),
      requested_at timestamptz,
      attempts integer not null default 0 check (attempts >= 0)
    );`,
  },
  {
    version: '2026-12-27.2', minimum: '2.0.0',
    sql: `ALTER TABLE inbox_profile_events ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz;
    CREATE TABLE IF NOT EXISTS inbox_expiry_retries (
      profile_id text PRIMARY KEY REFERENCES user_game_accounts(id) ON DELETE CASCADE,
      cycle text NOT NULL,
      next_attempt_at timestamptz NOT NULL
    );`,
  },
  {
    version: '2026-12-27.3', minimum: '2.0.0',
    sql: `CREATE TABLE IF NOT EXISTS cdk_issuance_batches (
      operation_id uuid PRIMARY KEY,
      admin_username text NOT NULL,
      request_hash text NOT NULL,
      code_hashes text[] NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );`,
  },
  {
    version: '2026-12-28.1', minimum: '2.0.0',
    // Position breaks ties between sources with the same creation time, including restored archives.
    sql: `DROP TRIGGER IF EXISTS value_clock_queue_result ON optimization_result_history;
    CREATE TRIGGER value_clock_queue_result AFTER INSERT OR DELETE OR UPDATE OF
      profile_id, id, created_at, position, config_json, result_json, source ON optimization_result_history
      FOR EACH ROW EXECUTE FUNCTION value_clock_queue_source();`,
  },
  {
    version: '2026-12-28.2', minimum: '2.0.0',
    sql: `ALTER TABLE behavior_risk_health ADD COLUMN IF NOT EXISTS last_purge_at timestamptz;
      ALTER TABLE behavior_risk_health ADD COLUMN IF NOT EXISTS peak_purged_events integer CHECK (peak_purged_events >= 0);`,
  },
  {
    version: '2026-12-28.3', minimum: '2.0.0',
    // SET DEFAULT separately so existing rows (including still-open work) stay unmarked.
    sql: `ALTER TABLE metered_billing_quotes ADD COLUMN IF NOT EXISTS retention_managed boolean;
    ALTER TABLE metered_billing_quotes ALTER COLUMN retention_managed SET DEFAULT true;
    ALTER TABLE inbox_profile_events ADD COLUMN IF NOT EXISTS retention_managed boolean;
    ALTER TABLE inbox_profile_events ALTER COLUMN retention_managed SET DEFAULT true;
    ALTER TABLE inbox_profile_events ADD COLUMN IF NOT EXISTS details_cleared_at timestamptz;
    ALTER TABLE optimize_jobs ADD COLUMN IF NOT EXISTS retention_managed boolean;
    ALTER TABLE optimize_jobs ALTER COLUMN retention_managed SET DEFAULT true;
    ALTER TABLE optimization_dead_letters ADD COLUMN IF NOT EXISTS details_cleared_at timestamptz;
    CREATE INDEX IF NOT EXISTS idx_retention_quotes ON metered_billing_quotes(expires_at,id)
      WHERE retention_managed AND admitted_job_id IS NULL AND confirmed_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_retention_events ON inbox_profile_events(processed_at,id)
      WHERE retention_managed AND processed_at IS NOT NULL AND details_cleared_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_retention_letters ON optimization_dead_letters(resolved_at,id)
      WHERE resolved_at IS NOT NULL AND details_cleared_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_retention_replay ON optimization_dead_letters(replayed_job_id)
      WHERE replayed_job_id IS NOT NULL AND details_cleared_at IS NULL;
    CREATE TABLE IF NOT EXISTS detail_retention_control (
      singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
      enabled boolean NOT NULL DEFAULT true,
      revision integer NOT NULL DEFAULT 1
    );
    INSERT INTO detail_retention_control DEFAULT VALUES ON CONFLICT DO NOTHING;
    CREATE TABLE IF NOT EXISTS detail_retention_holds (
      id uuid PRIMARY KEY,
      quote_id text REFERENCES metered_billing_quotes(id) ON DELETE RESTRICT,
      event_id bigint REFERENCES inbox_profile_events(id) ON DELETE RESTRICT,
      letter_id text REFERENCES optimization_dead_letters(id) ON DELETE RESTRICT,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      released_at timestamptz,
      CHECK (num_nonnulls(quote_id,event_id,letter_id) = (released_at IS NULL)::int)
    );
    CREATE INDEX IF NOT EXISTS idx_hold_quote ON detail_retention_holds(quote_id) WHERE quote_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_hold_event ON detail_retention_holds(event_id) WHERE event_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_hold_letter ON detail_retention_holds(letter_id) WHERE letter_id IS NOT NULL;`,
  },
]
const plan = migrations.map((entry, index) => {
  const sql = migrations.slice(0, index + 1).map((step) => step.sql).join('\n')
  const checksum = createHash('sha256').update(sql).update('\0')
    .update(JSON.stringify(CURRENT_PERSONAL_USE_DECLARATION)).update('\0').update(entry.minimum).digest('hex')
  return { ...entry, checksum }
})
const latest = plan[plan.length - 1]
if (latest.version !== DATABASE_SCHEMA_VERSION || latest.minimum !== DATABASE_SCHEMA_MINIMUM_APP_VERSION) {
  throw new Error('Database schema contract does not match the last migration')
}
export const DATABASE_SCHEMA_CHECKSUM = latest.checksum
export const DATABASE_MIGRATION_VERSIONS = Object.freeze(plan.map(step => step.version))
const CREATE_SCHEMA_SQL = migrations.map((step) => step.sql).join('\n')

const TABLE_CONSTRAINT_KEYWORDS = new Set(['and', 'check', 'constraint', 'foreign', 'or', 'primary', 'unique'])
const API_ONLY_RUNTIME_TABLES = new Set([
  'optimize_autoscaler_state',
  'inbox_expiry_retries',
  'cdk_issuance_batches',
  'value_clock_series', 'value_clock_pending', 'value_clock_intervals', 'value_clock_days', 'value_clock_daily_totals',
  'feature_settings',
  'public_content_settings',
  'public_content_images',
  'ai_settings',
  'ai_schedule_usage',
  'ai_schedule_explanations',
  'ai_prompt_trials',
  'ai_workspace_requests',
  'ai_call_diagnostics',
  'website_notification_events',
  'qqbot_registration_qualifications',
  'personal_use_declaration_versions',
  'personal_use_declaration_acceptances',
  'personal_use_declaration_usage_events',
  'user_balance_qualification_ledger',
  'commercial_account_limits',
  'user_notifications',
  'skland_attendance_settings',
  'skland_attendance_days',
  'user_feedback',
  'user_feedback_entries',
  'inventory_admin_operations',
  'admin_operation_audit',
  'service_status_hourly',
  'service_status_cost_config',
  'service_status_incidents',
  'service_status_incident_updates',
])

export type DatabaseSchemaMode = 'migrate' | 'validate'

export type RuntimeDatabaseSchemaStatus = {
  version: string
  checksum: string
  minimumAppVersion: string
  validatedAt: string
}

let runtimeSchemaReady: Promise<void> | null = null
let runtimeSchemaStatus: RuntimeDatabaseSchemaStatus | null = null

export function resolveDatabaseSchemaMode(environment: NodeJS.ProcessEnv = process.env): DatabaseSchemaMode {
  const role = resolveAppRole(environment)
  return environment.NODE_ENV === 'production' || role === 'worker' ? 'validate' : 'migrate'
}

export async function ensureDatabaseSchema(): Promise<void> {
  runtimeSchemaReady ??= (async () => {
    if (resolveDatabaseSchemaMode() === 'migrate') await migrateDatabaseSchema()
    await validateRuntimeDatabaseSchema()
  })().catch((error) => {
    runtimeSchemaReady = null
    runtimeSchemaStatus = null
    throw error
  })
  await runtimeSchemaReady
}

export function getRuntimeDatabaseSchemaStatus(): RuntimeDatabaseSchemaStatus | null {
  return runtimeSchemaStatus ? { ...runtimeSchemaStatus } : null
}

let probing: Promise<boolean> | null = null

export async function checkPostgresHealth() {
  const schema = getRuntimeDatabaseSchemaStatus()
  if (!schema) return { ok: false as const }
  const budget = resolvePostgresHealthQueryTimeoutMs()
  // Keep sharing the pending pool checkout even if the HTTP probe has timed out.
  probing ??= Promise.resolve().then(() => createDrizzleExecutor(getPool(), budget)(`select 1 from goofish_schema_migrations
    where version=$1 and checksum=$2 and minimum_app_version=$3 and status='completed'
      and not pg_is_in_recovery() and current_setting('transaction_read_only')='off'
      and not exists (${missingResultDependencies})`, [schema.version, schema.checksum, schema.minimumAppVersion]))
    .then(result => result.rowCount === 1, () => false).finally(() => { probing = null })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const ok = await Promise.race([probing, new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), budget) })])
    return ok ? { ok: true as const, schema: { ...schema, validatedAt: new Date().toISOString() } } : { ok: false as const }
  } finally { clearTimeout(timer) }
}

export function resetRuntimeDatabaseSchemaStateForTesting(): void {
  runtimeSchemaReady = null
  runtimeSchemaStatus = null
}

function phasesForMigration(sql: string) {
  const migrationPhases: Array<{ sql: string; values?: unknown[] }> = sql
    .split(MIGRATION_PHASE_SEPARATOR)
    .map((sql) => sql.trim())
    .filter(Boolean)
    .map((sql) => ({ sql }))

  migrationPhases.push({
    sql: `insert into personal_use_declaration_versions
      (declaration_id, display_version, effective_date, content_text, content_hash, created_at)
     values ($1, $2, $3, $4, $5, now())
     on conflict (declaration_id) do nothing`,
    values: [
      CURRENT_PERSONAL_USE_DECLARATION.id,
      CURRENT_PERSONAL_USE_DECLARATION.version,
      CURRENT_PERSONAL_USE_DECLARATION.effectiveDate,
      CURRENT_PERSONAL_USE_DECLARATION.content,
      CURRENT_PERSONAL_USE_DECLARATION.contentHash,
    ],
  })

  return migrationPhases
}

export async function migrateDatabaseSchema(): Promise<void> {
  const client = await getPool().connect()
  let runningVersion: string | null = null
  let originalStatementTimeout: string | undefined
  try {
    const settings = await client.query<{ statement_timeout: string }>(
      "select current_setting('statement_timeout') as statement_timeout",
    )
    originalStatementTimeout = settings.rows[0]?.statement_timeout
    if (originalStatementTimeout === undefined) throw new Error('Migration connection statement timeout is unavailable')
    await client.query(
      "select set_config('statement_timeout', $1, false)",
      [`${MIGRATION_STATEMENT_TIMEOUT_MS}ms`],
    )
    await client.query('select pg_advisory_lock($1)', [MIGRATION_ADVISORY_LOCK_KEY])
    await ensureMigrationLedger(client)

    const ledger = await client.query<{ version: string; checksum: string; status: string; minimum_app_version: string }>(
      `select version, checksum, status, minimum_app_version from goofish_schema_migrations where version = any($1::text[])`,
      [DATABASE_MIGRATION_VERSIONS],
    )
    const pending: typeof plan = []
    for (const step of plan) {
      const saved = ledger.rows.find((row) => row.version === step.version)
      if (saved && (saved.checksum !== step.checksum || saved.minimum_app_version !== step.minimum)) {
        throw new Error(`Database migration ${step.version} checksum does not match the current application. Publish schema changes under a new migration version.`)
      }
      if (saved?.status !== 'completed') pending.push(step)
      else if (pending.length) throw new Error(`Database migration history is missing a prerequisite for ${step.version}`)
    }
    for (const step of pending) {
      const migrationPhases = phasesForMigration(step.sql)
      await client.query(
        `insert into goofish_schema_migrations
          (version, checksum, minimum_app_version, status, started_at, completed_at, failed_at, failure_code)
         values ($1, $2, $3, 'running', now(), null, null, null)
         on conflict (version) do update
           set status = 'running',
               started_at = now(),
               completed_at = null,
               failed_at = null,
               failure_code = null`,
        [step.version, step.checksum, step.minimum],
      )
      runningVersion = step.version
      for (const [index, phase] of migrationPhases.entries()) {
        await runMigrationPhase(client, phase.sql, phase.values ?? [], index + 1, migrationPhases.length)
      }
      if (step === plan[0]) await backfillValueClock(client)
      await validateCurrentPersonalUseDeclarationVersion(client)
      await client.query(
        `update goofish_schema_migrations
            set status = 'completed', completed_at = now(), failed_at = null, failure_code = null
          where version = $1 and checksum = $2`,
        [step.version, step.checksum],
      )
      runningVersion = null
    }
    if (!pending.length) await validateCurrentPersonalUseDeclarationVersion(client)
  } catch (error) {
    if (runningVersion) {
      try {
        await client.query(
          `update goofish_schema_migrations
              set status = 'failed', failed_at = now(), completed_at = null, failure_code = $2
            where version = $1`,
          [runningVersion, postgresErrorCode(error) ?? 'migration_failed'],
        )
      } catch {
        // Preserve the migration failure that caused the ledger update.
      }
    }
    throw error
  } finally {
    let discardClient = false
    try {
      await client.query('select pg_advisory_unlock($1)', [MIGRATION_ADVISORY_LOCK_KEY])
      if (originalStatementTimeout !== undefined) {
        await client.query("select set_config('statement_timeout', $1, false)", [originalStatementTimeout])
      }
    } catch {
      // End the session if cleanup fails; returning it could retain settings or locks.
      discardClient = true
    }
    client.release(discardClient)
  }
}

async function backfillValueClock(client: PoolClient): Promise<void> {
  await client.query('begin')
  try {
    await syncValueClockHistory(client)
    await client.query('commit')
  } catch (error) {
    await client.query('rollback')
    throw error
  }
}

async function ensureMigrationLedger(client: PoolClient): Promise<void> {
  await client.query(`create table if not exists goofish_schema_migrations (
    version TEXT PRIMARY KEY,
    checksum TEXT NOT NULL,
    minimum_app_version TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed')),
    started_at TIMESTAMPTZ NOT NULL,
    completed_at TIMESTAMPTZ,
    failed_at TIMESTAMPTZ,
    failure_code TEXT
  )`)
}

async function runMigrationPhase(
  client: PoolClient,
  sql: string,
  values: unknown[],
  phaseNumber: number,
  totalPhases: number,
): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await client.query({
        text: sql,
        values,
        query_timeout: MIGRATION_STATEMENT_TIMEOUT_MS,
      })
      return
    } catch (error) {
      const code = postgresErrorCode(error)
      if (!code || !RETRIABLE_MIGRATION_CODES.has(code) || attempt >= MIGRATION_PHASE_MAX_ATTEMPTS) {
        throw error
      }
      const delayMs = MIGRATION_RETRY_BASE_MS * 2 ** (attempt - 1)
      console.warn(
        `[database-migration] phase ${phaseNumber}/${totalPhases} failed with ${code}; ` +
        `retrying in ${delayMs}ms (attempt ${attempt + 1}/${MIGRATION_PHASE_MAX_ATTEMPTS})`,
      )
      await sleep(delayMs)
    }
  }
}

function postgresErrorCode(error: unknown): string | null {
  if (!error || typeof error !== 'object') return null
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' ? code : null
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function validateRuntimeDatabaseSchema(): Promise<void> {
  runtimeSchemaStatus = null
  const ledger = await query<{
    checksum: string
    minimum_app_version: string
    status: string
  }>(
    `select checksum, minimum_app_version, status
       from goofish_schema_migrations
      where version = $1`,
    [DATABASE_SCHEMA_VERSION],
  )
  const migration = ledger.rows[0]
  if (!migration
    || migration.status !== 'completed'
    || migration.checksum !== DATABASE_SCHEMA_CHECKSUM
    || migration.minimum_app_version !== DATABASE_SCHEMA_MINIMUM_APP_VERSION) {
    throw new Error(
      `Runtime database schema version ${DATABASE_SCHEMA_VERSION} is not fully applied with the expected checksum. ` +
      'Apply database migrations before starting production API or Worker processes.',
    )
  }

  const requiredColumns = runtimeSchemaRequirements(resolveAppRole())
  const missing = await query<{ table_name: string; column_name: string }>(
    `with required as (
       select table_name, column_name
       from jsonb_to_recordset($1::jsonb) as item(table_name text, column_name text)
     )
     select required.table_name, required.column_name
     from required
     left join information_schema.columns actual
       on actual.table_schema = current_schema()
      and actual.table_name = required.table_name
      and actual.column_name = required.column_name
     where actual.column_name is null
     order by required.table_name, required.column_name`,
    [JSON.stringify(requiredColumns)],
  )

  if (missing.rows.length > 0) {
    const missingNames = missing.rows.map((row) => `${row.table_name}.${row.column_name}`).join(', ')
    throw new Error(
      `Runtime database schema is incompatible; missing required columns: ${missingNames}. ` +
      'Apply database migrations before starting production API or Worker processes.',
    )
  }

  await validateCriticalSchemaMetadata(resolveAppRole())
  const dependencies = await query<{ name: string }>(missingResultDependencies)
  if (dependencies.rows.length) throw new Error(`Missing result dependencies: ${dependencies.rows.map(row => row.name).join(', ')}`)
  if (resolveAppRole() !== 'worker') await validateCurrentPersonalUseDeclarationVersion()
  runtimeSchemaStatus = {
    version: DATABASE_SCHEMA_VERSION,
    checksum: DATABASE_SCHEMA_CHECKSUM,
    minimumAppVersion: DATABASE_SCHEMA_MINIMUM_APP_VERSION,
    validatedAt: new Date().toISOString(),
  }
}

async function validateCriticalSchemaMetadata(role: AppRole): Promise<void> {
  const requiredColumns = [
    { table_name: 'optimize_jobs', column_name: 'id', data_type: 'text', is_nullable: 'NO' },
    { table_name: 'optimize_jobs', column_name: 'status', data_type: 'text', is_nullable: 'NO' },
    { table_name: 'optimize_jobs', column_name: 'payload_json', data_type: 'jsonb', is_nullable: 'NO' },
    {
      table_name: 'optimize_jobs',
      column_name: 'attempt_count',
      data_type: 'integer',
      is_nullable: 'NO',
      default_fragment: '0',
    },
    ...(role === 'worker' ? [] : [
      { table_name: 'user_accounts', column_name: 'id', data_type: 'text', is_nullable: 'NO' },
      { table_name: 'user_accounts', column_name: 'email', data_type: 'text', is_nullable: 'NO' },
      { table_name: 'personal_use_declaration_versions', column_name: 'content_hash', data_type: 'text', is_nullable: 'NO' },
    ]),
  ]
  const incompatibleColumns = await query<{
    table_name: string
    column_name: string
  }>(
    `with required as (
       select table_name, column_name, data_type, is_nullable, default_fragment
       from jsonb_to_recordset($1::jsonb)
         as item(table_name text, column_name text, data_type text, is_nullable text, default_fragment text)
     )
     select required.table_name, required.column_name
       from required
       join information_schema.columns actual
         on actual.table_schema = current_schema()
        and actual.table_name = required.table_name
        and actual.column_name = required.column_name
      where actual.data_type <> required.data_type
         or actual.is_nullable <> required.is_nullable
         or (required.default_fragment is not null
             and position(required.default_fragment in coalesce(actual.column_default, '')) = 0)
      order by required.table_name, required.column_name`,
    [JSON.stringify(requiredColumns)],
  )
  if (incompatibleColumns.rows.length > 0) {
    const names = incompatibleColumns.rows.map((row) => `${row.table_name}.${row.column_name}`).join(', ')
    throw new Error(`Runtime database schema has incompatible critical columns: ${names}.`)
  }

  const requiredConstraints = role === 'worker'
    ? ['optimize_jobs_pkey']
    : ['optimize_jobs_pkey', 'user_accounts_pkey', 'personal_use_declaration_versions_pkey',
      'detail_retention_holds_quote_id_fkey', 'detail_retention_holds_event_id_fkey', 'detail_retention_holds_letter_id_fkey']
  const missingConstraints = await query<{ name: string }>(
    `select required.name
       from unnest($1::text[]) required(name)
       left join pg_constraint actual
         on actual.conname = required.name
        and actual.connamespace = current_schema()::regnamespace
      where actual.oid is null
      order by required.name`,
    [requiredConstraints],
  )
  if (missingConstraints.rows.length > 0) {
    throw new Error(
      `Runtime database schema is missing critical constraints: ${missingConstraints.rows.map((row) => row.name).join(', ')}.`,
    )
  }

  const requiredIndexes = role === 'worker'
    ? [
      { name: 'idx_optimize_jobs_dispatch_ready', is_unique: false },
      { name: 'uq_optimize_jobs_owner_running', is_unique: true },
    ]
    : [
      { name: 'idx_optimize_jobs_dispatch_ready', is_unique: false },
      { name: 'uq_optimize_jobs_owner_running', is_unique: true },
      { name: 'idx_user_accounts_email', is_unique: false },
      { name: 'idx_security_rate_limit_buckets_expires_at', is_unique: false },
    ]
  const missingIndexes = await query<{ name: string }>(
    `with required as (
       select name, is_unique
         from jsonb_to_recordset($1::jsonb) as item(name text, is_unique boolean)
     )
     select required.name
       from required
       left join pg_class actual
         on actual.relname = required.name
        and actual.relnamespace = current_schema()::regnamespace
        and actual.relkind = 'i'
       left join pg_index index_metadata on index_metadata.indexrelid = actual.oid
      where actual.oid is null or index_metadata.indisunique <> required.is_unique
      order by required.name`,
    [JSON.stringify(requiredIndexes)],
  )
  if (missingIndexes.rows.length > 0) {
    throw new Error(
      `Runtime database schema is missing critical indexes: ${missingIndexes.rows.map((row) => row.name).join(', ')}.`,
    )
  }
}

type SchemaQueryExecutor = Pick<PoolClient, 'query'>

async function validateCurrentPersonalUseDeclarationVersion(executor?: SchemaQueryExecutor): Promise<void> {
  const result = await schemaQuery<{
    display_version: string
    effective_date: string
    content_text: string
    content_hash: string
  }>(executor,
    `select display_version, effective_date::text, content_text, content_hash
       from personal_use_declaration_versions
      where declaration_id = $1`,
    [CURRENT_PERSONAL_USE_DECLARATION.id],
  )
  const stored = result.rows[0]
  if (!stored
    || stored.display_version !== CURRENT_PERSONAL_USE_DECLARATION.version
    || stored.effective_date !== CURRENT_PERSONAL_USE_DECLARATION.effectiveDate
    || stored.content_text !== CURRENT_PERSONAL_USE_DECLARATION.content
    || stored.content_hash !== CURRENT_PERSONAL_USE_DECLARATION.contentHash) {
    throw new Error(
      `Stored personal-use declaration ${CURRENT_PERSONAL_USE_DECLARATION.id} does not match the immutable runtime document. ` +
      'Publish changed content under a new declaration ID before starting the service.',
    )
  }
}

function schemaQuery<T extends QueryResultRow>(
  executor: SchemaQueryExecutor | undefined,
  text: string,
  values: unknown[] = [],
): Promise<QueryResult<T>> {
  return executor ? executor.query<T>(text, values) : query<T>(text, values)
}

function runtimeSchemaRequirements(role: AppRole): Array<{ table_name: string; column_name: string }> {
  const requirements = new Map<string, Set<string>>()
  const add = (tableName: string, columnName: string): void => {
    const columns = requirements.get(tableName) ?? new Set<string>()
    columns.add(columnName)
    requirements.set(tableName, columns)
  }

  for (const match of CREATE_SCHEMA_SQL.matchAll(/CREATE TABLE IF NOT EXISTS\s+([a-z_][a-z0-9_]*)\s*\(([\s\S]*?)\);/gi)) {
    const tableName = match[1].toLowerCase()
    for (const line of match[2].split('\n')) {
      const column = /^\s*([a-z_][a-z0-9_]*)\s+/i.exec(line)?.[1]?.toLowerCase()
      if (column && !TABLE_CONSTRAINT_KEYWORDS.has(column)) add(tableName, column)
    }
  }

  for (const match of CREATE_SCHEMA_SQL.matchAll(/ALTER TABLE\s+([a-z_][a-z0-9_]*)\s+ADD COLUMN IF NOT EXISTS\s+([a-z_][a-z0-9_]*)/gi)) {
    add(match[1].toLowerCase(), match[2].toLowerCase())
  }

  return [...requirements.entries()].flatMap(([tableName, columns]) => {
    if (role === 'worker' && API_ONLY_RUNTIME_TABLES.has(tableName)) return []
    return [...columns].map((columnName) => ({ table_name: tableName, column_name: columnName }))
  })
}
