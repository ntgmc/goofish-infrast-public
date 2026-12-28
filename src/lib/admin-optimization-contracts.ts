export interface AdminOptimizationDeadLetter {
  id: string;
  job_id: string;
  profile_id: string | null;
  source: string;
  failure_kind: string;
  public_error_code: string;
  internal_error_message: string;
  diagnostic_json: Record<string, unknown>;
  attempt_count: number;
  status: 'pending_review' | 'replayed' | 'discarded' | 'resolved';
  replay_count: number;
  replayed_job_id: string | null;
  replayed_by: string | null;
  replayed_at: string | null;
  resolution_reason: string | null;
  resolved_by: string | null;
  resolved_at: string | null;
  details_cleared_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface AdminOptimizationDeadLetterDetail extends AdminOptimizationDeadLetter {
  payload_json: unknown;
}

export type AdminOptimizationQueueStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'dead_lettered'

export interface AdminOptimizationQueueJob {
  id: string;
  status: AdminOptimizationQueueStatus;
  queue_position: number | null;
  source: string;
  priority: {
    value: number;
    label: '优先券' | '付费任务' | '分析任务' | '标准任务';
  };
  permission: string | null;
  user: { id: string; email: string } | null;
  profile: { id: string; display_name: string } | null;
  attempt_count: number;
  failure_count: number;
  worker_id: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  updated_at: string;
  heartbeat_at: string | null;
  next_attempt_at: string | null;
  expires_at: string | null;
  cancel_requested_at: string | null;
  failure_kind: string | null;
  public_error_code: string | null;
  error_summary: string | null;
}

export interface AdminOptimizationQueueSnapshot {
  snapshot_at: string;
  capacity: {
    queue_limit: number;
    worker_concurrency: number;
    worker_instances: number;
    billable_worker_instances?: number;
    source: 'runtime_registry' | 'configured_fallback';
    heartbeat_interval_ms: number;
    stale_after_ms: number;
  };
  counts: {
    queued: number;
    ready_queued: number;
    oldest_ready_wait_ms: number | null;
    running: number;
    retry_waiting: number;
    recent_failed: number;
  };
  queued_jobs: AdminOptimizationQueueJob[];
  running_jobs: AdminOptimizationQueueJob[];
  recent_jobs: AdminOptimizationQueueJob[];
}
