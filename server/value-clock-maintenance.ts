import { createBackgroundWorker } from './background-worker-runtime'
import { hasDatabaseUrl, query, withTransaction } from './storage/postgres'
import { syncValueClockHistory } from './storage/value-clock-sync'

export const valueClockMaintenance = createBackgroundWorker({
  name: 'value_clock',
  intervalMs: 1_000,
  idleIntervalMs: 10_000,
  run: async () => {
    if (!hasDatabaseUrl() || !(await query('select 1 from value_clock_pending limit 1')).rowCount) return 0
    return withTransaction((client) => syncValueClockHistory(client, { limit: 25 }))
  },
})
