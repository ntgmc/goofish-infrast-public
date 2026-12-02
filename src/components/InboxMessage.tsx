import { useState } from 'react'
import ReactMarkdown from 'react-markdown'
import { Link } from 'react-router'
import { copy } from '../copy'
import { apiJson } from '../lib/api-client'
import type { UserNotification } from '../lib/types'
import { itemIconPath } from '../lib/inventory-contracts'
import { getPermissionProfile } from '../lib/product-catalog'

const text = copy.notifications.inbox
export function InboxMarkdown({ children }: { children: string }) {
  return <div className="inbox-markdown"><ReactMarkdown skipHtml unwrapDisallowed allowedElements={['p', 'strong', 'em', 'ul', 'ol', 'li', 'br', 'blockquote', 'code']}>{children}</ReactMarkdown></div>
}
export default function InboxMessage({ message }: { message: UserNotification }) {
  const [error, setError] = useState<string | null>(null)
  const payload = message.payload.kind === 'inbox' ? message.payload : null
  const current = message.current_profile
  const changed = payload && ['before_expiry', 'expired'].includes(payload.event) && current && (current.expires_at !== payload.cycle || current.kind !== (payload.facts?.entitlement === text.trial ? 'free_preview' : 'cdk') || current.kind === 'cdk' && current.permission && getPermissionProfile(current.permission).label !== payload.facts?.entitlement)
  const unavailable = message.profile_id && (!current || current.status !== 'active')
  const status = unavailable ? text.unavailable : current?.archived ? text.archivedProfile : changed ? text.renewed : current?.expires_at && Date.parse(current.expires_at) <= Date.now() ? text.ended : current ? text.active : null
  const ctas = changed ? [{ label: text.benefits, href: `/v2?section=pricing&profile_id=${encodeURIComponent(message.profile_id!)}`, index: 0 }] : payload?.ctas.map((cta, index) => ({ ...cta, index })) ?? []
  return <article className="inbox-message">
    <div className="inbox-message-meta"><span>{text.categories[message.category ?? (message.type === 'feedback_update' ? 'system' : 'entitlement')]}</span>{message.important && <span className="tool-status tool-status--current">{text.important}</span>}{payload?.test && <span className="tool-status">{text.test}</span>}</div>
    <h2>{message.title}</h2><time dateTime={message.created_at}>{formatInboxTime(message.created_at)}</time>
    {payload?.facts && <dl className="inbox-facts">
      <div><dt>{text.profile}</dt><dd>{payload.facts.profile}</dd></div>
      <div><dt>{text.expiry}</dt><dd><strong>{payload.facts.expires_at ? formatInboxTime(payload.facts.expires_at) : text.perpetual}</strong></dd></div>
      <div><dt>{text.afterExpiry}</dt><dd>{payload.facts.after_expiry}</dd></div>
      <div><dt>{text.records}</dt><dd>{payload.facts.records_retained ? text.retained : '—'}</dd></div>
    </dl>}
    {status && <p className="inbox-current-status"><strong>{text.current}</strong><span>{status}</span></p>}
    <InboxMarkdown>{message.body}</InboxMarkdown>
    {message.payload.kind === 'item_grant' && <div className="inbox-items">{message.payload.items.map((item) => <div key={`${item.item_code}:${item.expires_at}`}><img src={itemIconPath(item.icon_key)} alt="" width={40} height={40} /><span><strong>{item.name} ×{item.quantity}</strong><small>{item.expires_at ? copy.notifications.expiresAt(formatInboxTime(item.expires_at)) : copy.notifications.permanent}</small></span></div>)}</div>}
    {error && <p role="alert" className="tool-alert tool-alert--error">{error}</p>}
    <div className="v2-actions">{!unavailable && !current?.archived && ctas.map((cta, position) => <Link className={`v2-button ${position === 0 ? 'v2-button-primary' : 'v2-button-secondary'}`} key={cta.index} to={cta.href}
      onClick={() => { void apiJson('/api/user/inbox', { method: 'POST', json: { action: 'click', id: message.id, index: cta.index }, fallbackMessage: text.actionError }).catch(() => setError(text.actionError)) }}>{cta.label}</Link>)}
      {message.action?.kind === 'inventory' && <Link className="v2-button v2-button-primary" to="/v2?section=inventory">{copy.inventory.title}</Link>}
      {message.action?.kind === 'feedback' && <Link className="v2-button v2-button-primary" to={`/v2?feedback=${encodeURIComponent(message.action.feedback_id)}`} onClick={(event) => {
        const trigger = [...document.querySelectorAll<HTMLButtonElement>('.feedback-trigger')].find((button) => button.getClientRects().length > 0)
        if (trigger && message.action?.kind === 'feedback') { event.preventDefault(); trigger.dispatchEvent(new CustomEvent('goofish:open-feedback', { detail: message.action.feedback_id })) }
      }}>{copy.feedback.title}</Link>}
    </div>
  </article>
}
export function formatInboxTime(value: string): string {
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(value))
}
