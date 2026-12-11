import { lazy, Suspense } from 'react'
import { copy } from '../copy'
import type { ChangelogItem, ChangelogRelease, ChangelogSection, ChangelogTag } from '../lib/changelog-contract'
import './ChangelogContent.css'

const AnnouncementMarkdown = lazy(() => import('./AnnouncementMarkdown'))

const CATEGORY_LABELS = {
  feature: copy.public.pages_ChangelogPage_021,
  fix: copy.public.pages_ChangelogPage_022,
  performance: copy.public.pages_ChangelogPage_023,
  security: copy.public.pages_ChangelogPage_024,
}
const TAG_LABELS = { optimizer: copy.public.changelogOptimizerTag, data: copy.public.changelogDataTag }

export function ChangelogCategory({ section }: { section: ChangelogSection }) {
  return <span className="changelog-badge changelog-category" data-kind={section.kind}>
    {section.title || (section.kind === 'custom' ? section.id : CATEGORY_LABELS[section.kind])}
  </span>
}

export function ChangelogReleaseTags({ release }: { release: ChangelogRelease }) {
  const tags = new Set(release.sections.flatMap((section) => section.items.flatMap((item) => typeof item === 'string' ? [] : item.tags ?? [])))
  return tags.size > 0 ? <ChangelogTags tags={[...tags]} /> : null
}

function ChangelogTags({ tags }: { tags: readonly ChangelogTag[] }) {
  return <span className="changelog-tags">{tags.map((tag) => <span key={tag} className="changelog-badge" data-tag={tag}>{TAG_LABELS[tag]}</span>)}</span>
}

export function ChangelogItemContent({ item, markdown = false }: { item: ChangelogItem; markdown?: boolean }) {
  const text = typeof item === 'string' ? item : item.text
  const tags = typeof item === 'string' ? [] : item.tags ?? []
  const scopes = typeof item === 'string' ? [] : [...new Set((item.actions ?? []).map((action) => action.scope))]
  return <>
    <div className="changelog-item-text">{markdown ? <Suspense fallback={<span role="status">{copy.features.loading}</span>}><AnnouncementMarkdown>{text}</AnnouncementMarkdown></Suspense> : text}</div>
    {tags.length > 0 && <ChangelogTags tags={tags} />}
    {scopes.length > 0 && <p className="changelog-action">
      <span className="changelog-badge" data-action="regenerate_schedule">{copy.public.changelogRegenerateSchedule}</span>
      <span>{copy.public.changelogActionScope(scopes.join('；'))}</span>
    </p>}
  </>
}
