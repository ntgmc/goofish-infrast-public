import { lazy, Suspense, useCallback, useEffect, type ReactNode } from 'react'
import { DialogSurfaceProvider } from '../../components/ui/dialog'
import { NotificationCenterProvider } from '../../components/NotificationCenter'
import { InternalLinkProvider } from '../../components/InternalLink'
import { useLocation, useSearchParams } from 'react-router'
import { copy } from '../../copy'
import { useSiteFeatures } from '../../lib/site-feature-context'
import { isSchedulableProfile } from '../tool/tool-utils'
import { useToolSession } from '../tool/useToolSession'
import V2LoadingScreen from './V2LoadingScreen'
import WorkspaceLoading from './WorkspaceLoading'
import AnimationInspector from './AnimationInspector'
import type { V2Session } from './OptionsDrawer'
import { V2_PUBLIC_SECTIONS, v2Href, v2Section, type V2Section } from './navigation'
import './v2.css'
import './workspace-pages.css'

const ConnectedDashboard = lazy(() => import('./V2ConnectedDashboard'))
const loadGuestDashboard = () => import('./V2GuestDashboard')
const GuestDashboard = lazy(loadGuestDashboard)

export default function V2Page() {
  const [params] = useSearchParams()
  const { hash, pathname } = useLocation()
  const section = v2Section(params, hash, pathname)
  const publicPage = V2_PUBLIC_SECTIONS.includes(section)
  const session = useToolSession(params.get('profile_id'), true, section !== 'announcements')
  const features = useSiteFeatures()
  useEffect(() => {
    if (section !== 'overview' || features.userId !== null || session.authStatus !== 'loading') return
    // Warm the sample first so detail requests cannot queue ahead of it. React.lazy handles load errors on render.
    void loadGuestDashboard().then(({ loadOverview }) => loadOverview()).catch(() => undefined)
  }, [section, features.userId, session.authStatus])
  useEffect(() => {
    const root = document.documentElement
    const visibility = () => root.toggleAttribute('data-v2-hidden', document.hidden)
    visibility()
    document.addEventListener('visibilitychange', visibility)
    return () => { document.removeEventListener('visibilitychange', visibility); root.removeAttribute('data-v2-hidden') }
  }, [])

  if (features.status === 'loading') return <WorkspaceLoading section={section} />
  if (features.status === 'error') return <V2LoadingScreen error={copy.features.load_failed_body} onRetry={features.retry} retryLabel={copy.features.retry} />
  if (!publicPage && session.authStatus === 'loading') return <WorkspaceLoading section={section} />
  if (!publicPage && session.authStatus === 'error') return <V2LoadingScreen error={copy.common.pages_ToolPage_003} onRetry={session.retryAuth} retryLabel={copy.common.pages_ToolPage_005} />

  if (session.authStatus === 'authenticated' && features.features.site && features.features.profiles && features.access?.schedule_generation !== false && session.user && session.activeProfile && session.license && isSchedulableProfile(session.activeProfile)) {
    return <SessionProviders session={session} section={section}><ConnectedDashboard key={`${session.activeProfile.id}:${JSON.stringify(features.access)}`} session={session} /></SessionProviders>
  }

  return <SessionProviders session={session} section={section}><GuestDashboard session={session} /></SessionProviders>
}

function SessionProviders({ session, section, children }: { session: V2Session; section: V2Section; children: ReactNode }) {
  const resolveHref = useCallback((href: string) => v2Href(href, session.activeProfile?.id), [session.activeProfile?.id])
  const dashboard = <Suspense fallback={<WorkspaceLoading section={section} />}>{children}</Suspense>
  return <InternalLinkProvider value={resolveHref}><DialogSurfaceProvider value="v2-dialog v2-feature-content"><AnimationInspector userId={session.authStatus === 'authenticated' ? session.user?.id ?? null : null}>{session.authStatus === 'authenticated' && session.user ? <NotificationCenterProvider userId={session.user.id}>{dashboard}</NotificationCenterProvider> : dashboard}</AnimationInspector></DialogSurfaceProvider></InternalLinkProvider>
}
