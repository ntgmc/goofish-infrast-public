import { useCallback, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { copy } from '../../../copy'
import { AI_PROMPT_TASKS, adminAiPromptUpdateSchema, type AdminAiPrompts, type AiPromptTask } from '../../../lib/ai-prompts'
import { adminApiJson } from '../../../lib/admin-api-client'
import { useAdminDraftQuery } from '../../../lib/admin-draft-query'
import { AdminToast } from '../shared/AdminToast'
import { SectionLoader } from '../../../components/SessionLoader'
import { inputClassName } from '../shared/helpers'
import AiPromptTrialPanel from './AiPromptTrialPanel'
import './ai-prompts.css'

const text = copy.aiPrompts

export default function AiPromptsSection() {
  const [data, setData] = useState<AdminAiPrompts | null>(null)
  const [drafts, setDrafts] = useState<AdminAiPrompts['prompts'] | null>(null)
  const [task, setTask] = useState<AiPromptTask>('schedule_explanation')
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const errorRef = useRef<HTMLDivElement>(null)
  const client = useQueryClient()
  const apply = useCallback((value: AdminAiPrompts) => {
    setData(value); setDrafts(value.prompts); setReason(''); setError(null)
  }, [])
  const query = useAdminDraftQuery('ai-prompts', '/api/admin/ai-prompts', apply)
  const dirty = Boolean(data && drafts && AI_PROMPT_TASKS.some((key) => drafts[key] !== data.prompts[key]))
  const reload = () => {
    if (dirty && !window.confirm(text.discard)) return
    setNotice(null); void query.load()
  }
  const publish = async () => {
    if (!data || !drafts) return
    const parsed = adminAiPromptUpdateSchema.safeParse({ task, prompt: drafts[task], expected_revision: data.revision, reason })
    if (!parsed.success) { setError(text.invalid); requestAnimationFrame(() => errorRef.current?.focus()); return }
    setSaving(true); setError(null); setNotice(null)
    try {
      const saved = await adminApiJson<AdminAiPrompts>('/api/admin/ai-prompts', { method: 'PUT', json: parsed.data, fallbackMessage: text.failed })
      await query.write(saved)
      setData(saved); setDrafts((current) => current ? { ...current, [task]: saved.prompts[task] } : saved.prompts); setReason('')
      void client.invalidateQueries({ predicate: ({ queryKey }) => queryKey[0] === 'admin' && queryKey.includes('ai') })
      setNotice(text.published)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : text.failed)
      requestAnimationFrame(() => errorRef.current?.focus())
    } finally { setSaving(false) }
  }
  if (!data || !drafts) return query.isFetching ? <SectionLoader label={text.loading} /> : <section className="tool-panel p-5"><p role="alert">{query.error?.message ?? text.failed}</p><button type="button" className="tool-secondary-action mt-4" onClick={reload}>{text.reload}</button></section>
  const change = (value: string) => { setDrafts({ ...drafts, [task]: value }); setError(null); setNotice(null) }
  return <section className="ai-prompts admin-settings space-y-6" aria-labelledby="ai-prompts-title">
    <header className="admin-settings-heading"><h2 id="ai-prompts-title" className="text-lg font-semibold">{text.title}</h2><p className="mt-2 text-sm leading-6">{text.description}</p></header>
    <fieldset disabled={saving} className="ai-prompt-tasks"><legend className="sr-only">{text.prompt}</legend>{AI_PROMPT_TASKS.map((key) => <label key={key}><input type="radio" name="ai-prompt-task" value={key} checked={task === key} onChange={() => { setTask(key); setError(null); setNotice(null) }} /><span>{text.tasks[key]}{drafts[key] !== data.prompts[key] && <span aria-label={text.dirty}> *</span>}</span></label>)}</fieldset>
    {(error || query.error) && <div ref={errorRef} role="alert" tabIndex={-1} className="tool-alert tool-alert--error">{error ?? query.error?.message}</div>}
    {notice && <AdminToast message={notice} onDismiss={() => setNotice(null)} />}
    <form aria-label={text.publish} noValidate onSubmit={(event) => { event.preventDefault(); void publish() }} className="space-y-4">
      <div><div className="ai-prompt-heading"><label htmlFor="ai-prompt-draft" className="font-semibold">{text.tasks[task]} · {text.prompt}</label><span className="text-sm text-ink-secondary">{text.revision(data.revision)}</span></div>
        <textarea id="ai-prompt-draft" name="prompt" rows={14} required maxLength={12000} value={drafts[task]} disabled={saving} aria-describedby="ai-prompt-help" className={`${inputClassName(false)} ai-prompt-editor`} onChange={(event) => change(event.currentTarget.value)} />
        <p id="ai-prompt-help" className="mt-2 text-sm text-ink-secondary">{text.prompt_help}</p></div>
      <div className="ai-prompt-actions"><button type="button" className="tool-secondary-action" disabled={saving} onClick={() => change(data.defaults[task])}>{text.restore_default}</button><button type="button" className="tool-secondary-action" disabled={saving || drafts[task] === data.prompts[task]} onClick={() => change(data.prompts[task])}>{text.restore_published}</button></div>
      <div><label htmlFor="ai-prompt-reason" className="mb-2 block text-sm">{text.reason}</label><input id="ai-prompt-reason" name="reason" required minLength={2} maxLength={500} value={reason} disabled={saving} onChange={(event) => { setReason(event.currentTarget.value); setError(null) }} aria-describedby="ai-prompt-reason-help" className={inputClassName(false)} /><p id="ai-prompt-reason-help" className="mt-2 text-sm text-ink-secondary">{text.reason_help}</p></div>
      <div className="ai-prompt-actions"><span role="status" className="text-sm text-ink-secondary">{drafts[task] !== data.prompts[task] ? text.dirty : text.synced}</span><button type="submit" className="tool-primary-action" disabled={saving}>{saving ? text.publishing : text.publish}</button><button type="button" className="tool-secondary-action" disabled={saving} onClick={reload}>{text.reload}</button></div>
    </form>
    <AiPromptTrialPanel task={task} prompt={drafts[task]} />
  </section>
}
