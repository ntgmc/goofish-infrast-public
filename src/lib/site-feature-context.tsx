import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useLocation } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { apiJson } from './api-client'
import type { FeaturePauseNotices, SiteFeatureKey, SiteFeatureSettingsV1, SiteFeatures } from './site-features'
import { computeEffectiveSiteFeatures, computeVisiblePauseNotices, DEFAULT_SITE_FEATURES, SITE_FEATURE_KEYS } from './site-features'
import { copy } from '../copy/index'

export const SITE_FEATURE_QUERY_KEY = ['public', 'features'] as const
import { FEATURE_SESSION_EVENT } from './feature-session'
import { USER_LOGOUT_EVENT, USER_SESSION_EXPIRED_EVENT } from './auth-navigation'

type FeatureStatus = 'loading' | 'ready' | 'error'
type FeatureResponse = SiteFeatureSettingsV1 & { access?: SiteFeatures; gray_features?: SiteFeatureKey[]; login_available?: boolean; user_id?: string | null }
type SiteFeatureContextValue = { status: FeatureStatus; features: SiteFeatures; access?: SiteFeatures; grayFeatures?: SiteFeatureKey[]; loginAvailable?: boolean; userId?: string | null; pauseNotices?: FeaturePauseNotices; updatedAt: string | null; retry: () => void }
const NO_PAUSE_NOTICES: FeaturePauseNotices = Object.freeze({})
const CLOSED_FEATURES = Object.fromEntries(SITE_FEATURE_KEYS.map((key) => [key, false])) as unknown as SiteFeatures
const SiteFeatureContext = createContext<SiteFeatureContextValue>({ status: 'ready', features: DEFAULT_SITE_FEATURES, pauseNotices: NO_PAUSE_NOTICES, updatedAt: null, retry: () => undefined })

export function SiteFeatureProvider({ children }: { children: ReactNode }) {
  const client = useQueryClient()
  const [session, setSession] = useState<{ account?: string | null; revision: number }>({ revision: 0 })
  const identity = useRef<string | null | undefined>(undefined)
  const location = useLocation()
  useEffect(() => {
    const changed = (event: Event) => {
      const next = (event as CustomEvent<string | null>).detail
      if (identity.current === next) return
      identity.current = next
      // A focus refresh can change the Cookie identity without changing the original query key.
      setSession(({ revision }) => ({ account: next, revision: revision + 1 }))
      void client.cancelQueries({ queryKey: SITE_FEATURE_QUERY_KEY })
      client.removeQueries({ queryKey: SITE_FEATURE_QUERY_KEY })
    }
    const cleared = () => changed(new CustomEvent(FEATURE_SESSION_EVENT, { detail: null }))
    window.addEventListener(FEATURE_SESSION_EVENT, changed)
    window.addEventListener(USER_LOGOUT_EVENT, cleared)
    window.addEventListener(USER_SESSION_EXPIRED_EVENT, cleared)
    return () => {
      window.removeEventListener(FEATURE_SESSION_EVENT, changed)
      window.removeEventListener(USER_LOGOUT_EVENT, cleared)
      window.removeEventListener(USER_SESSION_EXPIRED_EVENT, cleared)
    }
  }, [client])
  const query = useQuery({ queryKey: [...SITE_FEATURE_QUERY_KEY, session], staleTime: 0, refetchOnWindowFocus: 'always',
    queryFn: ({ signal }) => apiJson<FeatureResponse>('/api/site/features', { signal, fallbackMessage: copy.features.load_failed_body }) })
  const previousLocation = useRef(location.key)
  useEffect(() => {
    if (previousLocation.current === location.key) return
    previousLocation.current = location.key
    void query.refetch()
  }, [location.key, query.refetch])
  const retry = useCallback(() => { void query.refetch({ cancelRefetch: false }) }, [query.refetch])
  const status: FeatureStatus = query.isPending ? 'loading' : query.error ? 'error' : 'ready'
  const features = useMemo(() => {
    if (!query.data || query.error) return CLOSED_FEATURES
    const effective = computeEffectiveSiteFeatures(query.data)
    if (query.data.access?.ai_schedule_explanation === false) effective.schedule_explanation_avatar = false
    return effective
  }, [query.data, query.error])
  const pauseNotices = useMemo(() => query.data && !query.error ? query.data.pause_notices ?? computeVisiblePauseNotices(query.data) : NO_PAUSE_NOTICES, [query.data, query.error])
  const previousResponse = useRef<FeatureResponse | undefined>(undefined)
  useEffect(() => {
    if (!query.data) return
    const next = query.data
    if (next.user_id !== undefined) identity.current = next.user_id
    const previous = previousResponse.current
    previousResponse.current = next
    if (previous && (previous.user_id !== next.user_id || SITE_FEATURE_KEYS.some((key) => previous.access?.[key] && next.access?.[key] === false))) {
      void client.cancelQueries({ queryKey: ['user'] })
      client.removeQueries({ queryKey: ['user'] })
    }
  }, [client, query.data])
  const value = useMemo(() => ({ status, features, access: !query.data || query.error ? CLOSED_FEATURES : query.data.access,
    grayFeatures: query.data?.gray_features, loginAvailable: query.data?.login_available, userId: query.data?.user_id,
    pauseNotices, updatedAt: query.error ? null : query.data?.updated_at ?? null, retry }), [status, features, pauseNotices, query.error, query.data, retry])
  return <SiteFeatureContext.Provider value={value}>{children}</SiteFeatureContext.Provider>
}
export function useSiteFeatures(): SiteFeatureContextValue { return useContext(SiteFeatureContext) }
