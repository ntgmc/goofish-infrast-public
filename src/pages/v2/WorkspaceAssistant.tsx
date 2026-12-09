import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ExpandIcon, GenerateIcon, LoadingIcon } from '../../components/icons'
import { useInternalHref } from '../../components/InternalLink'
import { copy } from '../../copy'
import { formatPoints } from '../../lib/balance-contracts'
import { askWorkspaceAssistant, readWorkspaceAssistant } from '../../lib/workspace-assistant-client'
import { useSiteFeatures } from '../../lib/site-feature-context'
import { WORKSPACE_ASSISTANT_FEATURES } from '../../lib/site-features'
import { hasWorkspaceAssistantDelivery, workspaceAssistantRequestIdentity, workspaceAssistantRequestSchema, type WorkspaceAssistantReply, type WorkspaceAssistantRequest } from '../../lib/workspace-assistant'
import { Notice } from './components/WorkspaceUI'
import './workspace-assistant.css'

const text = copy.v2.workspaceAssistant

type Props = {
  task: WorkspaceAssistantRequest['task']
  title: string
  userId: string
  profileId: string
  description: string
  example?: string
  fixedQuestion?: string
  defaultOpen?: boolean
  visible?: boolean
  disabled?: boolean
  renderControls?: (busy: boolean) => ReactNode
  buildRequest: (question: string) => WorkspaceAssistantRequest
  renderReply: (reply: WorkspaceAssistantReply) => ReactNode
  onReply?: (reply: WorkspaceAssistantReply, requestId: string) => void
}

export default function WorkspaceAssistant(props: Props) {
  const { features, pauseNotices, grayFeatures } = useSiteFeatures()
  const feature = WORKSPACE_ASSISTANT_FEATURES[props.task]
  const pause = pauseNotices?.[feature]
  if (pause) {
    const badge = <span className="v2-feature-pause-badge">{copy.features.paused_title}</span>
    return props.fixedQuestion ? <section className="v2-workspace-assistant v2-assistant-inline"><header className="v2-assistant-heading"><AssistantTitle title={props.title} />{badge}</header><p className="v2-workspace-assistant-body">{pause}</p></section>
      : <details className="v2-workspace-assistant" open={props.defaultOpen}><summary className="v2-assistant-heading"><AssistantTitle title={props.title} />{badge}<ExpandIcon className="v2-assistant-chevron" size={16} aria-hidden="true" /></summary><p className="v2-workspace-assistant-body">{pause}</p></details>
  }
  return features[feature] ? <AssistantPanel key={`${props.userId}:${props.profileId}:${props.task}`} {...props} title={grayFeatures?.includes(feature) ? `${props.title} · ${copy.features.rollout.badge}` : props.title} /> : null
}

function AssistantTitle({ title, description }: { title: string; description?: string }) {
  return <><span className="v2-assistant-icon"><GenerateIcon size={18} aria-hidden="true" /></span><span className="v2-assistant-title"><strong>{title}</strong>{description && <small>{description}</small>}</span></>
}

function AssistantPanel({ task, title, userId, profileId, description, example, fixedQuestion, defaultOpen, visible, disabled, renderControls, buildRequest, renderReply, onReply }: Props) {
  const id = useId()
  const resolveHref = useInternalHref()
  const client = useQueryClient()
  const storageKey = `workspace-assistant-request:${userId}:${profileId}:${task}`
  const [submission, setSubmission] = useState<WorkspaceAssistantRequest | null>(() => {
    try { return workspaceAssistantRequestSchema.parse(JSON.parse(sessionStorage.getItem(storageKey) ?? 'null')) } catch { return null }
  })
  const [open, setOpen] = useState(Boolean(submission) || Boolean(defaultOpen))
  const [question, setQuestion] = useState<string | null>(null)
  const [clarification, setClarification] = useState<string | null | undefined>(null)
  const [error, setError] = useState<string | null>(null)
  const [posting, setPosting] = useState(false)
  const request = useRef<AbortController | null>(null)
  const queryKey = ['user', userId, profileId, 'workspace-assistant', task, submission?.request_id ?? null] as const
  const availability = useQuery({ queryKey, enabled: fixedQuestion ? visible !== false : open,
    queryFn: ({ signal }) => readWorkspaceAssistant(profileId, task, signal, submission?.request_id), staleTime: 0, refetchOnWindowFocus: 'always',
    refetchInterval: (query) => query.state.data?.request?.status === 'pending' ? 1500 : false })
  const state = availability.data
  const saved = state?.request
  const input = fixedQuestion ?? (question ?? saved?.request.question ?? submission?.question ?? '').trim()
  const original = saved?.request ?? submission
  const selectedClarification = clarification === null ? original?.task === 'comparison' ? original.clarification : undefined : clarification
  function prepareRequest(value: string): WorkspaceAssistantRequest {
    const draft = buildRequest(value)
    return draft.task === 'comparison' && selectedClarification ? { ...draft, clarification: selectedClarification } : draft
  }
  const matches = saved && workspaceAssistantRequestIdentity(prepareRequest(input)) === workspaceAssistantRequestIdentity(saved.request)
  const reply = matches ? saved?.reply : null
  const busy = posting || saved?.status === 'pending'
  const delivered = useRef(onReply)
  delivered.current = onReply
  useEffect(() => { if (reply && saved && !disabled) delivered.current?.(reply, saved.request_id) }, [reply, saved?.request_id, disabled])
  useEffect(() => () => request.current?.abort(), [])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!state?.available || !input || disabled || request.current) return
    const controller = new AbortController()
    request.current = controller
    setPosting(true)
    setError(null)
    const draft = prepareRequest(input)
    const body = { ...draft, request_id: !saved && submission && workspaceAssistantRequestIdentity(submission) === workspaceAssistantRequestIdentity(draft)
      ? submission.request_id ?? crypto.randomUUID() : crypto.randomUUID(), accepted_points: state.credits.charge ?? '0.00' }
    setSubmission(body)
    try { sessionStorage.setItem(storageKey, JSON.stringify(body)) } catch { /* The server still saves the request. */ }
    try {
      const result = await askWorkspaceAssistant(body, controller.signal)
      if (!controller.signal.aborted) {
        const key = ['user', userId, profileId, 'workspace-assistant', task, body.request_id]
        await client.cancelQueries({ queryKey: key, exact: true })
        if (!controller.signal.aborted) client.setQueryData(key, { ...result.state, request: result.request })
      }
    } catch (caught) {
      if (!controller.signal.aborted) setError(`${caught instanceof Error ? caught.message : text.failed} ${text.recovering}`)
    } finally {
      if (!controller.signal.aborted) {
        request.current = null
        setPosting(false)
        void client.invalidateQueries({ predicate: ({ queryKey: key }) => key[0] === 'user' && key[1] === userId && ['workspace-assistant', 'schedule-explanation', 'balance'].includes(String(key[3])) })
      }
    }
  }

  const reason = state?.reason
  const showBalance = reason === 'balance' || reason === 'debt'
  const action = fixedQuestion ? text.summarize : text.ask
  const actionLabel = state?.credits.charge && state.credits.charge !== '0.00' ? copy.balance.paid_action(action, formatPoints(state.credits.charge)) : action
  const content = <div className="v2-workspace-assistant-body">
    {renderControls?.(busy)}
    <form className="v2-workspace-assistant-form" onSubmit={submit} aria-describedby={id}>
      {!fixedQuestion && <div className="v2-field"><span><label htmlFor={`${id}-question`}>{text.question}</label></span><textarea id={`${id}-question`} className="v2-input" rows={2} maxLength={300} required value={question ?? saved?.request.question ?? submission?.question ?? ''} placeholder={example} disabled={busy} onChange={(event) => { setQuestion(event.currentTarget.value); setClarification(undefined); setError(null) }} /></div>}
      {selectedClarification && <div className="v2-actions"><p>{text.clarificationSelected(selectedClarification)}</p><button type="button" className="v2-text-button" disabled={busy} onClick={() => setClarification(undefined)}>{text.clearClarification}</button></div>}
      <div className="v2-assistant-footer">
        <div id={id} className="v2-workspace-assistant-status" aria-live="polite">
          {availability.isLoading ? <p>{text.loading}</p> : availability.isError ? <p>{text.failed}</p> : <>
            {reason && !(reason === 'busy' && saved?.status === 'pending') && <p>{text.unavailable[reason]}</p>}
            {state?.credits.price && <p>{text.pointsAvailable(formatPoints(state.credits.available))}</p>}
            {state?.available && state.provider && <p className="v2-assistant-disclosure">{fixedQuestion ? text.summaryDisclosure(state.provider) : text.disclosure(state.provider)}</p>}
          </>}
          {(availability.isError || (reason === 'busy' && saved?.status !== 'pending') || reason === 'pricing_changed' || showBalance) && <div className="v2-assistant-recovery">
            <button type="button" className="v2-text-button" onClick={() => void availability.refetch()}>{copy.v2.retry}</button>
            {showBalance && <a className="v2-text-button" href={resolveHref('/tool/balance')}>{copy.balance.go_to_points}</a>}
          </div>}
        </div>
        <button type="submit" className={reply ? 'v2-button v2-button-secondary' : 'v2-button v2-button-primary'} disabled={disabled || busy || !input || !state?.available || availability.isError} aria-busy={busy}>
          {busy && <LoadingIcon size={16} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />}{busy ? text.asking : actionLabel}
        </button>
      </div>
    </form>
    {(!saved || saved.status === 'pending') && <Notice error>{error}</Notice>}
    {saved?.status === 'pending' && <p role="status">{text.asking}</p>}
    {saved?.status === 'failed' && !saved.reply && <Notice error>{text.failedNoCharge}</Notice>}
    {saved?.reply && !matches && question === null && <Notice>{text.contextChanged}</Notice>}
    {reply && <div className="v2-workspace-assistant-result" aria-live="polite">{renderReply(reply)}{'status' in reply && reply.status === 'clarify' && reply.choices && <div className="v2-actions">{reply.choices.map((choice) => <button type="button" className="v2-button v2-button-secondary" key={choice} onClick={() => setClarification(choice)}>{choice}</button>)}</div>}{!hasWorkspaceAssistantDelivery(reply) && <p>{text.noCharge}</p>}</div>}
  </div>
  const heading = <AssistantTitle title={title} description={description} />
  return fixedQuestion ? <section className="v2-workspace-assistant v2-assistant-inline" aria-label={title}>
    <header className="v2-assistant-heading">{heading}</header>{content}
  </section> : <details className="v2-workspace-assistant" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary className="v2-assistant-heading">{heading}<ExpandIcon className="v2-assistant-chevron" size={16} aria-hidden="true" /></summary>{content}
  </details>
}
