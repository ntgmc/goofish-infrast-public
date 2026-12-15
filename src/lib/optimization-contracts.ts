import type {
  LicenseConfig,
  LicenseOperator,
  OptimizeEstimateBucket,
  OptimizeCalculationStage,
  OptimizeEstimateSource,
  OptimizeJobPriority,
  OptimizeResult,
} from './types'
import type { ComparisonGoal } from './workspace-assistant'
import type { ScenarioComparisonFactors, ScenarioComparisonResult } from './scenario-comparison'
import type { SystemItemCode } from './inventory-contracts'
import type { CommercialTierLevel, MeteredBillingKind, MeteredBillingOperation } from './metered-billing'
import type { ManualPlan } from './manual-schedule'

type OptimizationIdentity = { type: 'profile'; profileId: string }

interface OptimizationJobInput {
  identity: OptimizationIdentity;
  operators: LicenseOperator[];
  config: LicenseConfig;
}

export type CreateOptimizationJobRequest =
  | (OptimizationJobInput & {
      kind: 'schedule';
      includeUpgradeSuggestions: boolean;
      historySource?: 'generated' | 'applied_suggestions';
      use_priority_coupon?: boolean;
      use_items?: SystemItemCode[];
      billing_quote_id?: string;
      pricing_version?: string;
      accepted_max_points?: string;
      billing_operation?: MeteredBillingOperation;
      baseline_history_id?: string;
      manualSchedule?: { baselineHistoryId: string; plans: ManualPlan[] } | { source: OptimizeResult; plans: ManualPlan[]; purpose?: 'comparison' };
    })
  | (Omit<OptimizationJobInput, 'identity'> & {
      kind: 'scenario_comparison';
      identity: OptimizationIdentity;
      factors: ScenarioComparisonFactors;
      goal?: ComparisonGoal;
      use_items?: SystemItemCode[];
      billing_quote_id?: string;
      pricing_version?: string;
      accepted_max_points?: string;
    })

interface ApiContractError {
  code: string;
  message: string;
  details?: unknown;
}

interface OptimizationPrioritySnapshot {
  kind: OptimizeJobPriority;
  label: string;
}

interface OptimizationTimestamps {
  submittedAt: string;
  startedAt?: string | null;
  finishedAt?: string | null;
  nextAttemptAt?: string | null;
  cancelRequestedAt?: string | null;
  stageUpdatedAt?: string | null;
}

type OptimizationEstimatePhase = 'queued' | 'running' | 'overdue' | 'completed' | 'failed' | 'cancelled'
export type OptimizationJobKind = CreateOptimizationJobRequest['kind']
export type OptimizationFeature = 'schedule_generation' | 'manual_schedule' | 'schedule_comparison' | 'scenario_comparison'
type OptimizationExecutionPhase = 'initial_queue' | 'retry_wait' | 'executing' | 'settling' | 'terminal'
type OptimizationRecoveryAction = 'retry' | 'review_input' | 'reauthorize' | 'contact_support' | 'none'

export interface OptimizationFailureSnapshot extends ApiContractError {
  retryable: boolean;
  recoveryAction: OptimizationRecoveryAction;
  failureKind?: string;
  attemptCount: number;
  supportReference: string;
}

interface OptimizationEstimateSnapshot {
  durationMs: number;
  bucket: OptimizeEstimateBucket;
  source: OptimizeEstimateSource;
  sampleCount: number;
  serviceUnavailable?: boolean;
  remainingMs: number | null;
  totalMs: number | null;
  phase: OptimizationEstimatePhase;
  updatedAt: string;
}

interface OptimizationJobSnapshotBase {
  id: string;
  kind: OptimizationJobKind;
  feature?: OptimizationFeature;
  source: string;
  priority: OptimizationPrioritySnapshot;
  queuePosition: number | null;
  pollAfterMs: number;
  timestamps: OptimizationTimestamps;
  estimate: OptimizationEstimateSnapshot;
  executionPhase: OptimizationExecutionPhase;
  calculationStage: OptimizeCalculationStage | null;
  upgradeSuggestions: {
    requested: boolean;
    allowed: boolean;
  };
  attemptCount: number;
  failureCount: number;
  cancellationRequested: boolean;
  canCancel: boolean;
  canRetry: boolean;
  historyResultId?: string;
  billing?: OptimizationBillingSnapshot | null;
}

export interface OptimizationBillingSnapshot {
  status: 'reserved' | 'settled' | 'released';
  operation?: MeteredBillingOperation;
  billing_kind: MeteredBillingKind;
  pricing_version: string;
  list_price: string;
  tier: CommercialTierLevel | null;
  discount_bps: number;
  charge: string;
}

export type OptimizationJobSnapshot<TResult = OptimizeResult> =
  | (OptimizationJobSnapshotBase & { status: 'queued' })
  | (OptimizationJobSnapshotBase & { status: 'running' })
  | (OptimizationJobSnapshotBase & { status: 'succeeded'; result: TResult })
  | (OptimizationJobSnapshotBase & { status: 'failed'; error: OptimizationFailureSnapshot })
  | (OptimizationJobSnapshotBase & { status: 'cancelled'; error: OptimizationFailureSnapshot })
  | (OptimizationJobSnapshotBase & { status: 'dead_lettered'; error: OptimizationFailureSnapshot })

export function isScheduleGeneration(job: OptimizationJobListItem): boolean {
  return job.kind === 'schedule' && (!job.feature || job.feature === 'schedule_generation')
}

export type OptimizationJobListItem = OptimizationJobSnapshotBase & (
  | { status: 'queued' | 'running'; resultAvailable: false }
  | { status: 'succeeded'; resultAvailable: boolean }
  | { status: 'failed' | 'cancelled' | 'dead_lettered'; resultAvailable: false; error: OptimizationFailureSnapshot }
)

export interface OptimizationJobListResponse {
  jobs: OptimizationJobListItem[];
  nextCursor: string | null;
}

export interface OptimizationJobMutationResponse<TResult = OptimizeResult> {
  job: OptimizationJobSnapshot<TResult>;
}

export interface CreateOptimizationJobResponse<TResult = OptimizeResult> {
  job: OptimizationJobSnapshot<TResult>;
  pollToken?: string;
}

export type ScenarioComparisonJobSnapshot = OptimizationJobSnapshot<ScenarioComparisonResult>
export type CreateScenarioComparisonJobResponse = CreateOptimizationJobResponse<ScenarioComparisonResult>

export function isOptimizationJobTerminal(
  job: OptimizationJobSnapshot,
): job is Extract<OptimizationJobSnapshot, { status: 'succeeded' | 'failed' | 'cancelled' | 'dead_lettered' }> {
  return job.status === 'succeeded' || job.status === 'failed' || job.status === 'cancelled' || job.status === 'dead_lettered'
}

export function isOptimizationJobActive(
  job: OptimizationJobSnapshot,
): job is Extract<OptimizationJobSnapshot, { status: 'queued' | 'running' }> {
  return job.status === 'queued' || job.status === 'running'
}
