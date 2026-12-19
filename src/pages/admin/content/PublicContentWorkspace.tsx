import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { contentEditorCopy as text } from '../../../copy/zh-CN/public-content-editor'
import type { PublicContentSettingsV1 } from '../../../lib/public-content'
import { CONTENT_TASKS, contentFields, contentValue, publishedContentUrl, type ContentChange, type ContentTask } from './public-content-editor'

export default function PublicContentWorkspace({ settings, activeTask, onTask, onLocate, changes, review, onReview, disabled, children }: {
  settings: PublicContentSettingsV1
  activeTask: ContentTask
  onTask: (task: ContentTask) => void
  onLocate: (path: string) => void
  changes: ContentChange[]
  review: boolean
  onReview: (open: boolean) => void
  disabled: boolean
  children: ReactNode
}) {
  const [search, setSearch] = useState('')
  useEffect(() => {
    if (review) document.getElementById('public-content-review-title')?.focus()
  }, [review])
  const fields = useMemo(() => contentFields(settings), [settings])
  const terms = search.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const results = terms.length ? fields.filter((field) => terms.every((term) => `${text.tasks[field.task]} ${field.label} ${contentValue(field.value, field.path)}`.toLocaleLowerCase().includes(term))) : []
  return <>
    <div role="search" className="tool-panel p-4">
      <label htmlFor="public-content-search" className="mb-2 block text-sm font-medium">{text.search}</label>
      <div className="flex items-center gap-2">
        <input id="public-content-search" type="search" className="tool-field" value={search} placeholder={text.search_placeholder} aria-describedby="public-content-search-help" onChange={(event) => setSearch(event.currentTarget.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault() }} />
        {search && <button type="button" className="tool-secondary-action shrink-0" onClick={() => setSearch('')}>{text.clear_search}</button>}
      </div>
      <p id="public-content-search-help" className="mt-2 text-sm text-ink-muted">{text.search_help}</p>
      {terms.length > 0 && <div className="mt-3">
        <p role="status" className="text-sm text-ink-secondary">{results.length ? text.result_count(results.length) : text.no_results}</p>
        <ul className="public-content-search-results mt-2">
          {results.map((field) => <li key={field.path}><button type="button" disabled={disabled} onClick={() => { onLocate(field.path); setSearch('') }} className="public-content-result">
            <span className="text-xs text-ink-muted">{text.tasks[field.task]}</span>
            <strong className="block text-sm">{field.label}</strong>
            <span className="mt-1 line-clamp-2 block whitespace-pre-line text-sm text-ink-secondary">{contentValue(field.value, field.path)}</span>
          </button></li>)}
        </ul>
      </div>}
    </div>
    <div className="public-content-workspace">
      <nav aria-label={text.nav} className="public-content-task-nav">
        <label className="public-content-mobile-task"><span className="mb-2 block text-sm font-medium">{text.nav}</span><select className="tool-field" value={review ? 'review' : activeTask} disabled={disabled} onChange={(event) => event.currentTarget.value === 'review' ? onReview(true) : onTask(event.currentTarget.value as ContentTask)}>{CONTENT_TASKS.map((task) => <option key={task} value={task}>{text.tasks[task]}{changes.some((change) => change.task === task) ? ` · ${text.change_count(changes.filter((change) => change.task === task).length)}` : ''}</option>)}<option value="review">{text.review} · {changes.length}</option></select></label>
        <div className="public-content-task-buttons">
        {CONTENT_TASKS.map((task) => <button type="button" key={task} aria-label={text.tasks[task]} aria-current={!review && activeTask === task ? 'page' : undefined} disabled={disabled} onClick={() => onTask(task)}>
          <span>{text.tasks[task]}</span>{changes.some((change) => change.task === task) && <span className="public-content-draft-dot" aria-label={text.change_count(changes.filter((change) => change.task === task).length)} />}
        </button>)}
        <button type="button" aria-label={text.review} aria-describedby="public-content-review-count" aria-current={review ? 'page' : undefined} onClick={() => onReview(true)}>{text.review}<span id="public-content-review-count" className="tabular-nums">{changes.length}</span></button>
        </div>
      </nav>
      <div className="min-w-0 space-y-4">
        {review ? <section className="tool-panel p-5 sm:p-6" aria-label={text.review_title}>
          <div className="flex flex-wrap items-center justify-between gap-3"><h2 id="public-content-review-title" tabIndex={-1} className="text-base font-semibold">{text.review_title}</h2><button type="button" className="tool-secondary-action" onClick={() => { onReview(false); window.requestAnimationFrame(() => document.getElementById('public-content-task-title')?.focus()) }}>{text.back}</button></div>
          <p className="mt-2 text-sm leading-6 text-ink-secondary">{text.review_help}</p>
          {changes.length === 0 && <p className="mt-5 text-sm text-ink-muted">{text.no_changes}</p>}
          {CONTENT_TASKS.filter((task) => changes.some((change) => change.task === task)).map((task) => <section key={task} className="mt-6 border-t border-surface-3 pt-5">
            <div className="flex flex-wrap items-center justify-between gap-3"><h3 className="font-semibold">{text.tasks[task]}</h3><a className="tool-secondary-action text-sm" href={publishedContentUrl(task)} target="_blank" rel="noopener noreferrer">{text.online}</a></div>
            <ul className="mt-3 divide-y divide-surface-3">{changes.filter((change) => change.task === task).map((change) => <li key={change.path} className="py-4">
              <div className="flex flex-wrap items-center justify-between gap-2"><p className="min-w-0 text-sm font-medium">{change.label}</p><button type="button" disabled={disabled} className="tool-secondary-action text-sm" onClick={() => onLocate(change.path)}>{text.edit}</button></div>
              <p className="mt-1 text-xs leading-5 text-ink-muted">{change.location}</p>
              <div className="public-content-diff mt-3"><ChangeValue label={text.before} value={change.before} path={change.path} /><ChangeValue label={text.after} value={change.after} path={change.path} /></div>
            </li>)}</ul>
          </section>)}
        </section> : <div className="public-content-task-heading">
            <div><p className="mb-1 text-xs text-ink-muted">{activeTask === 'plans' ? text.display_price : text.display_copy}</p><h2 id="public-content-task-title" tabIndex={-1} className="text-base font-semibold">{text.tasks[activeTask]}</h2><p className="mt-1 text-sm leading-6 text-ink-secondary">{text.locations[activeTask]}</p></div>
            <a href={publishedContentUrl(activeTask)} target="_blank" rel="noopener noreferrer" className="tool-secondary-action text-sm">{text.online}</a>
          </div>}
        {!review && changes.length > 0 && <div className="admin-change-list" role="status">
          <strong>发布将同时更新 {new Set(changes.map(change => change.task)).size} 个分区，共 {changes.length} 处修改</strong>
          <span>{CONTENT_TASKS.filter(task => changes.some(change => change.task === task)).map(task => text.tasks[task]).join('、')}</span>
        </div>}
        <div hidden={review}>{children}</div>
      </div>
    </div>
  </>
}

function ChangeValue({ label, value, path }: { label: string; value: unknown; path: string }) {
  const image = path.endsWith('share_image_url') || path.endsWith('avatar_url')
  const isList = Array.isArray(value)
  const summary = isList ? value.map((item) => typeof item === 'object' && item !== null ? String(item.question ?? item.feature ?? item.heading ?? item.name ?? '') : contentValue(item)).join('\n') : contentValue(value, path)
  return <div className="min-w-0"><p className="mb-1 text-xs font-medium text-ink-muted">{label}</p><p className="whitespace-pre-wrap break-words text-sm leading-6">{summary || text.empty}</p>{isList && value.some((item) => typeof item === 'object') && <details><summary className="public-content-disclosure">{text.details}</summary><p className="whitespace-pre-wrap break-words text-sm leading-6">{contentValue(value, path)}</p></details>}{image && typeof value === 'string' && value && <img src={value.trim()} alt={label} className="mt-2 max-h-48 max-w-full object-contain" />}</div>
}
