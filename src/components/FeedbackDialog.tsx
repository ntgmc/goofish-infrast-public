import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ScrollArea } from './ui/scroll-area'
import { SuccessIcon as Check, AddImageIcon as ImagePlus, FeedbackIcon as MessageSquare, RemoveIcon as X } from './icons'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { usePrivateQueryScope } from '../lib/private-query-scope'
import { useTaskDraft } from '../lib/task-drafts'
import { copy } from '../copy'
import { apiJson, getApiErrorMessage } from '../lib/api-client'
import { FEEDBACK_CATEGORIES, FEEDBACK_IMAGE_TYPES, FEEDBACK_MESSAGE_MAX_LENGTH, type FeedbackCategory, type OptimizationFailureFeedbackState } from '../lib/feedback-contracts'
import { prepareFeedbackImage } from '../lib/feedback-image'
import { Dialog, DialogContent, DialogTitle } from './ui/dialog'
import { Tabs } from './ui/tabs'
import FeedbackHistory from './FeedbackHistory'
import FeedbackImage from './FeedbackImage'
import './FeedbackDialog.css'
import { useSiteFeatures } from '../lib/site-feature-context'

type FeedbackButtonProps = { iconOnly?: boolean; className?: string; profileId?: string; failureJobId?: string }
export default function FeedbackButton(props: FeedbackButtonProps) {
  const { access } = useSiteFeatures()
  return access?.support === false ? null : <AvailableFeedbackButton {...props} />
}

function AvailableFeedbackButton({ iconOnly = false, className = 'tool-secondary-action', profileId, failureJobId }: FeedbackButtonProps) {
  const text = copy.feedback
  const client = useQueryClient()
  const owner = usePrivateQueryScope('user')
  const failureKey = [...owner.key, 'feedback', 'optimization-job', failureJobId]
  const failureQuery = useQuery({ queryKey: failureKey, enabled: owner.enabled && Boolean(failureJobId),
    queryFn: ({ signal }) => apiJson<OptimizationFailureFeedbackState>(`/api/user/feedback?job_id=${encodeURIComponent(failureJobId!)}`, { signal, fallbackMessage: text.loadFailed }) })
  const failureRequest = useRef<AbortController | null>(null)
  useEffect(() => () => { failureRequest.current?.abort() }, [])
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const returnFocus = useRef<HTMLElement | null>(null)
  const categoryInput = useRef<HTMLSelectElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const imageButton = useRef<HTMLButtonElement>(null)
  const form = useRef<HTMLFormElement>(null)
  const errorNotice = useRef<HTMLParagraphElement>(null)
  const successClose = useRef<HTMLButtonElement>(null)
  const focusAfterImage = useRef(false)
  const [open, setOpen] = useState(false)
  const draftKey = `feedback:${owner.identity ?? 'guest'}:${profileId ?? 'none'}`
  const [category, setCategory] = useTaskDraft<FeedbackCategory>(`${draftKey}:category`, 'schedule')
  const [message, setMessage] = useTaskDraft(`${draftKey}:message`, '')
  const [attachProfile, setAttachProfile] = useTaskDraft(`${draftKey}:profile`, false)
  const [resultId, setResultId] = useTaskDraft(`${draftKey}:result`, '')
  const [jobId, setJobId] = useTaskDraft(`${draftKey}:job`, '')
  const [attachment, setAttachment] = useTaskDraft<(Awaited<ReturnType<typeof prepareFeedbackImage>> & { name: string }) | null>(`${draftKey}:image`, null)
  const [processing, setProcessing] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState(false)
  const [view, setView] = useState<'new' | 'history'>('new')
  const [feedbackId, setFeedbackId] = useState<string | null>(null)
  const [historyBusy, setHistoryBusy] = useState(false)
  const [historyHasDraft, setHistoryHasDraft] = useState(false)
  const busy = processing || submitting || historyBusy
  const attachSchedule = category === 'schedule'
  const hasDraft = Boolean(message.trim() || attachment || attachProfile || resultId.trim() || jobId.trim())

  useEffect(() => {
    if (failureJobId) return
    const button = trigger.current
    function openHistory(event?: Event) {
      const requestedId = event instanceof CustomEvent ? event.detail as string : new URLSearchParams(window.location.search).get('feedback')
      if (!requestedId || requestedId !== 'new' && requestedId !== 'history' && !/^[0-9a-f-]{36}$/i.test(requestedId)) return
      returnFocus.current = event && document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null
      setFeedbackId(requestedId === 'new' || requestedId === 'history' ? null : requestedId)
      setSuccess(false)
      setError(null)
      setView(requestedId === 'new' ? 'new' : 'history')
      setOpen(true)
    }
    button?.addEventListener('goofish:open-feedback', openHistory)
    if (document.querySelector('.feedback-trigger') === button) openHistory()
    return () => button?.removeEventListener('goofish:open-feedback', openHistory)
  }, [failureJobId])

  useEffect(() => {
    if (!open) return
    if (busy) form.current?.focus()
    else if (success) successClose.current?.focus()
    else if (error) errorNotice.current?.focus()
    else if (focusAfterImage.current) imageButton.current?.focus()
    if (!busy) focusAfterImage.current = false
  }, [open, busy, success, error])

  async function selectImage(file?: File) {
    if (!file || busy) return
    setError(null)
    setProcessing(true)
    focusAfterImage.current = true
    try { setAttachment({ ...await prepareFeedbackImage(file), name: file.name }) }
    catch (caught) { setError(getApiErrorMessage(caught, text.imageProcessingFailed)) }
    finally { setProcessing(false) }
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    if (!message.trim()) { setError(text.messageRequired); return }
    setSubmitting(true)
    setError(null)
    try {
      const context = { ...(attachProfile && profileId ? { profile_id: profileId } : {}), ...(attachSchedule && resultId.trim() ? { result_id: resultId.trim() } : {}), ...(attachSchedule && jobId.trim() ? { job_id: jobId.trim() } : {}) }
      const created = await apiJson<{ id: string }>('/api/user/feedback', { method: 'POST', json: { category, message: message.trim(), ...(Object.keys(context).length ? { context } : {}), ...(attachment ? { image: attachment.image } : {}) }, fallbackMessage: text.submitFailed })
      void client.invalidateQueries({ queryKey: [...owner.key, 'feedback'] })
      setFeedbackId(created.id)
      setSuccess(true)
      setMessage('')
      setAttachment(null)
      setAttachProfile(false); setResultId(''); setJobId('')
    } catch (caught) { setError(getApiErrorMessage(caught, text.submitFailed)) }
    finally { setSubmitting(false) }
  }

  async function openFailureFeedback() {
    if (busy || !failureJobId) return
    setError(null)
    const status = failureQuery.data ?? (await failureQuery.refetch()).data
    if (!status || !status.id && !status.can_submit) return
    let targetId = status.id
    if (!targetId) {
      const request = new AbortController()
      failureRequest.current = request
      setSubmitting(true)
      try {
        const created = await apiJson<{ id: string }>('/api/user/feedback', { method: 'POST', json: { failed_job_id: failureJobId }, signal: request.signal, fallbackMessage: text.submitFailed })
        if (request.signal.aborted) return
        targetId = created.id
        client.setQueryData(failureKey, { id: targetId, can_submit: true } satisfies OptimizationFailureFeedbackState)
        void client.invalidateQueries({ queryKey: [...owner.key, 'feedback'] })
      } catch (caught) {
        if (!request.signal.aborted) setError(getApiErrorMessage(caught, text.submitFailed))
        return
      } finally { if (!request.signal.aborted) setSubmitting(false) }
    }
    setFeedbackId(targetId)
    setSuccess(false)
    setView('history')
    setOpen(true)
  }

  if (failureJobId && (!owner.enabled || failureQuery.isPending || failureQuery.data && !failureQuery.data.can_submit && !failureQuery.data.id)) return null
  const triggerLabel = failureJobId ? submitting ? text.submitting : failureQuery.data?.id ? text.viewFailure : text.reportFailure : text.title
  return <>
    <button ref={trigger} type="button" className={`${className}${failureJobId ? '' : ' feedback-trigger'}${iconOnly ? ' feedback-trigger-icon' : ''}`} aria-label={triggerLabel}
      aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? `${id}-dialog` : undefined} title={iconOnly ? triggerLabel : undefined}
      disabled={Boolean(failureJobId && (busy || failureQuery.isFetching))} aria-busy={failureJobId ? submitting || failureQuery.isFetching : undefined}
      onClick={() => { returnFocus.current = null; if (failureJobId) { void openFailureFeedback(); return } setSuccess(false); setError(null); setView('new'); setOpen(true) }}>
      <MessageSquare size={18} aria-hidden="true" />{!iconOnly && <span>{triggerLabel}</span>}
    </button>
    {failureJobId && !open && (error || failureQuery.isError) && <p role="alert" className="w-full text-sm text-error">{error ?? text.loadFailed}</p>}
    <Dialog open={open} onOpenChange={(next) => { if (!busy) setOpen(next) }}>
      <DialogContent id={`${id}-dialog`} className="feedback-dialog v2-modal" aria-describedby={undefined}
        preventOutsideDismiss={busy || view === 'new' && !success && hasDraft || historyHasDraft}
        onPaste={(event) => {
          if (view !== 'new' || success) return
          const file = Array.from(event.clipboardData.items).find((item) => item.kind === 'file' && item.type.startsWith('image/'))?.getAsFile()
          if (!file) return
          event.preventDefault()
          void selectImage(file)
        }}
        onOpenAutoFocus={(event) => { if (view === 'new') { event.preventDefault(); categoryInput.current?.focus() } }}
        onCloseAutoFocus={(event) => { event.preventDefault(); (returnFocus.current?.isConnected ? returnFocus.current : trigger.current)?.focus() }}
        {...(busy ? { showCloseButton: false as const } : { showCloseButton: true as const, closeLabel: text.close })}>
        <div className="feedback-dialog-header v2-modal-heading">
          <DialogTitle>{text.title}</DialogTitle>
        </div>
        <Tabs.Root className="v2-modal-content feedback-workspace" value={view} onValueChange={(value) => { if (value === 'history') setFeedbackId(null); setView(value as typeof view) }}>
          <Tabs.List className="feedback-tabs" aria-label={text.title}>
            <Tabs.Trigger value="new" className="feedback-tab" disabled={busy}>{text.newFeedback}</Tabs.Trigger>
            <Tabs.Trigger value="history" className="feedback-tab" disabled={busy}>{text.myFeedback}</Tabs.Trigger>
          </Tabs.List>
          <Tabs.Content value="history" className="feedback-tab-panel"><FeedbackScrollArea><FeedbackHistory key={feedbackId ?? 'list'} initialId={feedbackId} onBusyChange={setHistoryBusy} onDraftChange={setHistoryHasDraft} /></FeedbackScrollArea></Tabs.Content>
          <Tabs.Content value="new" className="feedback-tab-panel">
        <FeedbackScrollArea>{success ? <div className="feedback-submitted">
          <p role="status" className="feedback-success"><Check size={20} aria-hidden="true" />{text.submitted}</p>
          <div className="feedback-success-actions"><button ref={successClose} type="button" className="feedback-action feedback-action-primary" onClick={() => setOpen(false)}>{text.close}</button>
          <button type="button" className="feedback-action" onClick={() => setView('history')}>{text.viewSubmitted}</button></div>
        </div> : <form id={`${id}-form`} ref={form} tabIndex={-1} aria-busy={busy} onSubmit={submit} className="feedback-form">
          <label className="feedback-label"><span>{text.category}</span><select ref={categoryInput} className="tool-field feedback-field" value={category} disabled={busy} onChange={(event) => setCategory(event.target.value as FeedbackCategory)}>{FEEDBACK_CATEGORIES.map((value) => <option key={value} value={value}>{text.categories[value]}</option>)}</select></label>
          <div>
            <div className="feedback-label"><label htmlFor={`${id}-message`}>{text.message}</label><textarea id={`${id}-message`} className="tool-field feedback-field" rows={5} required maxLength={FEEDBACK_MESSAGE_MAX_LENGTH} value={message} disabled={busy} placeholder={text.placeholder} aria-describedby={`${id}-message-hint`} onChange={(event) => setMessage(event.target.value)} /></div>
            <div className="feedback-message-meta"><p id={`${id}-message-hint`}>{text.messageHint}</p><span className="feedback-count" aria-label={`${text.characterCount} ${message.length}/${FEEDBACK_MESSAGE_MAX_LENGTH}`}>{message.length}/{FEEDBACK_MESSAGE_MAX_LENGTH}</span></div>
          </div>
          {(profileId || attachSchedule) && <details className="feedback-context"><summary>{text.context}</summary><div className="feedback-context-body">
            {profileId && <label className="feedback-profile"><input type="checkbox" checked={attachProfile} disabled={busy} onChange={(event) => setAttachProfile(event.target.checked)} />{text.attachProfile}</label>}
            {attachSchedule && <div className="feedback-context-fields">
              <label className="feedback-label"><span>{text.resultId}</span><input className="tool-field feedback-field" maxLength={120} value={resultId} disabled={busy} onChange={(event) => setResultId(event.target.value)} /></label>
              <label className="feedback-label"><span>{text.jobId}</span><input className="tool-field feedback-field" maxLength={120} value={jobId} disabled={busy} onChange={(event) => setJobId(event.target.value)} /></label>
            </div>}
          </div></details>}
          <div className="feedback-label">
            <span id={`${id}-image-label`}>{text.image}</span>
            <input ref={fileInput} type="file" hidden accept={FEEDBACK_IMAGE_TYPES.join(',')} disabled={busy} aria-label={text.image}
              onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; void selectImage(file) }} />
            <button ref={imageButton} type="button" className="feedback-action feedback-image-picker" disabled={busy}
              aria-label={attachment ? text.replaceImage : text.chooseImage} aria-describedby={`${id}-image-hint ${id}-image-name`}
              onClick={() => fileInput.current?.click()}>
              <ImagePlus size={24} aria-hidden="true" />
              <span className="feedback-image-prompt"><strong>{attachment ? text.replaceImage : text.chooseImage}</strong>
                <span id={`${id}-image-name`} className="feedback-image-name" title={attachment?.name}>{attachment?.name ?? text.pasteImageHint}</span>
              </span>
            </button>
            <p id={`${id}-image-hint`} className="feedback-hint">{text.imageHint}</p>
            {processing && <p role="status" aria-busy="true" className="tool-loading-status feedback-hint">{text.processingImage}</p>}
            {attachment && <div className="feedback-image-preview">
              <FeedbackImage src={`data:${attachment.image.type};base64,${attachment.image.base64}`} />
              <div className="feedback-image-meta"><p role="status" className="feedback-hint">{attachment.compressed ? text.imageCompressed : text.imageReady} · {Math.ceil(attachment.bytes / 1024)} KB</p>
                <button type="button" className="feedback-action" disabled={busy} onClick={() => { setAttachment(null); imageButton.current?.focus() }}><X size={16} aria-hidden="true" />{text.removeImage}</button>
              </div>
            </div>}
          </div>
          {error && <p ref={errorNotice} tabIndex={-1} role="alert" className="tool-alert tool-alert--error">{error}</p>}
        </form>}</FeedbackScrollArea>
          </Tabs.Content>
        </Tabs.Root>
        {view === 'new' && !success && <div className="feedback-form-actions v2-modal-footer"><button type="submit" form={`${id}-form`} className="feedback-action feedback-action-primary" disabled={busy || !message.trim()} aria-busy={submitting}>{submitting ? text.submitting : text.submit}</button></div>}
      </DialogContent>
    </Dialog>
  </>
}

function FeedbackScrollArea({ children }: { children: ReactNode }) {
  return <ScrollArea.Root type="auto" className="feedback-scroll">
    <ScrollArea.Viewport className="v2-modal-body feedback-scroll-viewport" tabIndex={0} role="region" aria-label={copy.feedback.title} disableImplicitContentElement>
      <ScrollArea.Content style={{ display: 'block' }}>{children}</ScrollArea.Content>
    </ScrollArea.Viewport>
    <ScrollArea.Scrollbar orientation="vertical" className="feedback-scrollbar"><ScrollArea.Thumb className="feedback-scroll-thumb" /></ScrollArea.Scrollbar>
  </ScrollArea.Root>
}
