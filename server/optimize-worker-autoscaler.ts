import {
  getOptimizeWorkerAutoscalingConfiguration,
  type OptimizeWorkerAutoscalingConfiguration,
} from './optimize-job-config'
import {
  AliyunEcsApiError,
  createAliyunEcsWorkerControllerFromEnvironment,
  type AliyunEcsWorkerController,
} from './aliyun-ecs-worker-controller'
import { canServeApi } from './process-role'
import { createBackgroundWorker, type BackgroundWorkerController } from './background-worker-runtime'
import { getOptimizeQueueLoad, type OptimizeQueueLoad } from './storage/optimize-job-store'
import { hasDatabaseUrl, query, withPostgresAdvisoryLock } from './storage/postgres'

const OPTIMIZE_WORKER_AUTOSCALER_ADVISORY_LOCK = 'optimize-worker-autoscaler'

type OptimizeWorkerAutoscalerAction = 'started' | 'stopped' | 'waiting' | 'noop'

export type OptimizeWorkerAutoscalerOptions = {
  worker: AliyunEcsWorkerController
  configuration?: Pick<
    OptimizeWorkerAutoscalingConfiguration,
    'scaleUpQueueThreshold' | 'scaleDownQueueThreshold' | 'scaleDownIdleMs'
  >
  readQueueLoad: () => Promise<OptimizeQueueLoad>
  now?: () => number
  instanceId?: string
}

export type OptimizeWorkerAutoscaler = {
  runOnce: () => Promise<OptimizeWorkerAutoscalerAction>
  getLowQueueSince: () => number | null
}

export function createOptimizeWorkerAutoscaler(
  options: OptimizeWorkerAutoscalerOptions,
): OptimizeWorkerAutoscaler {
  const configuration = options.configuration ?? getOptimizeWorkerAutoscalingConfiguration()
  const now = options.now ?? Date.now
  let lowQueueSince: number | null = null
  let powerOperation: 'start' | 'stop' | null = null
  let requestedAt = 0
  let attempts = 0
  const persist = async () => {
    if (!options.instanceId) return
    await query(`insert into optimize_autoscaler_state(instance_id,idle_since,operation,requested_at,attempts)
      values ($1,$2,$3,$4,$5) on conflict (instance_id) do update set idle_since=excluded.idle_since,
      operation=excluded.operation,requested_at=excluded.requested_at,attempts=excluded.attempts`,
    [options.instanceId, lowQueueSince === null ? null : new Date(lowQueueSince), powerOperation, powerOperation ? new Date(requestedAt) : null, attempts])
  }

  return {
    runOnce: async () => {
      // Production callers hold the existing leader lock across this read and the cloud call.
      if (options.instanceId) {
        const row = (await query<{ idle_since: Date | null; operation: 'start' | 'stop' | null; requested_at: Date | null; attempts: number }>(
          'select * from optimize_autoscaler_state where instance_id=$1', [options.instanceId],
        )).rows[0]
        lowQueueSince = row?.idle_since?.getTime() ?? null
        powerOperation = row?.operation ?? null
        requestedAt = row?.requested_at?.getTime() ?? 0
        attempts = row?.attempts ?? 0
      }
      const load = await options.readQueueLoad()
      const status = await options.worker.getStatus()
      const up = load.queued > configuration.scaleUpQueueThreshold || (load.queued > 0 && load.workerInstances === 0)
      const idle = !up && load.queued <= configuration.scaleDownQueueThreshold && status === 'running'
      const previousIdle = lowQueueSince
      lowQueueSince = idle ? lowQueueSince ?? now() : null
      const reached = powerOperation === 'start' && status === 'running' || powerOperation === 'stop' && status === 'stopped'
      if (reached) {
        powerOperation = null
        attempts = 0
      }
      if (reached || previousIdle !== lowQueueSince) await persist()
      if (up && status === 'running' && !load.workerInstances) console.warn('[optimize-worker-autoscaler] running without registered capacity')
      if (powerOperation) {
        const timeout = Math.min(30, 2 ** Math.min(attempts, 5)) * 60_000
        if (now() - requestedAt < timeout) return 'waiting'
        console.warn('[optimize-worker-autoscaler] operation overdue', { operation: powerOperation, attempts, status })
      }
      if (status !== 'running' && status !== 'stopped') return 'waiting'
      const operation = up && status === 'stopped' ? 'start'
        : idle && lowQueueSince !== null && now() - lowQueueSince >= configuration.scaleDownIdleMs && !load.running ? 'stop' : null
      if (!operation) return idle ? 'waiting' : 'noop'
      if (powerOperation && await options.worker.getStatus() !== status) return 'waiting'
      if (operation === 'stop') {
        const latest = await options.readQueueLoad()
        if (latest.running || latest.queued > configuration.scaleDownQueueThreshold || latest.queued && !latest.workerInstances) {
          lowQueueSince = null
          await persist()
          return 'waiting'
        }
      }
      // Record intent before sending so a lost response or process exit cannot trigger immediate replay.
      attempts = powerOperation === operation ? attempts + 1 : 1
      powerOperation = operation
      requestedAt = now()
      await persist()
      await options.worker[operation]()
      return operation === 'start' ? 'started' : 'stopped'
    },
    getLowQueueSince: () => lowQueueSince,
  }
}

let controller: BackgroundWorkerController | null = null
let drainingController: BackgroundWorkerController | null = null
let autoscaler: OptimizeWorkerAutoscaler | null = null

export async function initializeOptimizeWorkerAutoscaling(): Promise<void> {
  if (!canServeApi() || controller) return
  await drainingController?.waitForIdle()
  drainingController = null
  const configuration = getOptimizeWorkerAutoscalingConfiguration()
  if (!configuration.enabled) return
  const worker = createAliyunEcsWorkerControllerFromEnvironment()
  if (!worker) {
    throw new Error(
      'OPTIMIZE_WORKER_AUTOSCALING_ENABLED=true requires the Aliyun ECS worker credentials and instance configuration',
    )
  }
  autoscaler = createOptimizeWorkerAutoscaler({
    worker,
    configuration,
    readQueueLoad: getOptimizeQueueLoad,
    instanceId: hasDatabaseUrl() ? (process.env.ALIYUN_ECS_WORKER_INSTANCE_ID ?? process.env.ALIYUN_ECS_INSTANCE_ID)?.trim() : undefined,
  })
  let degraded = false
  controller = createBackgroundWorker({
    name: 'optimize_worker_autoscaler',
    retryInitialError: error => error instanceof AliyunEcsApiError && (
      error.status === undefined && error.code === 'request_failed' || error.status === 408 || error.status === 429
      || (error.status ?? 0) >= 500 || /^Throttling(?:\.|$)/.test(error.code)
    ),
    intervalMs: configuration.intervalMs,
    maximumBackoffMs: Math.max(configuration.intervalMs, configuration.intervalMs * 8),
    run: async () => {
      const action = await runAutoscalingTick()
      if (action === 'skipped') return 'skipped' as const
      if (degraded) {
        degraded = false
        console.info('[optimize_worker_autoscaler] recovered')
      }
      return action === 'started' || action === 'stopped'
    },
    logError: (message, error) => {
      degraded = true
      const health = controller?.getHealth()
      console.warn(message, { name: error.name, code: error.code, last_success_at: health?.last_success_at, next_run_at: health?.next_run_at })
    },
  })
  try {
    await controller.initialize()
  } catch (error) {
    controller.stop()
    controller = null
    autoscaler = null
    throw error
  }
}

export function shutdownOptimizeWorkerAutoscaling(): void {
  if (controller) {
    controller.stop()
    drainingController = controller
  }
  controller = null
  autoscaler = null
}

export async function waitForOptimizeWorkerAutoscalingIdle(): Promise<void> {
  await controller?.waitForIdle()
  await drainingController?.waitForIdle()
  drainingController = null
}

async function runAutoscalingTick(): Promise<OptimizeWorkerAutoscalerAction | 'skipped'> {
  if (!autoscaler) return 'noop'
  return runAutoscalerAsLeader(autoscaler)
}

async function runAutoscalerAsLeader(
  current: OptimizeWorkerAutoscaler,
): Promise<OptimizeWorkerAutoscalerAction | 'skipped'> {
  if (!hasDatabaseUrl()) return current.runOnce()
  const result = await withPostgresAdvisoryLock(
    OPTIMIZE_WORKER_AUTOSCALER_ADVISORY_LOCK,
    current.runOnce,
  )
  if (!result.acquired) {
    console.info('[optimize-worker-autoscaler] leader lock busy; run skipped')
    return 'skipped'
  }
  if (result.value !== 'noop') {
    console.info(`[optimize-worker-autoscaler] ${result.value}`)
  }
  return result.value
}
