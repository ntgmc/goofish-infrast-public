import { useEffect, useMemo, useRef, useState } from 'react'
import { canonicalJson } from '../../../lib/crypto'
import { CONFIG_PRESETS } from '../../../lib/config'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { copy } from '../../../copy'
import { aiPromptSampleSchema, type AiPromptPreparedSample, type AiPromptSample, type AiPromptTask, type AiPromptTrial, type AiPromptTrialAccount } from '../../../lib/ai-prompts'
import type { ScheduleExplanationState } from '../../../lib/schedule-explanation'
import { adminApiJson } from '../../../lib/admin-api-client'
import { useAdminPanelQuery } from '../../../lib/admin-panel-query'
import { useSiteFeatures } from '../../../lib/site-feature-context'
import { WORKSPACE_ASSISTANT_FEATURES } from '../../../lib/site-features'
import { formatPoints } from '../../../lib/balance-contracts'
import { ApiError } from '../../../lib/api-client'
import { inputClassName } from '../shared/helpers'
import AiPromptTrialResult from './AiPromptTrialResult'

const text = copy.aiPrompts
const requestExamples = {
  comparison: { question: '比较当前布局下优先龙门币和库存平衡两种方案', config: CONFIG_PRESETS['243'], context: { layout: '2-4-3', schedule: 'maa' } },
  cultivation: { question: '优先考虑材料缺口少的候选', candidates: [{ key: 'candidate-1', title: '测试候选一', facts: ['材料尚有缺口，请核对后培养'] }] },
  changes: { question: '提炼需要处理的变化', candidates: [{ key: 'change-1', title: '测试变化一', facts: ['本次刷新后一个培养目标已满足'] }] },
}
type RunRequest = { action: 'run'; sample: AiPromptSample; prompt: string; request_id: string; input_hash: string; accepted_points: string }
type TrialResponse = { trial: AiPromptTrial | null; state: ScheduleExplanationState }

export default function AiPromptTrialPanel({ task, prompt }: { task: AiPromptTask; prompt: string }) {
  const features = useSiteFeatures()
  const client = useQueryClient()
  const accessKey = JSON.stringify(features.access)
  useEffect(() => () => {
    const names = [`ai-prompt-account:${features.userId}:${accessKey}`, `ai-prompt-trial:${features.userId}:${accessKey}`]
    const predicate = ({ queryKey }: { queryKey: readonly unknown[] }) => queryKey[0] === 'admin' && queryKey.some((part) =>
      typeof part === 'string' && names.includes(part))
    void client.cancelQueries({ predicate })
    client.removeQueries({ predicate })
  }, [client, features.userId, accessKey])
  if (features.status === 'error') return <div role="alert" className="tool-alert tool-alert--error"><p>{text.unavailable}</p><button type="button" className="tool-secondary-action mt-3" onClick={features.retry}>{text.refresh}</button></div>
  if (features.status !== 'ready') return <p role="status">{text.loading}</p>
  if (!features.userId) return <section className="ai-prompt-trial"><h3>{text.trial_title}</h3><p>{text.login_help}</p><a className="tool-secondary-action" href="/login" target="_blank" rel="noopener noreferrer">{text.login}</a></section>
  const required = ['login', 'v2', 'profiles', task === 'schedule_explanation' ? 'ai_schedule_explanation' : WORKSPACE_ASSISTANT_FEATURES[task], ...(task === 'schedule_explanation' ? ['schedule_generation' as const] : [])] as const
  if (required.some((feature) => features.access?.[feature] === false)) return <p role="status">{copy.features.rollout.denied_body}</p>
  if (features.features?.login === false || features.features?.v2 === false || features.features?.profiles === false) return <p role="status">{text.unavailable}</p>
  return <TrialPanel key={`${features.userId}:${task}:${accessKey}`} userId={features.userId} accessKey={accessKey} task={task} prompt={prompt} />
}

function TrialPanel({ userId, accessKey, task, prompt }: { userId: string; accessKey: string; task: AiPromptTask; prompt: string }) {
  const [profileId, setProfileId] = useState('')
  const [resultId, setResultId] = useState('')
  const [requestText, setRequestText] = useState(task === 'schedule_explanation' ? '' : JSON.stringify(requestExamples[task], null, 2))
  const [error, setError] = useState<string | null>(null)
  const [previous, setPrevious] = useState<AiPromptTrial | null>(null)
  const storageKey = `ai-prompt-trial:${userId}:${task}`
  const [requestId, setRequestId] = useState<string | null>(() => { try { return sessionStorage.getItem(storageKey) } catch { return null } })
  const [submission, setSubmission] = useState<RunRequest | null>(null)
  const [refreshVersion, setRefreshVersion] = useState(0)
  const sample = useMemo(() => {
    try {
      return aiPromptSampleSchema.parse(task === 'schedule_explanation' ? { task, profile_id: profileId, result_id: resultId }
        : { ...JSON.parse(requestText), task, profile_id: profileId })
    } catch { return null }
  }, [task, profileId, resultId, requestText])
  const sampleKey = sample ? canonicalJson(sample) : null
  const active = useRef(true)
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])
  const account = useAdminPanelQuery<AiPromptTrialAccount>(`ai-prompt-account:${userId}:${accessKey}`,  `/api/admin/ai-prompt-trial${profileId ? `?${new URLSearchParams({ profile_id: profileId })}` : ''}`, true, { staleTime: 0, refetchOnWindowFocus: 'always' })
  const prepare = useMutation({ mutationFn: (sample: AiPromptSample) => adminApiJson<AiPromptPreparedSample>('/api/admin/ai-prompt-trial', { method: 'POST', json: { action: 'prepare', sample } }), retry: false })
  const forgetRequest = () => { setRequestId(null); setSubmission(null); try { sessionStorage.removeItem(storageKey) } catch { /* No persisted request to clear. */ } }
  const run = useMutation({ mutationFn: (body: RunRequest) => adminApiJson<TrialResponse>('/api/admin/ai-prompt-trial', { method: 'POST', json: body, timeoutMs: 105000 }), retry: false,
    onSuccess: (response) => { if (active.current && !response.trial) forgetRequest() } })
  const trial = useAdminPanelQuery<TrialResponse>(`ai-prompt-trial:${userId}:${accessKey}`,  `/api/admin/ai-prompt-trial?${new URLSearchParams({ id: requestId ?? '' })}`, Boolean(requestId) && !run.isPending,
    { staleTime: 0, refetchOnWindowFocus: 'always' })
  const denied = [trial.error, run.error, prepare.error].some((cause) => cause instanceof ApiError && cause.status === 403)
  const current = denied ? undefined : trial.data?.trial
  const prepared = prepare.data?.user_id === userId && canonicalJson(prepare.data.sample) === sampleKey ? prepare.data : null
  const state = trial.data?.state ?? run.data?.state ?? prepared?.state
  const busy = run.isPending || current?.item.status === 'pending'
  const unresolved = Boolean(requestId) && !current && (Boolean(submission) || !(trial.error instanceof ApiError && trial.error.status === 404))
  const remember = (id: string) => { setRequestId(id); try { sessionStorage.setItem(storageKey, id) } catch { /* The current page still keeps the request ID. */ } }
  useEffect(() => {
    setError(null)
    if (!sample) { prepare.reset(); return }
    let cancelled = false
    const previousHash = prepare.data?.input_hash ?? current?.item.generation_context?.input_hash
    const timer = window.setTimeout(() => prepare.mutate(sample, { onSuccess: (fixed) => {
      if (cancelled || !active.current) return
      if (previousHash && previousHash !== fixed.input_hash) { setPrevious(null); if (!unresolved) forgetRequest() }
      run.reset()
    } }), 300)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [sampleKey, refreshVersion])
  const start = () => {
    if (!prepared || !state?.available) return
    if (current?.item.status === 'succeeded') setPrevious(current)
    const body: RunRequest = { action: 'run', sample: prepared.sample, prompt, request_id: crypto.randomUUID(), input_hash: prepared.input_hash, accepted_points: state.credits.charge }
    remember(body.request_id); setSubmission(body); setError(null); run.mutate(body)
  }
  const changeProfile = (value: string) => { setProfileId(value); setResultId(''); prepare.reset(); setError(null) }
  const failure = error ?? (prepare.error instanceof Error ? prepare.error.message : profileId && task !== 'schedule_explanation' && !sample ? text.sample_invalid : null) ?? (current?.item.status !== 'succeeded' && run.error instanceof Error ? run.error.message : null)
  if (account.data?.user.id !== userId || account.error || denied) return <section className="ai-prompt-trial space-y-3"><h3>{text.trial_title}</h3><p role={account.error || denied ? 'alert' : 'status'}>{account.error?.message ?? (denied ? text.unavailable : text.loading)}</p><button type="button" className="tool-secondary-action" onClick={() => void account.refetch()}>{text.refresh}</button><a className="tool-secondary-action" href="/login" target="_blank" rel="noopener noreferrer">{text.login}</a></section>
  return <section className="ai-prompt-trial space-y-4" aria-labelledby="ai-prompt-trial-title">
    <header><h3 id="ai-prompt-trial-title" className="text-base font-semibold">{text.trial_title}</h3><p className="mt-2 text-sm leading-6">{text.trial_help}</p></header>
    {account.data?.user.id === userId && <p className="text-sm break-words">{text.account}：{account.data.user.email} · {userId}</p>}
    <form aria-label={text.prepare} onSubmit={(event) => event.preventDefault()} className="space-y-4">
      <div className="admin-settings-fields"><div><label htmlFor="ai-trial-profile" className="mb-2 block text-sm">{text.profile}</label><select id="ai-trial-profile" name="profile" value={profileId} disabled={busy} required onChange={(event) => changeProfile(event.currentTarget.value)} className={inputClassName(false)}><option value="">{text.profile_placeholder}</option>{account.data?.user.id === userId && account.data.profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name}</option>)}</select></div>
        {task === 'schedule_explanation' && <div><label htmlFor="ai-trial-result" className="mb-2 block text-sm">{text.result}</label><select id="ai-trial-result" name="result" value={resultId} disabled={busy || !profileId} required onChange={(event) => setResultId(event.currentTarget.value)} className={inputClassName(false)}><option value="">{text.result_placeholder}</option>{account.data?.results.map((result) => <option key={result.id} value={result.id}>{result.name}</option>)}</select><p className="mt-2 text-sm text-ink-secondary">{text.result_help}</p></div>}</div>
      {task !== 'schedule_explanation' && <div><label htmlFor="ai-trial-request" className="mb-2 block text-sm">{text.request}</label><textarea id="ai-trial-request" name="request" rows={7} maxLength={12000} value={requestText} disabled={busy} onChange={(event) => setRequestText(event.currentTarget.value)} aria-describedby="ai-trial-request-help" className={`${inputClassName(false)} ai-prompt-editor`} /><p id="ai-trial-request-help" className="mt-2 text-sm text-ink-secondary">{text.request_help}</p></div>}
      <div className="ai-prompt-actions">{prepare.isPending && <p role="status">{text.preparing}</p>}<button type="button" className="tool-secondary-action" disabled={busy || prepare.isPending} onClick={() => { void account.refetch(); setRefreshVersion((value) => value + 1) }}>{text.refresh}</button></div>
    </form>
    {prepared && <div className="space-y-3"><p role="status" className="text-sm">{text.prepared}</p><details><summary>{text.input}</summary><pre className="ai-prompt-input mt-3" tabIndex={0}>{JSON.stringify(JSON.parse(prepared.content), null, 2)}</pre></details>
      {state && <p className="text-sm">{text.balance(formatPoints(state.credits.available))}</p>}
      {!state?.available && !busy && <p role="status" className="text-sm">{state?.reason ? copy.scheduleExplanation.reason[state.reason] : text.unavailable}</p>}
      <button type="button" className="tool-primary-action" disabled={busy || unresolved || !state?.available || !prompt.trim()} onClick={start}>{run.isPending ? text.running : text.paid_run(current ? text.rerun : text.run, formatPoints(state?.credits.charge ?? '0.00'))}</button>
    </div>}
    {failure && <p role="alert" className="tool-alert tool-alert--error">{failure}</p>}
    {requestId && <div className="ai-prompt-actions"><p role="status" className="text-sm">{busy ? text.pending : trial.error ? trial.error.message : run.error ? text.recovery_help : ''}</p><button type="button" className="tool-secondary-action" disabled={run.isPending} onClick={() => void trial.refetch()}>{text.recover}</button>
      {trial.error instanceof ApiError && trial.error.status === 404 && submission && <button type="button" className="tool-secondary-action" disabled={run.isPending} onClick={() => run.mutate(submission)}>{copy.scheduleExplanation.retry}</button>}</div>}
    {(previous || current) && <div className="ai-prompt-comparison"><AiPromptTrialResult trial={previous} title={text.previous} /><AiPromptTrialResult trial={current ?? null} title={text.current} /></div>}
  </section>
}
