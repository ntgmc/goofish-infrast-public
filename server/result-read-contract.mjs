// Shared by runtime startup and the standalone recovery verifier. Never scan jobs during startup.
export const missingResultDependencies = `
  select 'optimization_job_result' as name where not exists (
    select 1 from pg_proc where oid=to_regprocedure('optimization_job_result(optimize_jobs)')
      and prorettype='jsonb'::regtype and not proretset and has_function_privilege(oid,'EXECUTE'))
  union all
  select 'preserve_job_result' where not exists (
    select 1 from pg_trigger where tgrelid='optimization_result_history'::regclass
      and tgname='preserve_job_result' and tgenabled in ('O','A') and tgtype=25
      and tgfoid=to_regprocedure('preserve_optimization_job_result()'))`
