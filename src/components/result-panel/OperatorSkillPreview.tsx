import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react'

const OperatorSkillTooltip = lazy(() => import('./OperatorSkillTooltip'))

export default function OperatorSkillPreview({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<HTMLElement | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const cancel = () => clearTimeout(timer.current)
  const close = () => { cancel(); setTarget(null) }
  const findTile = (node: EventTarget | null, fromFocus = false) => {
    if (!(node instanceof Element)) return null
    // Dialog triggers expose keyboard details through their dialog, including after focus return.
    if (fromFocus && node.closest('[aria-haspopup="dialog"]')) return null
    const tile = node.closest<HTMLElement>('[data-operator-name]')
    if (tile || !fromFocus) return tile
    const tiles = node.closest('button')?.querySelectorAll<HTMLElement>('[data-operator-name]')
    return tiles?.length === 1 ? tiles[0] : null
  }
  const preview = (element: EventTarget | null, { fromFocus = false, keepFocus = false } = {}) => {
    if (element instanceof Element && element.closest('[data-skill-preview]')) { cancel(); return }
    const tile = findTile(element, fromFocus) ?? (keepFocus ? findTile(document.activeElement, true) : null)
    cancel()
    if (!tile) { timer.current = setTimeout(() => setTarget(null), 100); return }
    if (tile === target) return
    timer.current = setTimeout(() => {
      if (!tile.isConnected || tile.closest('[aria-hidden="true"]')) return
      setTarget(tile)
    }, 180)
  }
  useEffect(() => () => clearTimeout(timer.current), [])
  return (
    <div className="contents" onPointerOver={(event) => {
      if (event.pointerType !== 'touch') preview(event.target)
    }} onPointerOut={(event) => { if (event.pointerType !== 'touch') preview(event.relatedTarget, { keepFocus: true }) }} onPointerDownCapture={close} onFocusCapture={(event) => preview(event.target, { fromFocus: true })}
      onBlurCapture={(event) => preview(event.relatedTarget, { fromFocus: true })}>
      {children}
      {target && <Suspense fallback={null}><OperatorSkillTooltip target={target} onClose={close} onEnter={cancel}
        onLeave={() => { timer.current = setTimeout(() => setTarget(null), 100) }} /></Suspense>}
    </div>
  )
}
