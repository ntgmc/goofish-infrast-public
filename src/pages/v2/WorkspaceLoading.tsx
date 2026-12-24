import type { ReactNode } from 'react'
import { copy } from '../../copy'
import { DataActivity } from './components/DataActivity'
import { DataSkeleton, Placeholder, type SkeletonLayout } from './components/DataSkeleton'
import type { V2Section } from './navigation'
import V2LoadingScreen from './V2LoadingScreen'
import '../v3/schedule.css'

// Only reuse a data skeleton for a route when it represents the whole section.
const sections: Partial<Record<V2Section, SkeletonLayout>> = {
  overview: 'overview', inventory: 'inventory', tools: 'tools', plans: 'plans', balance: 'balance',
  announcements: 'announcements', updates: 'updates', purchase: 'purchase',
}

function loadingLabel(section: V2Section) {
  if (section === 'overview') return copy.v2.loading
  if (section === 'inventory') return copy.inventory.loading
  if (section === 'announcements') return copy.public.pages_AnnouncementsPage_006
  if (section === 'updates') return copy.v2.updatesLoading
  return copy.common.pages_tool_AccountDashboard_015
}

export function V2SectionLoading({ section }: { section: V2Section }) {
  const layout = sections[section]
  return <div className="v2-section-loading-region" data-skeleton={layout}>
    <DataActivity label={loadingLabel(section)} />
    {layout && <DataSkeleton layout={layout} />}
  </div>
}

export default function WorkspaceLoading({ section, progress }: { section: V2Section; progress?: ReactNode }) {
  const layout = sections[section]
  if (!layout) return <V2LoadingScreen label={loadingLabel(section)} />
  return <div className="v2-app">
    <div className="v2-sidebar" aria-hidden="true" inert>
      <div className="v2-sidebar-header"><div className="v2-brand"><img className="v2-brand-mark" src="/assets/maatool-v2-icon.svg" width="36" height="36" alt="" /><span><strong>{copy.v2.brand}</strong><small>{copy.v2.brandDescription}</small></span></div></div>
      <Placeholder width="100%" height="2.75rem" />
      <div className="v2-nav-scroll">{[4, 2].map(count => <div key={count} className="v2-nav-section">
        <div className="v2-nav-label"><Placeholder width="4rem" /></div>
        {Array.from({ length: count }, (_, i) => <div className="v2-nav-item" key={i}><Placeholder width="1.25rem" height="1.25rem" /><Placeholder width={i === 1 ? '55%' : '40%'} /></div>)}
      </div>)}</div>
    </div>
    <div className="v2-workspace">
      <div className="v2-topbar" aria-hidden="true"><Placeholder width="min(35%, 9rem)" /><Placeholder width="min(40%, 11rem)" height="2rem" /></div>
      <main className="v2-main" tabIndex={-1} data-route-focus>
        <div className={section === 'overview' ? undefined : 'v2-feature-content v2-page-section w-full'} data-v2-section={section}>
          <div className="v2-page-title"><DataActivity label={loadingLabel(section)} />
            {section === 'overview' && <div className="v2-banner-actions"><Placeholder width="2.75rem" height="2.75rem" /><Placeholder width="6rem" height="2.75rem" /></div>}
          </div>
          {progress}
          <DataSkeleton layout={layout} />
        </div>
      </main>
    </div>
  </div>
}
