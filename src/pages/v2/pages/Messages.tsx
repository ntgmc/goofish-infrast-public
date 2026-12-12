import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { copy } from '../../../copy'
import { apiJson } from '../../../lib/api-client'
import { useNotificationQuery } from '../../../lib/notification-query'
import { useInboxState } from '../../../lib/inbox-query'
import { useOptionalTheme } from '../../../lib/theme'
import { messageCategories, type InboxPreferences, type MessageCategory } from '../../../lib/inbox-contracts'
import type { UserNotification, UserNotificationPage } from '../../../lib/types'
import InboxMessage, { formatInboxTime } from '../../../components/InboxMessage'
import '../inbox.css'

const text = copy.notifications.inbox
export default function Messages({ userId }: { userId: string }) {
  const [params, setParams] = useSearchParams()
  const [category, setCategory] = useState<MessageCategory | null>(null)
  const [unread, setUnread] = useState(false)
  const [archived, setArchived] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inbox = useInboxState(userId)
  const messages = useNotificationQuery(userId, { category, unread, archived })
  const selectedId = params.get('message')
  const position = useOptionalTheme()?.version !== '2.5' ? messages.notifications.findIndex(message => message.id === selectedId) : -1
  const detail = useQuery({ queryKey: ['user', userId, null, 'notifications', 'detail', selectedId], enabled: !!selectedId,
    queryFn: ({ signal }) => apiJson<UserNotificationPage>(`/api/user/notifications?id=${encodeURIComponent(selectedId!)}&archived=${archived}`, { signal, fallbackMessage: copy.notifications.loadError }),
  })
  const selected = detail.data?.notifications[0] ?? messages.notifications.find((message) => message.id === selectedId)
  const detailElement = useRef<HTMLDivElement>(null)
  const previousSelection = useRef<string | null>(null)
  useEffect(() => {
    if (selectedId && selected) detailElement.current?.focus()
    else if (!selectedId && previousSelection.current) document.getElementById(`inbox-row-${previousSelection.current}`)?.focus()
    previousSelection.current = selectedId
  }, [selected?.id, selectedId])
  const readAttempt = useRef<string | null>(null)
  useEffect(() => {
    if (!selected || selected.opened_at) return
    const version = `${selected.id}:${selected.updated_at}`
    if (readAttempt.current === version) return
    readAttempt.current = version
    void messages.markRead(selected).catch(() => { readAttempt.current = null; setError(copy.notifications.updateError) })
  }, [selected?.id, selected?.updated_at, selected?.opened_at])
  function open(message: UserNotification) {
    setError(null)
    setParams((current) => { const next = new URLSearchParams(current); next.set('message', message.id); return next }, { state: { preservePagePosition: true } })
  }
  async function setPreference(key: keyof InboxPreferences, enabled: boolean) {
    if (!inbox.data) return
    try { await inbox.update({ action: 'preferences', preferences: { ...inbox.data.preferences, [key]: enabled } }) }
    catch { setError(copy.notifications.updateError) }
  }
  function refresh() {
    void messages.refresh(); void inbox.refetch()
    if (selectedId) void detail.refetch()
  }
  async function retry() {
    setError(null); refresh()
    if (selected && !selected.opened_at) {
      try { await messages.markRead(selected) } catch { setError(copy.notifications.updateError) }
    }
  }
  const close = () => setParams((current) => { const next = new URLSearchParams(current); next.delete('message'); return next }, { state: { preservePagePosition: true } })
  return <div className="inbox-center">
    <div className="inbox-toolbar"><div className="v2-tabs" role="group" aria-label={text.title}>
      {[null, ...messageCategories].map((value) => <button key={value ?? 'all'} type="button" className={category === value ? 'is-active' : ''} aria-pressed={category === value} onClick={() => { setCategory(value); close() }}>{value ? text.categories[value] : text.all}</button>)}
    </div><div className="v2-actions"><button className="v2-text-button" type="button" disabled={!messages.unreadCount || messages.markingAll} onClick={() => void messages.markAllRead()}>{copy.notifications.markAllRead}</button><button className="v2-text-button" type="button" onClick={refresh}>{text.refresh}</button></div></div>
    <div className="inbox-filters"><label><input type="checkbox" checked={unread} onChange={(event) => { setUnread(event.target.checked); close() }} />{text.unreadOnly}</label><label><input type="checkbox" checked={archived} onChange={(event) => { setArchived(event.target.checked); close() }} />{text.archived}</label><span aria-live="polite">{!messages.loading && !messages.error && copy.notifications.unreadLive(messages.unreadCount)}</span></div>
    {(error || messages.error) && <div className="tool-alert tool-alert--error" role="alert">{error ?? messages.error}<button className="v2-text-button" type="button" onClick={() => void retry()}>{copy.notifications.retry}</button></div>}
    <div className="inbox-layout" data-selected={Boolean(selectedId)} data-empty={!selectedId && !messages.notifications.length || undefined}>
      <div className="inbox-index" aria-label={text.title}>
        {messages.loading && <p role="status">{text.loading}</p>}
        {!messages.loading && !messages.error && !messages.notifications.length && <p className="inbox-empty" role="status">{text.empty}</p>}
        {messages.notifications.map((message) => <button type="button" id={`inbox-row-${message.id}`} className="inbox-row" data-unread={!message.read_at || undefined} aria-current={selectedId === message.id ? 'true' : undefined} key={message.id} onClick={() => void open(message)} disabled={messages.markingId === message.id}>
          <span className="inbox-row-meta"><span>{text.categories[message.category ?? (message.type === 'feedback_update' ? 'system' : 'entitlement')]}</span>{message.important && <span>{text.important}</span>}{!message.read_at && <strong>{copy.notifications.unread}</strong>}</span>
          <strong>{message.title}</strong><span className="inbox-row-summary">{message.payload.kind === 'inbox' ? message.payload.facts?.profile ?? message.body : message.body}</span><time dateTime={message.created_at}>{formatInboxTime(message.created_at)}</time>
        </button>)}
        {messages.nextCursor && <button type="button" className="v2-button v2-button-secondary" disabled={messages.loadingMore} onClick={() => void messages.loadMore()}>{copy.notifications.loadMore}</button>}
      </div>
      <div className="inbox-detail" ref={detailElement} tabIndex={-1} role="region" aria-label={text.detail}>
        {selectedId && <div className="inbox-detail-actions"><button type="button" className="v2-text-button inbox-back" onClick={close}>{text.back}</button>
          {position >= 0 && messages.notifications.length > 1 && <div className="v2-actions">
            <button type="button" className="v2-text-button" disabled={!position} onClick={() => open(messages.notifications[position - 1])}>{text.previous}</button>
            <button type="button" className="v2-text-button" disabled={position + 1 >= messages.notifications.length} onClick={() => open(messages.notifications[position + 1])}>{text.next}</button>
          </div>}{selected && <button className="v2-text-button" type="button" disabled={inbox.updating} onClick={() => { void inbox.update({ action: selected.archived_at ? 'restore' : 'archive', id: selected.id }).then(close).catch(() => setError(text.actionError)) }}>{selected.archived_at ? text.restore : text.archive}</button>}</div>}
        {selectedId && detail.error && <div className="tool-alert tool-alert--error" role="alert">{copy.notifications.loadError}<button className="v2-text-button" type="button" disabled={detail.isFetching} onClick={() => void detail.refetch()}>{copy.notifications.retry}</button></div>}
        {selected ? <InboxMessage key={selected.id} message={selected} /> : !detail.error && (selectedId || messages.notifications.length > 0) && <p className="inbox-empty" role="status">{detail.isFetching ? text.loading : text.select}</p>}
      </div>
    </div>
    {inbox.error && <div className="tool-alert tool-alert--error" role="alert">{text.preferenceError} <button className="v2-text-button" type="button" disabled={inbox.isFetching} onClick={() => void inbox.refetch()}>{copy.notifications.retry}</button></div>}
    <details className="inbox-preferences"><summary>{text.preferences}</summary><p>{text.preferenceHelp}</p>{inbox.data && <div className="inbox-preference-options">{(['system', 'marketing', 'important_only'] as const).map((key) => <label key={key}><input type="checkbox" checked={inbox.data!.preferences[key]} disabled={inbox.updating} onChange={(event) => void setPreference(key, event.target.checked)} />{key === 'important_only' ? text.importantOnly : text[key]}</label>)}</div>}{inbox.updating && <p role="status">{text.saving}</p>}</details>
  </div>
}
