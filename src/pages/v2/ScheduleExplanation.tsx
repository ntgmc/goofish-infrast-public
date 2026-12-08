import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { z } from 'zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { animate } from 'motion/react'
import { CloseIcon, GenerateIcon } from '../../components/icons'
import { useInternalHref } from '../../components/InternalLink'
import { Dialog, DialogClose, DialogContent, DialogTitle } from '../../components/ui/dialog'
import { copy } from '../../copy'
import { formatPoints } from '../../lib/balance-contracts'
import { apiJson, apiStream } from '../../lib/api-client'
import { readScheduleExplanationResponse, scheduleExplanationStateSchema } from '../../lib/schedule-explanation'
import type { OptimizeResult } from '../../lib/types'
import { useSiteFeatures } from '../../lib/site-feature-context'
import { useAppReducedMotion } from '../../lib/motion-preference'
import ExplanationMarkdown from './ExplanationMarkdown'
import './schedule-explanation.css'

const text = copy.scheduleExplanation
const TOOLBAR_MEDIA = '(max-width: 39.999rem)'

export default function ScheduleExplanation({ userId, profileId, resultId, sample, result }: {
  userId?: string; profileId?: string; resultId?: string; sample: boolean; result: OptimizeResult
}) {
  const { features, pauseNotices, access } = useSiteFeatures()
  if (access?.ai_schedule_explanation === false) return null
  if (!features.ai_schedule_explanation && !features.schedule_explanation_avatar) return null
  const pause = pauseNotices?.ai_schedule_explanation
  if (sample) return <ExplanationWindow sample>
    {pause && <p className="v2-explanation-status">{pause}</p>}
    <div className="v2-explanation-body"><p>{text.sample((result.daily_production?.trading?.LMD ?? 0).toLocaleString('zh-CN'),
        ((result.daily_production?.manufacturing?.['Battle Record'] ?? 0) * 1000).toLocaleString('zh-CN'))}</p></div>
    <p className="v2-explanation-note">{text.sampleAction}</p>
  </ExplanationWindow>
  return userId && profileId && resultId ? <PersonalExplanation key={`${userId}:${profileId}:${resultId}`} userId={userId} profileId={profileId} resultId={resultId} generationEnabled={features.ai_schedule_explanation} pause={pause} /> : null
}

function PersonalExplanation({ userId, profileId, resultId, generationEnabled, pause }: { userId: string; profileId: string; resultId: string; generationEnabled: boolean; pause?: string }) {
  const client = useQueryClient()
  const { grayFeatures } = useSiteFeatures()
  const resolveHref = useInternalHref()
  const active = useRef(true)
  const streamAbort = useRef<AbortController | null>(null)
  const [draft, setDraft] = useState('')
  const revealed = useRef(0)
  useEffect(() => { active.current = true; return () => { active.current = false; streamAbort.current?.abort() } }, [])
  const key = ['user', userId, profileId, 'schedule-explanation', resultId]
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => apiJson<unknown>(`/api/user/schedule-explanation?${new URLSearchParams({ profile_id: profileId, result_id: resultId })}`, { signal, fallbackMessage: text.failed }).then(parseState),
    refetchInterval: (query) => query.state.data?.pending ? 2500 : false,
  })
  const mutation = useMutation({
    mutationFn: () => {
      streamAbort.current = new AbortController()
      return apiStream('/api/user/schedule-explanation', {
        method: 'POST', json: { profile_id: profileId, result_id: resultId, accepted_points: query.data?.credits.charge ?? '0.00' }, headers: { Accept: 'text/event-stream' },
        signal: streamAbort.current.signal, timeoutMs: 105000, fallbackMessage: text.failed,
      }, (response) => readScheduleExplanationResponse(response, (delta) => { if (active.current) setDraft((value) => value + delta) }))
    },
    retry: false,
    onMutate: () => { setDraft(''); revealed.current = 0; return client.cancelQueries({ queryKey: key }) },
    onSuccess: async (data) => {
      if (!active.current || !client.getQueryState(key)) return
      setDraft('')
      client.setQueryData(key, data)
      await client.invalidateQueries({ predicate: ({ queryKey }) => queryKey[0] === 'user' && queryKey[1] === userId && ['schedule-explanation', 'workspace-assistant', 'balance'].includes(String(queryKey[3])) })
    },
    onError: () => { if (active.current) { setDraft(''); void query.refetch({ cancelRefetch: false }) } },
    onSettled: () => { streamAbort.current = null },
  })
  const state = query.data
  const pending = mutation.isPending || state?.pending
  const available = generationEnabled && state?.available
  const reason = generationEnabled ? state?.reason : 'disabled'
  const error = (state?.explanation ? null : mutation.error) ?? query.error
  return <ExplanationWindow busy={Boolean(pending)}>
    {grayFeatures?.includes('ai_schedule_explanation') && <p className="v2-explanation-note">{copy.features.rollout.badge}</p>}
    {pause && <p role="status" className="v2-explanation-status">{pause}</p>}
    {state?.explanation ? <>
      <ExplanationMarkdown>{state.explanation.text}</ExplanationMarkdown>
      <div className="v2-explanation-notes"><p>{text.saved} <time dateTime={state.explanation.created_at}>{new Date(state.explanation.created_at).toLocaleString('zh-CN')}</time></p><p>{text.savedBasis}</p><p>{text.estimate}</p></div>
    </> : <>
      {(query.isPending || pending || (reason && !pause)) && <p role="status" className="v2-explanation-status" data-writing={Boolean(pending) || undefined}>
        {pending && <span className="v2-explanation-ink-dots" aria-hidden="true"><i /><i /><i /></span>}
        {query.isPending ? text.loading : pending ? draft ? text.streaming : text.pending : reason ? text.reason[reason] : ''}</p>}
      {draft && <ExplanationMarkdown revealed={revealed}>{draft}</ExplanationMarkdown>}
      {!pending && <>
        <p className="v2-explanation-intro">{text.description}</p>
        {state && <div className="v2-explanation-controls">
          <div className="v2-explanation-action">
            {state.credits.price && <p>{copy.v2.workspaceAssistant.pointsAvailable(formatPoints(state.credits.available))}</p>}
            {available && <button className="v2-explanation-generate" type="button" onClick={() => mutation.mutate()}><GenerateIcon size={16} aria-hidden="true" />{state.credits.charge !== '0.00' ? copy.balance.paid_action(text.generate, formatPoints(state.credits.charge)) : text.generate}</button>}
          </div>
          {available && state.provider && <p className="v2-explanation-note">{text.disclosure(state.provider)}</p>}
          {(reason === 'balance' || reason === 'debt' || reason === 'pricing_changed') && <div className="v2-explanation-recovery">
            <button type="button" className="v2-text-button" onClick={() => void query.refetch({ cancelRefetch: false })}>{text.retry}</button>
            {(reason === 'balance' || reason === 'debt') && <a className="v2-text-button" href={resolveHref('/tool/balance')}>{copy.balance.go_to_points}</a>}
          </div>}
        </div>}
      </>}
    </>}
    {error && <div role="alert" className="v2-explanation-error"><p>{error.message}</p><button type="button" className="v2-text-button" onClick={() => { mutation.reset(); void query.refetch({ cancelRefetch: false }) }}>{text.retry}</button></div>}
  </ExplanationWindow>
}

function ExplanationWindow({ children, sample = false, busy = false }: { children: ReactNode; sample?: boolean; busy?: boolean }) {
  const [open, setOpen] = useState(false)
  const [toolbar, setToolbar] = useState(() => Boolean(window.matchMedia?.(TOOLBAR_MEDIA).matches))
  useEffect(() => {
    const media = window.matchMedia?.(TOOLBAR_MEDIA)
    if (!media) return
    const update = () => setToolbar(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  const [position, setPosition] = useState(() => {
    let preference = { side: 'right' as 'left' | 'right', bottom: 20 }
    try { preference = z.object({ side: z.enum(['left', 'right']), bottom: z.number().finite() }).parse(JSON.parse(sessionStorage.getItem('schedule-explanation-dock') ?? 'null')) } catch { /* Use the initial position when no preference was saved. */ }
    return dockPosition(preference.side === 'left' ? window.innerWidth : 8, preference.bottom, true)
  })
  const latestPosition = useRef(position)
  latestPosition.current = position
  const [container, setContainer] = useState<HTMLDivElement | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const toolbarTrigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const feedback = useRef<ReturnType<typeof animate> | null>(null)
  const reducedMotion = useAppReducedMotion()
  const [dragging, setDragging] = useState(false)
  const pointer = useRef<{ x: number; y: number; right: number; bottom: number } | null>(null)
  const dragged = useRef(false)
  const id = useId()
  const moveTo = useCallback((right: number, bottom: number, snap = false) => {
    const next = dockPosition(right, bottom, snap)
    setPosition((current) => current.right === next.right && current.bottom === next.bottom && current.panelHeight === next.panelHeight && current.panelWidth === next.panelWidth ? current : next)
    if (snap) try { sessionStorage.setItem('schedule-explanation-dock', JSON.stringify({ side: next.side, bottom: next.bottom })) } catch { /* Dragging still works when preferences cannot be saved. */ }
  }, [])
  useEffect(() => {
    if (!container) return
    const keepVisible = () => {
      const current = latestPosition.current
      moveTo(current.side === 'left' ? window.innerWidth : 8, current.bottom, true)
    }
    const observer = new ResizeObserver(keepVisible)
    observer.observe(container)
    const workspace = document.querySelector('.v2-main')
    if (workspace) observer.observe(workspace)
    window.addEventListener('resize', keepVisible)
    return () => { observer.disconnect(); window.removeEventListener('resize', keepVisible) }
  }, [container, moveTo])
  useEffect(() => {
    if (open && panel.current && !reducedMotion) {
      feedback.current = animate(panel.current, { opacity: [0, 1], scale: [.97, 1], y: [8, 0] },
        { type: 'spring', stiffness: 440, damping: 25, mass: .7 })
    }
    return () => { feedback.current?.complete(); feedback.current?.stop() }
  }, [open, reducedMotion])
  function startDrag(event: PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || !container) return
    feedback.current?.complete()
    const rect = container.getBoundingClientRect()
    pointer.current = { x: event.clientX, y: event.clientY, right: document.documentElement.getBoundingClientRect().width - rect.right, bottom: window.innerHeight - rect.bottom }
    dragged.current = false
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  function drag(event: PointerEvent<HTMLButtonElement>) {
    const start = pointer.current
    if (!start || !event.currentTarget.hasPointerCapture(event.pointerId)) return
    const x = start.x - event.clientX, y = start.y - event.clientY
    if (Math.hypot(x, y) > 4) dragged.current = true
    if (dragged.current) { setDragging(true); moveTo(start.right + x, start.bottom + y) }
  }
  function endDrag() {
    if (!pointer.current) return
    pointer.current = null
    setDragging(false)
    if (dragged.current) moveTo(latestPosition.current.right, latestPosition.current.bottom, true)
    if (dragged.current && container && !reducedMotion) {
      // Keep text at its native scale; only the portrait responds to release.
      feedback.current = animate(container.querySelectorAll('.v2-explanation-avatar > img'), { scale: [.997, 1] },
        { type: 'spring', stiffness: 640, damping: 32, mass: .55, restDelta: .00005, restSpeed: .001 })
    }
  }
  const dragHandlers = {
    onPointerDown: startDrag, onPointerMove: drag,
    onPointerUp: endDrag, onPointerCancel: endDrag, onLostPointerCapture: endDrag,
    onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
      const steps: Record<string, [number, number]> = { ArrowLeft: [24, 0], ArrowRight: [-24, 0], ArrowUp: [0, 24], ArrowDown: [0, -24] }
      const step = steps[event.key], rect = container?.getBoundingClientRect()
      if (step && rect) {
        event.preventDefault()
        const right = event.key === 'ArrowLeft' ? window.innerWidth : event.key === 'ArrowRight' ? 8 : latestPosition.current.right
        moveTo(right, latestPosition.current.bottom + step[1], true)
      }
    },
  }
  const identity = <><img src="/webp96/char_002_amiya.webp" alt="" width={36} height={36} draggable={false} /><span className="v2-explanation-identity"><span>{text.title}</span><small>{sample ? text.sampleTitle : text.context}</small></span></>
  return <Dialog modal={false} open={open} onOpenChange={setOpen}>
    {toolbar && <button ref={toolbarTrigger} type="button" className="v2-button v2-button-secondary v2-explanation-toolbar" aria-label={text.title}
      aria-haspopup="dialog" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
      <img src="/webp96/char_002_amiya.webp" alt="" width={20} height={20} />{text.launcher}
    </button>}
    {createPortal(<div ref={setContainer} className="v2-dialog v2-explanation-float" style={{ right: position.right, bottom: position.bottom, '--explanation-panel-height': `${position.panelHeight}px`, '--explanation-panel-width': `${position.panelWidth}px` } as CSSProperties} data-side={position.side} data-direction={position.direction} data-dragging={dragging || undefined}>
      <DialogContent unstyled ref={panel} portalContainer={container} id={id} className="v2-dialog v2-explanation-window" aria-describedby={undefined}
        onOpenAutoFocus={(event) => { event.preventDefault(); panel.current?.focus({ preventScroll: true }) }}
        onInteractOutside={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => { event.preventDefault(); (toolbarTrigger.current ?? trigger.current)?.focus({ preventScroll: true }) }}>
        <header className="v2-explanation-titlebar">
          <DialogTitle className="sr-only">{text.title}</DialogTitle>
          {toolbar ? <div className="v2-explanation-drag">{identity}</div> : <button type="button" className="v2-explanation-drag" aria-label={text.moveHint} {...dragHandlers}>{identity}</button>}
          <DialogClose className="v2-icon-button" aria-label={text.close}><CloseIcon size={20} aria-hidden="true" /></DialogClose>
        </header>
        <div className="v2-explanation-content" aria-busy={busy}>{children}</div>
      </DialogContent>
      {(!toolbar || open) && <button ref={trigger} type="button" className="v2-explanation-launcher" aria-label={toolbar ? text.collapse : text.title} aria-description={text.moveHint} aria-haspopup="dialog" aria-expanded={open} aria-controls={id}
        {...dragHandlers} onClick={(event) => { if (!dragged.current || event.detail === 0) setOpen(!open) }}>
        <span className="v2-explanation-invitation">{open ? text.collapse : text.launcher}</span>
        <span className="v2-explanation-avatar"><img src="/webp96/char_002_amiya.webp" alt="" width={64} height={64} draggable={false} /><span className="v2-explanation-badge" aria-hidden="true">AI</span>
          {busy && <span className="v2-explanation-dot" aria-hidden="true" />}</span>
      </button>}
    </div>, document.body)}
  </Dialog>
}

export function ScheduleResultBrief({ result, onSchedule, onTraining }: { result: OptimizeResult; onSchedule: () => void; onTraining?: () => void }) {
  const mood = result.mood_simulation
  const verified = mood?.valid && mood.daily_loop_stable
  const count = result.upgrade_suggestions?.length ?? 0
  return <section className="v2-result-brief" aria-label={text.briefTitle}>
    <div><h2>{text.briefTitle}</h2><p>{verified ? text.moodReady : mood ? text.moodWarning : text.moodUnknown}</p>
      {count > 0 && <p>{text.trainingChoices(count)}</p>}</div>
    <div className="v2-actions"><button type="button" className="v2-text-button" onClick={onSchedule}>{text.inspectSchedule}</button>
      {count > 0 && onTraining && <button type="button" className="v2-text-button" onClick={onTraining}>{text.inspectTraining}</button>}</div>
  </section>
}

function dockPosition(right: number, bottom: number, snap: boolean) {
  const width = document.documentElement.getBoundingClientRect().width || window.innerWidth
  const left = Math.max(0, document.querySelector('.v2-main')?.getBoundingClientRect().left ?? 0)
  const maxRight = Math.max(8, width - left - 54 - 8)
  const side = right > (maxRight + 8) / 2 ? 'left' : 'right'
  const nextBottom = Math.max(8, Math.min(bottom, window.innerHeight - 54 - 8))
  const above = window.innerHeight - nextBottom - 54 - 22
  const below = nextBottom - 22
  return { right: snap ? side === 'left' ? maxRight : 8 : Math.max(8, Math.min(right, maxRight)), bottom: nextBottom, side,
    direction: above >= below ? 'above' : 'below', panelHeight: Math.max(0, Math.min(608, Math.max(above, below))), panelWidth: Math.max(0, width - left - 16) }
}

function parseState(value: unknown) {
  const parsed = scheduleExplanationStateSchema.safeParse(value)
  if (!parsed.success) throw new Error(text.failed)
  return parsed.data
}
