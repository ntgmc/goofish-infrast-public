const DEFAULT_PROCESS_SHUTDOWN_DEADLINE_MS = 65_000
const FORCED_PROCESS_SHUTDOWN_DEADLINE_MS = 1_000

export function resolveProcessShutdownDeadlineMs(
  environment: Partial<Pick<NodeJS.ProcessEnv, 'PROCESS_SHUTDOWN_DEADLINE_MS'>> = process.env,
): number {
  const rawValue = environment.PROCESS_SHUTDOWN_DEADLINE_MS?.trim()
  if (!rawValue) return DEFAULT_PROCESS_SHUTDOWN_DEADLINE_MS
  const configured = Number(rawValue)
  if (!Number.isSafeInteger(configured) || configured < 5_000 || configured > 300_000) {
    throw new Error('PROCESS_SHUTDOWN_DEADLINE_MS must be an integer between 5000 and 300000')
  }
  return configured
}

export const WORKER_RELEASE_BUDGET_MS = 15_000
const WORKER_CLOSE_BUDGET_MS = 5_000

export function resolveWorkerShutdownGraceMs(environment: NodeJS.ProcessEnv = process.env): number {
  const maximum = resolveProcessShutdownDeadlineMs(environment) - WORKER_RELEASE_BUDGET_MS - WORKER_CLOSE_BUDGET_MS
  if (maximum < 0) throw new Error('PROCESS_SHUTDOWN_DEADLINE_MS must allow 20000 ms for worker release and shutdown')
  const configured = environment.OPTIMIZE_SHUTDOWN_GRACE_MS?.trim()
  if (!configured) return Math.min(60_000, maximum)
  const grace = Number(configured)
  if (!Number.isSafeInteger(grace) || grace < 0 || grace > maximum) {
    throw new Error(`OPTIMIZE_SHUTDOWN_GRACE_MS must be an integer between 0 and ${maximum}`)
  }
  return grace
}

export function scheduleProcessHardExit(
  forced: boolean,
  exit: (code: number) => never = process.exit,
): () => void {
  const delayMs = forced ? FORCED_PROCESS_SHUTDOWN_DEADLINE_MS : resolveProcessShutdownDeadlineMs()
  const timer = setTimeout(() => exit(1), delayMs)
  timer.unref?.()
  return () => clearTimeout(timer)
}
