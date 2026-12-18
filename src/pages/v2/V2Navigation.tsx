import { useEffect, useRef, useState } from 'react'
import { filterSearch } from '../../lib/search'
import { useOptionalTheme } from '../../lib/theme'
import { AnnouncementIcon, CollapsedIcon, ComparisonIcon, EditIcon, FacilitiesIcon, GenerateIcon, HelpIcon, MoreIcon, OperatorsIcon, OverviewIcon, PreferencesIcon, PricingIcon, ProjectsIcon, ReleasesIcon, ResultHistoryIcon, ServiceStatusIcon, SiteBenchmarkIcon, SupportIcon, ToolsIcon, UploadIcon } from '../../components/icons'
import Link from '../../components/InternalLink'
import { useLocation } from 'react-router'
import FeedbackButton from '../../components/FeedbackDialog'
import { copy } from '../../copy'
import { useSiteFeatures } from '../../lib/site-feature-context'
import type { OptionPanel, V2Session } from './OptionsDrawer'
import { accountSections, sectionLabels, toolSections, V2_GUEST_SECTIONS, v2Path, v2SectionAvailable, v2SectionFeature, v2SectionPauseNotice, type V2Section } from './navigation'

const text = copy.v2
const workspaceEntries = ['overview', 'generation', 'plans', 'lab'] as const
const utilityEntries = ['cultivation-projects', 'tools'] as const
const supportEntries = ['help', 'support'] as const
const productEntries = ['announcements', 'updates', 'benchmarks', 'pricing'] as const
const moreEntries = [...supportEntries, ...productEntries, 'status'] as const
const destinations: V2Section[] = [...workspaceEntries, 'tools', ...toolSections, ...accountSections, ...moreEntries, 'purchase', 'terms', 'privacy', 'disclaimer']
const icons = {
  overview: OverviewIcon, generation: GenerateIcon, plans: ResultHistoryIcon, lab: ComparisonIcon, 'cultivation-projects': ProjectsIcon, tools: ToolsIcon,
  announcements: AnnouncementIcon, pricing: PricingIcon, help: HelpIcon, support: SupportIcon, status: ServiceStatusIcon, updates: ReleasesIcon, benchmarks: SiteBenchmarkIcon,
}

export default function V2Navigation({ section, session, operatorCount, sampleOperators, onPanel, onClose }: {
  section: V2Section
  session: V2Session
  operatorCount: number
  sampleOperators: boolean
  onPanel: (panel: OptionPanel) => void
  onClose: () => void
}) {
  const { features, pauseNotices, access, grayFeatures } = useSiteFeatures()
  const location = useLocation()
  const canSearch = useOptionalTheme()?.version !== '3-alpha'
  const [query, setQuery] = useState('')
  const searching = canSearch && Boolean(query.trim())
  const searchResults = useRef<HTMLDivElement>(null)
  const more = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    function closeOutside(event: PointerEvent) {
      // Keep the opener visible when a nested dialog restores focus.
      if (document.querySelector('[data-slot="dialog-content"]')) return
      if (more.current && event.target instanceof Node && !more.current.contains(event.target)) more.current.open = false
    }
    document.addEventListener('pointerdown', closeOutside, true)
    return () => document.removeEventListener('pointerdown', closeOutside, true)
  }, [])
  function closeNavigation() {
    setQuery('')
    if (more.current) more.current.open = false
    onClose()
  }
  const signedIn = session.authStatus === 'authenticated' && Boolean(session.user)
  const moreCurrent = moreEntries.some((entry) => entry === section)
  function item(entry: V2Section, label = sectionLabels[entry]) {
    const pause = v2SectionPauseNotice(entry, pauseNotices)
    const feature = v2SectionFeature(entry)
    if (feature && access?.[feature] === false) return null
    if (!pause && !v2SectionAvailable(entry, features)) return null
    const Icon = icons[entry as keyof typeof icons] ?? (toolSections.includes(entry) ? ToolsIcon : MoreIcon)
    const current = section === entry
    const active = current || entry === 'tools' && !searching && toolSections.includes(section) && (!signedIn || section !== 'cultivation-projects')
    const contents = <><Icon size={19} aria-hidden="true" /><span>{label}</span>{pause ? <small className="v2-feature-pause-badge">{copy.features.paused_title}</small> : feature && grayFeatures?.includes(feature) ? <small className="v2-feature-pause-badge">{copy.features.rollout.badge}</small> : null}
      {entry === 'announcements' && session.announcementUnreadCount > 0 && <small>{session.announcementUnreadCount}</small>}</>
    return <Link key={entry} className={`v2-nav-item ${active ? 'v2-nav-active' : ''}`} to={v2Path(entry, session.activeProfile?.id)}
      state={{ authBackTo: `${location.pathname}${location.search}${location.hash}` }}
      aria-current={current ? 'page' : active ? 'location' : undefined} onClick={closeNavigation}>{contents}</Link>
  }
  const results = searching ? filterSearch(destinations.filter(entry => (signedIn || V2_GUEST_SECTIONS.includes(entry))
    && (!toolSections.includes(entry) || features.tools || entry === 'cultivation-projects')), query, entry => sectionLabels[entry])
    .map(entry => item(entry)).filter(Boolean) : []
  return <nav aria-label={text.navigation}>
    <div className="v2-nav-scroll">
      {canSearch && <input className="v3-nav-search" type="search" aria-label={text.jump} placeholder={text.jump} value={query} onChange={event => setQuery(event.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Escape' && query) { event.stopPropagation(); event.preventDefault(); setQuery('') }
          if (event.key === 'Enter' && results.length === 1) searchResults.current?.querySelector('a')?.click()
        }} />}
      {searching ? <div ref={searchResults} className="v2-nav-section">{results.length ? results : <p className="v2-muted" role="status">{text.noMatches}</p>}</div> : <>
      <div className="v2-nav-section" role="group" aria-label={signedIn ? text.sidebar.schedule : text.guestNavigation.title}>
        <p className="v2-nav-label" aria-hidden="true">{signedIn ? text.sidebar.schedule : text.guestNavigation.title}</p>
        {signedIn ? workspaceEntries.map((entry) => item(entry)) : <>
          {item('overview', text.guestNavigation.example)}
          {item('generation', text.generateMine)}
          {item('tools')}
          {item('pricing', text.guestNavigation.pricing)}
        </>}
      </div>
      {signedIn && utilityEntries.some((entry) => v2SectionAvailable(entry, features) || v2SectionPauseNotice(entry, pauseNotices)) && <div className="v2-nav-section" role="group" aria-label={text.sidebar.tools}>
        <p className="v2-nav-label" aria-hidden="true">{text.sidebar.tools}</p>
        {utilityEntries.map((entry) => item(entry))}
      </div>}
      <div className="v2-nav-section" role="group" aria-label={signedIn ? text.configuration : text.guestNavigation.configuration}>
        <p className="v2-nav-label" aria-hidden="true">{signedIn ? text.configuration : text.guestNavigation.configuration}</p>
        <div className="v2-config-shortcuts">
          <button type="button" className="v2-nav-item v2-config-shortcut" aria-label={text.sidebar.editOperators} aria-describedby="v2-nav-operator-count" aria-haspopup="dialog" onClick={() => onPanel('operators')}>
            <OperatorsIcon size={19} aria-hidden="true" /><span>{text.sidebar.editOperators}</span><small id="v2-nav-operator-count">{sampleOperators ? text.guestNavigation.operatorSample : operatorCount}</small><UploadIcon className="v2-nav-edit" size={14} aria-hidden="true" />
          </button>
          <button type="button" className="v2-nav-item v2-config-shortcut" aria-haspopup="dialog" onClick={() => onPanel('config')}><FacilitiesIcon size={19} aria-hidden="true" /><span>{text.sidebar.editConfig}</span><EditIcon className="v2-nav-edit" size={14} aria-hidden="true" /></button>
        </div>
      </div>
      </>}
    </div>
    <div className="v2-sidebar-bottom">
      <button type="button" className="v2-nav-item" aria-haspopup="dialog" onClick={() => onPanel('settings')}><PreferencesIcon size={19} aria-hidden="true" /><span>{text.appearance.title}</span></button>
      <details ref={more} className="v2-nav-disclosure" onBlur={(event) => {
        if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)
          && !document.querySelector('[data-slot="dialog-content"]')) event.currentTarget.open = false
      }} onKeyDown={(event) => {
        const disclosure = event.currentTarget
        if (!(event.target instanceof Node) || !disclosure.contains(event.target)) return
        if (event.key === 'Escape' && disclosure.open) {
          event.preventDefault()
          event.stopPropagation()
          disclosure.open = false
          disclosure.querySelector('summary')?.focus()
          return
        }
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || !disclosure.open && ['Home', 'End'].includes(event.key)) return
        event.preventDefault()
        disclosure.open = true
        const entries = Array.from(disclosure.querySelectorAll<HTMLElement>('.v2-nav-extra a[href], .v2-nav-extra button:not(:disabled)'))
        const index = entries.indexOf(document.activeElement as HTMLElement)
        let next = index + (event.key === 'ArrowUp' ? -1 : 1)
        if (event.key === 'Home') next = 0
        if (event.key === 'End' || index < 0 && event.key === 'ArrowUp') next = entries.length - 1
        entries[(next + entries.length) % entries.length]?.focus()
      }}>
        <summary className={`v2-nav-item ${moreCurrent ? 'v2-nav-active' : ''}`}><MoreIcon size={19} aria-hidden="true" /><span>{text.navigationMore}</span>
          {features.announcements && session.announcementUnreadCount > 0 && <small aria-label={text.unreadAnnouncements(session.announcementUnreadCount)}>{session.announcementUnreadCount}</small>}
          <CollapsedIcon className="v2-nav-chevron" size={16} aria-hidden="true" />
        </summary>
        <div className="v2-nav-extra">
          {(signedIn || supportEntries.some((entry) => v2SectionAvailable(entry, features))) && <div className="v2-nav-group" role="group" aria-label={text.navigationGroups.support}>
            <p className="v2-nav-group-label" aria-hidden="true">{text.navigationGroups.support}</p>
            {supportEntries.map((entry) => item(entry, entry === 'support' ? text.contactSupport : sectionLabels[entry]))}
            {signedIn && <FeedbackButton className="v2-nav-item" profileId={session.activeProfile?.id} />}
          </div>}
          {productEntries.some((entry) => (signedIn || entry !== 'pricing') && v2SectionAvailable(entry, features)) && <div className="v2-nav-group" role="group" aria-label={text.navigationGroups.product}>
            <p className="v2-nav-group-label" aria-hidden="true">{text.navigationGroups.product}</p>
            {productEntries.filter((entry) => signedIn || entry !== 'pricing').map((entry) => item(entry, entry === 'pricing' ? text.guestNavigation.pricing : sectionLabels[entry]))}
          </div>}
          <div className="v2-sidebar-menu-links">
            {item('status')}
          </div>
        </div>
      </details>
    </div>
  </nav>
}
