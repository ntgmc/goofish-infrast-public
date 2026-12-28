import { OPTIMIZE_JOB_HISTORY_RETENTION_MS } from '../optimize-job-config'
import { withTransaction, type QueryClient } from './postgres'

// Both normal job removal and release of dead-letter details must respect these owners.
export const SETTLED_JOB_SQL = `job.billing_json->>'status' is distinct from 'reserved'
  and not exists (select 1 from billing_reconciliation_cases where job_id = job.id and status = 'pending_review')
  and not exists (select 1 from user_balance_reservations where job_id = job.id
    and status <> case when job.status = 'succeeded' then 'consumed' else 'released' end)
  and not exists (select 1 from reward_consumptions where status = 'reserved'
    and (optimization_job_id = job.id or (reference_type = 'optimization_job' and reference_id = job.id)))
  and not exists (select 1 from entitlement_ledger where status = 'reserved'
    and reference_type = 'optimization_job' and reference_id = job.id)
  and not exists (select 1 from optimization_job_effects where job_id = job.id
    and coalesce(metadata_json->>'status', case when effect_type in ('workspace_schedule_result', 'cdk_schedule_generate')
      then 'applied' else 'pending' end) not in ('applied', 'released'))`

// Release replay chains from the last settled attempt back towards the original.
// A missing replay target cannot establish that settlement is complete.
const eligibleLetter = `job.retention_managed and job.status='dead_lettered'
  and coalesce(job.finished_at,job.updated_at) < now() - $1 * interval '1 millisecond'
  and letter.details_cleared_at is null and letter.status in ('discarded','resolved','replayed')
  and letter.resolved_at is not null and letter.resolved_at <= now() - interval '720 hours'
  and ${SETTLED_JOB_SQL}
  and ((letter.replayed_job_id is null and letter.status <> 'replayed' and letter.replay_count=0)
    or exists (select 1 from optimize_jobs job where job.id=letter.replayed_job_id
      and job.status in ('succeeded','failed','cancelled','dead_lettered') and ${SETTLED_JOB_SQL}
      and not exists (select 1 from optimization_dead_letters child where child.job_id=job.id and child.details_cleared_at is null)
      and (job.status <> 'dead_lettered' or exists (select 1 from optimization_dead_letters child where child.job_id=job.id))))`

const CLEAR_LETTER_DETAILS_SQL = `with eligible as materialized (
    select letter.id,job.id as job_id from optimization_dead_letters letter join optimize_jobs job on job.id=letter.job_id
    where letter.id=any($2::text[]) and ${eligibleLetter}
  ), cleared as (
    update optimize_jobs set payload_json='{}',result_json=null,result_in_history=false
    where id in (select job_id from eligible) returning id
  ) update optimization_dead_letters set details_cleared_at=clock_timestamp() where job_id in (select id from cleared)`

async function clearLetterDetails(client: QueryClient) {
  const candidates = await client.query<{ id: string }>(`with recursive frozen(id) as (
      select l.job_id from detail_retention_holds h join optimization_dead_letters l on l.id=h.letter_id
      union select l.replayed_job_id from frozen f join optimization_dead_letters l on l.job_id=f.id
        where l.replayed_job_id is not null
    ) select letter.id from optimization_dead_letters letter join optimize_jobs job on job.id=letter.job_id
    where ${eligibleLetter} and not exists (select 1 from frozen where frozen.id=job.id)
    order by letter.resolved_at,letter.id limit 100 for update of letter,job skip locked`, [OPTIMIZE_JOB_HISTORY_RETENTION_MS])
  if (!candidates.rows.length) return 0
  // Re-read dependencies after acquiring both locks. Keep the job, receipts, audit and independent history intact.
  const result = await client.query(CLEAR_LETTER_DETAILS_SQL, [OPTIMIZE_JOB_HISTORY_RETENTION_MS, candidates.rows.map(row => row.id)])
  return result.rowCount
}

export async function cleanupRetainedDetails() {
  return withTransaction(async client => {
    // Holds and the global switch take the exclusive lock. Take a fresh snapshot after waiting for them.
    const control = await client.query<{ enabled: boolean }>('select enabled from detail_retention_control where singleton for share')
    if (!control.rows[0]?.enabled) return null
    const quotes = await client.query(`with due as materialized (
      select id from metered_billing_quotes q where retention_managed and confirmed_at is null and admitted_job_id is null
        and expires_at <= now() - interval '168 hours'
        and not exists (select 1 from detail_retention_holds where quote_id=q.id)
      order by expires_at,id limit 100 for update skip locked
    ) delete from metered_billing_quotes where id in (select id from due)`)
    const events = await client.query(`with due as materialized (
      select id from inbox_profile_events e where retention_managed and details_cleared_at is null
        and processed_at is not null and processed_at <= now() - interval '2160 hours'
        and not exists (select 1 from detail_retention_holds where event_id=e.id)
      order by processed_at,id limit 100 for update skip locked
    ) update inbox_profile_events set before_json=null,after_json='{}',details_cleared_at=clock_timestamp()
      where id in (select id from due)`)
    return { quotes: quotes.rowCount, events: events.rowCount, letters: await clearLetterDetails(client) }
  })
}
