import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type {
  Announcement,
  AuthSuccessResponse,
  AuthUser,
  LicenseConfig,
  LicenseFile,
  LicenseOperator,
  UserGameAccount,
  UserWorkspace,
  WorkspaceSavedConfigAction,
} from '../../lib/types'
import { ApiError, apiJson, apiVoid, getApiErrorCode } from '../../lib/api-client'
import { normalizeConfig, validateScheduleConfig } from '../../lib/config'
import { createAccountLicense, formatShanghaiDateTime, isSchedulableProfile } from './tool-utils'
import { usePublicAnnouncementsQuery } from '../../lib/announcement-query'
import { copy } from '../../copy/index'
import { resetSklandProfileSnapshot, syncSklandSnapshotSession } from '../../lib/skland-snapshot-client'
import { useTaskDraft } from '../../lib/task-drafts'
import { licenseConfigSchema } from '../../lib/workspace-validation'
import { USER_LOGOUT_EVENT } from '../../lib/auth-navigation'
import { canonicalJson, scheduleOperatorDigest } from '../../lib/crypto'
import { notifyFeatureSession } from '../../lib/feature-session'
import { useSiteFeatures } from '../../lib/site-feature-context'
import { projectFeatureWorkspace } from '../../lib/feature-data-projection'


export type WorkspacePatch = {
  operators?: LicenseOperator[] | null
  config?: LicenseConfig | null
  elite_overrides?: Record<string, number>
  saved_config_action?: WorkspaceSavedConfigAction
}
export type ConfigSyncStatus = 'idle' | 'pending' | 'saving' | 'failed' | 'conflict'
type ConfigDraft = { config: LicenseConfig; base: LicenseConfig | null; conflict?: boolean }

function restoreConflict(key: string | null): ConfigDraft | null {
  if (!key) return null
  try {
    const raw = sessionStorage.getItem(key)
    if (!raw) return null
    const value = JSON.parse(raw)
    const config = licenseConfigSchema.parse(value.config)
    const base = licenseConfigSchema.nullable().parse(value.base)
    return { config, base, conflict: true }
  } catch { return null }
}
export type AuthStatus = 'loading' | 'authenticated' | 'anonymous' | 'error'

const CONFIG_SAVE_DEBOUNCE_MS = 600

const defaultProfileKey = (userId: string) => `maatool:v2:default-profile:${userId}`

function readDefaultProfile(userId: string) {
  try { return window.localStorage.getItem(defaultProfileKey(userId)) } catch { return null }
}

function lastProfile(userId: string) {
  try { return window.localStorage.getItem(`maatool:v2:last-profile:${userId}`) } catch { return null }
}

function rememberedProfile(userId: string) {
  return readDefaultProfile(userId) || lastProfile(userId)
}

export function useToolSession(requestedProfileId?: string | null, rememberLastProfile = false, loadAnnouncementPopups = true) {
  const queryClient = useQueryClient()
  const { access, userId: featureAccount } = useSiteFeatures()
  const [authStatus, setAuthStatus] = useState<AuthStatus>('loading')
  const [authError, setAuthError] = useState<Error | null>(null)
  const [authRequestVersion, setAuthRequestVersion] = useState(0)
  const [user, setUser] = useState<AuthUser | null>(null)
  const featureUser = useRef(featureAccount ?? undefined)
  const profileOwner = rememberLastProfile ? featureAccount : undefined
  const [profiles, setProfiles] = useState<UserGameAccount[]>([])
  const [activeProfile, setActiveProfile] = useState<UserGameAccount | null>(null)
  const [defaultProfileId, setDefaultProfileId] = useState<string | null>(null)
  const [defaultProfileError, setDefaultProfileError] = useState(false)
  const preferenceOwner = rememberLastProfile ? user?.id : undefined
  useEffect(() => {
    if (!preferenceOwner) return
    const sync = (event: StorageEvent) => {
      if (event.key !== null && event.key !== defaultProfileKey(preferenceOwner)) return
      setDefaultProfileId(readDefaultProfile(preferenceOwner))
      setDefaultProfileError(false)
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [preferenceOwner])

  function setDefaultProfile(id: string | null) {
    if (!preferenceOwner) return
    try {
      const key = defaultProfileKey(preferenceOwner)
      if (id) window.localStorage.setItem(key, id)
      else window.localStorage.removeItem(key)
      setDefaultProfileId(id)
      setDefaultProfileError(false)
    } catch { setDefaultProfileError(true) }
  }

  const [workspace, setWorkspace] = useState<UserWorkspace | null>(null)
  const [importedFromFile, setImportedFromFile] = useState(false)
  const visibleWorkspace = useMemo(() => access ? projectFeatureWorkspace(workspace, access) : workspace, [workspace, access])
  const [license, setLicense] = useState<LicenseFile | null>(null)
  const [eliteOverrides, setEliteOverridesState] = useState<Record<string, number>>({})
  const draftKey = `workspace:${user?.id ?? 'guest'}:${activeProfile?.id ?? 'none'}:config`
  const conflictKey = user && activeProfile ? `${draftKey}:conflict` : null
  const [draft, setConfigOverrideState] = useTaskDraft<ConfigDraft | null>(draftKey, () => restoreConflict(conflictKey))
  const [conflictConfig, setConflictConfig] = useState<LicenseConfig | null>(null)
  useEffect(() => {
    if (!conflictKey) return
    const clear = () => { try { sessionStorage.removeItem(conflictKey) } catch { /* Tab storage is optional. */ } }
    if (!draft) clear()
    if (!draft?.conflict) return
    try { sessionStorage.setItem(conflictKey, JSON.stringify(draft)) } catch { /* Preserve the in-memory draft. */ }
    window.addEventListener(USER_LOGOUT_EVENT, clear)
    return () => window.removeEventListener(USER_LOGOUT_EVENT, clear)
  }, [conflictKey, draft])
  const configOverride = draft?.config ?? null
  const savedWorkspace = useRef<UserWorkspace | null>(null)
  const getSavedWorkspace = useCallback(() => savedWorkspace.current, [])
  const announcements = usePublicAnnouncementsQuery(loadAnnouncementPopups)
  const banner: Announcement | null = loadAnnouncementPopups ? announcements.data?.banner ?? null : null
  const popups: Announcement[] = loadAnnouncementPopups ? announcements.data?.popups ?? [] : []
  const [announcementUnreadCount, setAnnouncementUnreadCount] = useState(0)
  const [openingProfileId, setOpeningProfileId] = useState<string | null>(null)
  const [workspaceLoadError, setWorkspaceLoadError] = useState<string | null>(null)
  const [configSyncStatus, setConfigSyncStatus] = useState<ConfigSyncStatus>('idle')
  const workspacePatchQueueRef = useRef<Promise<void>>(Promise.resolve())
  const activeProfileRef = useRef<UserGameAccount | null>(null)
  const loadedAuthVersionRef = useRef(-1)
  const sessionGeneration = useRef(0)
  const workspaceRequest = useRef<AbortController | null>(null)
  const invalidateWorkspaceRequest = useCallback(() => {
    sessionGeneration.current += 1
    workspaceRequest.current?.abort()
    workspaceRequest.current = null
    setOpeningProfileId(null)
  }, [])
  const licenseRef = useRef<LicenseFile | null>(null)
  const configGenerationRef = useRef(0)
  const configSaveTimerRef = useRef<number | null>(null)
  const configSaveInFlightRef = useRef<Promise<void> | null>(null)
  const pendingConfigRef = useRef<(ConfigDraft & { profileId: string; generation: number }) | null>(null)

  activeProfileRef.current = activeProfile
  licenseRef.current = license

  const cancelPendingConfigSave = useCallback(() => {
    configGenerationRef.current += 1
    pendingConfigRef.current = null
    if (configSaveTimerRef.current !== null) {
      window.clearTimeout(configSaveTimerRef.current)
      configSaveTimerRef.current = null
    }
    setConfigSyncStatus('idle')
  }, [])

  const applyAuthPayloadInternal = useCallback((
    payload: AuthSuccessResponse | null,
    options: { preserveConfigDraft?: boolean } = {},
  ) => {
    syncSklandSnapshotSession(payload)
    const nextUser = payload?.user ?? null
    if (featureUser.current !== nextUser?.id) {
      featureUser.current = nextUser?.id
      notifyFeatureSession(nextUser?.id ?? null)
    }
    queryClient.removeQueries({ predicate: ({ queryKey }) => queryKey[0] === 'user' && queryKey[1] !== nextUser?.id })
    const nextProfiles = payload?.profiles ?? []
    const nextProfile = payload?.active_profile ?? null
    const nextWorkspace = payload?.workspace ?? null
    if (rememberLastProfile && nextUser && nextProfile && isSchedulableProfile(nextProfile)) {
      try { window.localStorage.setItem(`maatool:v2:last-profile:${nextUser.id}`, nextProfile.id) } catch { /* Storage may be disabled. */ }
    }
    setDefaultProfileId(rememberLastProfile && nextUser ? readDefaultProfile(nextUser.id) : null)
    if (!nextUser) setDefaultProfileError(false)
    setUser(nextUser)
    setProfiles(nextProfiles)
    setActiveProfile(nextProfile)
    activeProfileRef.current = nextProfile
    savedWorkspace.current = nextWorkspace
    setWorkspace(nextWorkspace)
    setAnnouncementUnreadCount(payload?.announcement_unread_count ?? 0)
    setEliteOverridesState(nextWorkspace?.elite_overrides ?? {})
    if (!options.preserveConfigDraft) {
      setImportedFromFile(false)
      cancelPendingConfigSave()
      setConfigOverrideState(null)
    }
    setLicense(nextProfile && nextWorkspace?.operators && nextWorkspace.config
      ? createAccountLicense(nextProfile, nextWorkspace.operators, nextWorkspace.config)
      : null)
  }, [cancelPendingConfigSave, queryClient, rememberLastProfile])

  const applyAuthPayload = useCallback((payload: AuthSuccessResponse | null) => {
    invalidateWorkspaceRequest()
    applyAuthPayloadInternal(payload, {
      preserveConfigDraft: Boolean(payload?.active_profile && pendingConfigRef.current?.profileId === payload.active_profile.id),
    })
    setAuthError(null)
    setAuthStatus(payload ? 'authenticated' : 'anonymous')
  }, [applyAuthPayloadInternal, invalidateWorkspaceRequest])

  const applyProfileMetadata = useCallback((saved: UserGameAccount) => {
    const merge = (current: UserGameAccount) => {
      if (current.id !== saved.id || current.user_id !== saved.user_id) return current
      if (current.updated_at && saved.updated_at && Date.parse(current.updated_at) > Date.parse(saved.updated_at)) return current
      return { ...current, display_name: saved.display_name, note: saved.note, updated_at: saved.updated_at }
    }
    setProfiles(current => current.map(merge))
    setActiveProfile(current => current && merge(current))
  }, [])

  const applySklandAuthorizationPayload = useCallback((payload: AuthSuccessResponse) => {
    if (payload.user.id !== user?.id) return
    syncSklandSnapshotSession(payload)
    setProfiles(payload.profiles)
    setActiveProfile((current) => payload.profiles.find((profile) => profile.id === current?.id) ?? current)
  }, [user?.id])

  useEffect(() => {
    if (!user || typeof BroadcastChannel === 'undefined') return
    const channel = new BroadcastChannel('maatool:skland-snapshot')
    let request: AbortController | undefined
    channel.onmessage = (event: MessageEvent<unknown>) => {
      const value = event.data as { authorization?: { userId?: unknown; profileId?: unknown } } | null
      const changed = value?.authorization
      if (changed?.userId !== user.id || typeof changed.profileId !== 'string') return
      request?.abort()
      const controller = new AbortController()
      request = controller
      const currentId = activeProfileRef.current?.id
      void apiJson<AuthSuccessResponse>(`/api/auth/me${currentId ? `?profile_id=${encodeURIComponent(currentId)}` : ''}`, { signal: controller.signal })
        .then((payload) => {
          if (controller.signal.aborted || payload.user?.id !== user.id) return
          applySklandAuthorizationPayload(payload)
          const profile = payload.profiles.find((profile) => profile.id === changed.profileId)
          if (profile?.skland_binding?.credential_status === 'available') resetSklandProfileSnapshot(user.id, profile)
        }).catch(() => undefined)
    }
    return () => { request?.abort(); channel.close() }
  }, [user?.id, applySklandAuthorizationPayload]) // eslint-disable-line react-hooks/exhaustive-deps

  const retryAuth = useCallback(() => {
    setAuthError(null)
    setAuthStatus('loading')
    setAuthRequestVersion((current) => current + 1)
  }, [])
  const accountChanged = authStatus === 'authenticated' && featureAccount !== undefined && featureAccount !== user?.id
  useEffect(() => {
    if (!accountChanged) return
    applyAuthPayload(null)
    retryAuth()
  }, [accountChanged, applyAuthPayload, retryAuth])

  useEffect(() => {
    if (requestedProfileId && activeProfileRef.current?.id === requestedProfileId && loadedAuthVersionRef.current === authRequestVersion) return
    loadedAuthVersionRef.current = authRequestVersion
    invalidateWorkspaceRequest()
    let cancelled = false
    const generation = sessionGeneration.current
    const obsolete = () => cancelled || generation !== sessionGeneration.current
    setAuthError(null)
    setAuthStatus('loading')

    const profileId = requestedProfileId || (profileOwner && rememberedProfile(profileOwner))
    const authUrl = profileId
      ? `/api/auth/me?profile_id=${encodeURIComponent(profileId)}`
      : '/api/auth/me'
    void apiJson<Partial<AuthSuccessResponse> & { user: AuthUser | null }>(authUrl, { fallbackMessage: copy.common.pages_tool_useToolSession_001 })
      .then(async (data) => {
        if (obsolete()) return
        if (data.user === null) {
          applyAuthPayload(null)
          return
        }
        if (!data.user) throw new Error(copy.common.pages_tool_useToolSession_001)
        if (rememberLastProfile && !requestedProfileId) {
          // Without a confirmed feature identity, only the session response can select the preference.
          const userId = data.user.id
          const preferred = profileOwner === userId ? profileId : rememberedProfile(userId)
          const loadProfile = (id: string) => apiJson<AuthSuccessResponse>(`/api/auth/me?profile_id=${encodeURIComponent(id)}`, {
            fallbackMessage: copy.common.pages_tool_useToolSession_001,
          })
          if (profileOwner !== userId && preferred && preferred !== data.active_profile?.id) {
            data = await loadProfile(preferred)
            if (obsolete()) return
          }
          const usable = data.active_profile && isSchedulableProfile(data.active_profile)
          let fallback = !usable && data.user ? data.profiles?.find(isSchedulableProfile) : undefined
          if (preferred && data.user?.id === userId && (!usable || data.active_profile?.id !== preferred)
            && readDefaultProfile(userId) === preferred) {
            try { window.localStorage.removeItem(defaultProfileKey(userId)) } catch { /* Storage may be disabled. */ }
            const last = lastProfile(userId)
            fallback = data.profiles?.find(profile => profile.id === last && isSchedulableProfile(profile)) ?? fallback
          }
          if (fallback && fallback.id !== data.active_profile?.id) data = await loadProfile(fallback.id)
        }
        if (!data.user && data.user !== null) throw new Error(copy.common.pages_tool_useToolSession_001)
        if (!obsolete()) applyAuthPayload(data.user ? data as AuthSuccessResponse : null)
      })
      .catch((caught: unknown) => {
        if (obsolete()) return
        setAuthError(caught instanceof Error ? caught : new Error(copy.common.pages_tool_useToolSession_001))
        setAuthStatus('error')
      })

    return () => {
      cancelled = true
    }
  }, [applyAuthPayload, authRequestVersion, invalidateWorkspaceRequest, requestedProfileId, rememberLastProfile, profileOwner])

  useEffect(() => () => {
    pendingConfigRef.current = null
    sessionGeneration.current += 1
    workspaceRequest.current?.abort()
    if (configSaveTimerRef.current !== null) window.clearTimeout(configSaveTimerRef.current)
  }, [])

  const refreshProfileWorkspace = useCallback(async (profile: UserGameAccount) => {
    workspaceRequest.current?.abort()
    const controller = new AbortController()
    workspaceRequest.current = controller
    const generation = sessionGeneration.current
    const current = () => workspaceRequest.current === controller && !controller.signal.aborted && generation === sessionGeneration.current
    cancelPendingConfigSave()
    setOpeningProfileId(profile.id)
    setWorkspaceLoadError(null)
    try {
      const data = await apiJson<AuthSuccessResponse>(`/api/user/workspace?profile_id=${encodeURIComponent(profile.id)}`, {
        fallbackMessage: copy.common.pages_tool_useToolSession_002, signal: controller.signal,
      })
      if (!current()) return false
      applyAuthPayload(data)
      return true
    } catch (caught) {
      if (!current()) return false
      const message = caught instanceof Error ? caught.message : copy.common.pages_tool_useToolSession_003
      setWorkspaceLoadError(message)
      throw caught
    } finally {
      if (current()) {
        workspaceRequest.current = null
        setOpeningProfileId(null)
      }
    }
  }, [applyAuthPayload, cancelPendingConfigSave])

  const persistWorkspacePatch = useCallback((patch: WorkspacePatch) => {
    const targetProfile = activeProfileRef.current
    if (!targetProfile) return Promise.reject(new Error(copy.common.pages_tool_useToolSession_004))
    const expected = 'config' in patch ? { expected_config: savedWorkspace.current?.config ?? null } : {}
    const runPatch = async () => {
      const send = (digest?: string) => apiJson<AuthSuccessResponse>('/api/user/workspace', {
        method: 'PATCH',
        json: { ...patch, ...expected, expected_operator_digest: digest, profile_id: targetProfile.id },
        fallbackMessage: copy.common.pages_tool_useToolSession_005,
      })
      const digest = 'operators' in patch ? await scheduleOperatorDigest([workspace?.operators ?? null, workspace?.elite_overrides ?? {}]) : undefined
      const data = await send(digest).catch(error => {
        if (!(error instanceof ApiError) || error.code !== 'operator_conflict' || !digest || activeProfileRef.current?.id !== targetProfile.id) throw error
        const current = error.data as { current_digest?: string; updated_at?: string }
        if (!current.current_digest || !current.updated_at || !window.confirm(copy.v2.confirmOperatorOverwrite(formatShanghaiDateTime(current.updated_at)))) throw error
        return send(current.current_digest)
      })
      if (activeProfileRef.current?.id === targetProfile.id) {
        applyAuthPayloadInternal(data, { preserveConfigDraft: true })
        if (patch.operators) setImportedFromFile(true)
      }
      return data
    }
    const request = workspacePatchQueueRef.current.then(runPatch, runPatch)
    workspacePatchQueueRef.current = request.then(() => undefined, () => undefined)
    return request
  }, [applyAuthPayloadInternal, workspace])

  const runPendingConfigSave = useCallback((): Promise<void> => {
    if (configSaveInFlightRef.current) return configSaveInFlightRef.current
    const pending = pendingConfigRef.current
    if (!pending || !validateScheduleConfig(normalizeConfig(pending.config)).ok) return Promise.resolve()
    const savePending = async () => {
      setConfigSyncStatus('saving')
      try {
        const save = () => apiJson<AuthSuccessResponse>('/api/user/workspace', {
          method: 'PATCH',
          json: { config: pending.config, expected_config: pending.base, profile_id: pending.profileId },
          fallbackMessage: copy.common.pages_tool_useToolSession_006,
        })
        const request = workspacePatchQueueRef.current.then(save, save)
        workspacePatchQueueRef.current = request.then(() => undefined, () => undefined)
        const data = await request
        if (!data.user) throw new Error(copy.common.pages_tool_useToolSession_006)
        const latest = pendingConfigRef.current
        if (latest?.profileId === pending.profileId && latest.generation === pending.generation) {
          applyAuthPayloadInternal(data, { preserveConfigDraft: true })
          pendingConfigRef.current = null
          setConfigOverrideState(null)
          setConfigSyncStatus('idle')
        } else if (latest?.profileId === pending.profileId) {
          // A newer local edit was based on the submitted draft, before any remote merge.
          latest.base = pending.config
          setConfigOverrideState({ config: latest.config, base: latest.base })
        }
      } catch (error) {
        const latest = pendingConfigRef.current
        if (latest?.profileId === pending.profileId && latest.generation === pending.generation) {
          if (getApiErrorCode(error) === 'config_conflict') {
            latest.conflict = true
            setConfigOverrideState({ config: latest.config, base: latest.base, conflict: true })
            setConflictConfig(null)
            setConfigSyncStatus('conflict')
            void apiJson<AuthSuccessResponse>(`/api/user/workspace?profile_id=${encodeURIComponent(latest.profileId)}`).then(data => {
              if (pendingConfigRef.current === latest && data.active_profile?.id === latest.profileId) setConflictConfig(data.workspace?.config ?? null)
            }).catch(() => { /* Reload remains available if the comparison cannot be read. */ })
          } else setConfigSyncStatus('failed')
        }
        if (getApiErrorCode(error) !== 'config_conflict') console.error(error)
      } finally {
        configSaveInFlightRef.current = null
        const latest = pendingConfigRef.current
        if (latest && latest.generation !== pending.generation) {
          await runPendingConfigSave()
        }
      }
    }
    configSaveInFlightRef.current = savePending()
    return configSaveInFlightRef.current
  }, [applyAuthPayloadInternal])

  const applyWorkspaceSnapshot = useCallback((profileId: string, nextWorkspace: UserWorkspace) => {
    const profile = activeProfileRef.current
    if (!profile || profile.id !== profileId) return
    savedWorkspace.current = nextWorkspace
    setWorkspace(nextWorkspace)
    setEliteOverridesState(nextWorkspace.elite_overrides ?? {})
    setLicense(nextWorkspace.operators && nextWorkspace.config
      ? createAccountLicense(profile, nextWorkspace.operators, nextWorkspace.config)
      : null)
  }, [])

  const setConfigOverride = useCallback((next: LicenseConfig | null) => {
    const profile = activeProfileRef.current
    const base = pendingConfigRef.current ? pendingConfigRef.current.base : savedWorkspace.current?.config ?? null
    const conflict = pendingConfigRef.current?.conflict
    setConfigOverrideState(next && { config: next, base, conflict })
    const nextConfig = next ?? licenseRef.current?.config ?? null
    if (!profile || !nextConfig) return
    const generation = ++configGenerationRef.current
    pendingConfigRef.current = { profileId: profile.id, generation, config: nextConfig, base, conflict }
    setConfigSyncStatus('pending')
    if (configSaveTimerRef.current !== null) window.clearTimeout(configSaveTimerRef.current)
    configSaveTimerRef.current = window.setTimeout(() => {
      configSaveTimerRef.current = null
      void runPendingConfigSave()
    }, CONFIG_SAVE_DEBOUNCE_MS)
  }, [runPendingConfigSave])

  const flushConfigSave = useCallback(async () => {
    if (configSaveTimerRef.current !== null) {
      window.clearTimeout(configSaveTimerRef.current)
      configSaveTimerRef.current = null
    }
    await runPendingConfigSave()
    return !pendingConfigRef.current
  }, [runPendingConfigSave])

  useEffect(() => {
    if (authStatus !== 'authenticated' || !activeProfile || !draft || pendingConfigRef.current) return
    if (canonicalJson(configOverride) === canonicalJson(workspace?.config)) {
      setConfigOverrideState(null)
      return
    }
    pendingConfigRef.current = { profileId: activeProfile.id, generation: ++configGenerationRef.current, ...draft }
    if (draft.conflict) setConflictConfig(workspace?.config ?? null)
    setConfigSyncStatus(draft.conflict ? 'conflict' : 'failed')
  }, [authStatus, activeProfile, configOverride, draft, workspace?.config, setConfigOverrideState])

  const retryConfigSave = useCallback(() => {
    const pending = pendingConfigRef.current
    if (!pending) return
    if (configSyncStatus === 'conflict') {
      if (!window.confirm(copy.workspace.config_discard_conflict)) return
      void apiJson<AuthSuccessResponse>(`/api/user/workspace?profile_id=${encodeURIComponent(pending.profileId)}`).then(data => {
        if (pendingConfigRef.current === pending && data.active_profile?.id === pending.profileId) applyAuthPayloadInternal(data)
      }).catch(() => { if (pendingConfigRef.current === pending) setWorkspaceLoadError(copy.common.pages_tool_useToolSession_003) })
      return
    }
    setConfigSyncStatus('pending')
    void flushConfigSave()
  }, [configSyncStatus, applyAuthPayloadInternal, flushConfigSave])

  const handleLogout = useCallback(async () => {
    if (!await flushConfigSave()) return
    cancelPendingConfigSave()
    invalidateWorkspaceRequest()
    await apiVoid('/api/auth/logout', { method: 'POST' })
    applyAuthPayload(null)
  }, [applyAuthPayload, cancelPendingConfigSave, flushConfigSave, invalidateWorkspaceRequest])

  const cdkProfiles = useMemo(() => profiles.filter(isSchedulableProfile), [profiles])
  const activeCdkProfile = activeProfile && isSchedulableProfile(activeProfile) ? activeProfile : cdkProfiles[0] ?? null

  return {
    authStatus: accountChanged ? 'loading' as const : authStatus,
    authError,
    retryAuth,
    authLoading: authStatus === 'loading' || accountChanged,
    user,
    profiles,
    activeProfile,
    defaultProfileId,
    defaultProfileError,
    setDefaultProfile,
    activeCdkProfile,
    cdkProfiles,
    workspace: visibleWorkspace, importedFromFile,
    license,
    setLicense,
    eliteOverrides,
    configOverride,
    setConfigOverride,
    configSyncStatus,
    conflictConfig: configSyncStatus === 'conflict' ? conflictConfig : null,
    flushConfigSave,
    getSavedWorkspace,
    retryConfigSave,
    banner,
    popups,
    announcementUnreadCount,
    setAnnouncementUnreadCount,
    openingProfileId,
    workspaceLoadError,
    applyAuthPayload,
    applyProfileMetadata,
    applySklandAuthorizationPayload,
    refreshProfileWorkspace,
    applyWorkspaceSnapshot,
    persistWorkspacePatch,
    handleLogout,
  }
}
