import type { QueryResultRow } from 'pg'
import { withTransaction, type QueryClient } from './postgres'

export const MAX_PERSONAL_DATA_EXPORT_BYTES = 16 * 1024 * 1024
export class ExportTooLarge extends Error {}

export async function withPersonalDataSnapshot<T>(userId: string, signal: AbortSignal, work: (read: QueryClient['query']) => Promise<T>, includeFeedback = true) {
  const deadline = Date.now() + 30_000
  return withTransaction(async client => {
    await client.query('set transaction isolation level repeatable read read only')
    signal.throwIfAborted()
    if (includeFeedback) {
      const images = await client.query(`select 1 from user_feedback where user_id=$1
        having sum(4 * ((octet_length(image_data) + 2) / 3)) > $2`, [userId, MAX_PERSONAL_DATA_EXPORT_BYTES])
      if (images.rowCount) throw new ExportTooLarge()
    }

    // Allow for database fields removed by the final feature projection. Never buffer an unbounded result set.
    let remaining = 2 * MAX_PERSONAL_DATA_EXPORT_BYTES
    let pending: Promise<unknown> = Promise.resolve()
    let open = true
    const read: QueryClient['query'] = <Row extends QueryResultRow>(sql: string, values: unknown[] = []) => {
      const next = pending.then(async () => {
        if (!open) throw new Error('Personal export closed')
        signal.throwIfAborted()
        // Only internal, single SELECT statements belong in the cursor. All user data stays in bind parameters.
        if (!/^\s*select\b/i.test(sql) || sql.includes(';') || !values.length) {
          throw new Error('Personal export requires a single parameterized SELECT')
        }
        const declaration = `declare personal_export no scroll cursor for ${sql}`
        await client.query(declaration, values)
        const rows: Row[] = []
        for (;;) {
          signal.throwIfAborted()
          if (!open || Date.now() >= deadline) throw new Error('Personal export deadline exceeded')
          const page = await client.query<Row>('fetch forward 16 from personal_export')
          for (const row of page.rows) {
            remaining -= Buffer.byteLength(JSON.stringify(row))
            if (remaining < 0) throw new ExportTooLarge()
            rows.push(row)
          }
          if (page.rows.length < 16) {
            await client.query('close personal_export')
            return { ...page, rows, rowCount: rows.length }
          }
        }
      })
      pending = next
      return next
    }
    try { return await work(read) }
    finally { open = false }
  })
}
