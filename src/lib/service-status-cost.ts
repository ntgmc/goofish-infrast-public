import type {
  ServiceStatusCostConfig,
  ServiceStatusCostEstimate,
  ServiceStatusCostRecommendation,
  ServiceStatusCostScheduleWindow,
  AdminServiceStatusHistoryBucket,
} from './service-status'
import { statusCopy } from '../copy/zh-CN/status'

const MINUTES_PER_DAY = 24 * 60
const HOURS_PER_MONTH = 30 * 24

export function calculatePlannedDailyWorkerHours(config: ServiceStatusCostConfig): number {
  const baseline = Math.max(0, config.valley_worker_instances)
  if (!config.schedule_enabled || config.peak_windows.length === 0) return roundHours(baseline * 24)
  let workerMinutes = 0
  for (let minute = 0; minute < MINUTES_PER_DAY; minute += 1) {
    workerMinutes += workersAtMinute(config.peak_windows, baseline, minute)
  }
  return roundHours(workerMinutes / 60)
}

export function calculateServiceStatusCostEstimate(
  config: ServiceStatusCostConfig,
  buckets: AdminServiceStatusHistoryBucket[],
  to: string,
): ServiceStatusCostEstimate {
  const plannedDaily = calculatePlannedDailyWorkerHours(config)
  const residentPrice = Number.isFinite(config.resident_hourly_price_cny) ? config.resident_hourly_price_cny : null
  const burstPrice = Number.isFinite(config.hourly_price_cny) ? config.hourly_price_cny : null
  const end = Date.parse(to)
  const observed24 = observedWorkerHours(buckets, 24, end)
  const observed30d = observedWorkerHours(buckets, HOURS_PER_MONTH, end)
  const resident24Cost = componentCost(observed24?.sampleHours ?? null, residentPrice)
  const resident30dCost = componentCost(observed30d?.sampleHours ?? null, residentPrice)
  const burst24Cost = componentCost(observed24?.workerHours ?? null, burstPrice)
  const burst30dCost = componentCost(observed30d?.workerHours ?? null, burstPrice)
  const observed24Cost = totalCost(resident24Cost, burst24Cost)
  const observed30dCost = totalCost(resident30dCost, burst30dCost)
  const projectedMonthly = observed24 === null
    ? null
    : totalCost(componentCost(HOURS_PER_MONTH, residentPrice), componentCost(observed24.workerHours / observed24.sampleHours * HOURS_PER_MONTH, burstPrice))
  const observedSavings = burstPrice === null || observed30d === null
    ? null
    : roundMoney(Math.max(0, observed30d.sampleHours - observed30d.workerHours) * burstPrice)
  const estimatedDailyCost = totalCost(componentCost(24, residentPrice), componentCost(plannedDaily, burstPrice))
  return {
    observed_24h_worker_hours: observed24?.workerHours ?? null,
    observed_30d_worker_hours: observed30d?.workerHours ?? null,
    observed_24h_sample_hours: observed24?.sampleHours ?? 0,
    observed_30d_sample_hours: observed30d?.sampleHours ?? 0,
    observed_24h_resident_cost_cny: resident24Cost,
    observed_30d_resident_cost_cny: resident30dCost,
    observed_24h_burst_cost_cny: burst24Cost,
    observed_30d_burst_cost_cny: burst30dCost,
    observed_24h_cost_cny: observed24Cost,
    observed_30d_cost_cny: observed30dCost,
    projected_monthly_cost_cny: projectedMonthly,
    observed_savings_cny: observedSavings,
    planned_daily_worker_hours: plannedDaily,
    planned_monthly_worker_hours: roundHours(plannedDaily * 30),
    estimated_daily_cost_cny: estimatedDailyCost,
    estimated_monthly_cost_cny: totalCost(componentCost(HOURS_PER_MONTH, residentPrice), componentCost(plannedDaily * 30, burstPrice)),
  }
}

function componentCost(hours: number | null, price: number | null): number | null {
  if (hours === null) return null
  if (hours === 0) return 0
  return price === null ? null : roundMoney(hours * price)
}

function totalCost(resident: number | null, burst: number | null): number | null {
  return resident === null || burst === null ? null : roundMoney(resident + burst)
}

export function recommendServiceStatusCostPlan(
  buckets: AdminServiceStatusHistoryBucket[],
  currentConfig: ServiceStatusCostConfig,
  generatedAt = new Date().toISOString(),
): ServiceStatusCostRecommendation {
  const hourly = Array.from({ length: 24 }, () => [] as AdminServiceStatusHistoryBucket[])
  for (const bucket of buckets) {
    if (bucket.sample_count <= 0 || bucket.average_worker_instances === null) continue
    const hour = projectHour(bucket.bucket_start)
    if (hour !== null) hourly[hour].push(bucket)
  }
  const hourlyWorkers = hourly.map((samples) => recommendWorkers(samples, currentConfig.valley_worker_instances))
  const sourceSampleCount = hourly.reduce((sum, samples) => sum + samples.reduce((inner, bucket) => inner + bucket.sample_count, 0), 0)
  const observedHours = hourly.filter((samples) => samples.length > 0).length
  const baseline = Math.max(0, currentConfig.valley_worker_instances)
  const observedValleyCandidates = hourly
    .filter((samples) => samples.length > 0)
    .map((samples) => Math.ceil(Math.max(
      ...samples.map((sample) => sample.average_worker_instances ?? 0),
      ...samples.map((sample) => sample.peak_worker_instances ?? 0),
    )))
    .filter((workers) => workers > 0)
  const fallback = observedValleyCandidates.length > 0
    ? Math.max(baseline, Math.min(...observedValleyCandidates))
    : baseline
  const normalizedHourly = sourceSampleCount === 0
    ? Array.from({ length: 24 }, () => Math.max(0, currentConfig.valley_worker_instances))
    : hourlyWorkers.map((workers, index) => hourly[index].length > 0 ? workers : fallback)
  const valley = fallback
  const peakWindows = hourlyPlanWindows(normalizedHourly, valley)
  const rationale = sourceSampleCount === 0
    ? [statusCopy.pages_AdminEcsCost_039]
    : [
      statusCopy.pages_AdminEcsCost_040(observedHours),
      statusCopy.pages_AdminEcsCost_041,
      statusCopy.pages_AdminEcsCost_042,
    ]
  return {
    generated_at: generatedAt,
    source_sample_count: sourceSampleCount,
    confidence: sourceSampleCount === 0 ? 'none' : observedHours < 12 ? 'limited' : 'observed',
    valley_worker_instances: valley,
    peak_windows: peakWindows,
    hourly_worker_instances: normalizedHourly,
    rationale,
  }
}

function observedWorkerHours(buckets: AdminServiceStatusHistoryBucket[], hours: number, end: number): { workerHours: number; sampleHours: number } | null {
  const start = end - hours * 60 * 60 * 1000
  const samples = buckets.filter((bucket) => {
    const timestamp = Date.parse(bucket.bucket_start)
    return timestamp >= start && timestamp < end && bucket.sample_count > 0 && typeof bucket.average_worker_instances === 'number'
  })
  if (samples.length === 0) return null
  return {
    workerHours: roundHours(samples.reduce((sum, bucket) => sum + (bucket.average_worker_instances ?? 0), 0)),
    sampleHours: samples.length,
  }
}

function recommendWorkers(samples: AdminServiceStatusHistoryBucket[], baseline: number): number {
  if (samples.length === 0) return Math.max(0, baseline)
  const average = Math.max(...samples.map((sample) => sample.average_worker_instances ?? 0))
  const peak = Math.max(...samples.map((sample) => sample.peak_worker_instances ?? 0))
  const pressured = samples.some((sample) =>
    sample.status === 'congested'
    || sample.status === 'overloaded'
    || (sample.peak_queued ?? 0) > 0,
  )
  return Math.max(0, Math.ceil(Math.max(baseline, average, peak + (pressured ? 1 : 0))))
}

function hourlyPlanWindows(hourlyWorkers: number[], valley: number): ServiceStatusCostScheduleWindow[] {
  if (hourlyWorkers.length === 0) return []
  const windows: ServiceStatusCostScheduleWindow[] = []
  let start = 0
  for (let hour = 1; hour <= hourlyWorkers.length; hour += 1) {
    if (hour < hourlyWorkers.length && hourlyWorkers[hour] === hourlyWorkers[start]) continue
    if (hourlyWorkers[start] > valley) {
      windows.push({
        start: `${String(start).padStart(2, '0')}:00`,
        // HTML time inputs do not accept 24:00. Midnight is represented as
        // 00:00; workersAtMinute treats an end-of-day 00:00 as the boundary
        // at the next day rather than as an empty or full-day window.
        end: hour === 24 ? '00:00' : `${String(hour).padStart(2, '0')}:00`,
        worker_instances: hourlyWorkers[start],
      })
    }
    start = hour
  }
  return windows
}

function projectHour(value: string): number | null {
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return null
  const hour = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Shanghai', hour: '2-digit', hourCycle: 'h23' }).format(new Date(timestamp))
  const parsed = Number(hour)
  return Number.isInteger(parsed) && parsed >= 0 && parsed < 24 ? parsed : null
}

function workersAtMinute(windows: ServiceStatusCostScheduleWindow[], baseline: number, minute: number): number {
  return windows.reduce((workers, window) => {
    const start = parseTime(window.start)
    const end = parseTime(window.end)
    if (start === null || end === null || start === end) return workers
    const inWindow = end > start
      ? minute >= start && minute < end
      : minute >= start || minute < end
    return inWindow ? Math.max(workers, Math.max(baseline, window.worker_instances)) : workers
  }, baseline)
}

function parseTime(value: string): number | null {
  const match = /^(?:(?:[01]\d|2[0-3]):[0-5]\d|24:00)$/.exec(value)
  if (!match) return null
  const [hours, minutes] = value.split(':').map(Number)
  return hours * 60 + minutes
}

function roundHours(value: number): number {
  return Math.round(value * 100) / 100
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100
}
