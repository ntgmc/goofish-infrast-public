import { useRef, useState } from 'react'
import { SearchIcon as Search, NextIcon as ArrowRight } from '../../../components/icons'
import { copy } from '../../../copy'
import { filterSearch } from '../../../lib/search'
import { useOptionalTheme } from '../../../lib/theme'
import { legalContent, pageMeta, EFFECTIVE_DATE, type PublicInfoPageKind } from '../../../lib/legal-content'
import { usePublicContent } from '../../../lib/public-content-context'
import { groupFaqItems } from '../../../lib/faq-groups'
import { productPolicies } from '../../../lib/product-catalog'
import { useSiteFeatures } from '../../../lib/site-feature-context'
import InternalLink from '../../../components/InternalLink'
import { FeedbackLink } from '../../../components/PublicFooter'
import { EmptyState, SectionTitle } from '../components/WorkspaceUI'

export default function Documents({ page }: { page: PublicInfoPageKind }) {
  const modern = useOptionalTheme()?.version === '3'
  const [clause, setClause] = useState('')
  if (page === 'faq') return <Help />
  if (page === 'support') return <Support />
  const sections = legalContent[page]
  const matches = modern ? filterSearch(sections, clause, section => [section.heading, ...section.paragraphs, ...section.items ?? []].join(' ')) : sections
  return <article className="v2-legal-document">
    <div className="v2-document-meta"><span>{pageMeta[page].intro}</span><time>{copy.public.pages_PublicInfoPage_063}{EFFECTIVE_DATE}</time></div>
    <div className="v2-legal-layout"><div className="v2-legal-reading">{sections.map((section, index) => <section id={section.id} tabIndex={-1} key={section.id}><span className="v2-section-number">{String(index + 1).padStart(2, '0')}</span><h2>{section.heading}</h2>{section.paragraphs.map((paragraph, i) => <p key={i}>{paragraph}</p>)}{section.items && <ul>{section.items.map((item, i) => <li key={i}>{item}</li>)}</ul>}</section>)}<section><h2>{copy.public.pages_PublicInfoPage_077}</h2><p>{copy.public.pages_PublicInfoPage_078}</p><FeedbackLink className="v2-button v2-button-secondary" /></section></div><nav className="v2-document-index" aria-label={copy.v2.contents}><strong>{copy.v2.contents}</strong>
      {modern && <input className="v2-input" type="search" aria-label={copy.v2.findClause} placeholder={copy.v2.findClause} value={clause} onChange={event => setClause(event.target.value)} />}
      {!matches.length && <p role="status">{copy.v2.noMatches}</p>}
      {matches.map((section, index) => <a key={section.id} href={`#${section.id}`}><span>{String(index + 1).padStart(2, '0')}</span>{section.heading}</a>)}</nav></div>
  </article>
}

function Help() {
  const { content } = usePublicContent()
  const modern = useOptionalTheme()?.version === '3'
  const [expand, setExpand] = useState(false)
  const [search, setSearch] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const searching = Boolean(search.trim())
  const items = filterSearch(content.faq.items, search, (item) => `${item.question}\n${item.answer}`)
  const groups = groupFaqItems(items)
  return <div className="v2-help-workspace"><div className="v2-help-search"><p className="v2-lead">{content.faq.intro}</p><label className="v2-field" htmlFor="v2-faq-search"><span>{copy.public.faq_search_label}</span><span className="v2-search"><Search size={18} aria-hidden="true" /><input id="v2-faq-search" ref={input} type="search" value={search} placeholder={copy.public.faq_search_placeholder} aria-describedby="v2-faq-results" onChange={(event) => setSearch(event.target.value)} /></span></label>{search && <button type="button" className="v2-text-button" onClick={() => { setSearch(''); input.current?.focus() }}>{copy.public.faq_search_clear}</button>}<p id="v2-faq-results" role="status" className="v2-muted">{searching ? copy.public.faq_search_results(items.length) : copy.public.faq_total(items.length)}</p>
      <nav className="v2-help-groups" aria-label={copy.public.faq_groups_label}>{groups.map((group) => <a key={group.id} href={`#faq-${group.id}`}><span>{group.title}</span><small>{group.items.length}</small></a>)}</nav>
    </div>
    <section className="v2-help-answers" aria-label={copy.public.pages_PublicInfoPage_064}>
      {modern && !searching && items.length > 1 && <button type="button" className="v2-text-button" onClick={() => setExpand(!expand)}>{expand ? copy.v2.collapseAnswers : copy.v2.allAnswers}</button>}
      {!items.length && <EmptyState title={copy.public.faq_search_empty}>{copy.public.faq_search_empty_hint}</EmptyState>}
      {groups.map((group) => <section key={group.id} id={`faq-${group.id}`} className="v2-help-group" aria-labelledby={`faq-${group.id}-title`} tabIndex={-1}>
        <h2 id={`faq-${group.id}-title`}>{group.title}</h2>
        {group.items.map((item, index) => <details key={item.id} open={searching || (modern && expand) || undefined}><summary><span className="v2-section-number">{String(index + 1).padStart(2, '0')}</span><strong>{item.question}</strong><span aria-hidden="true">+</span></summary><div><p>{item.answer}</p>{item.action === 'qq_group' && <FeedbackLink className="v2-button v2-button-secondary" />}</div></details>)}
      </section>)}
    </section>
    <aside className="v2-help-contact"><SectionTitle title={content.faq.cta_heading} description={content.faq.cta_body} /><FeedbackLink className="v2-button v2-button-primary" /></aside>
  </div>
}

function Support() {
  const text = copy.feedback.support
  const { features } = useSiteFeatures()
  return <div className="v2-support-workspace">
    <div className="v2-support-start">
      <section className="v2-support-entry">
        <h2>{text.heading}</h2>
        <p>{text.intro}</p>
        <div className="v2-actions">
          <FeedbackLink className="v2-button v2-button-primary">{copy.feedback.newFeedback}<ArrowRight size={16} aria-hidden="true" /></FeedbackLink>
          <FeedbackLink className="v2-button v2-button-secondary" view="history">{copy.feedback.myFeedback}</FeedbackLink>
        </div>
        <p className="v2-muted">{text.accountHint}</p>
      </section>
      <section className="v2-support-follow-up">
        <h2>{text.followUpHeading}</h2>
        <p>{text.followUpHint}</p>
      </section>
    </div>
    {(features.faq || features.service_status) && <nav className="v2-support-shortcuts" aria-label={text.shortcuts}>
      {features.faq && <InternalLink to="/faq"><span><strong>{text.faqTitle}</strong><small>{text.faqHint}</small></span><ArrowRight size={18} aria-hidden="true" /></InternalLink>}
      {features.service_status && <InternalLink to="/status"><span><strong>{text.statusTitle}</strong><small>{text.statusHint}</small></span><ArrowRight size={18} aria-hidden="true" /></InternalLink>}
    </nav>}
    <div className="v2-support-information">
      <section>
        <h2>{text.preparationHeading}</h2>
        <ul className="v2-prose-list">{text.preparation.map((item) => <li key={item}>{item}</li>)}</ul>
        <p>{text.contextHint}</p>
      </section>
      <section className="v2-support-privacy">
        <h2>{text.privacyHeading}</h2>
        <p>{text.privacyHint}</p>
        <p>{productPolicies.support.forbidden_information.join('、')}。</p>
      </section>
    </div>
    <div className="v2-support-review">
      <details>
        <summary>{text.reviewHeading}</summary>
        <div><p>{text.reviewHint}</p><p>{text.orderHint}</p></div>
      </details>
      <p className="v2-support-response">{productPolicies.support.sla_statement}</p>
    </div>
  </div>
}
