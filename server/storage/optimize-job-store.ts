import type { QueryClient } from './postgres'
import { randomUUID } from 'node:crypto'
import type { OptimizeCalculationStage, OptimizeResult, WorkspaceResultHistoryItem } from '../../src/lib/types'
import { formatOptimizeJobHardTimeout, getOptimizeGlobalWorkerConcurrency, getOptimizeJobHardTimeoutMs, OPTIMIZE_JOB_HISTORY_RETENTION_MS } from '../optimize-job-config'
import {
  COMMERCIAL_RUNNING_LIMIT, DISPATCH_ORDER_SQL, OPTIMIZE_QUEUE_CAPACITY_SELECT, QUEUE_SCHEDULE_FIELDS, compareQueuedJobs,
  nextPriorityStreak, prioritizeAnalysis, requiresManualSimulation, simulateQueue, toQueueCapacityJob, type OptimizeQueueCapacityJob,
} from './optimize-queue-schedule'
import { query, withTransaction } from './postgres'
import { recordOptimizationToolRunInTransaction } from './tool-usage-store'
import { recordAdminOperationAuditInTransaction } from './admin-operation-audit-store'
import { ensureDatabaseSchema as ensureSchema } from './schema'
import {
  commitReservedItemsInTransaction,
  ItemUnavailableError,
  refundReservedItemsInTransaction,
  reserveItemsInTransaction,
  getProfileCapacityLimitsInTransaction,
} from './inventory-store'
import type { MeteredBillingKind, MeteredBillingOperation, MeteredQuoteConfirmation, MeteredScheduleQuote } from '../../src/lib/metered-billing'
import type { OptimizationBillingSnapshot } from '../../src/lib/optimization-contracts'
import type { AdminOptimizationDeadLetter, AdminOptimizationQueueJob, AdminOptimizationQueueSnapshot as QueueSnapshot } from '../../src/lib/admin-optimization-contracts'
import { getMeteredBillingPolicy, getMeteredScheduleQuote } from '../../src/lib/metered-billing'
import { BalanceError, releaseScheduleBalanceInTransaction, reserveScheduleBalanceInTransaction, settleScheduleBalanceInTransaction } from './balance-store'
import { emptyWorkspace, updateProfileWorkspaceInTransaction, type UserGameAccountRecord } from './user-store'
import { hasTrainingDiagnosisEntitlement, limitPreviewOptimizeResult, sameConfig } from '../optimization/jobs/entitlements'
import { normalizePersistedOptimizationJobPayload, UnsupportedOptimizationJobPayloadError, type OptimizationJobPayload, type OptimizeJobPayload } from '../optimization/jobs/shared'
import { invalidResultMessage, parseOptimizationJobResult, parseScenarioDelivery } from '../optimization/jobs/runtime-contracts'
import { confirmMeteredQuoteInTransaction, MeteredBillingQuoteError } from './metered-billing-store'
import { insertProfileOptimizationResultInTransaction } from './optimization-result-store'
import { scheduleOperatorDigest } from '../../shared/crypto'
import { CdkScenarioQuotaExceededError, releaseCdkScenarioQuotaInTransaction, releaseCdkScheduleQuotaInTransaction, reserveCdkScenarioQuotaInTransaction, settleCdkScenarioQuotaInTransaction } from './cdk-store'
import { enqueueQqBotScheduleNotificationInTransaction } from './qqbot-store'
import { productPolicies, hasCapability, isProfileExpired, resolveRuntimePermission } from '../../src/lib/product-catalog'
import { resolveProfileAuthorization } from '../profile-authorization'
import { isFreePreviewTrialActive } from '../free-preview-trial'

export type OptimizeJobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'dead_lettered'
export type OptimizeJobPriority = 'priority_coupon' | 'paid' | 'analysis' | 'standard'
type OptimizeJobAttemptStatus = 'running' | 'succeeded' | 'failed' | 'timed_out' | 'interrupted' | 'lease_lost' | 'cancelled'
export type OptimizeJobFailureKind = 'application_error' | 'validation_error' | 'transient_error' | 'worker_crash' | 'timed_out' | 'lease_lost'

interface OptimizeJobTerminalFailure {
  code: string
  publicMessage: string
  internalMessage: string
  failureKind: Extract<OptimizeJobFailureKind, 'application_error' | 'validation_error'>
}

interface OptimizeJobCursor {
  createdAt: string
  id: string
}

interface OptimizeJobListRecord {
  job: OptimizeJobSummaryRecord
  resultAvailable: boolean
  queuePosition: number | null
  queueWaitMs?: number | null
  serviceUnavailable?: boolean
  historyResultId?: string | null
}

export interface OptimizeJobQueueEstimate {
  queuePosition: number | null
  estimatedWaitMs: number | null
  serviceUnavailable?: boolean
}

export interface OptimizeJobRecord<TPayload = unknown, TResult = unknown> {
  id: string
  status: OptimizeJobStatus
  priority: number
  owner_key: string
  profile_id: string | null
  billing_user_id: string | null
  billing_json: OptimizationBillingSnapshot | null
  permission: string | null
  source: string
  payload_json: TPayload
  result_json: TResult | null
  error_message: string | null
  failure_kind: string | null
  public_error_code: string | null
  attempt_count: number
  failure_count: number
  worker_id: string | null
  heartbeat_at: string | null
  lock_token: string | null
  lock_expires_at: string | null
  next_attempt_at: string | null
  expires_at: string | null
  cancel_requested_at: string | null
  execution_stage: OptimizeCalculationStage | null
  stage_updated_at: string | null
  created_at: string
  started_at: string | null
  finished_at: string | null
  updated_at: string
}

export type OptimizeJobSummaryRecord = Pick<OptimizeJobRecord,
  'id' | 'status' | 'priority' | 'source' | 'payload_json' | 'billing_json'
  | 'error_message' | 'failure_kind' | 'public_error_code' | 'attempt_count' | 'failure_count'
  | 'next_attempt_at' | 'cancel_requested_at' | 'execution_stage' | 'stage_updated_at'
  | 'created_at' | 'started_at' | 'finished_at'>

export type OptimizeJobPollRecord = OptimizeJobSummaryRecord & Pick<OptimizeJobRecord,
  'profile_id' | 'owner_key' | 'permission' | 'result_json'>

interface CreateOptimizeJobInput<TPayload = unknown> {
  id: string
  priority: number
  owner_key: string
  profile_id?: string | null
  permission: string | null
  source: string
  payload_json: TPayload
  created_at?: string
}

interface AdmitOptimizeJobInput<TPayload = unknown> extends CreateOptimizeJobInput<TPayload> {
  idempotency_key: string
  request_hash: string
  legacy_request_hash?: string
  reward_user_id?: string | null
  use_priority_coupon?: boolean
  bypass_submission_rate_limit?: boolean
  reward_item_codes?: string[]
  billing?: { userId: string; operation: MeteredBillingOperation; billingKind: MeteredBillingKind; confirmation: MeteredQuoteConfirmation } | null
}

interface PreemptFreeJobForPaidInput {
  workerId: string
  candidateJobIds: string[]
  lockToken: string
  lockExpiresAt: string
  maxFailures: number
  maxGlobalRunning: number
  claimPriority: number
  supportsManual?: boolean
  graceMs: number
}

interface OptimizeJobPreemption {
  interruptedJobId: string
  job: OptimizeJobRecord
}

function submissionRateError(free: boolean, acceptedAt: number) {
  const policy = free ? productPolicies.free_preview : productPolicies.paid_submission
  // The rolling window includes submissions exactly on its lower boundary.
  const retry = new Date(acceptedAt + policy.submission_window_hours * 3600000 + 1)
  const time = new Date(retry.getTime() + 8 * 3600000).toISOString().slice(5, 23).replace('T', ' ')
  const message = `${free ? '免费预览' : '当前档案'}每 ${policy.submission_window_hours} 小时最多受理 ${policy.max_submissions_per_window} 个新任务，请于北京时间 ${time} 起重试。`
  return new OptimizeJobAdmissionError('submission_rate_exceeded', 429, message, retry.toISOString())
}

export class OptimizeJobAdmissionError extends Error {
  constructor(
    readonly code: 'replay_unavailable' | 'idempotency_conflict' | 'idempotency_in_progress' | 'active_job_exists' | 'queue_capacity_exceeded' | 'commercial_queue_capacity_exceeded' | 'global_queue_capacity_exceeded' | 'queue_wait_capacity_exceeded' | 'submission_rate_exceeded' | 'commercial_submission_rate_exceeded' | 'priority_coupon_unavailable' | 'item_unavailable' | 'insufficient_balance' | 'pricing_changed' | 'quote_already_used' | 'profile_not_found' | 'not_metered_profile' | 'profile_archived' | 'profile_merged' | 'commercial_not_eligible' | 'commercial_suspended' | 'debt_outstanding' | 'subscription_scenario_quota_exceeded' | MeteredBillingQuoteError['code'],
    readonly status: 404 | 409 | 429,
    message: string,
    readonly retryAt?: string,
  ) {
    super(message)
    this.name = 'OptimizeJobAdmissionError'
  }
}

export interface OptimizeJobStore {
  createJob: (input: CreateOptimizeJobInput) => Promise<OptimizeJobRecord>
  admitJob: (input: AdmitOptimizeJobInput) => Promise<{ job: OptimizeJobRecord; replayed: boolean }>
  findIdempotentJob: (ownerKey: string, idempotencyKey: string, requestHash: string, legacyRequestHash?: string) => Promise<OptimizeJobRecord | null>
  getJob: (id: string) => Promise<OptimizeJobRecord | null>
  getJobForPoll: (id: string) => Promise<OptimizeJobPollRecord | null>
  listJobsByProfile: (profileId: string, limit?: number, before?: OptimizeJobCursor | null) => Promise<OptimizeJobListRecord[]>
  findActiveByOwnerKey: (ownerKey: string) => Promise<OptimizeJobRecord | null>
  getQueuePosition: (id: string) => Promise<number | null>
  getQueueEstimate?: (id: string) => Promise<OptimizeJobQueueEstimate>
  claimNextJob: (workerId: string, lockToken: string, lockExpiresAt: string, maxFailures: number, maxGlobalRunning?: number, claimPriority?: number, supportsManual?: boolean) => Promise<OptimizeJobRecord | null>
  preemptFreeJobForPaid: (input: PreemptFreeJobForPaidInput) => Promise<OptimizeJobPreemption | null>
  heartbeatAttempt: (id: string, attemptNo: number, workerId: string, lockToken: string, lockExpiresAt: string) => Promise<boolean>
  ownsAttempt: (id: string, attemptNo: number, workerId: string, lockToken: string) => Promise<boolean>
  updateAttemptStage: (id: string, attemptNo: number, workerId: string, lockToken: string, stage: OptimizeCalculationStage) => Promise<boolean>
  completeAttempt: (id: string, attemptNo: number, workerId: string, lockToken: string, result: unknown) => Promise<boolean>
  failAttempt: (id: string, attemptNo: number, workerId: string, lockToken: string, failure: string | OptimizeJobTerminalFailure) => Promise<boolean>
  retryFailedAttempt: (id: string, attemptNo: number, workerId: string, lockToken: string, failureKind: OptimizeJobFailureKind, errorMessage: string, maxFailures: number) => Promise<OptimizeJobStatus | null>
  releaseInterruptedAttempt: (id: string, attemptNo: number, workerId: string, lockToken: string) => Promise<boolean>
  requestCancel: (id: string) => Promise<OptimizeJobRecord | null>
  cancelAttempt: (id: string, attemptNo: number, workerId: string, lockToken: string) => Promise<boolean>
  recoverExpiredAttempts: (nowIso: string, maxFailures: number) => Promise<number>
  expireQueuedJobs: (nowIso: string) => Promise<number>
  cleanupOldJobs: (beforeIso: string) => Promise<void>
  reconcileBilling?: () => Promise<{
    settled: number
    released: number
    repaired: number
    quarantined: number
    anomalies: number
  }>
}

export interface OptimizationDeadLetterRecord extends AdminOptimizationDeadLetter {
  owner_key: string
}

export interface OptimizationDeadLetterResolution {
  actorUsername: string
  reason: string
  requestId: string
  clientIp?: string | null
}

export interface OptimizationDeadLetterDetail extends OptimizationDeadLetterRecord {
  payload_json: unknown
}

export interface AdminOptimizationQueueSnapshot extends QueueSnapshot {
  capacity: QueueSnapshot['capacity'] & { billable_worker_instances: number }
}

export type OptimizeQueueLoad = {
  queued: number
  running: number
  workerInstances: number
}

declare global {
  var __maaOptimizeJobStoreForTesting: OptimizeJobStore | undefined
}

// Hold the configuration lock through dispatch. Disabling waits for an earlier claim to commit.
async function canClaimOnMachine(client: QueryClient, workerId: string, checkQueue = false): Promise<boolean> {
  const result = await client.query<{ enabled: boolean | null; candidate: boolean }>(`select (
    select machine.enabled and not coalesce(worker.draining, false)
    from service_machine_registry machine
    left join optimize_worker_registry worker on worker.worker_id = $1
    where machine.machine_id = coalesce(worker.machine_id, $1) and machine.service_type = 'optimization_worker'
    for share of machine) as enabled,
    (not $2::boolean or exists (select 1 from optimize_jobs where status='queued' and cancel_requested_at is null
      and (next_attempt_at is null or next_attempt_at <= statement_timestamp()))) as candidate`, [workerId, checkQueue])
  // Legacy callers may predate registration. Managed processes must finish registration first.
  const row = result.rows[0]!
  return row.candidate && (row.enabled ?? !workerId.startsWith('runtime:'))
}

const LIVE_WORKERS_SQL = `from (
  select live.*, max(claim_priority) over () as top_priority from (
    select worker.*, coalesce((select max(split_part(capability, ':', 2)::int) from unnest(worker.capabilities) capability
      where capability like 'worker-claim-priority:%'), 0) as claim_priority
    from optimize_worker_registry worker
    left join service_machine_registry machine on machine.machine_id = coalesce(worker.machine_id, worker.worker_id)
    where worker.draining = false and coalesce(machine.enabled, true)
      and worker.heartbeat_at + worker.stale_after_ms * interval '1 millisecond' > statement_timestamp()
  ) live
) worker`
const CLAIM_CAPACITY_SQL = 'coalesce(sum(worker.concurrency) filter (where worker.claim_priority = worker.top_priority), 0)'
const MANUAL_CAPACITY_SQL = `coalesce(sum(worker.concurrency) filter (where worker.claim_priority = worker.top_priority
  and 'manual_schedule_simulation'=any(worker.capabilities)), 0)`
const WORKER_STATUS_SQL = `${CLAIM_CAPACITY_SQL}::text as worker_concurrency,
  count(*)::text as worker_instances,
  count(*) filter (
    where worker.capabilities @> array['billing:burst']::text[]
       or not worker.capabilities && array['billing:resident', 'runtime:local_fallback', 'worker-claim-priority:0']::text[]
  )::text as billable_worker_instances`
type QueueCapacityRow = OptimizeQueueCapacityJob & { registered_concurrency: string; manual_concurrency: string }
const QUEUE_WITH_CAPACITY = `select active.*, capacity.* from (${OPTIMIZE_QUEUE_CAPACITY_SELECT}) active
  cross join (select ${CLAIM_CAPACITY_SQL} as registered_concurrency, ${MANUAL_CAPACITY_SQL} as manual_concurrency ${LIVE_WORKERS_SQL}) capacity`

type QueueEstimateLookup = (jobId: string) => OptimizeJobQueueEstimate
let queueEstimateCache: { lookup: QueueEstimateLookup; expiresAt: number } | null = null
let queueEstimateInFlight: Promise<QueueEstimateLookup> | null = null

async function getPostgresQueueEstimates(): Promise<QueueEstimateLookup> {
  if (queueEstimateInFlight) return queueEstimateInFlight
  if (queueEstimateCache && Date.now() < queueEstimateCache.expiresAt) return queueEstimateCache.lookup
  queueEstimateInFlight = (async () => {
    await ensureSchema()
    const result = await query<QueueCapacityRow>(
      QUEUE_WITH_CAPACITY,
    )
    const registeredConcurrency = Number(result.rows[0]?.registered_concurrency ?? 0)
    const { estimates } = simulateQueue(result.rows, Date.now(), { registeredConcurrency, manualConcurrency: Number(result.rows[0]?.manual_concurrency ?? 0) })
    // A newly submitted job can be absent from a cached snapshot even when capacity is known.
    const unavailable = result.rows.length > 0 && registeredConcurrency === 0
    const lookup: QueueEstimateLookup = (id) => {
      const estimate = estimates.get(id)
      if (unavailable) return { queuePosition: estimate?.queuePosition ?? null, estimatedWaitMs: null, serviceUnavailable: true }
      return estimate ?? { queuePosition: null, estimatedWaitMs: null }
    }
    // shortcut: display estimates may lag by one second; revisit shared caching if multiple API instances make this a hotspot.
    queueEstimateCache = { lookup, expiresAt: Date.now() + 1_000 }
    return lookup
  })()
  try {
    return await queueEstimateInFlight
  } finally {
    queueEstimateInFlight = null
  }
}

export function getOptimizeJobStore(): OptimizeJobStore {
  return globalThis.__maaOptimizeJobStoreForTesting ?? createPostgresOptimizeJobStore()
}

/**
 * Read only the counters required by the worker autoscaler. Keeping this
 * separate from the admin snapshot avoids loading queue rows and account
 * metadata on every autoscaling tick.
 */
export async function getOptimizeQueueLoad(): Promise<OptimizeQueueLoad> {
  await ensureSchema()
  const result = await query<{
    queued: string
    running: string
    worker_instances: string
  }>(`
    select
      (select count(*) from optimize_jobs where status = 'queued')::text as queued,
      (select count(*) from optimize_jobs where status = 'running')::text as running,
      (select count(*) ${LIVE_WORKERS_SQL})::text
        as worker_instances
  `)
  const row = result.rows[0]
  return {
    queued: Math.max(0, Number(row?.queued ?? 0)),
    running: Math.max(0, Number(row?.running ?? 0)),
    workerInstances: Math.max(0, Number(row?.worker_instances ?? 0)),
  }
}

const JOB_BY_ID = 'select job.*, optimization_job_result(job) as resolved_result from optimize_jobs job where job.id = $1'

const JOB_SUMMARY_FIELDS = `job.id, job.status, job.priority, job.source, job.billing_json,
  job.error_message, job.failure_kind, job.public_error_code, job.attempt_count, job.failure_count,
  job.next_attempt_at, job.cancel_requested_at, job.execution_stage, job.stage_updated_at,
  job.created_at, job.started_at, job.finished_at,
  jsonb_build_object(
    'kind', job.payload_json->'kind',
    'estimate', job.payload_json->'estimate',
    'request', jsonb_build_object(
      'include_upgrade_suggestions', job.payload_json #> '{request,include_upgrade_suggestions}',
      'upgrade_suggestions_allowed', job.payload_json #> '{request,upgrade_suggestions_allowed}',
      'manual_schedule', coalesce(job.payload_json #> '{request,manual_schedule}' <> 'null'::jsonb, false),
      'manual_schedule_purpose', job.payload_json #> '{request,manual_schedule_purpose}'),
    'effectiveConfig', jsonb_build_object(
      'schedule_mode', job.payload_json #> '{effectiveConfig,schedule_mode}',
      'Fiammetta', jsonb_build_object('enable', job.payload_json #> '{effectiveConfig,Fiammetta,enable}'))
  ) as payload_json`

async function databaseNow(client: QueryClient) {
  return (await client.query<{ now: Date }>('select clock_timestamp() as now')).rows[0].now.toISOString()
}

// Check expiry after taking the lock, including time spent waiting for another writer.
const LOCKED_ATTEMPT = `with locked as materialized (
  select * from optimize_jobs where id=$1 and attempt_count=$2 and worker_id=$3 and lock_token=$4
    and status='running' and cancel_requested_at is null for update
)`
const LIVE_ATTEMPT_ID = 'select id from locked where lock_expires_at > clock_timestamp()'

async function cancelOwnedAttempt(client: QueryClient, id: string, attemptNo: number, workerId: string, lockToken: string, now: string) {
  const cancelled = await client.query<{ payload_json: unknown }>(
    `update optimize_jobs set status = 'cancelled', error_message = '任务已由用户取消。',
       public_error_code = 'cancelled_by_user', failure_kind = null,
       worker_id = null, heartbeat_at = null, lock_token = null, lock_expires_at = null,
       next_attempt_at = null, expires_at = null, finished_at = $5, updated_at = $5
     where id = $1 and attempt_count = $2 and worker_id = $3 and lock_token = $4
       and status = 'running' and cancel_requested_at is not null returning payload_json`,
    [id, attemptNo, workerId, lockToken, now],
  )
  if (!cancelled.rowCount) return false
  await client.query(
    `update optimize_job_attempts set status = 'cancelled', failure_kind = null,
       error_message = '任务已由用户取消。', finished_at = $5, heartbeat_at = $5
     where job_id = $1 and attempt_no = $2 and worker_id = $3 and lock_token = $4`,
    [id, attemptNo, workerId, lockToken, now],
  )
  await releaseOptimizationJobReservationsInTransaction(client, id, cancelled.rows[0]?.payload_json, now)
  return true
}

export function createPostgresOptimizeJobStore(): OptimizeJobStore {
  return {
    createJob: async (input) => {
      await ensureSchema()
      const now = input.created_at ?? new Date().toISOString()
      const result = await query<OptimizeJobRow>([
        'insert into optimize_jobs',
        '  (id, status, priority, owner_key, profile_id, billing_user_id, billing_json, permission, source, payload_json, result_json, error_message, attempt_count, lock_token, lock_expires_at, next_attempt_at, expires_at, created_at, started_at, finished_at, updated_at)',
        'values ($1, $2, $3, $4, $5, null, null, $6, $7, $8, null, null, 0, null, null, $9, $10, $9, null, null, $9)',
        'returning *',
      ].join(' '), [input.id, 'queued', input.priority, input.owner_key, input.profile_id ?? null, input.permission, input.source, input.payload_json, now, queueExpiresAt(now)])
      return fromRow(result.rows[0])
    },
    admitJob: async (input) => {
      await ensureSchema()
      return withTransaction(async (client) => {
        const now = input.created_at ?? new Date().toISOString()
        await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [input.owner_key])
        await client.query("select pg_advisory_xact_lock(hashtextextended('optimize:global-admission', 0))")
        const duplicate = await client.query<{ request_hash: string; status: string; job_id: string | null }>(
          `select request_hash, status, job_id from optimization_idempotency
           where owner_key = $1 and idempotency_key = $2 for update`,
          [input.owner_key, input.idempotency_key],
        )
        const existing = duplicate.rows[0]
        if (existing) {
          if (existing.request_hash !== input.request_hash && existing.request_hash !== input.legacy_request_hash) {
            throw new OptimizeJobAdmissionError('idempotency_conflict', 409, '提交内容已发生变化，请刷新页面后重新操作。')
          }
          if (!existing.job_id || existing.status !== 'accepted') {
            throw new OptimizeJobAdmissionError('idempotency_in_progress', 409, '优化请求正在处理中。')
          }
          const job = await client.query<OptimizeJobRow>(JOB_BY_ID, [existing.job_id])
          if (!job.rows[0]) throw new OptimizeJobAdmissionError('idempotency_in_progress', 409, '优化请求正在处理中。')
          return { job: fromRow(job.rows[0]), replayed: true }
        }

        if (input.profile_id) {
          const profile = await client.query<{ merged_into_profile_id: string | null }>(
            "select record_json->>'merged_into_profile_id' as merged_into_profile_id from user_game_accounts where id = $1 for update",
            [input.profile_id],
          )
          if (profile.rows[0]?.merged_into_profile_id) {
            throw new OptimizeJobAdmissionError('profile_merged', 409, '该档案已合并，请刷新页面后使用合并后的档案。')
          }
        }

        let confirmedBillingQuote: MeteredScheduleQuote | null = null
        if (input.billing) {
          try {
            confirmedBillingQuote = await confirmMeteredQuoteInTransaction(client, {
              jobId: input.id,
              userId: input.billing.userId,
              profileId: input.profile_id!,
              operation: input.billing.operation,
              confirmation: input.billing.confirmation,
              now,
            })
          } catch (error) {
            if (error instanceof MeteredBillingQuoteError) {
              throw new OptimizeJobAdmissionError(error.code, error.status, error.message)
            }
            throw error
          }
        }

        const limits = input.source === 'free_preview'
          ? {
              running: 1,
              queued: 0,
              submissions: productPolicies.free_preview.max_submissions_per_window,
              submissionWindowHours: productPolicies.free_preview.submission_window_hours,
            }
          : { running: 1, queued: 3, submissions: productPolicies.paid_submission.max_submissions_per_window, submissionWindowHours: productPolicies.paid_submission.submission_window_hours }
        const current = await client.query<{ running: string; queued: string }>(
          `select count(*) filter (where status = 'running')::text as running,
                  count(*) filter (where status = 'queued')::text as queued
           from optimize_jobs where owner_key = $1 and status in ('queued', 'running')`,
          [input.owner_key],
        )
        const running = Number(current.rows[0]?.running ?? 0)
        const queued = Number(current.rows[0]?.queued ?? 0)
        const globalQueued = await client.query<{ count: string }>("select count(*)::text as count from optimize_jobs where status = 'queued'")
        if (Number(globalQueued.rows[0]?.count ?? 0) >= getOptimizeGlobalQueueLimit()) {
          throw new OptimizeJobAdmissionError('global_queue_capacity_exceeded', 429, '优化服务全局队列已满，请稍后重试。')
        }
        if (input.source === 'scenario_comparison') {
          const analysisQueued = await client.query<{ count: string }>("select count(*)::text as count from optimize_jobs where status = 'queued' and source = 'scenario_comparison'")
          if (Number(analysisQueued.rows[0]?.count ?? 0) >= analysisQueueLimit()) {
            throw new OptimizeJobAdmissionError('global_queue_capacity_exceeded', 429, '场景分析队列已满，请稍后重试。')
          }
        }
        const activeQueue = await client.query<QueueCapacityRow>(QUEUE_WITH_CAPACITY)
        assertOptimizeQueueWaitCapacity(activeQueue.rows, input.owner_key, Number(activeQueue.rows[0]?.registered_concurrency ?? 0),
          Number(activeQueue.rows[0]?.manual_concurrency ?? 0), requiresManualSimulation(input.payload_json))
        if (input.source === 'free_preview' && running + queued > 0) {
          throw new OptimizeJobAdmissionError('active_job_exists', 429, '当前已有一个免费优化任务正在排队或执行。')
        }
        if (running >= limits.running || queued >= limits.queued + (input.source === 'free_preview' ? 1 : 0)) {
          throw new OptimizeJobAdmissionError('queue_capacity_exceeded', 429, '当前账号的优化队列已满，请稍后重试。')
        }
        if (!input.bypass_submission_rate_limit) {
          const submitted = await client.query<{ created_at: Date }>(
            `select created_at from optimization_submissions where owner_key = $1 and created_at >= now() - make_interval(hours => $2::int)
             order by created_at desc offset $3 limit 1`, [input.owner_key, limits.submissionWindowHours, limits.submissions - 1],
          )
          if (submitted.rows[0]) throw submissionRateError(input.source === 'free_preview', submitted.rows[0].created_at.getTime())
        }
        if (input.billing && confirmedBillingQuote?.billing_kind === 'metered_commercial') {
          const commercialPolicy = getMeteredBillingPolicy().commercial
          const commercial = await client.query<{ running: string; queued: string; submitted: string }>(
            `select
              (select count(*) from optimize_jobs where billing_user_id = $1 and status = 'running')::text as running,
              (select count(*) from optimize_jobs where billing_user_id = $1 and status = 'queued')::text as queued,
              (select count(*) from optimization_submissions where billing_user_id = $1
                and created_at >= now() - interval '1 hour')::text as submitted`,
            [input.billing.userId],
          )
          const usage = commercial.rows[0]
          if (Number(usage?.running ?? 0) >= commercialPolicy.max_running_jobs
            || Number(usage?.queued ?? 0) >= commercialPolicy.max_queued_jobs) {
            throw new OptimizeJobAdmissionError('commercial_queue_capacity_exceeded', 429, '商用账户的优化队列已满，请稍后重试。')
          }
          if (!input.bypass_submission_rate_limit && Number(usage?.submitted ?? 0) >= commercialPolicy.max_submissions_per_hour) {
            throw new OptimizeJobAdmissionError('commercial_submission_rate_exceeded', 429, '商用账户每小时最多接纳 30 个新任务。')
          }
        }

        const rewardItemCodes = [...new Set([
          ...(input.reward_item_codes ?? []),
          ...(input.use_priority_coupon ? ['priority_compute_coupon'] : []),
        ])]
        if (rewardItemCodes.length > 0) {
          if (!input.reward_user_id) throw new OptimizeJobAdmissionError('item_unavailable', 409, '没有可用的任务道具。')
          try {
            await reserveItemsInTransaction(client, input.reward_user_id, rewardItemCodes, 'optimization_job', input.id, input.profile_id ?? null, now)
          } catch (error) {
            if (error instanceof ItemUnavailableError) {
              const isPriority = error.itemCode === 'priority_compute_coupon'
              throw new OptimizeJobAdmissionError(isPriority ? 'priority_coupon_unavailable' : 'item_unavailable', 409, error.message)
            }
            throw error
          }
        }

        const billingSnapshot: OptimizationBillingSnapshot | null = confirmedBillingQuote ? {
          status: 'reserved', ...confirmedBillingQuote,
        } : null
        const inserted = await client.query<OptimizeJobRow>([
          'insert into optimize_jobs',
          '  (id, status, priority, owner_key, profile_id, billing_user_id, billing_json, permission, source, payload_json, result_json, error_message, attempt_count, lock_token, lock_expires_at, next_attempt_at, expires_at, created_at, started_at, finished_at, updated_at)',
          'values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, null, null, 0, null, null, $11, $12, $11, null, null, $11)',
          'returning *',
        ].join(' '), [input.id, 'queued', input.priority, input.owner_key, input.profile_id ?? null,
          input.billing?.userId ?? null, billingSnapshot ? JSON.stringify(billingSnapshot) : null,
          input.permission, input.source, input.payload_json, now, queueExpiresAt(now)])
        const payloadRecord = input.payload_json && typeof input.payload_json === 'object' && !Array.isArray(input.payload_json)
          ? input.payload_json as Record<string, unknown>
          : null
        const cdkUsageRef = payloadRecord
          && payloadRecord.cdkUsageRef && typeof payloadRecord.cdkUsageRef === 'object'
          && typeof (payloadRecord.cdkUsageRef as Record<string, unknown>).code_hash === 'string'
          ? (payloadRecord.cdkUsageRef as { code_hash: string })
          : null
        if (input.source === 'scenario_comparison' && cdkUsageRef && !rewardItemCodes.includes('scenario_simulation_coupon')) {
          try {
            await reserveCdkScenarioQuotaInTransaction(client, {
              jobId: input.id,
              codeHash: cdkUsageRef.code_hash,
              now,
            })
          } catch (error) {
            if (error instanceof CdkScenarioQuotaExceededError) {
              throw new OptimizeJobAdmissionError(error.code, 409, error.message)
            }
            throw error
          }
        }
        if (input.billing && confirmedBillingQuote) {
          try {
            await reserveScheduleBalanceInTransaction(client, {
              jobId: input.id, userId: input.billing.userId,
              profileId: input.profile_id!, quote: confirmedBillingQuote, now,
            })
          } catch (error) {
            if (error instanceof BalanceError && error.code === 'insufficient_balance') {
              throw new OptimizeJobAdmissionError('insufficient_balance', 409, error.message)
            }
            throw error
          }
        }
        await client.query('insert into optimization_submissions (id, owner_key, billing_user_id, created_at) values ($1, $2, $3, $4)', [randomUUID(), input.owner_key, input.billing?.userId ?? null, now])
        await client.query(
          `insert into optimization_idempotency (owner_key, idempotency_key, request_hash, status, job_id, created_at, updated_at)
           values ($1, $2, $3, 'accepted', $4, $5, $5)`,
          [input.owner_key, input.idempotency_key, input.request_hash, input.id, now],
        )
        return { job: fromRow(inserted.rows[0]), replayed: false }
      })
    },
    findIdempotentJob: async (ownerKey, idempotencyKey, requestHash, legacyRequestHash) => {
      await ensureSchema()
      const result = await query<{ request_hash: string; status: string; job_id: string | null; job: OptimizeJobRow | null }>(
        `select idem.request_hash, idem.status, idem.job_id, to_jsonb(job) || jsonb_build_object('result_json', optimization_job_result(job)) as job
         from optimization_idempotency idem
         left join optimize_jobs job on job.id = idem.job_id
         where idem.owner_key = $1 and idem.idempotency_key = $2`,
        [ownerKey, idempotencyKey],
      )
      const existing = result.rows[0]
      if (!existing) return null
      if (existing.request_hash !== requestHash && existing.request_hash !== legacyRequestHash) {
        throw new OptimizeJobAdmissionError('idempotency_conflict', 409, '提交内容已发生变化，请刷新页面后重新操作。')
      }
      if (existing.status !== 'accepted' || !existing.job_id || !existing.job) {
        throw new OptimizeJobAdmissionError('idempotency_in_progress', 409, '优化请求正在处理中。')
      }
      return fromRow(existing.job)
    },
    getJob: async (id) => {
      await ensureSchema()
      const result = await query<OptimizeJobRow>(JOB_BY_ID, [id])
      return result.rows[0] ? fromRow(result.rows[0]) : null
    },
    getJobForPoll: async (id) => {
      await ensureSchema()
      const result = await query<Pick<OptimizeJobRow, keyof OptimizeJobPollRecord>>(
        `select ${JOB_SUMMARY_FIELDS}, job.owner_key, job.profile_id, job.permission,
           case when job.status = 'succeeded' then optimization_job_result(job) end as result_json
         from optimize_jobs job where job.id = $1`, [id],
      )
      const row = result.rows[0]
      return row ? { ...row, ...fromSummaryRow(row) } : null
    },
    listJobsByProfile: async (profileId, limit = 50, before = null) => {
      await ensureSchema()
      const result = await query<OptimizeJobSummaryRow & { result_available: boolean; history_result_id: string | null }>(
        `select ${JOB_SUMMARY_FIELDS},
           (job.result_in_history or (job.result_json is not null and job.result_json <> 'null'::jsonb)) as result_available,
           history.id as history_result_id
         from optimize_jobs job
         left join optimization_result_history history on history.profile_id = job.profile_id and history.id = job.id
         where job.profile_id = $1
           and job.source <> 'reorder_check'
           and (job.status in ('queued', 'running') or coalesce(job.finished_at, job.updated_at) >= $5::timestamptz)
           and ($2::timestamptz is null or (job.created_at, job.id) < ($2::timestamptz, $3::text))
         order by job.created_at desc, job.id desc limit $4`,
        [
          profileId, before?.createdAt ?? null, before?.id ?? null,
          Math.max(1, Math.min(101, Math.floor(limit))),
          new Date(Date.now() - OPTIMIZE_JOB_HISTORY_RETENTION_MS).toISOString(),
        ],
      )
      const lookup = result.rows.some((row) => row.status === 'queued') ? await getPostgresQueueEstimates() : null
      return result.rows.map((row) => {
        const queue = row.status === 'queued' ? lookup?.(row.id) : null
        return {
          job: fromSummaryRow(row),
          resultAvailable: row.result_available,
          queuePosition: queue?.queuePosition ?? null,
          queueWaitMs: queue?.estimatedWaitMs ?? null,
          serviceUnavailable: queue?.serviceUnavailable,
          historyResultId: row.history_result_id,
        }
      })
    },
    findActiveByOwnerKey: async (ownerKey) => {
      await ensureSchema()
      const result = await query<OptimizeJobRow>([
        'select * from optimize_jobs',
        'where owner_key = $1 and status = any($2)',
        'order by created_at desc',
        'limit 1',
      ].join(' '), [ownerKey, ['queued', 'running']])
      return result.rows[0] ? fromRow(result.rows[0]) : null
    },
    getQueuePosition: async (id) => (await getPostgresQueueEstimates())(id).queuePosition,
    getQueueEstimate: async (id) => (await getPostgresQueueEstimates())(id),
    claimNextJob: async (workerId, lockToken, lockExpiresAt, maxFailures, maxGlobalRunning = Number.MAX_SAFE_INTEGER, claimPriority = 0, supportsManual = false) => {
      const ttl = Date.parse(lockExpiresAt) - Date.now()
      await ensureSchema()
      return withTransaction(async (client) => {
        // A negative hint only defers new arrivals to the next poll. All claim checks still run under lock.
        if (!await canClaimOnMachine(client, workerId, true)) return null
        const state = await client.query<{ prioritized_streak: number }>('select prioritized_streak from optimize_dispatch_state where id = true for update')
        const now = await databaseNow(client)
        const higherPriorityWorker = await client.query<{ has_higher_priority: boolean }>(
          `select exists (
             select 1
             from optimize_worker_registry peer
             left join service_machine_registry peer_machine on peer_machine.machine_id = coalesce(peer.machine_id, peer.worker_id)
             where peer.worker_id <> $1
               and peer.draining = false
               and coalesce(peer_machine.enabled, true)
               and peer.heartbeat_at is not null
               and peer.heartbeat_at + peer.stale_after_ms * interval '1 millisecond' > statement_timestamp()
               and exists (
                 select 1
                 from unnest(peer.capabilities) as capability
                 where capability like 'worker-claim-priority:%'
                   and split_part(capability, ':', 2)::int > $2
               )
           ) as has_higher_priority`,
          [workerId, claimPriority],
        )
        if (higherPriorityWorker.rows[0]?.has_higher_priority) return null
      const runningTotal = await client.query<{ count: string }>("select count(*)::text as count from optimize_jobs where status = 'running'")
      if (Number(runningTotal.rows[0]?.count ?? 0) >= maxGlobalRunning) return null
      const streak = Number(state.rows[0]?.prioritized_streak ?? 0)
      const result = await client.query<OptimizeJobRow>([
        'with next_job as (',
        '  select id from optimize_jobs',
        '  where status = $6 and cancel_requested_at is null and failure_count < $4 and (next_attempt_at is null or next_attempt_at <= $5)',
        `  and ($9 or jsonb_typeof(payload_json #> '{request,manual_schedule}') is distinct from 'object')`,
        `  and ${queueDeadlineSql()} > statement_timestamp()`,
        `  and (started_at is null or started_at > statement_timestamp() - interval '${getOptimizeJobHardTimeoutMs()} milliseconds')`,
        "  and not exists (select 1 from optimize_jobs running where running.owner_key = optimize_jobs.owner_key and running.status = 'running')",
        "  and (coalesce(billing_json->>'billing_kind', '') <> 'metered_commercial'",
        `       or (select count(*) from optimize_jobs account_running where account_running.billing_user_id = optimize_jobs.billing_user_id and account_running.status = 'running') < ${COMMERCIAL_RUNNING_LIMIT})`,
        `  order by ${DISPATCH_ORDER_SQL}`,
        '  limit 1',
        '  for update skip locked',
        ')',
        'update optimize_jobs job',
        'set status = $7,',
        '    attempt_count = job.attempt_count + 1,',
        '    worker_id = $1,',
        '    lock_token = $2,',
        '    heartbeat_at = $5,',
        '    lock_expires_at = $3,',
        '    next_attempt_at = null,',
        '    expires_at = null,',
        "    execution_stage = 'starting',",
        '    stage_updated_at = $5,',
        '    started_at = coalesce(job.started_at, $5),',
        '    finished_at = null,',
        '    updated_at = $5',
        'from next_job',
        'where job.id = next_job.id',
        'returning job.*',
      ].join(' '), [workerId, lockToken, new Date(Date.parse(now) + ttl).toISOString(), maxFailures, now, 'queued', 'running', prioritizeAnalysis(streak), supportsManual])
      const claimed = result.rows[0] ? fromRow(result.rows[0]) : null
      if (claimed) {
        await client.query(
          `insert into optimize_job_attempts
            (job_id, attempt_no, worker_id, lock_token, status, started_at, heartbeat_at)
           values ($1, $2, $3, $4, 'running', $5, $5)`,
          [claimed.id, claimed.attempt_count, workerId, lockToken, now],
        )
        const nextStreak = nextPriorityStreak(streak, claimed.priority)
        await client.query('update optimize_dispatch_state set prioritized_streak = $1, updated_at = $2 where id = true', [nextStreak, now])
      }
      return claimed
      })
    },
    preemptFreeJobForPaid: async (input) => {
      if (input.candidateJobIds.length === 0) return null
      const ttl = Date.parse(input.lockExpiresAt) - Date.now()
      await ensureSchema()
      return withTransaction(async (client) => {
        if (!await canClaimOnMachine(client, input.workerId)) return null
        const state = await client.query<{ prioritized_streak: number }>('select prioritized_streak from optimize_dispatch_state where id = true for update')
        const now = await databaseNow(client)
        const paidReadyBefore = new Date(Date.parse(now) - input.graceMs).toISOString()
        const higherPriorityWorker = await client.query<{ has_higher_priority: boolean }>(
          `select exists (
             select 1
             from optimize_worker_registry peer
             left join service_machine_registry peer_machine on peer_machine.machine_id = coalesce(peer.machine_id, peer.worker_id)
             where peer.worker_id <> $1
               and peer.draining = false
               and coalesce(peer_machine.enabled, true)
               and peer.heartbeat_at is not null
               and peer.heartbeat_at + peer.stale_after_ms * interval '1 millisecond' > statement_timestamp()
               and exists (
                 select 1
                 from unnest(peer.capabilities) as capability
                 where capability like 'worker-claim-priority:%'
                   and split_part(capability, ':', 2)::int > $2
               )
           ) as has_higher_priority`,
          [input.workerId, input.claimPriority],
        )
        if (higherPriorityWorker.rows[0]?.has_higher_priority) return null

        const capacity = (await client.query<{ running: string; registered_concurrency: string }>(
          `select
             (select count(*) from optimize_jobs where status = 'running')::text as running,
             (select ${CLAIM_CAPACITY_SQL} ${LIVE_WORKERS_SQL})::text
               as registered_concurrency`,
        )).rows[0]
        const running = Number(capacity?.running ?? 0)
        const registeredConcurrency = Number(capacity?.registered_concurrency ?? 0)
        const effectiveCapacity = Math.min(
          input.maxGlobalRunning,
          registeredConcurrency > 0 ? registeredConcurrency : Math.max(1, running),
        )
        if (running < effectiveCapacity) return null

        const paid = await client.query<OptimizeJobRow>(
          `select candidate.* from optimize_jobs candidate
           where candidate.status = 'queued'
             and candidate.priority > 0
             and ($4 or jsonb_typeof(candidate.payload_json #> '{request,manual_schedule}') is distinct from 'object')
             and (candidate.started_at is null or candidate.started_at > statement_timestamp() - interval '${getOptimizeJobHardTimeoutMs()} milliseconds')
             and candidate.cancel_requested_at is null
             and candidate.failure_count < $1
             and ${queueDeadlineSql()} > statement_timestamp()
             and greatest(candidate.created_at, coalesce(candidate.next_attempt_at, candidate.created_at)) <= $2
             and (candidate.next_attempt_at is null or candidate.next_attempt_at <= $3)
             and not exists (
               select 1 from optimize_jobs running
               where running.owner_key = candidate.owner_key and running.status = 'running'
             )
             and (coalesce(candidate.billing_json->>'billing_kind', '') <> 'metered_commercial'
               or (select count(*) from optimize_jobs account_running
                   where account_running.billing_user_id = candidate.billing_user_id
                     and account_running.status = 'running') < ${COMMERCIAL_RUNNING_LIMIT})
           order by candidate.priority desc, candidate.created_at asc, candidate.id asc
           limit 1 for update skip locked`,
          [input.maxFailures, paidReadyBefore, now, input.supportsManual === true],
        )
        const paidRow = paid.rows[0]
        if (!paidRow) return null

        const victim = await client.query<OptimizeJobRow>(
          `select * from optimize_jobs
           where id = any($1::text[])
             and worker_id = $2
             and status = 'running'
             and priority <= 0 and lock_expires_at > clock_timestamp()
             and cancel_requested_at is null
           order by started_at desc nulls last, created_at desc, id desc
           limit 1 for update skip locked`,
          [input.candidateJobIds, input.workerId],
        )
        const victimRow = victim.rows[0]
        if (!victimRow) return null

        await client.query(
          `update optimize_jobs
           set status = 'queued', error_message = null, worker_id = null, heartbeat_at = null,
               lock_token = null, lock_expires_at = null, next_attempt_at = $2,
               expires_at = ${queueDeadlineSql()}, execution_stage = null, stage_updated_at = null,
               started_at = null, finished_at = null, updated_at = $2
           where id = $1`,
          [victimRow.id, now],
        )
        await client.query(
          `update optimize_job_attempts
           set status = 'interrupted', failure_kind = null, error_message = null,
               finished_at = $2, heartbeat_at = $2
           where job_id = $1 and attempt_no = $3 and status = 'running'`,
          [victimRow.id, now, victimRow.attempt_count],
        )

        const claimed = await client.query<OptimizeJobRow>(
          `update optimize_jobs
           set status = 'running', attempt_count = attempt_count + 1,
               worker_id = $2, lock_token = $3, heartbeat_at = $4, lock_expires_at = $5,
               next_attempt_at = null, expires_at = null, execution_stage = 'starting',
               stage_updated_at = $4, started_at = coalesce(started_at, $4),
               finished_at = null, updated_at = $4
           where id = $1 and status = 'queued'
           returning *`,
          [paidRow.id, input.workerId, input.lockToken, now, new Date(Date.parse(now) + ttl).toISOString()],
        )
        const claimedRow = claimed.rows[0]
        if (!claimedRow) throw new Error('Paid optimization job could not claim the preempted slot.')
        const claimedJob = fromRow(claimedRow)
        await client.query(
          `insert into optimize_job_attempts
            (job_id, attempt_no, worker_id, lock_token, status, started_at, heartbeat_at)
           values ($1, $2, $3, $4, 'running', $5, $5)`,
          [claimedJob.id, claimedJob.attempt_count, input.workerId, input.lockToken, now],
        )
        const nextStreak = nextPriorityStreak(Number(state.rows[0]?.prioritized_streak ?? 0), claimedJob.priority)
        await client.query('update optimize_dispatch_state set prioritized_streak = $1, updated_at = $2 where id = true', [nextStreak, now])
        return { interruptedJobId: victimRow.id, job: claimedJob }
      })
    },
    heartbeatAttempt: async (id, attemptNo, workerId, lockToken, lockExpiresAt) => {
      const ttl = Date.parse(lockExpiresAt) - Date.now()
      await ensureSchema()
      const owned = await query(
        `${LOCKED_ATTEMPT}, renewal as materialized (select id, clock_timestamp() as stamp from locked where lock_expires_at > clock_timestamp()),
         owned_job as (
           update optimize_jobs job set heartbeat_at = stamp, lock_expires_at = stamp + $5 * interval '1 millisecond', updated_at = stamp
           from renewal where job.id = renewal.id returning job.id, job.heartbeat_at
         ), attempt_heartbeat as (
           update optimize_job_attempts attempt set heartbeat_at = owned_job.heartbeat_at from owned_job
           where attempt.job_id = owned_job.id
             and attempt_no = $2 and worker_id = $3 and lock_token = $4 and status = 'running'
         )
         select id from owned_job`,
        [id, attemptNo, workerId, lockToken, ttl],
      )
      return Boolean(owned.rowCount)
    },
    ownsAttempt: async (id, attemptNo, workerId, lockToken) => {
      await ensureSchema()
      const owned = await query(
        `select id from optimize_jobs
         where id = $1 and attempt_count = $2 and worker_id = $3 and lock_token = $4 and status = 'running' and cancel_requested_at is null and lock_expires_at > clock_timestamp()`,
        [id, attemptNo, workerId, lockToken],
      )
      return Boolean(owned.rowCount)
    },
    updateAttemptStage: async (id, attemptNo, workerId, lockToken, stage) => {
      await ensureSchema()
      const updated = await query(
        `${LOCKED_ATTEMPT} update optimize_jobs set execution_stage = $5, stage_updated_at = clock_timestamp(), updated_at = clock_timestamp()
         where id in (${LIVE_ATTEMPT_ID})`,
        [id, attemptNo, workerId, lockToken, stage],
      )
      return Boolean(updated.rowCount)
    },
    completeAttempt: async (id, attemptNo, workerId, lockToken, resultJson) => {
      await ensureSchema()
      return withTransaction(async (client) => {
        const selected = await client.query<OptimizeJobRow>(
          `${LOCKED_ATTEMPT} select * from locked where lock_expires_at > clock_timestamp()
             and (started_at is null or started_at > clock_timestamp() - interval '${getOptimizeJobHardTimeoutMs()} milliseconds')`,
          [id, attemptNo, workerId, lockToken],
        )
        const now = await databaseNow(client)
        const selectedRow = selected.rows[0]
        if (!selectedRow) {
          await cancelOwnedAttempt(client, id, attemptNo, workerId, lockToken, now)
          return false
        }
        const selectedJob = fromRow(selectedRow)
        let formalPayload: OptimizationJobPayload | null = null
        try {
          formalPayload = normalizeFormalOptimizationJobPayload(selectedJob.payload_json)
          if (selectedJob.source === 'scenario_comparison') resultJson = parseScenarioDelivery(resultJson)
          else if (formalPayload) resultJson = parseOptimizationJobResult(formalPayload, resultJson)
        } catch (error) {
          await failInvalidCompletionInTransaction(client, selectedJob, attemptNo, workerId, lockToken, error, now)
          return false
        }

        let resultInHistory = false
        if (formalPayload && !('kind' in formalPayload) && selectedJob.profile_id) {
          const stored = await persistScheduleCompletionInTransaction(
            client,
            selectedJob,
            formalPayload,
            resultJson as OptimizeResult,
            now,
          )
          resultInHistory = stored.inHistory
          resultJson = stored.inHistory ? null : stored.result
        }

        const completed = await client.query([
          'update optimize_jobs',
          'set status = $7, result_json = $5, result_in_history = $9, error_message = null, failure_kind = null, public_error_code = null, worker_id = null, heartbeat_at = null,',
          "    lock_token = null, lock_expires_at = null, execution_stage = 'completed', stage_updated_at = $6, finished_at = $6, updated_at = $6",
          'where id = $1 and attempt_count = $2 and worker_id = $3 and lock_token = $4 and status = $8 and cancel_requested_at is null',
        ].join(' '), [id, attemptNo, workerId, lockToken, resultJson, now, 'succeeded', 'running', resultInHistory])
        if (!completed.rowCount) return false
        await recordOptimizationToolRunInTransaction(client, id)
        if (selectedJob.source === 'scenario_comparison') {
          await settleCdkScenarioQuotaInTransaction(client, id, now)
          if (formalPayload && 'kind' in formalPayload) await enqueueJobEffect(client, id, 'execution_usage', now)
        }
        await commitReservedItemsInTransaction(client, 'optimization_job', id, now)
        const billing = await settleScheduleBalanceInTransaction(client, id, now)
        if (billing) {
          await client.query("update optimize_jobs set billing_json = jsonb_set(billing_json, '{status}', '\"settled\"'::jsonb) where id = $1", [id])
        }
        await client.query(
          `update optimize_job_attempts set status = 'succeeded', finished_at = $5, heartbeat_at = $5
           where job_id = $1 and attempt_no = $2 and worker_id = $3 and lock_token = $4`,
          [id, attemptNo, workerId, lockToken, now],
        )
        return true
      })
    },
    failAttempt: async (id, attemptNo, workerId, lockToken, failureInput) => {
      await ensureSchema()
      const failure = normalizeTerminalFailure(failureInput)
      return withTransaction(async (client) => {
        const now = await databaseNow(client)
        const failed = await client.query<{ payload_json: unknown }>(
          `${LOCKED_ATTEMPT} update optimize_jobs
           set status = 'failed', failure_count = failure_count + 1, error_message = $5,
               failure_kind = $7, public_error_code = $8,
               worker_id = null, heartbeat_at = null, lock_token = null, lock_expires_at = null,
               next_attempt_at = null,
               finished_at = $6, updated_at = $6
           where id in (${LIVE_ATTEMPT_ID})
           returning payload_json`,
          [id, attemptNo, workerId, lockToken, failure.publicMessage, now, failure.failureKind, failure.code],
        )
        if (!failed.rowCount) {
          await cancelOwnedAttempt(client, id, attemptNo, workerId, lockToken, now)
          return false
        }
        await client.query(
          `update optimize_job_attempts
           set status = 'failed', failure_kind = $7, error_message = $5, finished_at = $6, heartbeat_at = $6
           where job_id = $1 and attempt_no = $2 and worker_id = $3 and lock_token = $4`,
          [id, attemptNo, workerId, lockToken, failure.internalMessage, now, failure.failureKind],
        )
        await releaseOptimizationJobReservationsInTransaction(client, id, failed.rows[0]?.payload_json, now)
        await enqueueFailureUsage(client, id, failed.rows[0]?.payload_json, now)
        return true
      })
    },
    retryFailedAttempt: async (id, attemptNo, workerId, lockToken, failureKind, errorMessage, maxFailures) => {
      await ensureSchema()
      return withTransaction(async (client) => {
        const now = await databaseNow(client)
        const updated = await client.query<OptimizeJobRow>(
          `${LOCKED_ATTEMPT} update optimize_jobs
           set failure_count = failure_count + 1,
               status = case when failure_count + 1 >= $5 then 'dead_lettered' else 'queued' end,
               error_message = case when failure_count + 1 >= $5 then $9 else null end,
               failure_kind = case when failure_count + 1 >= $5 then $8 else null end,
               public_error_code = case when failure_count + 1 >= $5 then 'execution_retries_exhausted' else null end,
               worker_id = null, heartbeat_at = null, lock_token = null, lock_expires_at = null,
               execution_stage = case when failure_count + 1 >= $5 then execution_stage else null end,
               stage_updated_at = case when failure_count + 1 >= $5 then stage_updated_at else null end,
               next_attempt_at = case when failure_count + 1 >= $5 then null else $7::timestamptz end,
               expires_at = case when failure_count + 1 < $5 then ${queueDeadlineSql()} end,
               finished_at = case when failure_count + 1 >= $5 then $6::timestamptz else null end,
               updated_at = $6
           where id in (${LIVE_ATTEMPT_ID})
           returning *`,
          [id, attemptNo, workerId, lockToken, maxFailures, now, retryAtForNow(now, attemptNo), failureKind,
            '优化任务在多次自动重试后仍未完成，请稍后重新生成。'],
        )
        const updatedJob = updated.rows[0] ? fromRow(updated.rows[0]) : null
        const status = updatedJob?.status ?? null
        if (!status || !updatedJob) {
          await cancelOwnedAttempt(client, id, attemptNo, workerId, lockToken, now)
          return null
        }
        const attemptStatus: OptimizeJobAttemptStatus = failureKind === 'timed_out'
          ? 'timed_out'
          : failureKind === 'lease_lost' ? 'lease_lost' : 'failed'
        await client.query(
          `update optimize_job_attempts
           set status = $5, failure_kind = $6, error_message = $7, finished_at = $8, heartbeat_at = $8
           where job_id = $1 and attempt_no = $2 and worker_id = $3 and lock_token = $4`,
          [id, attemptNo, workerId, lockToken, attemptStatus, failureKind, errorMessage, now],
        )
        if (status === 'dead_lettered') {
          await refundReservedItemsInTransaction(client, 'optimization_job', id, now)
          await releaseQueuedEntitlementInTransaction(client, id, updatedJob.payload_json, now)
          await createDeadLetterInTransaction(client, updatedJob, failureKind, errorMessage, now)
          await releaseMeteredBillingInTransaction(client, id, now)
        }
        return status
      })
    },
    releaseInterruptedAttempt: async (id, attemptNo, workerId, lockToken) => {
      await ensureSchema()
      return withTransaction(async (client) => {
        const now = await databaseNow(client)
        const released = await client.query<{ status: string; payload_json: unknown }>(
          `update optimize_jobs
           set status = case when cancel_requested_at is not null then 'cancelled' else 'queued' end,
               error_message = case when cancel_requested_at is not null then '任务已由用户取消。' else null end,
               public_error_code = case when cancel_requested_at is not null then 'cancelled_by_user' else null end,
               worker_id = null, heartbeat_at = null, lock_token = null, lock_expires_at = null,
               next_attempt_at = case when cancel_requested_at is not null then null else $5::timestamptz end,
               expires_at = case when cancel_requested_at is null then ${queueDeadlineSql()} end,
               execution_stage = null, stage_updated_at = null,
               finished_at = case when cancel_requested_at is not null then $5::timestamptz else null end, updated_at = $5
           where id = $1 and attempt_count = $2 and worker_id = $3 and lock_token = $4 and status = 'running'
             and lock_expires_at > clock_timestamp()
           returning status, payload_json`,
          [id, attemptNo, workerId, lockToken, now],
        )
        if (!released.rowCount) return false
        await client.query(
          `update optimize_job_attempts
           set status = $6, failure_kind = null, error_message = null, finished_at = $5, heartbeat_at = $5
           where job_id = $1 and attempt_no = $2 and worker_id = $3 and lock_token = $4`,
          [id, attemptNo, workerId, lockToken, now, released.rows[0].status === 'cancelled' ? 'cancelled' : 'interrupted'],
        )
        if (released.rows[0].status === 'cancelled') {
          await releaseOptimizationJobReservationsInTransaction(client, id, released.rows[0].payload_json, now)
        }
        return true
      })
    },
    requestCancel: async (id) => {
      await ensureSchema()
      return withTransaction(async (client) => {
        const selected = await client.query<OptimizeJobRow>(`${JOB_BY_ID} for update`, [id])
        const current = selected.rows[0] ? fromRow(selected.rows[0]) : null
        if (!current) return null
        if (current.status === 'queued') {
          const now = new Date().toISOString()
          const cancelled = await client.query<OptimizeJobRow>(
            `update optimize_jobs set status = 'cancelled', error_message = '任务已由用户取消。',
               public_error_code = 'cancelled_by_user', failure_kind = null, cancel_requested_at = $2,
               next_attempt_at = null, expires_at = null, finished_at = $2, updated_at = $2
             where id = $1 and status = 'queued' returning *`, [id, now],
          )
          await releaseOptimizationJobReservationsInTransaction(client, id, current.payload_json, now)
          return cancelled.rows[0] ? fromRow(cancelled.rows[0]) : current
        }
        if (current.status === 'running' && !current.cancel_requested_at) {
          const now = new Date().toISOString()
          const requested = await client.query<OptimizeJobRow>(
            `update optimize_jobs set cancel_requested_at = $2, updated_at = $2
             where id = $1 and status = 'running' returning *`, [id, now],
          )
          return requested.rows[0] ? fromRow(requested.rows[0]) : current
        }
        return current
      })
    },
    cancelAttempt: async (id, attemptNo, workerId, lockToken) => {
      await ensureSchema()
      const now = new Date().toISOString()
      return withTransaction(client => cancelOwnedAttempt(client, id, attemptNo, workerId, lockToken, now))
    },
    recoverExpiredAttempts: async (_nowIso, maxFailures) => {
      await ensureSchema()
      return withTransaction(async (client) => {
        // Preserve PostgreSQL microseconds when scanning a lease that just expired.
        const nowIso = (await client.query<{ stamp: string }>('select clock_timestamp()::text as stamp')).rows[0].stamp
        const hardTimeoutMs = getOptimizeJobHardTimeoutMs()
        const cancellations = await client.query<OptimizeJobRow>(
          `with due as materialized (select id from optimize_jobs
             where cancel_requested_at is not null and (status = 'queued'
               or (status = 'running' and (lock_expires_at <= $1
                 or started_at <= $1::timestamptz - ($2::integer * interval '1 millisecond'))))
             order by updated_at, id limit 100 for update skip locked)
           update optimize_jobs set status = 'cancelled', error_message = '任务已由用户取消。',
             public_error_code = 'cancelled_by_user', failure_kind = null,
             worker_id = null, heartbeat_at = null, lock_token = null, lock_expires_at = null,
             next_attempt_at = null, expires_at = null, finished_at = $1, updated_at = $1
           where id in (select id from due)
           returning *`, [nowIso, hardTimeoutMs],
        )
        for (const job of cancellations.rows) {
          await client.query(`update optimize_job_attempts set status = 'cancelled', failure_kind = null,
            finished_at = $2, heartbeat_at = $2 where job_id = $1 and status = 'running'`, [job.id, nowIso])
          await releaseOptimizationJobReservationsInTransaction(client, job.id, job.payload_json, nowIso)
        }
        const timedOutMessage = `任务计算超过${formatOptimizeJobHardTimeout()}上限，请重试。`
        const recovered = await client.query<OptimizeJobRow>(
          `update optimize_jobs
           set failure_count = failure_count + 1,
               status = case
                 when started_at is not null and started_at <= ($1::timestamptz - ($4::integer * interval '1 millisecond')) then 'dead_lettered'
                 when failure_count + 1 >= $2 then 'dead_lettered'
                 else 'queued'
               end,
               error_message = case
                 when started_at is not null and started_at <= ($1::timestamptz - ($4::integer * interval '1 millisecond')) then $5
                 when failure_count + 1 >= $2 then coalesce(error_message, '计算意外中断，请重新提交。')
                 else null
               end,
               failure_kind = case
                 when started_at is not null and started_at <= ($1::timestamptz - ($4::integer * interval '1 millisecond')) then 'timed_out'
                 when failure_count + 1 >= $2 then 'lease_lost'
                 else null
               end,
               public_error_code = case
                 when started_at is not null and started_at <= ($1::timestamptz - ($4::integer * interval '1 millisecond')) then 'execution_retries_exhausted'
                 when failure_count + 1 >= $2 then 'execution_retries_exhausted'
                 else null
               end,
               worker_id = null, heartbeat_at = null, lock_token = null, lock_expires_at = null,
               execution_stage = case
                 when started_at is not null and started_at <= ($1::timestamptz - ($4::integer * interval '1 millisecond')) then execution_stage
                 when failure_count + 1 >= $2 then execution_stage
                 else null
               end,
               stage_updated_at = case
                 when started_at is not null and started_at <= ($1::timestamptz - ($4::integer * interval '1 millisecond')) then stage_updated_at
                 when failure_count + 1 >= $2 then stage_updated_at
                 else null
               end,
               next_attempt_at = case
                 when started_at is not null and started_at <= ($1::timestamptz - ($4::integer * interval '1 millisecond')) then null
                 when failure_count + 1 >= $2 then null
                 else $3::timestamptz
               end,
               expires_at = case when failure_count + 1 < $2 and
                 (started_at is null or started_at > $1::timestamptz - ($4::integer * interval '1 millisecond'))
                 then ${queueDeadlineSql()} end,
               finished_at = case
                 when started_at is not null and started_at <= ($1::timestamptz - ($4::integer * interval '1 millisecond')) then $1::timestamptz
                 when failure_count + 1 >= $2 then $1::timestamptz
                 else null
               end,
               updated_at = $1
           where status in ('queued', 'running') and cancel_requested_at is null and (
             (status='running' and lock_expires_at is not null and lock_expires_at <= $1)
             or (started_at is not null and started_at <= ($1::timestamptz - ($4::integer * interval '1 millisecond')))
           )
           returning *`,
          [nowIso, maxFailures, retryAtForNow(nowIso, 1), hardTimeoutMs, timedOutMessage],
        )
        for (const row of recovered.rows) {
          const job = fromRow(row)
          const timedOut = isOptimizeJobExecutionTimedOut(job, Date.parse(nowIso))
          const failureKind: OptimizeJobFailureKind = timedOut ? 'timed_out' : 'lease_lost'
          const errorMessage = timedOut ? timedOutMessage : '任务执行租约已过期。'
          await client.query(
            `update optimize_job_attempts
             set status = $3, failure_kind = $3, error_message = $4,
                 finished_at = $5, heartbeat_at = $5
             where job_id = $1 and attempt_no = $2 and status = 'running'`,
            [job.id, job.attempt_count, failureKind, errorMessage, nowIso],
          )
          if (job.status === 'dead_lettered') {
            await refundReservedItemsInTransaction(client, 'optimization_job', job.id, nowIso)
            await releaseQueuedEntitlementInTransaction(client, job.id, job.payload_json, nowIso)
            await createDeadLetterInTransaction(client, job, failureKind, job.error_message || errorMessage, nowIso)
            await releaseMeteredBillingInTransaction(client, job.id, nowIso)
          }
        }
        return cancellations.rows.length + (recovered.rowCount ?? recovered.rows.length)
      })
    },
    expireQueuedJobs: async (nowIso) => {
      await ensureSchema()
      return withTransaction(async (client) => {
        const expired = await client.query<{ id: string; payload_json: unknown }>(
          `update optimize_jobs
           set status = 'failed', error_message = '任务排队超时，暂扣的积分和道具已退回，请重新提交。',
               failure_kind = 'queue_expired', public_error_code = 'queue_expired',
               next_attempt_at = null, expires_at = null, finished_at = $1, updated_at = $1
           where status = 'queued' and cancel_requested_at is null and ${queueDeadlineSql()} <= $1
           returning id, payload_json`,
          [nowIso],
        )
        for (const job of expired.rows) {
          await releaseOptimizationJobReservationsInTransaction(client, job.id, job.payload_json, nowIso)
        }
        return expired.rowCount ?? expired.rows.length
      })
    },
    cleanupOldJobs: async (beforeIso) => {
      await ensureSchema()
      await withTransaction(async (client) => {
        await client.query(
          `delete from optimization_submissions where id in (
             select id from optimization_submissions where created_at < $1
             order by created_at, id limit 100 for update skip locked)`, [beforeIso],
        )
        // Only the parent deletion cascades to reservations and effects. Keep its request key until then.
        await client.query(
          `with expired as (
             select job.id from optimize_jobs job
             where job.status = any($2) and coalesce(job.finished_at, job.updated_at) < $1
               and not exists (select 1 from optimization_dead_letters where job_id = job.id)
               and not exists (select 1 from billing_reconciliation_cases where job_id = job.id and status = 'pending_review')
               and not exists (select 1 from user_balance_reservations where job_id = job.id
                 and status <> case when job.status = 'succeeded' then 'consumed' else 'released' end)
               and not exists (select 1 from reward_consumptions where status = 'reserved'
                 and (optimization_job_id = job.id or (reference_type = 'optimization_job' and reference_id = job.id)))
               and not exists (select 1 from entitlement_ledger where status = 'reserved'
                 and reference_type = 'optimization_job' and reference_id = job.id)
               and not exists (select 1 from optimization_job_effects where job_id = job.id
                 and coalesce(metadata_json->>'status', case when effect_type in ('workspace_schedule_result', 'cdk_schedule_generate')
                   then 'applied' else 'pending' end) not in ('applied', 'released'))
             order by coalesce(job.finished_at, job.updated_at), job.id limit 100 for update skip locked
           ), removed as (
             delete from optimize_jobs where id in (select id from expired) returning id
           )
           delete from optimization_idempotency where job_id in (select id from removed)`,
          [beforeIso, ['succeeded', 'failed', 'cancelled', 'dead_lettered']],
        )
      })
    },
    reconcileBilling: async () => {
      await ensureSchema()
      return withTransaction(async (client) => {
        await client.query("select pg_advisory_xact_lock(hashtext('schedule-explanation-budget'))")
        const now = new Date().toISOString()
        const pending = await client.query<{ job_id: string; status: OptimizeJobStatus }>(
          `select reservation.job_id, job.status
             from user_balance_reservations reservation
             inner join optimize_jobs job on job.id = reservation.job_id
            where reservation.status = 'reserved'
              and job.status in ('succeeded', 'failed', 'cancelled', 'dead_lettered')
            order by reservation.created_at asc limit 100 for update of reservation skip locked`,
        )
        let settled = 0
        let released = 0
        for (const row of pending.rows) {
          if (row.status === 'succeeded') {
            await settleScheduleBalanceInTransaction(client, row.job_id, now)
            await client.query("update optimize_jobs set billing_json = jsonb_set(billing_json, '{status}', '\"settled\"'::jsonb) where id = $1", [row.job_id])
            settled += 1
          } else {
            await releaseMeteredBillingInTransaction(client, row.job_id, now)
            released += 1
          }
        }
        let repaired = 0
        const orphans = await client.query<{
          id: string; job_id: string; user_id: string; amount: string; status: string;
        }>(
          `select reservation.id, reservation.job_id, reservation.user_id,
                  reservation.amount::text, reservation.status
             from user_balance_reservations reservation
             left join optimize_jobs job on job.id = reservation.job_id
            where job.id is null and reservation.status = 'reserved'
            order by reservation.created_at asc limit 100
            for update of reservation skip locked`,
        )
        for (const orphan of orphans.rows) {
          await client.query(
            `update user_balance_accounts
                set reserved = greatest(reserved - $2::numeric, 0), updated_at = $3
              where user_id = $1`,
            [orphan.user_id, orphan.amount, now],
          )
          await client.query(
            `update user_balance_reservations
                set status = 'released', settled_at = $2 where id = $1`,
            [orphan.id, now],
          )
          await upsertBillingReconciliationCase(client, {
            anomalyKey: `orphan:${orphan.id}`,
            kind: 'orphan_reservation',
            status: 'resolved',
            userId: orphan.user_id,
            jobId: orphan.job_id,
            reservationId: orphan.id,
            detail: orphan,
            resolution: { action: 'released_orphan_reservation', at: now },
            now,
          })
          repaired += 1
        }
        const projections = await client.query<{
          user_id: string; actual: string; expected: string;
        }>(
          `select account.user_id, account.reserved::text as actual,
                  coalesce(projection.expected, 0)::text as expected
             from user_balance_accounts account
             left join (
               select user_id, sum(amount) as expected from (
                 select user_id, amount from user_balance_reservations where status = 'reserved'
                 union all
                 select user_id, points_amount as amount from ai_schedule_usage where status = 'pending'
               ) reservations group by user_id
             ) projection on projection.user_id = account.user_id
            where account.reserved <> coalesce(projection.expected, 0)
            order by account.user_id limit 100 for update of account skip locked`,
        )
        for (const projection of projections.rows) {
          await client.query(
            'update user_balance_accounts set reserved = $2::numeric, updated_at = $3 where user_id = $1',
            [projection.user_id, projection.expected, now],
          )
          await upsertBillingReconciliationCase(client, {
            anomalyKey: `projection:${projection.user_id}:${projection.actual}:${projection.expected}`,
            kind: 'account_projection_mismatch',
            status: 'resolved',
            userId: projection.user_id,
            detail: projection,
            resolution: { action: 'rebuilt_from_reserved_rows', at: now },
            now,
          })
          repaired += 1
        }
        const mismatches = await client.query<{
          id: string; job_id: string; user_id: string; reservation_status: string; job_status: string;
        }>(
          `select reservation.id, reservation.job_id, reservation.user_id,
                  reservation.status as reservation_status, job.status as job_status
             from user_balance_reservations reservation
             inner join optimize_jobs job on job.id = reservation.job_id
            where ((reservation.status = 'consumed' and job.status <> 'succeeded')
               or (reservation.status = 'released' and job.status = 'succeeded'))
              and not exists (select 1 from billing_reconciliation_cases
                where anomaly_key = concat('reservation-job:', reservation.id, ':', reservation.status, ':', job.status))
            order by reservation.created_at, reservation.id limit 100`,
        )
        for (const mismatch of mismatches.rows) {
          await upsertBillingReconciliationCase(client, {
            anomalyKey: `reservation-job:${mismatch.id}:${mismatch.reservation_status}:${mismatch.job_status}`,
            kind: 'reservation_job_mismatch',
            status: 'pending_review',
            userId: mismatch.user_id,
            jobId: mismatch.job_id,
            reservationId: mismatch.id,
            detail: mismatch,
            now,
          })
        }
        const pendingCases = await client.query<{ count: string }>(
          "select count(*)::text as count from billing_reconciliation_cases where status = 'pending_review'",
        )
        return {
          settled,
          released,
          repaired,
          quarantined: mismatches.rows.length,
          anomalies: Number(pendingCases.rows[0]?.count ?? 0),
        }
      })
    },
  }
}

export type MemoryWorkerRegistryEntry = {
  priority: number
  concurrency?: number
  supportsManual?: boolean
  draining?: boolean
  stale?: boolean
}

export function createMemoryOptimizeJobStore(
  workerRegistry: Map<string, MemoryWorkerRegistryEntry> = new Map(),
): OptimizeJobStore & { records: Map<string, OptimizeJobRecord> } {
  const records = new Map<string, OptimizeJobRecord>()
  const attempts = new Map<string, { status: OptimizeJobAttemptStatus; heartbeat_at: string; failure_kind: OptimizeJobFailureKind | null }>()
  const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
  const activeStatuses = new Set<OptimizeJobStatus>(['queued', 'running'])
  let streak = 0
  const capacity = (manual = false) => {
    if (!workerRegistry.size) return undefined
    const live = [...workerRegistry.values()].filter(entry => !entry.draining && !entry.stale)
    const top = Math.max(...live.map(entry => entry.priority))
    return live.reduce((sum, entry) => sum + (entry.priority === top && (!manual || entry.supportsManual) ? entry.concurrency ?? 1 : 0), 0)
  }
  const activeQueue = () => [...records.values()].filter((job) => activeStatuses.has(job.status))
    .map((job) => toQueueCapacityJob(job, streak))
  const idempotency = new Map<string, { requestHash: string; jobId: string }>()
  const submissions = new Map<string, number[]>()
  return {
    records,
    createJob: async (input) => {
      const now = input.created_at ?? new Date().toISOString()
      const record: OptimizeJobRecord = {
        id: input.id,
        status: 'queued',
        priority: input.priority,
        owner_key: input.owner_key,
        profile_id: input.profile_id ?? null,
        billing_user_id: null,
        billing_json: null,
        permission: input.permission,
        source: input.source,
        payload_json: clone(input.payload_json),
        result_json: null,
        error_message: null,
        failure_kind: null,
        public_error_code: null,
        attempt_count: 0,
        failure_count: 0,
        worker_id: null,
        heartbeat_at: null,
        lock_token: null,
        lock_expires_at: null,
        next_attempt_at: now,
        expires_at: queueExpiresAt(now),
        cancel_requested_at: null,
        execution_stage: null,
        stage_updated_at: null,
        created_at: now,
        started_at: null,
        finished_at: null,
        updated_at: now,
      }
      records.set(record.id, record)
      return clone(record)
    },
    admitJob: async (input) => {
      const key = `${input.owner_key}:${input.idempotency_key}`
      const duplicate = idempotency.get(key)
      if (duplicate) {
        if (duplicate.requestHash !== input.request_hash && duplicate.requestHash !== input.legacy_request_hash) {
          throw new OptimizeJobAdmissionError('idempotency_conflict', 409, '提交内容已发生变化，请刷新页面后重新操作。')
        }
        const job = records.get(duplicate.jobId)
        if (!job) throw new OptimizeJobAdmissionError('idempotency_in_progress', 409, '优化请求正在处理中。')
        return { job: clone(job), replayed: true }
      }
      const active = [...records.values()].filter((job) => job.owner_key === input.owner_key && activeStatuses.has(job.status))
      const free = input.source === 'free_preview'
      const globallyQueued = [...records.values()].filter((job) => job.status === 'queued')
      if (globallyQueued.length >= getOptimizeGlobalQueueLimit()
        || (input.source === 'scenario_comparison' && globallyQueued.filter((job) => job.source === 'scenario_comparison').length >= analysisQueueLimit())) {
        throw new OptimizeJobAdmissionError('global_queue_capacity_exceeded', 429, '优化服务全局队列已满，请稍后重试。')
      }
      assertOptimizeQueueWaitCapacity(activeQueue(), input.owner_key, capacity(), capacity(true), requiresManualSimulation(input.payload_json))
      if (free && active.length) throw new OptimizeJobAdmissionError('active_job_exists', 429, '当前已有一个免费优化任务正在排队或执行。')
      if (!free && (active.filter((job) => job.status === 'running').length >= 1 || active.filter((job) => job.status === 'queued').length >= 3)) {
        throw new OptimizeJobAdmissionError('queue_capacity_exceeded', 429, '当前账号的优化队列已满，请稍后重试。')
      }
      const now = Date.now()
      let commercialSubmission: { key: string; recent: number[] } | null = null
      if (input.billing?.billingKind === 'metered_commercial') {
        const accountJobs = [...records.values()].filter((job) => job.billing_user_id === input.billing?.userId)
        const accountKey = `commercial:${input.billing.userId}`
        const accountRecent = (submissions.get(accountKey) ?? []).filter((time) => time >= now - 60 * 60_000)
        if (accountJobs.filter((job) => job.status === 'running').length >= 2
          || accountJobs.filter((job) => job.status === 'queued').length >= 8) {
          throw new OptimizeJobAdmissionError('commercial_queue_capacity_exceeded', 429, '商用账户的优化队列已满，请稍后重试。')
        }
        if (!input.bypass_submission_rate_limit && accountRecent.length >= 30) throw new OptimizeJobAdmissionError('commercial_submission_rate_exceeded', 429, '商用账户每小时最多接纳 30 个新任务。')
        commercialSubmission = { key: accountKey, recent: accountRecent }
      }
      const { submission_window_hours: submissionWindowHours, max_submissions_per_window: submissionLimit } = free ? productPolicies.free_preview : productPolicies.paid_submission
      const recent = (submissions.get(input.owner_key) ?? []).filter((time) => time >= now - submissionWindowHours * 60 * 60_000)
      if (!input.bypass_submission_rate_limit && recent.length >= submissionLimit) {
        throw submissionRateError(free, recent[recent.length - submissionLimit]!)
      }
      recent.push(now)
      submissions.set(input.owner_key, recent)
      if (commercialSubmission) {
        commercialSubmission.recent.push(now)
        submissions.set(commercialSubmission.key, commercialSubmission.recent)
      }
      const job = await (async () => {
        const value = await Promise.resolve({ ...input, created_at: input.created_at ?? new Date(now).toISOString() })
        const memoryBillingQuote = value.billing ? {
          ...getMeteredScheduleQuote(value.billing.billingKind, '0.00', '0.00', value.billing.operation),
          pricing_version: value.billing.confirmation.pricingVersion,
          charge: value.billing.confirmation.acceptedMaxPoints,
        } : null
        const record: OptimizeJobRecord = {
          id: value.id, status: 'queued', priority: value.priority, owner_key: value.owner_key,
          profile_id: value.profile_id ?? null, billing_user_id: value.billing?.userId ?? null,
          billing_json: memoryBillingQuote ? { status: 'reserved', ...memoryBillingQuote } : null,
          permission: value.permission, source: value.source, payload_json: clone(value.payload_json),
          result_json: null, error_message: null, failure_kind: null, public_error_code: null,
          attempt_count: 0, failure_count: 0, worker_id: null, heartbeat_at: null, lock_token: null,
          lock_expires_at: null, next_attempt_at: value.created_at!, expires_at: queueExpiresAt(value.created_at!),
          cancel_requested_at: null, execution_stage: null, stage_updated_at: null, created_at: value.created_at!,
          started_at: null, finished_at: null, updated_at: value.created_at!,
        }
        records.set(record.id, record)
        return record
      })()
      idempotency.set(key, { requestHash: input.request_hash, jobId: job.id })
      return { job: clone(job), replayed: false }
    },
    findIdempotentJob: async (ownerKey, idempotencyKey, requestHash, legacyRequestHash) => {
      const duplicate = idempotency.get(`${ownerKey}:${idempotencyKey}`)
      if (!duplicate) return null
      if (duplicate.requestHash !== requestHash && duplicate.requestHash !== legacyRequestHash) {
        throw new OptimizeJobAdmissionError('idempotency_conflict', 409, '提交内容已发生变化，请刷新页面后重新操作。')
      }
      const job = records.get(duplicate.jobId)
      if (!job) throw new OptimizeJobAdmissionError('idempotency_in_progress', 409, '优化请求正在处理中。')
      return clone(job)
    },
    getJob: async (id) => records.has(id) ? clone(records.get(id)!) : null,
    getJobForPoll: async (id) => {
      const job = records.get(id)
      return job ? clone({ ...toJobSummary(job), owner_key: job.owner_key, profile_id: job.profile_id,
        permission: job.permission, result_json: job.status === 'succeeded' ? job.result_json : null }) : null
    },
    listJobsByProfile: async (profileId, limit = 50, before = null) => {
      const { estimates: queueEstimates } = simulateQueue(activeQueue(), Date.now(), { registeredConcurrency: capacity(), manualConcurrency: capacity(true) })
      return [...records.values()]
        .filter((job) => job.profile_id === profileId && job.source !== 'reorder_check'
          && (activeStatuses.has(job.status) || Date.parse(job.finished_at ?? job.updated_at) >= Date.now() - OPTIMIZE_JOB_HISTORY_RETENTION_MS)
          && (!before
          || Date.parse(job.created_at) < Date.parse(before.createdAt)
          || (job.created_at === before.createdAt && job.id < before.id)))
        .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id.localeCompare(a.id))
        .slice(0, Math.max(1, Math.min(101, Math.floor(limit))))
        .map((job) => ({
          job: clone(toJobSummary(job)),
          resultAvailable: job.result_json != null,
          queuePosition: queueEstimates.get(job.id)?.queuePosition ?? null,
          queueWaitMs: queueEstimates.get(job.id)?.estimatedWaitMs ?? null,
          serviceUnavailable: queueEstimates.get(job.id)?.serviceUnavailable,
        }))
    },
    findActiveByOwnerKey: async (ownerKey) => [...records.values()]
      .filter((job) => job.owner_key === ownerKey && activeStatuses.has(job.status))
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0] ?? null,
    getQueuePosition: async (id) => simulateQueue(activeQueue(), Date.now(), { registeredConcurrency: capacity(), manualConcurrency: capacity(true) }).estimates.get(id)?.queuePosition ?? null,
    getQueueEstimate: async (id) => {
      const registeredConcurrency = capacity()
      const estimate = simulateQueue(activeQueue(), Date.now(), { registeredConcurrency, manualConcurrency: capacity(true) }).estimates.get(id)
      return { ...(estimate ?? { queuePosition: null, estimatedWaitMs: null }), ...(registeredConcurrency === 0 && { serviceUnavailable: true }) }
    },
    claimNextJob: async (workerId, lockToken, lockExpiresAt, maxFailures, maxGlobalRunning = Number.MAX_SAFE_INTEGER, claimPriority = 0, supportsManual = false) => {
      const nowMs = Date.now()
      const hasHigherPriorityWorker = [...workerRegistry.entries()].some(
        ([candidateId, entry]) =>
          candidateId !== workerId && (entry.priority ?? 0) > claimPriority && !entry.draining && !entry.stale,
      )
      if (hasHigherPriorityWorker) return null
      const runningOwners = new Set([...records.values()].filter((job) => job.status === 'running').map((job) => job.owner_key))
      const commercialRunning = new Map<string, number>()
      for (const job of records.values()) {
        if (job.status === 'running' && job.billing_json?.billing_kind === 'metered_commercial' && job.billing_user_id) {
          commercialRunning.set(job.billing_user_id, (commercialRunning.get(job.billing_user_id) ?? 0) + 1)
        }
      }
      if (runningOwners.size >= maxGlobalRunning) return null
      const next = [...records.values()]
        .filter((job) => job.status === 'queued' && !job.cancel_requested_at && job.failure_count < maxFailures
          && (supportsManual || !requiresManualSimulation(job.payload_json))
          && !isOptimizeJobExecutionTimedOut(job, nowMs)
          && Date.parse(job.expires_at ?? queueExpiresAt(job.created_at)) > nowMs
          && !runningOwners.has(job.owner_key)
          && (job.billing_json?.billing_kind !== 'metered_commercial' || !job.billing_user_id || (commercialRunning.get(job.billing_user_id) ?? 0) < COMMERCIAL_RUNNING_LIMIT)
          && (!job.next_attempt_at || Date.parse(job.next_attempt_at) <= nowMs))
        .sort((a, b) => compareQueuedJobs(a, b, streak))[0]
      if (!next) return null
      streak = nextPriorityStreak(streak, next.priority)
      const now = new Date().toISOString()
      next.status = 'running'
      next.attempt_count += 1
      next.worker_id = workerId
      next.heartbeat_at = now
      next.lock_token = lockToken
      next.lock_expires_at = lockExpiresAt
      next.next_attempt_at = null
      next.expires_at = null
      next.execution_stage = 'starting'
      next.stage_updated_at = now
      next.started_at ??= now
      next.finished_at = null
      next.updated_at = now
      attempts.set(`${next.id}:${next.attempt_count}`, { status: 'running', heartbeat_at: now, failure_kind: null })
      return clone(next)
    },
    preemptFreeJobForPaid: async (input) => {
      if (input.candidateJobIds.length === 0) return null
      const hasHigherPriorityWorker = [...workerRegistry.entries()].some(
        ([candidateId, entry]) =>
          candidateId !== input.workerId && (entry.priority ?? 0) > input.claimPriority && !entry.draining && !entry.stale,
      )
      if (hasHigherPriorityWorker) return null
      const nowMs = Date.now()
      const running = [...records.values()].filter((job) => job.status === 'running')
      if (running.length < Math.min(input.maxGlobalRunning, capacity() ?? input.maxGlobalRunning)) return null
      const runningOwners = new Set(running.map((job) => job.owner_key))
      const commercialRunning = new Map<string, number>()
      for (const job of running) {
        if (job.billing_json?.billing_kind === 'metered_commercial' && job.billing_user_id) {
          commercialRunning.set(job.billing_user_id, (commercialRunning.get(job.billing_user_id) ?? 0) + 1)
        }
      }
      const paid = [...records.values()]
        .filter((job) => job.status === 'queued' && job.priority > 0 && !job.cancel_requested_at
          && (input.supportsManual || !requiresManualSimulation(job.payload_json))
          && !isOptimizeJobExecutionTimedOut(job, nowMs)
          && job.failure_count < input.maxFailures
          && Date.parse(job.expires_at ?? queueExpiresAt(job.created_at)) > nowMs
          && Math.max(Date.parse(job.created_at), Date.parse(job.next_attempt_at ?? job.created_at)) <= nowMs - input.graceMs
          && !runningOwners.has(job.owner_key)
          && (job.billing_json?.billing_kind !== 'metered_commercial' || !job.billing_user_id || (commercialRunning.get(job.billing_user_id) ?? 0) < COMMERCIAL_RUNNING_LIMIT)
          && (!job.next_attempt_at || Date.parse(job.next_attempt_at) <= nowMs))
        .sort(compareQueuedJobs)[0]
      if (!paid) return null
      const candidateIds = new Set(input.candidateJobIds)
      const victim = running
        .filter((job) => candidateIds.has(job.id) && job.worker_id === input.workerId
          && job.priority <= 0 && !job.cancel_requested_at)
        .sort((left, right) => Date.parse(right.started_at ?? right.created_at) - Date.parse(left.started_at ?? left.created_at)
          || Date.parse(right.created_at) - Date.parse(left.created_at)
          || right.id.localeCompare(left.id))[0]
      if (!victim) return null

      const now = new Date(nowMs).toISOString()
      victim.status = 'queued'
      victim.error_message = null
      victim.worker_id = null
      victim.heartbeat_at = null
      victim.lock_token = null
      victim.lock_expires_at = null
      victim.next_attempt_at = now
      victim.expires_at = queueExpiresAt(victim.created_at)
      victim.execution_stage = null
      victim.stage_updated_at = null
      victim.started_at = null
      victim.finished_at = null
      victim.updated_at = now
      const victimAttempt = attempts.get(`${victim.id}:${victim.attempt_count}`)
      if (victimAttempt) {
        victimAttempt.status = 'interrupted'
        victimAttempt.heartbeat_at = now
      }

      paid.status = 'running'
      paid.attempt_count += 1
      paid.worker_id = input.workerId
      paid.heartbeat_at = now
      paid.lock_token = input.lockToken
      paid.lock_expires_at = input.lockExpiresAt
      paid.next_attempt_at = null
      paid.expires_at = null
      paid.execution_stage = 'starting'
      paid.stage_updated_at = now
      paid.started_at ??= now
      paid.finished_at = null
      paid.updated_at = now
      attempts.set(`${paid.id}:${paid.attempt_count}`, { status: 'running', heartbeat_at: now, failure_kind: null })
      streak = nextPriorityStreak(streak, paid.priority)
      return { interruptedJobId: victim.id, job: clone(paid) }
    },
    heartbeatAttempt: async (id, attemptNo, workerId, lockToken, lockExpiresAt) => {
      const job = records.get(id)
      if (!ownsMemoryAttempt(job, attemptNo, workerId, lockToken) || job.cancel_requested_at) return false
      const now = new Date().toISOString()
      job.heartbeat_at = now
      job.lock_expires_at = lockExpiresAt
      job.updated_at = now
      const attempt = attempts.get(`${id}:${attemptNo}`)
      if (attempt) attempt.heartbeat_at = now
      return true
    },
    ownsAttempt: async (id, attemptNo, workerId, lockToken) => {
      const job = records.get(id)
      return ownsMemoryAttempt(job, attemptNo, workerId, lockToken) && !job.cancel_requested_at
    },
    updateAttemptStage: async (id, attemptNo, workerId, lockToken, stage) => {
      const job = records.get(id)
      if (!ownsMemoryAttempt(job, attemptNo, workerId, lockToken) || job.cancel_requested_at) return false
      const now = new Date().toISOString()
      job.execution_stage = stage
      job.stage_updated_at = now
      job.updated_at = now
      return true
    },
    completeAttempt: async (id, attemptNo, workerId, lockToken, resultJson) => {
      const job = records.get(id)
      if (!ownsMemoryAttempt(job, attemptNo, workerId, lockToken) || job.cancel_requested_at) return false
      const now = new Date().toISOString()
      let formalPayload: OptimizationJobPayload | null = null
      try {
        formalPayload = normalizeFormalOptimizationJobPayload(job.payload_json)
        if (job.source === 'scenario_comparison') resultJson = parseScenarioDelivery(resultJson)
        else if (formalPayload) resultJson = parseOptimizationJobResult(formalPayload, resultJson)
      } catch (error) {
        job.status = 'failed'
        job.failure_count += 1
        job.error_message = invalidResultMessage(error)
        job.failure_kind = 'validation_error'
        job.public_error_code = 'invalid_optimizer_result'
        job.worker_id = null
        job.heartbeat_at = null
        job.lock_token = null
        job.lock_expires_at = null
        job.finished_at = now
        job.updated_at = now
        if (job.billing_json) job.billing_json = { ...job.billing_json, status: 'released' }
        return false
      }
      job.status = 'succeeded'
      if (job.billing_json) job.billing_json = { ...job.billing_json, status: 'settled' }
      job.result_json = clone(resultJson)
      job.error_message = null
      job.failure_kind = null
      job.public_error_code = null
      job.worker_id = null
      job.heartbeat_at = null
      job.lock_token = null
      job.lock_expires_at = null
      job.execution_stage = 'completed'
      job.stage_updated_at = now
      job.finished_at = now
      job.updated_at = now
      const attempt = attempts.get(`${id}:${attemptNo}`)
      if (attempt) {
        attempt.status = 'succeeded'
        attempt.heartbeat_at = now
      }
      return true
    },
    failAttempt: async (id, attemptNo, workerId, lockToken, failureInput) => {
      const job = records.get(id)
      if (!ownsMemoryAttempt(job, attemptNo, workerId, lockToken) || job.cancel_requested_at) return false
      const now = new Date().toISOString()
      const failure = normalizeTerminalFailure(failureInput)
      job.status = 'failed'
      if (job.billing_json) job.billing_json = { ...job.billing_json, status: 'released' }
      job.failure_count += 1
      job.error_message = failure.publicMessage
      job.failure_kind = failure.failureKind
      job.public_error_code = failure.code
      job.worker_id = null
      job.heartbeat_at = null
      job.lock_token = null
      job.lock_expires_at = null
      job.finished_at = now
      job.updated_at = now
      const attempt = attempts.get(`${id}:${attemptNo}`)
      if (attempt) {
        attempt.status = 'failed'
        attempt.failure_kind = failure.failureKind
        attempt.heartbeat_at = now
      }
      return true
    },
    retryFailedAttempt: async (id, attemptNo, workerId, lockToken, failureKind, _errorMessage, maxFailures) => {
      const job = records.get(id)
      if (!ownsMemoryAttempt(job, attemptNo, workerId, lockToken) || job.cancel_requested_at) return null
      const now = new Date().toISOString()
      job.failure_count += 1
      job.status = job.failure_count >= maxFailures ? 'dead_lettered' : 'queued'
      job.error_message = job.status === 'dead_lettered'
        ? '优化任务在多次自动重试后仍未完成，请稍后重新生成。'
        : null
      job.failure_kind = job.status === 'dead_lettered' ? failureKind : null
      job.public_error_code = job.status === 'dead_lettered' ? 'execution_retries_exhausted' : null
      job.worker_id = null
      job.heartbeat_at = null
      job.lock_token = null
      job.lock_expires_at = null
      job.next_attempt_at = job.status === 'dead_lettered' ? null : retryAt(attemptNo)
      if (job.status === 'queued') {
        job.expires_at = queueExpiresAt(job.created_at)
        job.execution_stage = null
        job.stage_updated_at = null
      }
      job.finished_at = job.status === 'dead_lettered' ? now : null
      job.updated_at = now
      const attempt = attempts.get(`${id}:${attemptNo}`)
      if (attempt) {
        attempt.status = failureKind === 'timed_out' ? 'timed_out' : failureKind === 'lease_lost' ? 'lease_lost' : 'failed'
        attempt.failure_kind = failureKind
        attempt.heartbeat_at = now
      }
      if (job.status === 'dead_lettered' && job.billing_json) job.billing_json = { ...job.billing_json, status: 'released' }
      return job.status
    },
    releaseInterruptedAttempt: async (id, attemptNo, workerId, lockToken) => {
      const job = records.get(id)
      if (!ownsMemoryAttempt(job, attemptNo, workerId, lockToken)) return false
      const now = new Date().toISOString()
      job.status = job.cancel_requested_at ? 'cancelled' : 'queued'
      job.error_message = job.cancel_requested_at ? '任务已由用户取消。' : null
      job.public_error_code = job.cancel_requested_at ? 'cancelled_by_user' : null
      if (job.cancel_requested_at && job.billing_json) job.billing_json = { ...job.billing_json, status: 'released' }
      job.worker_id = null
      job.heartbeat_at = null
      job.lock_token = null
      job.lock_expires_at = null
      job.next_attempt_at = job.cancel_requested_at ? null : now
      job.expires_at = job.cancel_requested_at ? null : queueExpiresAt(job.created_at)
      job.execution_stage = null
      job.stage_updated_at = null
      job.finished_at = job.cancel_requested_at ? now : null
      job.updated_at = now
      const attempt = attempts.get(`${id}:${attemptNo}`)
      if (attempt) {
        attempt.status = job.cancel_requested_at ? 'cancelled' : 'interrupted'
        attempt.heartbeat_at = now
      }
      return true
    },
    requestCancel: async (id) => {
      const job = records.get(id)
      if (!job) return null
      const now = new Date().toISOString()
      if (job.status === 'queued') {
        job.status = 'cancelled'
        job.error_message = '任务已由用户取消。'
        job.public_error_code = 'cancelled_by_user'
        job.failure_kind = null
        job.cancel_requested_at = now
        job.next_attempt_at = null
        job.expires_at = null
        job.finished_at = now
        job.updated_at = now
        if (job.billing_json) job.billing_json = { ...job.billing_json, status: 'released' }
      } else if (job.status === 'running' && !job.cancel_requested_at) {
        job.cancel_requested_at = now
        job.updated_at = now
      }
      return clone(job)
    },
    cancelAttempt: async (id, attemptNo, workerId, lockToken) => {
      const job = records.get(id)
      if (!ownsMemoryAttempt(job, attemptNo, workerId, lockToken) || !job.cancel_requested_at) return false
      const now = new Date().toISOString()
      job.status = 'cancelled'
      if (job.billing_json) job.billing_json = { ...job.billing_json, status: 'released' }
      job.error_message = '任务已由用户取消。'
      job.failure_kind = null
      job.public_error_code = 'cancelled_by_user'
      job.worker_id = null
      job.heartbeat_at = null
      job.lock_token = null
      job.lock_expires_at = null
      job.next_attempt_at = null
      job.finished_at = now
      job.updated_at = now
      const attempt = attempts.get(`${id}:${attemptNo}`)
      if (attempt) {
        attempt.status = 'cancelled'
        attempt.failure_kind = null
        attempt.heartbeat_at = now
      }
      return true
    },
    recoverExpiredAttempts: async (nowIso, maxFailures) => {
      let recovered = 0
      const nowMs = Date.parse(nowIso)
      const timedOutMessage = `任务计算超过${formatOptimizeJobHardTimeout()}上限，请重试。`
      for (const job of records.values()) {
        const leaseExpired = Boolean(job.lock_expires_at) && Date.parse(job.lock_expires_at!) <= nowMs
        const timedOut = isOptimizeJobExecutionTimedOut(job, nowMs)
        if (job.cancel_requested_at && (job.status === 'queued' || (job.status === 'running' && (leaseExpired || timedOut)))) {
          recovered += 1
          job.status = 'cancelled'
          job.error_message = '任务已由用户取消。'
          job.public_error_code = 'cancelled_by_user'
          job.failure_kind = null
          job.worker_id = null
          job.heartbeat_at = null
          job.lock_token = null
          job.lock_expires_at = null
          job.next_attempt_at = null
          job.expires_at = null
          job.finished_at = nowIso
          job.updated_at = nowIso
          if (job.billing_json) job.billing_json = { ...job.billing_json, status: 'released' }
          const attempt = attempts.get(`${job.id}:${job.attempt_count}`)
          if (attempt) { attempt.status = 'cancelled'; attempt.failure_kind = null; attempt.heartbeat_at = nowIso }
          continue
        }
        if (job.cancel_requested_at || !(job.status === 'running' && (leaseExpired || timedOut) || job.status === 'queued' && timedOut)) continue
        recovered += 1
        const failureKind: OptimizeJobFailureKind = timedOut ? 'timed_out' : 'lease_lost'
        const errorMessage = timedOut ? timedOutMessage : '计算意外中断，请重新提交。'
        const attempt = attempts.get(`${job.id}:${job.attempt_count}`)
        if (attempt) {
          attempt.status = timedOut ? 'timed_out' : 'lease_lost'
          attempt.failure_kind = failureKind
          attempt.heartbeat_at = nowIso
        }
        job.failure_count += 1
        job.worker_id = null
        job.heartbeat_at = null
        job.lock_token = null
        job.lock_expires_at = null
        job.next_attempt_at = timedOut || job.failure_count >= maxFailures ? null : retryAtForNow(nowIso, 1)
        job.updated_at = nowIso
        if (timedOut || job.failure_count >= maxFailures) {
          job.status = 'dead_lettered'
          job.error_message = timedOut ? timedOutMessage : job.error_message || errorMessage
          job.failure_kind = failureKind
          job.public_error_code = 'execution_retries_exhausted'
          job.finished_at = nowIso
          if (job.billing_json) job.billing_json = { ...job.billing_json, status: 'released' }
        } else {
          job.status = 'queued'
          job.expires_at = queueExpiresAt(job.created_at)
          job.error_message = null
          job.execution_stage = null
          job.stage_updated_at = null
          job.finished_at = null
        }
      }
      return recovered
    },
    expireQueuedJobs: async (nowIso) => {
      let expired = 0
      for (const job of records.values()) {
        if (job.status !== 'queued' || job.cancel_requested_at || Date.parse(job.expires_at ?? queueExpiresAt(job.created_at)) > Date.parse(nowIso)) continue
        expired += 1
        job.status = 'failed'
        job.error_message = '任务排队超时，暂扣的积分和道具已退回，请重新提交。'
        job.failure_kind = 'queue_expired'
        job.public_error_code = 'queue_expired'
        job.next_attempt_at = null
        job.expires_at = null
        job.finished_at = nowIso
        job.updated_at = nowIso
        if (job.billing_json) job.billing_json = { ...job.billing_json, status: 'released' }
      }
      return expired
    },
    cleanupOldJobs: async (beforeIso) => {
      const before = Date.parse(beforeIso)
      for (const [id, job] of records.entries()) {
        if (!activeStatuses.has(job.status) && Date.parse(job.finished_at ?? job.updated_at) < before) records.delete(id)
      }
      for (const [key, request] of idempotency) {
        if (!records.has(request.jobId)) idempotency.delete(key)
      }
    },
    reconcileBilling: async () => ({ settled: 0, released: 0, repaired: 0, quarantined: 0, anomalies: 0 }),
  }
}

async function upsertBillingReconciliationCase(
  client: QueryClient,
  input: {
    anomalyKey: string
    kind: 'orphan_reservation' | 'reservation_job_mismatch' | 'account_projection_mismatch'
    status: 'pending_review' | 'resolved'
    userId?: string | null
    jobId?: string | null
    reservationId?: string | null
    detail: unknown
    resolution?: unknown
    now: string
  },
): Promise<void> {
  await client.query(
    `insert into billing_reconciliation_cases
      (id, anomaly_key, kind, status, user_id, job_id, reservation_id, detail_json,
       resolution_json, first_seen_at, last_seen_at, resolved_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10, $10,
             case when $4 = 'resolved' then $10::timestamptz else null end)
     on conflict (anomaly_key) do update
       set status = excluded.status,
           detail_json = excluded.detail_json,
           resolution_json = coalesce(excluded.resolution_json, billing_reconciliation_cases.resolution_json),
           last_seen_at = excluded.last_seen_at,
           resolved_at = case when excluded.status = 'resolved'
             then excluded.last_seen_at else billing_reconciliation_cases.resolved_at end`,
    [randomUUID(), input.anomalyKey, input.kind, input.status, input.userId ?? null,
      input.jobId ?? null, input.reservationId ?? null, JSON.stringify(input.detail),
      input.resolution === undefined ? null : JSON.stringify(input.resolution), input.now],
  )
}

type OptimizeJobRow = Omit<OptimizeJobRecord, 'heartbeat_at' | 'lock_expires_at' | 'next_attempt_at' | 'expires_at' | 'cancel_requested_at' | 'stage_updated_at' | 'created_at' | 'started_at' | 'finished_at' | 'updated_at'> & {
  heartbeat_at: string | Date | null
  lock_expires_at: string | Date | null
  next_attempt_at: string | Date | null
  expires_at: string | Date | null
  cancel_requested_at: string | Date | null
  stage_updated_at: string | Date | null
  created_at: string | Date
  started_at: string | Date | null
  finished_at: string | Date | null
  updated_at: string | Date
}

type OptimizeJobSummaryRow = Pick<OptimizeJobRow, keyof OptimizeJobSummaryRecord>

function fromSummaryRow(row: OptimizeJobSummaryRow): OptimizeJobSummaryRecord {
  return {
    ...row,
    priority: Number(row.priority),
    attempt_count: Number(row.attempt_count),
    failure_count: Number(row.failure_count),
    next_attempt_at: normalizeTimestamp(row.next_attempt_at),
    cancel_requested_at: normalizeTimestamp(row.cancel_requested_at),
    stage_updated_at: normalizeTimestamp(row.stage_updated_at),
    created_at: normalizeTimestamp(row.created_at) ?? new Date().toISOString(),
    started_at: normalizeTimestamp(row.started_at),
    finished_at: normalizeTimestamp(row.finished_at),
  }
}

function toJobSummary(job: OptimizeJobRecord): OptimizeJobSummaryRecord {
  const payload = job.payload_json as Partial<OptimizationJobPayload> | null
  return {
    id: job.id, status: job.status, priority: job.priority, source: job.source, billing_json: job.billing_json,
    error_message: job.error_message, failure_kind: job.failure_kind, public_error_code: job.public_error_code,
    attempt_count: job.attempt_count, failure_count: job.failure_count, next_attempt_at: job.next_attempt_at,
    cancel_requested_at: job.cancel_requested_at, execution_stage: job.execution_stage, stage_updated_at: job.stage_updated_at,
    created_at: job.created_at, started_at: job.started_at, finished_at: job.finished_at,
    payload_json: {
      kind: payload && 'kind' in payload ? payload.kind : undefined,
      estimate: payload?.estimate,
      request: payload && 'request' in payload ? {
        include_upgrade_suggestions: payload.request?.include_upgrade_suggestions,
        upgrade_suggestions_allowed: payload.request?.upgrade_suggestions_allowed,
        manual_schedule: Boolean(payload.request?.manual_schedule),
        manual_schedule_purpose: payload.request?.manual_schedule_purpose,
      } : undefined,
      effectiveConfig: payload && 'effectiveConfig' in payload ? {
        schedule_mode: payload.effectiveConfig?.schedule_mode,
        Fiammetta: { enable: payload.effectiveConfig?.Fiammetta?.enable },
      } : undefined,
    },
  }
}

function fromRow({ resolved_result, result_in_history, ...row }: OptimizeJobRow & { resolved_result?: unknown; result_in_history?: boolean }): OptimizeJobRecord {
  return {
    ...row,
    ...fromSummaryRow(row),
    result_json: result_in_history ? resolved_result ?? row.result_json : row.result_json,
    heartbeat_at: normalizeTimestamp(row.heartbeat_at),
    lock_expires_at: normalizeTimestamp(row.lock_expires_at),
    expires_at: normalizeTimestamp(row.expires_at),
    updated_at: normalizeTimestamp(row.updated_at) ?? new Date().toISOString(),
  }
}

function normalizeTimestamp(value: string | Date | null): string | null {
  if (!value) return null
  return value instanceof Date ? value.toISOString() : value
}

function assertOptimizeQueueWaitCapacity(
  activeJobs: OptimizeQueueCapacityJob[],
  ownerKey: string,
  registeredConcurrency?: number,
  manualConcurrency?: number,
  newManual?: boolean,
): void {
  const maximumAgeMs = queueMaxAgeMs()
  const admissionHeadroomMs = Math.min(60_000, Math.floor(maximumAgeMs / 20))
  const maximumWaitMs = maximumAgeMs - admissionHeadroomMs
  const { waitMs: estimatedWaitMs } = simulateQueue(activeJobs, Date.now(), { newOwner: ownerKey, registeredConcurrency, manualConcurrency, newManual })
  if (estimatedWaitMs >= maximumWaitMs) {
    throw new OptimizeJobAdmissionError(
      'queue_wait_capacity_exceeded',
      429,
      '任务等待时间超过队列上限，请稍后重试。',
    )
  }
}

function isOptimizeJobExecutionTimedOut(job: Pick<OptimizeJobRecord, 'started_at'>, nowMs: number): boolean {
  const startedAtMs = Date.parse(job.started_at ?? '')
  return Number.isFinite(startedAtMs) && nowMs - startedAtMs >= getOptimizeJobHardTimeoutMs()
}

function getOptimizeGlobalQueueLimit(): number {
  return positiveInteger(process.env.OPTIMIZE_GLOBAL_QUEUE_LIMIT, 200, 1)
}

function analysisQueueLimit(): number {
  return positiveInteger(process.env.OPTIMIZE_ANALYSIS_QUEUE_LIMIT, 40, 1)
}

function queueMaxAgeMs(): number {
  const maximumAgeMs = positiveInteger(process.env.OPTIMIZE_QUEUE_MAX_AGE_MS, 24 * 60 * 60_000, 60_000)
  // Upgrade the previously documented production value even if an existing
  // EnvironmentFile has not yet been synchronized during deployment.
  return maximumAgeMs === 30 * 60_000 ? 24 * 60 * 60_000 : maximumAgeMs
}

// Claims clear expires_at. Requeues and legacy nulls share the original creation-time budget.
function queueDeadlineSql(): string {
  return `coalesce(expires_at, created_at + ${queueMaxAgeMs()} * interval '1 millisecond')`
}

function queueExpiresAt(nowIso: string): string {
  return new Date(Date.parse(nowIso) + queueMaxAgeMs()).toISOString()
}

function retryAt(attemptNo: number): string {
  return retryAtForNow(new Date().toISOString(), attemptNo)
}

function retryAtForNow(nowIso: string, attemptNo: number): string {
  const baseMs = positiveInteger(process.env.OPTIMIZE_RETRY_BASE_MS, 2_000, 100)
  const delayMs = Math.min(60_000, baseMs * (2 ** Math.max(0, attemptNo - 1)))
  return new Date(Date.parse(nowIso) + delayMs).toISOString()
}

function positiveInteger(value: string | undefined, fallback: number, minimum: number): number {
  const parsed = Number(value ?? fallback)
  return Number.isFinite(parsed) ? Math.max(minimum, Math.floor(parsed)) : fallback
}

async function createDeadLetterInTransaction(
  client: QueryClient,
  job: OptimizeJobRecord,
  failureKind: OptimizeJobFailureKind,
  errorMessage: string,
  nowIso: string,
): Promise<void> {
  await client.query(
    `insert into optimization_dead_letters
      (id, job_id, owner_key, profile_id, source, failure_kind, public_error_code,
       internal_error_message, diagnostic_json, attempt_count, status, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, 'execution_retries_exhausted', $7, $8::jsonb, $9, 'pending_review', $10, $10)
     on conflict (job_id) do update set
       failure_kind = excluded.failure_kind,
       internal_error_message = excluded.internal_error_message,
       diagnostic_json = excluded.diagnostic_json,
       attempt_count = excluded.attempt_count,
       updated_at = excluded.updated_at`,
    [
      randomUUID(),
      job.id,
      job.owner_key,
      job.profile_id,
      job.source,
      failureKind,
      errorMessage,
      JSON.stringify(buildDeadLetterDiagnostic(job)),
      job.attempt_count,
      nowIso,
    ],
  )
  await recordOptimizationToolRunInTransaction(client, job.id)
  await enqueueFailureUsage(client, job.id, job.payload_json, nowIso)
}

function buildDeadLetterDiagnostic(job: OptimizeJobRecord): Record<string, unknown> {
  const payload = job.payload_json && typeof job.payload_json === 'object'
    ? job.payload_json as Record<string, unknown>
    : {}
  const estimate = payload.estimate && typeof payload.estimate === 'object'
    ? payload.estimate as Record<string, unknown>
    : null
  return {
    payload_version: typeof payload.version === 'number' ? payload.version : null,
    job_kind: typeof payload.kind === 'string' ? payload.kind : 'schedule',
    profile_id: job.profile_id,
    source: job.source,
    permission: job.permission,
    estimate,
  }
}

export async function getOptimizationQueueStatus() {
  await ensureSchema()
  // Match the admin snapshot's millisecond precision, including a retry in the current millisecond.
  const { rows: [row] } = await query<{
    snapshot_at: Date; queued: number; running: number; ready_queued: number; oldest_ready: Date | null
    worker_concurrency: string; worker_instances: string; billable_worker_instances: string
  }>(`select statement_timestamp() as snapshot_at, jobs.*, capacity.*
    from (select count(*) filter (where status='queued')::int as queued,
                 count(*) filter (where status='running')::int as running,
                 count(*) filter (where ready)::int as ready_queued,
                 min(greatest(created_at, next_attempt_at)) filter (where ready) as oldest_ready
          from (select status, created_at, next_attempt_at, status='queued' and (next_attempt_at is null or
                  next_attempt_at < date_trunc('milliseconds', statement_timestamp()) + interval '1 millisecond') as ready
                from optimize_jobs where status in ('queued','running')) active) jobs
    cross join (select ${WORKER_STATUS_SQL} ${LIVE_WORKERS_SQL}) capacity`)
  return {
    snapshot_at: row.snapshot_at.toISOString(),
    counts: {
      queued: row.queued, running: row.running, ready_queued: row.ready_queued,
      oldest_ready_wait_ms: row.oldest_ready ? Math.max(0, row.snapshot_at.getTime() - row.oldest_ready.getTime()) : null,
    },
    capacity: {
      queue_limit: getOptimizeGlobalQueueLimit(),
      worker_concurrency: Math.min(getOptimizeGlobalWorkerConcurrency(), Number(row.worker_concurrency)),
      worker_instances: Number(row.worker_instances), billable_worker_instances: Number(row.billable_worker_instances),
    },
  }
}

export async function getAdminOptimizationQueueSnapshot(
  configuredFallbackConcurrency?: number,
  recentLimit = 20,
  related?: string,
): Promise<AdminOptimizationQueueSnapshot> {
  await ensureSchema()
  return withTransaction(async (client) => {
    await client.query('set transaction isolation level repeatable read read only')
    const snapshotResult = await client.query<{ snapshot_at: string | Date }>('select transaction_timestamp() as snapshot_at')
    const workerCapacity = (await client.query<{
      worker_concurrency: string
      manual_concurrency: string
      worker_instances: string
      billable_worker_instances: string
      heartbeat_interval_ms: string | null
      stale_after_ms: string | null
    }>(
      `select ${WORKER_STATUS_SQL}, ${MANUAL_CAPACITY_SQL}::text as manual_concurrency,
              max(worker.heartbeat_interval_ms)::text as heartbeat_interval_ms,
              max(worker.stale_after_ms)::text as stale_after_ms
         ${LIVE_WORKERS_SQL}`,
    )).rows[0]
    const active = await client.query<AdminOptimizationQueueRow & OptimizeQueueCapacityJob>(
      `${adminOptimizationQueueSelect(true)}
       where job.status in ('queued', 'running')
       order by job.started_at asc, job.id asc`,
    )
    const recent = await client.query<AdminOptimizationQueueRow>(
      `${adminOptimizationQueueSelect()}
       where job.status in ('succeeded', 'failed', 'cancelled', 'dead_lettered')
         and ($2::text is null or job.id = $2 or profile.id = $2 or account.id = $2 or lower(account.email) = lower($2))
       order by coalesce(job.finished_at, job.updated_at) desc, job.id desc
       limit $1`,
      [Math.max(1, Math.min(100, Math.floor(recentLimit))), related ?? null],
    )

    const snapshotAt = normalizeTimestamp(snapshotResult.rows[0]?.snapshot_at ?? null) ?? new Date().toISOString()
    const registeredConcurrency = Math.min(getOptimizeGlobalWorkerConcurrency(), Number(workerCapacity?.worker_concurrency ?? 0))
    const { estimates } = simulateQueue(active.rows, Date.parse(snapshotAt), { registeredConcurrency, manualConcurrency: Number(workerCapacity?.manual_concurrency ?? 0) })
    const queuedRows = new Map(active.rows.filter((row) => row.status === 'queued').map((row) => [row.id, row]))
    const queuedJobs = Array.from(estimates, ([id, estimate]) => toAdminOptimizationQueueJob(queuedRows.get(id)!, estimate.queuePosition))
    const runningJobs = active.rows.filter((row) => row.status === 'running').map((row) => toAdminOptimizationQueueJob(row, null))
    const recentJobs = recent.rows.map((row) => toAdminOptimizationQueueJob(row, null))
    const readyQueue = summarizeReadyOptimizationQueue(queuedJobs, snapshotAt)
    const workerInstances = Number(workerCapacity?.worker_instances ?? 0)
    const billableWorkerInstances = Number(workerCapacity?.billable_worker_instances ?? workerInstances)
    const useFallback = workerInstances === 0 && configuredFallbackConcurrency !== undefined

    return {
      snapshot_at: snapshotAt,
      capacity: {
        queue_limit: getOptimizeGlobalQueueLimit(),
        worker_concurrency: useFallback
          ? Math.max(1, Math.floor(configuredFallbackConcurrency))
          : Math.max(0, registeredConcurrency),
        worker_instances: Math.max(0, workerInstances),
        billable_worker_instances: Math.max(0, billableWorkerInstances),
        source: useFallback ? 'configured_fallback' : 'runtime_registry',
        heartbeat_interval_ms: Number(workerCapacity?.heartbeat_interval_ms ?? 10_000),
        stale_after_ms: Number(workerCapacity?.stale_after_ms ?? 30_000),
      },
      counts: {
        queued: queuedJobs.length,
        ready_queued: readyQueue.count,
        oldest_ready_wait_ms: readyQueue.oldestWaitMs,
        running: runningJobs.length,
        retry_waiting: queuedJobs.filter((job) => job.attempt_count > 0 || job.failure_count > 0).length,
        recent_failed: recentJobs.filter((job) => job.status === 'failed' || job.status === 'dead_lettered').length,
      },
      queued_jobs: queuedJobs,
      running_jobs: runningJobs,
      recent_jobs: recentJobs,
    }
  })
}

function adminOptimizationQueueSelect(active = false): string {
  return `select
      ${active ? `${QUEUE_SCHEDULE_FIELDS},` : ''}
      job.id, job.status, job.priority, job.permission, job.source,
      job.attempt_count, job.failure_count,
      coalesce(job.worker_id, case when job.status in ('succeeded', 'failed', 'cancelled', 'dead_lettered') then attempt.worker_id end) as worker_id,
      job.heartbeat_at,
      job.next_attempt_at, job.expires_at, job.cancel_requested_at,
      job.created_at, job.started_at, job.finished_at, job.updated_at,
      job.failure_kind, job.public_error_code,
      profile.id as profile_id, profile.display_name as profile_display_name,
      account.id as user_id, account.email as user_email
    from optimize_jobs job
    left join optimize_job_attempts attempt on attempt.job_id = job.id and attempt.attempt_no = job.attempt_count
    left join user_game_accounts profile on profile.id = job.profile_id
    left join user_accounts account on account.id = profile.user_id`
}

type AdminOptimizationQueueRow = {
  id: string
  status: OptimizeJobStatus
  priority: number | string
  permission: string | null
  source: string
  attempt_count: number | string
  failure_count: number | string
  worker_id: string | null
  heartbeat_at: string | Date | null
  next_attempt_at: string | Date | null
  expires_at: string | Date | null
  cancel_requested_at: string | Date | null
  created_at: string | Date
  started_at: string | Date | null
  finished_at: string | Date | null
  updated_at: string | Date
  failure_kind: string | null
  public_error_code: string | null
  profile_id: string | null
  profile_display_name: string | null
  user_id: string | null
  user_email: string | null
}

function toAdminOptimizationQueueJob(
  row: AdminOptimizationQueueRow,
  queuePosition: number | null,
): AdminOptimizationQueueJob {
  const priority = Number(row.priority)
  return {
    id: row.id,
    status: row.status,
    queue_position: queuePosition,
    source: row.source,
    priority: { value: priority, label: adminPriorityLabel(priority) },
    permission: row.permission,
    user: row.user_id && row.user_email ? { id: row.user_id, email: row.user_email } : null,
    profile: row.profile_id && row.profile_display_name
      ? { id: row.profile_id, display_name: row.profile_display_name }
      : null,
    attempt_count: Number(row.attempt_count),
    failure_count: Number(row.failure_count),
    worker_id: row.worker_id,
    created_at: normalizeTimestamp(row.created_at) ?? new Date().toISOString(),
    started_at: normalizeTimestamp(row.started_at),
    finished_at: normalizeTimestamp(row.finished_at),
    updated_at: normalizeTimestamp(row.updated_at) ?? new Date().toISOString(),
    heartbeat_at: normalizeTimestamp(row.heartbeat_at),
    next_attempt_at: normalizeTimestamp(row.next_attempt_at),
    expires_at: normalizeTimestamp(row.expires_at),
    cancel_requested_at: normalizeTimestamp(row.cancel_requested_at),
    failure_kind: row.failure_kind,
    public_error_code: row.public_error_code,
    error_summary: safeOptimizationErrorSummary(row.public_error_code, row.failure_kind),
  }
}

function summarizeReadyOptimizationQueue(
  queuedJobs: AdminOptimizationQueueJob[],
  snapshotAt: string,
): { count: number; oldestWaitMs: number | null } {
  const snapshotMs = Date.parse(snapshotAt)
  if (!Number.isFinite(snapshotMs)) return { count: 0, oldestWaitMs: null }

  let count = 0
  let oldestReadySinceMs = Number.POSITIVE_INFINITY
  for (const job of queuedJobs) {
    const createdMs = Date.parse(job.created_at)
    const nextAttemptMs = job.next_attempt_at ? Date.parse(job.next_attempt_at) : Number.NaN
    if (Number.isFinite(nextAttemptMs) && nextAttemptMs > snapshotMs) continue

    count += 1
    const readySinceMs = Number.isFinite(nextAttemptMs)
      ? Math.max(Number.isFinite(createdMs) ? createdMs : nextAttemptMs, nextAttemptMs)
      : Number.isFinite(createdMs) ? createdMs : snapshotMs
    oldestReadySinceMs = Math.min(oldestReadySinceMs, readySinceMs)
  }

  return {
    count,
    oldestWaitMs: count > 0 ? Math.max(0, snapshotMs - oldestReadySinceMs) : null,
  }
}

function adminPriorityLabel(priority: number): AdminOptimizationQueueJob['priority']['label'] {
  if (priority >= 20) return '优先券'
  if (priority >= 10) return '付费任务'
  if (priority > 0) return '分析任务'
  return '标准任务'
}

function safeOptimizationErrorSummary(publicErrorCode: string | null, failureKind: string | null): string | null {
  if (publicErrorCode === 'queue_expired') return '任务等待时间超过队列上限。'
  if (publicErrorCode === 'execution_retries_exhausted') return '任务执行重试次数已用尽。'
  if (publicErrorCode === 'cancelled_by_user') return '任务已由用户取消。'
  if (publicErrorCode === 'cancelled') return '任务已取消。'
  if (failureKind === 'timed_out') return '任务执行超时。'
  if (failureKind === 'worker_crash') return '任务 Worker 异常退出。'
  if (failureKind === 'lease_lost') return '任务执行租约已失效。'
  if (failureKind || publicErrorCode) return '任务执行失败，请结合公开错误码排查。'
  return null
}

export async function listOptimizationDeadLetters(
  limit = 50,
  status: OptimizationDeadLetterRecord['status'] | null = null,
  options: { oldest: boolean; after: string; id: string },
) {
  await ensureSchema()
  const direction = options.oldest ? 'asc' : 'desc'
  // Resolve the anchor independently of its current status and retain timestamp precision.
  const result = await query<OptimizationDeadLetterRow>(
    `select * from optimization_dead_letters
     where ($1::text is null or status = $1) and ($3='' or id=$3 or job_id=$3)
       and ($4='' or (created_at,id) ${options.oldest ? '>' : '<'}
         (select created_at,id from optimization_dead_letters where id=$4))
     order by created_at ${direction}, id ${direction} limit $2`,
    [status, limit + 1, options.id, options.after],
  )
  const dead_letters = result.rows.slice(0, limit).map(fromDeadLetterRow)
  return { dead_letters, ...(result.rows.length > limit && { next_cursor: dead_letters.at(-1)!.id }) }
}

export async function getOptimizationDeadLetterDetail(id: string): Promise<OptimizationDeadLetterDetail | null> {
  await ensureSchema()
  const result = await query<OptimizationDeadLetterDetailRow>(
    `select letter.*, job.payload_json
     from optimization_dead_letters letter
     inner join optimize_jobs job on job.id = letter.job_id
     where letter.id = $1`,
    [id],
  )
  const row = result.rows[0]
  if (!row) return null
  const { payload_json, ...letter } = row
  return { ...fromDeadLetterRow(letter), payload_json }
}

async function checkedReplayPayload(client: QueryClient, original: OptimizeJobRecord) {
  function reject(message: string): never { throw new OptimizeJobAdmissionError('replay_unavailable', 409, message) }
  if (original.billing_json) reject('积分任务不能无偿重放，请先核对原交易。')
  if (original.priority >= 20 || (await client.query(`select 1 from reward_consumptions
    where reference_type='optimization_job' and reference_id=$1 limit 1`, [original.id])).rowCount) {
    reject('原任务使用了道具，不能无偿重放。请核对原券的退回记录和有效期，再由用户重新提交。')
  }
  let payload: OptimizationJobPayload
  try { payload = normalizePersistedOptimizationJobPayload(original.payload_json) } catch (error) {
    if (error instanceof UnsupportedOptimizationJobPayloadError) reject('原任务版本或数据不再适用，请由用户重新提交。')
    throw error
  }
  if (!original.profile_id || original.profile_id !== payload.activeProfileId || original.owner_key !== `profile:${original.profile_id}`) {
    reject('原档案信息不完整，请核对后由用户重新提交。')
  }
  await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [original.owner_key])
  await client.query("select pg_advisory_xact_lock(hashtextextended('optimize:global-admission', 0))")
  const profile = (await client.query<{ record_json: UserGameAccountRecord }>(`select p.record_json from user_game_accounts p
    join user_accounts u on u.id=p.user_id where p.id=$1 and p.status='active' and u.status='active'
    and p.archived_at is null and nullif(p.record_json->>'merged_into_profile_id','') is null for share of p,u`, [original.profile_id])).rows[0]?.record_json
  if (!profile) reject('原账号或档案已不可用，请先核对档案状态。')
  const authorization = await resolveProfileAuthorization(profile, client)
  if (!authorization.ok || isProfileExpired(authorization.subject)
    || ('kind' in payload ? !hasCapability(authorization.subject, 'run_scenario_comparison')
      : payload.isPreviewProfile !== (authorization.subject.kind === 'free_preview') || (payload.isPreviewTrial && !isFreePreviewTrialActive(profile))
        || (payload.isPreviewProfile && !profile.skland_binding))
    || (original.permission !== 'free_preview' && resolveRuntimePermission(original.permission) !== authorization.permission)
    || (payload.cdkUsageRef && payload.cdkUsageRef.code_hash !== authorization.cdkRecord?.code_hash)) {
    reject('原档案授权已变化或失效，请由用户按当前权益重新提交。')
  }
  if (original.source === 'scenario_comparison') {
    const analysis = await client.query(`select count(*)::int as n from optimize_jobs where status='queued' and source='scenario_comparison'`)
    if (analysis.rows[0].n >= analysisQueueLimit()) reject('场景分析队列已满，请稍后再重放。')
  }
  const active = (await client.query<QueueCapacityRow>(QUEUE_WITH_CAPACITY)).rows
  if (active.some(job => job.owner_key === original.owner_key)) {
    throw new OptimizeJobAdmissionError('active_job_exists', 409, '该档案已有任务，请等任务结束后再重放。')
  }
  const queued = active.filter(job => job.status === 'queued')
  if (queued.length >= getOptimizeGlobalQueueLimit()) reject('当前排队任务已满，请稍后再重放。')
  assertOptimizeQueueWaitCapacity(active, original.owner_key, Number(active[0]?.registered_concurrency ?? 0),
    Number(active[0]?.manual_concurrency ?? 0), requiresManualSimulation(payload))
  // Completion effects must not count the complimentary replay as a new CDK use.
  return { ...payload, cdkUsageRef: null }
}

export async function replayOptimizationDeadLetter(
  id: string,
  resolution: OptimizationDeadLetterResolution,
): Promise<OptimizeJobRecord | null> {
  await ensureSchema()
  return withTransaction(async (client) => {
    const deadLetter = await client.query<OptimizationDeadLetterRow>(
      `select * from optimization_dead_letters where id = $1 for update`, [id],
    )
    const letter = deadLetter.rows[0] ? fromDeadLetterRow(deadLetter.rows[0]) : null
    if (!letter || letter.status !== 'pending_review') return null
    const originalResult = await client.query<OptimizeJobRow>('select * from optimize_jobs where id = $1 for update', [letter.job_id])
    const original = originalResult.rows[0] ? fromRow(originalResult.rows[0]) : null
    if (!original || original.status !== 'dead_lettered') return null
    if (isLegacyStandaloneSuggestionJob(original.source, original.payload_json) || isRemovedReorderCheckPayload(original.payload_json)) return null
    const payload = await checkedReplayPayload(client, original)
    const now = new Date().toISOString()
    const replayedId = randomUUID()
    const inserted = await client.query<OptimizeJobRow>(
      `insert into optimize_jobs
        (id, status, priority, owner_key, profile_id, permission, source, payload_json,
         result_json, error_message, failure_kind, public_error_code, attempt_count, failure_count,
         worker_id, heartbeat_at, lock_token, lock_expires_at, next_attempt_at, expires_at,
         cancel_requested_at, created_at, started_at, finished_at, updated_at)
       values ($1, 'queued', $2, $3, $4, $5, $6, $7::jsonb,
         null, null, null, null, 0, 0, null, null, null, null, $8, $9, null, $8, null, null, $8)
       returning *`,
      [replayedId, original.priority, original.owner_key, original.profile_id, original.permission, original.source,
        JSON.stringify(payload), now, queueExpiresAt(now)],
    )
    await client.query(
      `update optimization_dead_letters set status = 'replayed', replay_count = replay_count + 1,
         replayed_job_id = $2, replayed_by = $3, replayed_at = $4,
         resolution_reason = $5, resolved_by = $3, resolved_at = $4, updated_at = $4
       where id = $1`,
      [id, replayedId, resolution.actorUsername, now, resolution.reason],
    )
    await recordAdminOperationAuditInTransaction(client, {
      actorUsername: resolution.actorUsername,
      action: 'optimization_dead_letter.replay',
      targetType: 'optimization_dead_letter',
      targetId: id,
      reason: resolution.reason,
      requestId: resolution.requestId,
      clientIp: resolution.clientIp,
      before: { status: letter.status, replay_count: letter.replay_count, job_id: letter.job_id },
      after: { status: 'replayed', replay_count: letter.replay_count + 1, replayed_job_id: replayedId },
      createdAt: now,
    })
    return inserted.rows[0] ? fromRow(inserted.rows[0]) : null
  })
}

export function isOptimizeJobAdmissionError(error: unknown): error is OptimizeJobAdmissionError {
  if (error instanceof OptimizeJobAdmissionError) return true
  if (!error || typeof error !== 'object') return false
  const candidate = error as Partial<OptimizeJobAdmissionError>
  return candidate.name === 'OptimizeJobAdmissionError'
    && typeof candidate.code === 'string'
    && (candidate.status === 409 || candidate.status === 429)
    && typeof candidate.message === 'string'
}

function isLegacyStandaloneSuggestionJob(source: string, payload: unknown): boolean {
  if (source === 'optimize_suggestions') return true
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false
  const request = (payload as Record<string, unknown>).request
  return Boolean(request && typeof request === 'object' && !Array.isArray(request)
    && (request as Record<string, unknown>).suggestions_only === true)
}

export async function discardOptimizationDeadLetter(
  id: string,
  resolution: OptimizationDeadLetterResolution,
): Promise<boolean> {
  await ensureSchema()
  const now = new Date().toISOString()
  return withTransaction(async (client) => {
    const selected = await client.query<OptimizationDeadLetterRow>(
      'select * from optimization_dead_letters where id = $1 for update',
      [id],
    )
    const letter = selected.rows[0] ? fromDeadLetterRow(selected.rows[0]) : null
    if (!letter || letter.status !== 'pending_review') return false
    const result = await client.query(
      `update optimization_dead_letters
          set status = 'discarded', resolution_reason = $2, resolved_by = $3,
              resolved_at = $4, updated_at = $4
        where id = $1 and status = 'pending_review'`,
      [id, resolution.reason, resolution.actorUsername, now],
    )
    if (result.rowCount !== 1) return false
    await recordAdminOperationAuditInTransaction(client, {
      actorUsername: resolution.actorUsername,
      action: 'optimization_dead_letter.discard',
      targetType: 'optimization_dead_letter',
      targetId: id,
      reason: resolution.reason,
      requestId: resolution.requestId,
      clientIp: resolution.clientIp,
      before: { status: letter.status, replay_count: letter.replay_count, job_id: letter.job_id },
      after: { status: 'discarded', replay_count: letter.replay_count },
      createdAt: now,
    })
    return true
  })
}

export async function discardAllOptimizationDeadLetters(
  resolution: OptimizationDeadLetterResolution,
): Promise<number> {
  await ensureSchema()
  const now = new Date().toISOString()
  return withTransaction(async (client) => {
    const selected = await client.query<{ id: string }>(
      `select id from optimization_dead_letters
        where status = 'pending_review'
        order by created_at asc
        for update`,
    )
    if (selected.rows.length === 0) return 0
    const ids = selected.rows.map((row) => row.id)
    const result = await client.query(
      `update optimization_dead_letters
          set status = 'discarded', resolution_reason = $1, resolved_by = $2,
              resolved_at = $3, updated_at = $3
        where id = any($4::text[]) and status = 'pending_review'`,
      [resolution.reason, resolution.actorUsername, now, ids],
    )
    const discardedCount = result.rowCount ?? 0
    await recordAdminOperationAuditInTransaction(client, {
      actorUsername: resolution.actorUsername,
      action: 'optimization_dead_letter.discard_all',
      targetType: 'optimization_dead_letter_batch',
      targetId: resolution.requestId,
      reason: resolution.reason,
      requestId: resolution.requestId,
      clientIp: resolution.clientIp,
      before: { pending_review_count: selected.rows.length },
      after: { discarded_count: discardedCount },
      createdAt: now,
    })
    return discardedCount
  })
}

type OptimizationDeadLetterRow = Omit<OptimizationDeadLetterRecord,
  'attempt_count' | 'replay_count' | 'replayed_at' | 'resolved_at' | 'created_at' | 'updated_at'> & {
  attempt_count: number | string
  replay_count: number | string
  replayed_at: string | Date | null
  resolved_at: string | Date | null
  created_at: string | Date
  updated_at: string | Date
}

type OptimizationDeadLetterDetailRow = OptimizationDeadLetterRow & {
  payload_json: unknown
}

function fromDeadLetterRow(row: OptimizationDeadLetterRow): OptimizationDeadLetterRecord {
  return {
    ...row,
    attempt_count: Number(row.attempt_count),
    replay_count: Number(row.replay_count),
    replayed_at: normalizeTimestamp(row.replayed_at),
    resolved_at: normalizeTimestamp(row.resolved_at),
    created_at: normalizeTimestamp(row.created_at) ?? new Date().toISOString(),
    updated_at: normalizeTimestamp(row.updated_at) ?? new Date().toISOString(),
  }
}

export async function releaseOptimizationJobReservationsInTransaction(
  client: QueryClient, jobId: string, payload: unknown, nowIso: string,
): Promise<void> {
  await refundReservedItemsInTransaction(client, 'optimization_job', jobId, nowIso)
  await releaseQueuedEntitlementInTransaction(client, jobId, payload, nowIso)
  await releaseMeteredBillingInTransaction(client, jobId, nowIso)
  await recordOptimizationToolRunInTransaction(client, jobId)
}

async function releaseQueuedEntitlementInTransaction(client: QueryClient, jobId: string, payload: unknown, nowIso: string): Promise<void> {
  await client.query(
    `update entitlement_ledger set status = 'released', settled_at = $2
     where reference_type = 'optimization_job' and reference_id = $1
       and entitlement_type = 'reorder_check' and status = 'reserved'`,
    [jobId, nowIso],
  )
  const released = await client.query<{ profile_id: string }>(
    `update entitlement_ledger set status = 'released', settled_at = $2
     where reference_type = 'optimization_job' and reference_id = $1 and entitlement_type = 'free_schedule' and status = 'reserved'
     returning profile_id`,
    [jobId, nowIso],
  )
  const profileId = released.rows[0]?.profile_id
  if (!profileId) return
  const mode = readFreeScheduleMode(payload)
  if (mode === 'strong_reorder_bonus') {
    await client.query('update profile_entitlements set strong_reorder_bonus_used_at = null, updated_at = $2 where profile_id = $1', [profileId, nowIso])
    return
  }
  await client.query(
    `update profile_entitlements
     set free_revision_count = greatest(0, free_revision_count - 1),
         first_generated_at = case when free_revision_count <= 1 then null else first_generated_at end,
         locked_at = case when lock_reason = 'revision_limit' then null else locked_at end,
         lock_reason = case when lock_reason = 'revision_limit' then null else lock_reason end,
         updated_at = $2
     where profile_id = $1`,
    [profileId, nowIso],
  )
}

async function releaseMeteredBillingInTransaction(client: QueryClient, jobId: string, nowIso: string): Promise<void> {
  await releaseCdkScheduleQuotaInTransaction(client, jobId, nowIso)
  await releaseCdkScenarioQuotaInTransaction(client, jobId, nowIso)
  if (await releaseScheduleBalanceInTransaction(client, jobId, nowIso)) {
    await client.query(
      "update optimize_jobs set billing_json = jsonb_set(billing_json, '{status}', '\"released\"'::jsonb) where id = $1",
      [jobId],
    )
  }
}

function normalizeFormalOptimizationJobPayload(value: unknown): OptimizationJobPayload | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (record.version !== 3 || typeof record.submittedAt !== 'number') return null
  return normalizePersistedOptimizationJobPayload(value)
}

async function enqueueJobEffect(client: QueryClient, id: string, type: 'schedule_completion' | 'execution_usage', now: string) {
  await client.query(
    `insert into optimization_job_effects (job_id, effect_type, metadata_json, applied_at)
     values ($1, $2, '{"status":"pending","attempts":0}'::jsonb, $3)
     on conflict (job_id, effect_type) do nothing`,
    [id, type, now],
  )
}

async function enqueueFailureUsage(client: QueryClient, id: string, value: unknown, now: string) {
  let payload: OptimizationJobPayload | null
  try {
    payload = normalizeFormalOptimizationJobPayload(value)
  } catch (error) {
    // An unreadable payload must still be eligible for terminal failure and refunds.
    if (error instanceof UnsupportedOptimizationJobPayloadError) return
    throw error
  }
  if (payload && ('kind' in payload || !payload.request.manual_schedule)) {
    await enqueueJobEffect(client, id, 'execution_usage', now)
  }
}

async function persistScheduleCompletionInTransaction(
  client: QueryClient,
  job: OptimizeJobRecord,
  payload: OptimizeJobPayload,
  result: OptimizeResult,
  nowIso: string,
): Promise<{ result: OptimizeResult; inHistory: boolean }> {
  if (payload.request.manual_schedule && payload.request.manual_schedule_purpose === 'comparison') return { result, inHistory: false }
  let inHistory = false
  const profileId = job.profile_id!
  const persistedResult = payload.isPreviewProfile && !payload.isPreviewTrial
    ? limitPreviewOptimizeResult(result, await hasTrainingDiagnosisEntitlement(job.id, client))
    : result
  const workspaceEffect = await client.query(
    `insert into optimization_job_effects (job_id, effect_type, metadata_json, applied_at)
     values ($1, 'workspace_schedule_result', $2::jsonb, $3)
     on conflict (job_id, effect_type) do nothing
     returning job_id`,
    [job.id, JSON.stringify({ profile_id: profileId, result_id: job.id, status: 'applied' }), nowIso],
  )
  if (workspaceEffect.rowCount) {
    const limits = await getProfileCapacityLimitsInTransaction(client, profileId)
    const historyItem: WorkspaceResultHistoryItem = {
      id: job.id,
      job_id: job.id,
      name: `${payload.request.manual_schedule ? '手动排班' : '排班结果'} ${formatShanghaiHistoryTime(nowIso)}`,
      created_at: nowIso,
      config: payload.effectiveConfig,
      result: persistedResult,
      operator_count: payload.operators.filter((operator) => operator.own !== false).length,
      ...(!payload.request.manual_schedule && { operator_digest: await scheduleOperatorDigest(payload.operators) }),
      source: payload.request.manual_schedule ? 'manual' : payload.request.history_source ?? 'generated',
    }
    const inserted = await insertProfileOptimizationResultInTransaction(client, profileId, historyItem, limits.history)
    inHistory = inserted && limits.history > 0
    await updateProfileWorkspaceInTransaction(client, profileId, (current) => {
      const workspace = current ?? emptyWorkspace(profileId)
      const used = !payload.request.manual_schedule && workspace.saved_configs.find(item => sameConfig(item.config, payload.effectiveConfig))
      return {
        ...workspace,
        // A later edit (including an explicit clear) belongs to the next schedule.
        ...(!current && { operators: payload.operators, config: payload.effectiveConfig }),
        ...(used && { saved_configs: workspace.saved_configs.map(item => item.id === used.id ? { ...item, last_used_at: nowIso } : item) }),
        updated_at: nowIso,
      }
    })
  }
  await enqueueJobEffect(client, job.id, 'schedule_completion', nowIso)
  if (!payload.request.manual_schedule) {
    await enqueueQqBotScheduleNotificationInTransaction(client, {
      profileId, resultId: job.id, title: persistedResult.title, now: nowIso,
    })
  }
  return { result: persistedResult, inHistory }
}

async function failInvalidCompletionInTransaction(
  client: QueryClient,
  job: OptimizeJobRecord,
  attemptNo: number,
  workerId: string,
  lockToken: string,
  error: unknown,
  nowIso: string,
): Promise<void> {
  const internalMessage = truncateInternalError(error instanceof Error ? error.message : String(error))
  await client.query(
    `update optimize_jobs
     set status = 'failed', failure_count = failure_count + 1,
         error_message = $6,
         failure_kind = 'validation_error', public_error_code = 'invalid_optimizer_result',
         worker_id = null, heartbeat_at = null, lock_token = null, lock_expires_at = null,
         next_attempt_at = null, finished_at = $5, updated_at = $5
     where id = $1 and attempt_count = $2 and worker_id = $3 and lock_token = $4 and status = 'running'`,
    [job.id, attemptNo, workerId, lockToken, nowIso, invalidResultMessage(error)],
  )
  await client.query(
    `update optimize_job_attempts
     set status = 'failed', failure_kind = 'validation_error', error_message = $5,
         finished_at = $6, heartbeat_at = $6
     where job_id = $1 and attempt_no = $2 and worker_id = $3 and lock_token = $4`,
    [job.id, attemptNo, workerId, lockToken, internalMessage, nowIso],
  )
  await releaseOptimizationJobReservationsInTransaction(client, job.id, job.payload_json, nowIso)
}

function normalizeTerminalFailure(input: string | OptimizeJobTerminalFailure): OptimizeJobTerminalFailure {
  if (typeof input === 'string') {
    return {
      code: 'application_error',
      publicMessage: '优化任务失败，请检查输入后重试。',
      internalMessage: truncateInternalError(input),
      failureKind: 'application_error',
    }
  }
  return {
    code: /^[a-z][a-z0-9_]{0,63}$/.test(input.code) ? input.code : 'application_error',
    publicMessage: input.publicMessage.slice(0, 300),
    internalMessage: truncateInternalError(input.internalMessage),
    failureKind: input.failureKind === 'validation_error' ? 'validation_error' : 'application_error',
  }
}

function truncateInternalError(value: string): string {
  const normalized = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ').trim()
  return normalized.length <= 4_000 ? normalized : `${normalized.slice(0, 3_999)}…`
}

function formatShanghaiHistoryTime(value: string): string {
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return value
  return new Date(timestamp + 8 * 60 * 60_000).toISOString().slice(0, 16).replace('T', ' ')
}

function isRemovedReorderCheckPayload(value: unknown): boolean {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value)
    && (value as Record<string, unknown>).kind === 'reorder_check')
}

function readFreeScheduleMode(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null
  const decision = (payload as { freeScheduleDecision?: unknown }).freeScheduleDecision
  return decision && typeof decision === 'object' && typeof (decision as { mode?: unknown }).mode === 'string'
    ? (decision as { mode: string }).mode
    : null
}

function ownsMemoryAttempt(
  job: OptimizeJobRecord | undefined,
  attemptNo: number,
  workerId: string,
  lockToken: string,
): job is OptimizeJobRecord {
  return Boolean(job
    && job.status === 'running'
    && job.attempt_count === attemptNo
    && job.worker_id === workerId
    && job.lock_token === lockToken && Date.parse(job.lock_expires_at ?? '') > Date.now())
}
