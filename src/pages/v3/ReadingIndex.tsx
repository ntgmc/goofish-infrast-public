import { useRef, useState, type ReactNode } from 'react'
import { ExpandIcon } from '../../components/icons'
import { useOptionalTheme } from '../../lib/theme'

export default function ReadingIndex({ className, label, children }: { className: string; label: string; children: ReactNode }) {
  const modern = useOptionalTheme()?.version === '3'
  const [expanded, setExpanded] = useState(false)
  const toggle = useRef<HTMLButtonElement>(null)
  return <>
    {modern && <button className="v3-reading-toggle v2-button v2-button-secondary" type="button" ref={toggle} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {label}<ExpandIcon size={16} aria-hidden="true" />
    </button>}
    <nav className={className} aria-label={label} onClick={event => {
      if (!expanded || !toggle.current?.getClientRects().length || !(event.target as Element).closest('button')) return
      setExpanded(false)
      toggle.current.focus()
    }}>{children}</nav>
  </>
}
