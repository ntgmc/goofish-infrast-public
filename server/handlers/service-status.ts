import {
  QUEUE_CONGESTION_THRESHOLD,
  QUEUE_OVERLOAD_THRESHOLD,
  createEmptyServiceStatusHistory,
  resolveOptimizationServiceStatus,
  type ServiceStatusHistoryResponse,
  type ServiceStatusLevel,
  type ServiceStatusResponse,
} from '../../src/lib/service-status'
import { requireGlobalSiteFeatures } from '../feature-gate'
import { isServiceReady } from '../lifecycle'
import { getOptimizeStatusQueuePickupGraceMs, getOptimizeWorkerAutoscalingConfiguration } from '../optimize-job-config'
import { ensureSklandServiceConfiguration } from '../skland-config'
import { isSklandConnectorReady } from '../skland-transport'
import { getAdminOptimizationQueueSnapshot } from '../storage/optimize-job-store'
import { getServiceStatusHistory, listPublicServiceStatusIncidents } from '../storage/service-status-store'
import { jsonResponse } from './user-auth'

export default async function serviceStatusHandler(req: Request): Promise<Response> {
  if (req.method !== 'GET') return jsonResponse({ error: 'Method not allowed' }, 405)
  const url = new URL(req.url)
  if ([...url.searchParams.keys()].length > 0) return jsonResponse({ error: '不支持的查询参数。' }, 400)

  try {
    const snapshot = await getAdminOptimizationQueueSnapshot(undefined, 1)
    const autoscaling = getOptimizeWorkerAutoscalingConfiguration()
    const serviceReady = isServiceReady()
    const status = resolveOptimizationServiceStatus({
      serviceReady,
      queued: snapshot.counts.queued,
      readyQueued: snapshot.counts.ready_queued,
      oldestReadyQueuedWaitMs: snapshot.counts.oldest_ready_wait_ms,
      queuePickupGraceMs: getOptimizeStatusQueuePickupGraceMs(),
      running: snapshot.counts.running,
      workerConcurrency: snapshot.capacity.worker_concurrency,
      workerInstances: snapshot.capacity.worker_instances,
      autoscaling: {
        enabled: autoscaling.enabled,
        scaleUpQueueThreshold: autoscaling.scaleUpQueueThreshold,
      },
    })
    const emptyHistory = createEmptyServiceStatusHistory(new Date(snapshot.snapshot_at))
    let history: ServiceStatusHistoryResponse = emptyHistory
    let incidents = [] as ServiceStatusResponse['incidents']
    try {
      const stored = await getServiceStatusHistory('optimization', new Date(snapshot.snapshot_at))
      const hours = (Date.parse(stored.to) - Date.parse(stored.from)) / 3_600_000
      const complete = hours > 0 && stored.buckets.length === hours && stored.buckets.every(bucket => bucket.sample_count === 12)
      history = { ...stored, interval: 'hour', complete }
    } catch (error) {
      console.warn('service status history unavailable:', error instanceof Error ? error.name : 'UnknownError')
    }
    try {
      incidents = await listPublicServiceStatusIncidents(history.from)
    } catch (error) {
      console.warn('service status incidents unavailable:', error instanceof Error ? error.name : 'UnknownError')
    }
    const payload: ServiceStatusResponse = {
      generated_at: snapshot.snapshot_at,
      status,
      queue: {
        queued: snapshot.counts.queued,
        running: snapshot.counts.running,
        queue_limit: snapshot.capacity.queue_limit,
        worker_concurrency: snapshot.capacity.worker_concurrency,
        worker_instances: snapshot.capacity.worker_instances,
        billable_worker_instances: snapshot.capacity.billable_worker_instances,
      },
      components: [
        { id: 'optimization', status },
        { id: 'skland_import', status: await resolveSklandImportStatus(serviceReady) },
      ],
      thresholds: { queue_congested_at: QUEUE_CONGESTION_THRESHOLD, queue_overloaded_at: QUEUE_OVERLOAD_THRESHOLD },
      history,
      incidents,
    }
    return jsonResponse(payload, status === 'unavailable' ? 503 : 200, { 'Cache-Control': 'no-store' })
  } catch (error) {
    console.error('service status error:', error instanceof Error ? error.name : 'UnknownError')
    return jsonResponse(await unavailablePayload(), 503, { 'Cache-Control': 'no-store' })
  }
}

async function unavailablePayload(): Promise<ServiceStatusResponse> {
  return {
    generated_at: new Date().toISOString(),
    status: 'unavailable',
    queue: null,
    components: [
      { id: 'optimization', status: 'unavailable' },
      { id: 'skland_import', status: await resolveSklandImportStatus(isServiceReady()) },
    ],
    thresholds: { queue_congested_at: QUEUE_CONGESTION_THRESHOLD, queue_overloaded_at: QUEUE_OVERLOAD_THRESHOLD },
    history: createEmptyServiceStatusHistory(),
    incidents: [],
  }
}

async function resolveSklandImportStatus(serviceReady: boolean): Promise<ServiceStatusLevel> {
  if (!serviceReady) return 'unavailable'
  try {
    if (await requireGlobalSiteFeatures(['skland'])) return 'unavailable'
    ensureSklandServiceConfiguration()
    return await isSklandConnectorReady() ? 'available' : 'unavailable'
  } catch {
    return 'unavailable'
  }
}
