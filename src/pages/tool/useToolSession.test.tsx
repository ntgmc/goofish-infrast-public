// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '../../test/query-render'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthSuccessResponse, LicenseConfig } from '../../lib/types'
import { CONFIG_PRESETS, normalizeConfig } from '../../lib/config'
import { FACILITY_IDS, getFacilityIds } from '../../lib/facility-layout'
import { useToolSession } from './useToolSession'

const baseConfig = {
  layout: '2-4-3',
  desc: 'base',
  schedule_mode: 'maa',
  dormitory_rule: 'fixed',
  trading_stations_count: 2,
  manufacturing_stations_count: 4,
  facility_layout: getFacilityIds({ trading_stations_count: 2, manufacturing_stations_count: 4 }),
  product_requirements: { trading_stations: { gold: 2 }, manufacturing_stations: { gold: 2, exp: 2 } },
} as LicenseConfig

function authPayload(config: LicenseConfig, profileId = 'profile-1'): AuthSuccessResponse {
  return {
    user: { id: 'user-1' },
    profiles: [{ id: profileId, kind: 'cdk' }],
    active_profile: { id: profileId, kind: 'cdk' },
    workspace: { profile_id: profileId, operators: [], config, elite_overrides: {}, saved_configs: [], result_history: [] },
    announcement_unread_count: 0,
  } as unknown as AuthSuccessResponse
}

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

function errorResponse(status: number): Response {
  return new Response(JSON.stringify({ error: `auth failure ${status}` }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('useToolSession config synchronization', () => {
  it('skips the full popup feed on announcement pages and resumes it without reloading auth', async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/api/announcement') return new Response(null, { status: 204 })
      return jsonResponse(authPayload(baseConfig))
    })
    vi.stubGlobal('fetch', fetch)
    const { result, rerender } = renderHook(({ popups }) => useToolSession(null, true, popups), { initialProps: { popups: false } })
    await waitFor(() => expect(result.current.authStatus).toBe('authenticated'))
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/auth/me'])
    rerender({ popups: true })
    await waitFor(() => expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/auth/me', '/api/announcement']))
  })

  beforeEach(() => { vi.useRealTimers(); window.localStorage.clear(); window.sessionStorage.clear() })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it.each([true, false])('retries an operator conflict only with explicit approval (%s)', async approve => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(approve)
    const sent: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
      if (init?.method === 'PATCH') {
        sent.push(JSON.parse(init.body).expected_operator_digest)
        if (sent.length === 1) return Response.json({ code: 'operator_conflict', error: '已修改', current_digest: 'b'.repeat(64), updated_at: '2026-12-01T00:00:00Z' }, { status: 409 })
      }
      return jsonResponse(authPayload(baseConfig))
    }))
    const { result } = renderHook(() => useToolSession(null, false, false))
    await waitFor(() => expect(result.current.activeProfile).toBeTruthy())
    await act(async () => {
      const request = result.current.persistWorkspacePatch({ operators: [], elite_overrides: {} })
      if (approve) await request
      else await expect(request).rejects.toMatchObject({ code: 'operator_conflict' })
    })
    expect(confirm).toHaveBeenCalledOnce()
    expect(sent).toEqual([expect.stringMatching(/^[a-f0-9]{64}$/), ...(approve ? ['b'.repeat(64)] : [])])
  })

  it('merges only saved profile metadata into the current session without cancelling the draft', async () => {
    const payload = authPayload(baseConfig)
    const current = { ...payload.active_profile!, user_id: payload.user.id, permission: 'advanced' as const, display_name: 'A' }
    const other = { ...current, id: 'profile-2', display_name: 'B' }
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ ...payload, active_profile: current, profiles: [current, other] })))
    const { result } = renderHook(() => useToolSession(current.id, true, false))
    await waitFor(() => expect(result.current.authStatus).toBe('authenticated'))
    act(() => result.current.setConfigOverride({ ...baseConfig, desc: 'Draft' }))
    const workspace = result.current.workspace
    const edited = { ...other, display_name: 'B2', note: 'New', permission: 'recommended' as const }
    act(() => result.current.applyProfileMetadata(edited))
    expect(result.current.activeProfile).toEqual(current)
    expect(result.current.profiles[1]).toEqual({ ...other, display_name: 'B2', note: 'New' })
    act(() => result.current.applyProfileMetadata({ ...current, display_name: 'A2', updated_at: '2026-12-23T00:00:00Z' }))
    act(() => result.current.applyProfileMetadata({ ...current, display_name: 'Stale', updated_at: '2026-12-22T00:00:00Z' }))
    expect(result.current.activeProfile?.display_name).toBe('A2')
    expect(result.current.workspace).toBe(workspace)
    expect(result.current.configOverride?.desc).toBe('Draft')
    expect(window.localStorage.getItem('maatool:v2:last-profile:user-1')).toBe(current.id)
  })

  it('merges authorization for another selected tool profile without replacing the active workspace or config draft', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(authPayload(baseConfig))))
    const { result } = renderHook(() => useToolSession(null, false, false))
    await waitFor(() => expect(result.current.authStatus).toBe('authenticated'))
    act(() => result.current.setConfigOverride({ ...baseConfig, desc: 'Unsaved draft' }))
    const workspace = result.current.workspace
    const response = authPayload({ ...baseConfig, desc: 'Other workspace' }, 'profile-2')
    response.profiles.unshift({ ...result.current.activeProfile!, skland_binding: undefined })
    act(() => result.current.applySklandAuthorizationPayload(response))
    expect(result.current.activeProfile?.id).toBe('profile-1')
    expect(result.current.workspace).toBe(workspace)
    expect(result.current.configOverride?.desc).toBe('Unsaved draft')
    expect(result.current.profiles.map((profile) => profile.id)).toEqual(['profile-1', 'profile-2'])
  })

  it('updates authorization metadata from another tab while keeping this tab on its current profile', async () => {
    const channels: Array<{ onmessage?: (event: MessageEvent) => void }> = []
    vi.stubGlobal('BroadcastChannel', class {
      onmessage?: (event: MessageEvent) => void
      constructor() { channels.push(this) }
      postMessage() {}
      close() {}
    })
    const fetch = vi.fn(async () => jsonResponse(authPayload(baseConfig)))
    vi.stubGlobal('fetch', fetch)
    const { result } = renderHook(() => useToolSession(null, false, false))
    await waitFor(() => expect(result.current.authStatus).toBe('authenticated'))
    const response = authPayload(baseConfig)
    response.profiles[0].skland_binding = { uid: 'uid', credential_status: 'available' } as NonNullable<AuthSuccessResponse['profiles'][number]['skland_binding']>
    fetch.mockResolvedValueOnce(jsonResponse(response))
    act(() => channels.find((channel) => channel.onmessage)?.onmessage?.(new MessageEvent('message', { data: { authorization: { userId: 'user-1', profileId: 'profile-1' } } })))
    await waitFor(() => expect(result.current.activeProfile?.skland_binding?.credential_status).toBe('available'))
    expect(fetch).toHaveBeenLastCalledWith('/api/auth/me?profile_id=profile-1', expect.any(Object))
  })

  it.each(['logout', 'switch', 'replacement'])('ignores stale workspace data after %s and tells callers to skip navigation', async (mode) => {
    let resolve!: (value: Response) => void
    const pending = new Promise<Response>((done) => { resolve = done })
    vi.stubGlobal('fetch', vi.fn(async (input) => String(input).includes('/api/user/workspace?profile_id=old') ? pending
      : jsonResponse(authPayload(baseConfig, String(input).includes('profile_id=new') ? 'new' : 'profile-1'))))
    const { result } = renderHook(() => useToolSession('profile-1', false, false))
    await waitFor(() => expect(result.current.authStatus).toBe('authenticated'))
    let slow!: Promise<boolean>
    act(() => { slow = result.current.refreshProfileWorkspace(authPayload(baseConfig, 'old').active_profile!) })
    if (mode === 'logout') await act(async () => result.current.handleLogout())
    else if (mode === 'switch') await act(async () => result.current.refreshProfileWorkspace(authPayload(baseConfig, 'new').active_profile!))
    else act(() => result.current.applyAuthPayload(authPayload(baseConfig, 'new')))
    await act(async () => { resolve(jsonResponse(authPayload(baseConfig, 'old'))); expect(await slow).toBe(false) })
    expect(result.current.activeProfile?.id ?? null).toBe(mode === 'logout' ? null : 'new')
    expect(result.current.openingProfileId).toBeNull()
  })

  it('restores the last v2 profile before exposing the authenticated workspace and remembers switches', async () => {
    window.localStorage.setItem('maatool:v2:last-profile:user-1', 'profile-2')
    const requestedUrls: string[] = []
    let restore!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => { restore = resolve })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      requestedUrls.push(url)
      if (url === '/api/announcement') return new Response(null, { status: 204 })
      if (url === '/api/auth/me?profile_id=profile-2') return pending
      if (url === '/api/auth/me') return jsonResponse(authPayload(baseConfig))
      if (url === '/api/user/workspace?profile_id=profile-3') return jsonResponse(authPayload(baseConfig, 'profile-3'))
      throw new Error(`Unexpected request: ${url}`)
    }))
    const { result, unmount } = renderHook(() => useToolSession(null, true))
    await waitFor(() => expect(requestedUrls).toContain('/api/auth/me?profile_id=profile-2'))
    expect(result.current.authStatus).toBe('loading')
    expect(result.current.activeProfile).toBeNull()
    await act(async () => restore(jsonResponse(authPayload(baseConfig, 'profile-2'))))
    await waitFor(() => expect(result.current.activeProfile?.id).toBe('profile-2'))
    expect(window.localStorage.getItem('maatool:v2:last-profile:user-1')).toBe('profile-2')
    await act(async () => result.current.refreshProfileWorkspace(authPayload(baseConfig, 'profile-3').active_profile!))
    expect(window.localStorage.getItem('maatool:v2:last-profile:user-1')).toBe('profile-3')
    unmount()
  })

  it('ignores an outstanding remembered-profile load after navigating to an explicit profile', async () => {
    window.localStorage.setItem('maatool:v2:last-profile:user-1', 'profile-2')
    let restore!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => { restore = resolve })
    const requestedUrls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      requestedUrls.push(url)
      if (url === '/api/announcement') return new Response(null, { status: 204 })
      if (url.endsWith('profile_id=profile-2')) return pending
      return jsonResponse(authPayload(baseConfig, url.includes('profile_id=') ? 'profile-3' : 'profile-1'))
    }))
    const { result, rerender } = renderHook(({ id }: { id: string | null }) => useToolSession(id, true), { initialProps: { id: null as string | null } })
    await waitFor(() => expect(requestedUrls).toContain('/api/auth/me?profile_id=profile-2'))
    rerender({ id: 'profile-3' })
    await waitFor(() => expect(result.current.activeProfile?.id).toBe('profile-3'))
    await act(async () => restore(jsonResponse(authPayload(baseConfig, 'profile-2'))))
    expect(result.current.activeProfile?.id).toBe('profile-3')
    expect(window.localStorage.getItem('maatool:v2:last-profile:user-1')).toBe('profile-3')
  })

  it('syncs a default changed in another tab without switching and reports blocked storage', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(authPayload(baseConfig))))
    const { result } = renderHook(() => useToolSession(null, true, false))
    await waitFor(() => expect(result.current.authStatus).toBe('authenticated'))
    const key = 'maatool:v2:default-profile:user-1'
    localStorage.setItem(key, 'profile-2')
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key })) })
    expect(result.current.defaultProfileId).toBe('profile-2')
    expect(result.current.activeProfile?.id).toBe('profile-1')
    vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new Error('blocked') })
    act(() => result.current.setDefaultProfile('profile-1'))
    expect(result.current.defaultProfileError).toBe(true)
    expect(result.current.defaultProfileId).toBe('profile-2')
    act(() => result.current.setDefaultProfile('profile-1'))
    expect(result.current.defaultProfileError).toBe(false)
    expect(localStorage.getItem(key)).toBe('profile-1')
  })

  it.each(['last-profile', 'default-profile'])('falls back to an available profile when the %s is archived', async (preference) => {
    window.localStorage.setItem(`maatool:v2:${preference}:user-1`, 'archived')
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/announcement') return new Response(null, { status: 204 })
      const payload = authPayload(baseConfig, url.endsWith('profile_id=profile-2') ? 'profile-2' : 'profile-1')
      if (url.endsWith('profile_id=archived')) {
        payload.active_profile = { ...payload.active_profile!, id: 'archived', archived_at: '2026-01-01' }
        payload.profiles = [payload.active_profile, authPayload(baseConfig, 'profile-2').active_profile!]
      }
      return jsonResponse(payload)
    }))
    const { result } = renderHook(() => useToolSession(null, true))
    await waitFor(() => expect(result.current.authStatus).toBe('authenticated'))
    expect(result.current.activeProfile?.id).toBe('profile-2')
    expect(window.localStorage.getItem('maatool:v2:last-profile:user-1')).toBe('profile-2')
    expect(window.localStorage.getItem('maatool:v2:default-profile:user-1')).toBeNull()
  })

  it('restores the last available profile when the default no longer exists', async () => {
    localStorage.setItem('maatool:v2:default-profile:user-1', 'missing')
    localStorage.setItem('maatool:v2:last-profile:user-1', 'profile-2')
    const previous = authPayload(baseConfig, 'profile-2')
    const initial = authPayload(baseConfig)
    initial.profiles.push(previous.active_profile!)
    vi.stubGlobal('fetch', vi.fn(async input => jsonResponse(String(input).endsWith('profile_id=profile-2') ? previous : initial)))
    const { result } = renderHook(() => useToolSession(null, true, false))
    await waitFor(() => expect(result.current.activeProfile?.id).toBe('profile-2'))
    expect(result.current.defaultProfileId).toBeNull()
    expect(localStorage.getItem('maatool:v2:default-profile:user-1')).toBeNull()
  })

  it.each(['missing-profile', 'merged-preview'])('replaces a stale v2 preference with the server-selected profile (%s)', async (remembered) => {
    window.localStorage.setItem('maatool:v2:last-profile:user-1', remembered)
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/api/announcement') return new Response(null, { status: 204 })
      return jsonResponse(authPayload(baseConfig, String(input).includes('profile_id=') ? 'profile-2' : 'profile-1'))
    }))
    const { result } = renderHook(() => useToolSession(null, true))
    await waitFor(() => expect(result.current.authStatus).toBe('authenticated'))
    expect(result.current.activeProfile?.id).toBe('profile-2')
    expect(window.localStorage.getItem('maatool:v2:last-profile:user-1')).toBe('profile-2')
  })

  it.each([true, false])('gives a URL profile priority and keeps memory opt-in (%s)', async (remember) => {
    window.localStorage.setItem('maatool:v2:last-profile:user-1', 'profile-2')
    const requestedUrls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      requestedUrls.push(String(input))
      if (String(input) === '/api/announcement') return new Response(null, { status: 204 })
      return jsonResponse(authPayload(baseConfig, 'profile-3'))
    }))
    const { result } = renderHook(() => useToolSession('profile-3', remember))
    await waitFor(() => expect(result.current.authStatus).toBe('authenticated'))
    expect(requestedUrls).toEqual(expect.arrayContaining(['/api/auth/me?profile_id=profile-3']))
    expect(requestedUrls).not.toContain('/api/auth/me?profile_id=profile-2')
    expect(window.localStorage.getItem('maatool:v2:last-profile:user-1')).toBe(remember ? 'profile-3' : 'profile-2')
  })

  it('isolates v2 preferences by login account and tolerates unavailable storage', async () => {
    window.localStorage.setItem('maatool:v2:last-profile:other-user', 'foreign-profile')
    const requestedUrls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      requestedUrls.push(String(input))
      if (String(input) === '/api/announcement') return new Response(null, { status: 204 })
      return jsonResponse(authPayload(baseConfig))
    }))
    const first = renderHook(() => useToolSession(null, true))
    await waitFor(() => expect(first.result.current.authStatus).toBe('authenticated'))
    expect(requestedUrls).not.toContain('/api/auth/me?profile_id=foreign-profile')
    expect(window.localStorage.getItem('maatool:v2:last-profile:other-user')).toBe('foreign-profile')
    first.unmount()
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    const second = renderHook(() => useToolSession(null, true))
    await waitFor(() => expect(second.result.current.authStatus).toBe('authenticated'))
    expect(second.result.current.activeProfile?.id).toBe('profile-1')
  })

  it('requests the profile selected by the URL when restoring the session', async () => {
    const requestedUrls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      requestedUrls.push(url)
      if (url === '/api/announcement') return new Response(null, { status: 204 })
      if (url === '/api/auth/me?profile_id=profile-2') return jsonResponse(authPayload(baseConfig, 'profile-2'))
      throw new Error(`Unexpected request: ${url}`)
    }))

    const { result } = renderHook(() => useToolSession('profile-2'))

    await waitFor(() => expect(result.current.authLoading).toBe(false))
    expect(requestedUrls).toContain('/api/auth/me?profile_id=profile-2')
    expect(result.current.activeProfile?.id).toBe('profile-2')
    expect(result.current.authStatus).toBe('authenticated')
  })

  it('treats only a successful null-user response as anonymous', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/announcement') return new Response(null, { status: 204 })
      if (url === '/api/auth/me') return jsonResponse({
        user: null,
        profiles: [],
        active_profile: null,
        workspace: null,
      })
      throw new Error(`Unexpected request: ${url}`)
    }))

    const { result } = renderHook(() => useToolSession())
    await waitFor(() => expect(result.current.authStatus).toBe('anonymous'))
    expect(result.current.authError).toBeNull()
    expect(result.current.user).toBeNull()
  })

  it.each([false, true])('rejects a successful response that omits the user field (restoring: %s)', async (remember) => {
    window.localStorage.setItem('maatool:v2:last-profile:user-1', 'profile-2')
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/api/announcement') return new Response(null, { status: 204 })
      if (remember && String(input) === '/api/auth/me') return jsonResponse(authPayload(baseConfig))
      return jsonResponse({ profiles: [], active_profile: null, workspace: null })
    }))

    const { result } = renderHook(() => useToolSession(null, remember))
    await waitFor(() => expect(result.current.authStatus).toBe('error'))
    expect(result.current.authError).toBeInstanceOf(Error)
    expect(result.current.user).toBeNull()
  })

  it.each([401, 500, 503])('enters auth error for an HTTP %s response', async (status) => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/api/announcement') return new Response(null, { status: 204 })
      return errorResponse(status)
    }))

    const { result } = renderHook(() => useToolSession())
    await waitFor(() => expect(result.current.authStatus).toBe('error'))
    expect(result.current.authError).toBeInstanceOf(Error)
    expect(result.current.user).toBeNull()
  })

  it('enters auth error for a network failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/api/announcement') return new Response(null, { status: 204 })
      throw new TypeError('network offline')
    }))

    const { result } = renderHook(() => useToolSession())
    await waitFor(() => expect(result.current.authStatus).toBe('error'))
    expect(result.current.authError?.message).toBe('确认登录信息失败')
  })

  it('preserves an authenticated snapshot on failure and restores it after retry', async () => {
    let authRequest = 0
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/announcement') return new Response(null, { status: 204 })
      authRequest += 1
      if (authRequest === 1) return jsonResponse(authPayload(baseConfig))
      if (authRequest === 2) return errorResponse(503)
      return jsonResponse(authPayload({ ...baseConfig, desc: 'restored' }))
    }))

    const { result } = renderHook(() => useToolSession())
    await waitFor(() => expect(result.current.authStatus).toBe('authenticated'))
    const originalUser = result.current.user

    act(() => result.current.retryAuth())
    await waitFor(() => expect(result.current.authStatus).toBe('error'))
    expect(result.current.user).toBe(originalUser)
    expect(result.current.workspace?.config?.desc).toBe('base')

    act(() => result.current.retryAuth())
    await waitFor(() => expect(result.current.authStatus).toBe('authenticated'))
    expect(result.current.authError).toBeNull()
    expect(result.current.workspace?.config?.desc).toBe('restored')
  })

  it('preserves a stale draft on conflict until the user confirms loading the saved version', async () => {
    const remote = { ...baseConfig, recycling_station_level: 1 }
    const local = { ...baseConfig, recycling_station_level: 2 }
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith('/api/auth/me')) return jsonResponse(authPayload(baseConfig))
      if (init?.method === 'PATCH') {
        expect(JSON.parse(String(init.body))).toMatchObject({ expected_config: baseConfig, config: local })
        return Response.json({ code: 'config_conflict', error: 'conflict' }, { status: 409 })
      }
      return jsonResponse(authPayload(remote))
    }))
    const first = renderHook(() => useToolSession(null, false, false))
    await waitFor(() => expect(first.result.current.authStatus).toBe('authenticated'))
    act(() => first.result.current.setConfigOverride(local))
    await act(async () => { expect(await first.result.current.flushConfigSave()).toBe(false) })
    await waitFor(() => expect(first.result.current.conflictConfig).toEqual(remote))
    first.unmount()
    const { result } = renderHook(() => useToolSession(null, false, false))
    await waitFor(() => expect(result.current.configSyncStatus).toBe('conflict'))
    vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    act(() => result.current.retryConfigSave())
    expect(result.current.configOverride).toEqual(local)
    act(() => result.current.retryConfigSave())
    await waitFor(() => expect(result.current.configOverride).toBeNull())
    expect(result.current.workspace?.config).toEqual(remote)
    expect(window.sessionStorage.getItem('workspace:user-1:profile-1:config:conflict')).toBeNull()
  })

  it('debounces edits and sends only the latest config snapshot', async () => {
    const workspaceRequests: LicenseConfig[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/announcement') return new Response(null, { status: 204 })
      if (url === '/api/auth/me') return jsonResponse(authPayload(baseConfig))
      const body = JSON.parse(String(init?.body)) as { config: LicenseConfig }
      workspaceRequests.push(body.config)
      return jsonResponse(authPayload(body.config))
    }))

    const { result } = renderHook(() => useToolSession())
    await waitFor(() => expect(result.current.authLoading).toBe(false))
    vi.useFakeTimers()
    const first = { ...baseConfig, desc: 'first' }
    const latest = { ...baseConfig, desc: 'latest' }
    act(() => {
      result.current.setConfigOverride(first)
      result.current.setConfigOverride(latest)
      vi.advanceTimersByTime(599)
    })
    expect(workspaceRequests).toHaveLength(0)
    await act(async () => {
      vi.advanceTimersByTime(1)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(workspaceRequests).toEqual([latest])
    expect(result.current.configOverride).toBeNull()
    expect(result.current.configSyncStatus).toBe('idle')
  })

  it.each([false, true].flatMap((inFlight) => ['products', '252', '252-1', '252-full'].map((preset) => ({ inFlight, preset }))))('keeps invalid edits pending and saves after correction (type: $preset, in flight: $inFlight)', async ({ inFlight, preset }) => {
    let resolveFirst!: (response: Response) => void
    const firstResponse = new Promise<Response>((resolve) => { resolveFirst = resolve })
    const workspaceRequests: LicenseConfig[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/announcement') return new Response(null, { status: 204 })
      if (url === '/api/auth/me') return jsonResponse(authPayload(baseConfig))
      const body = JSON.parse(String(init?.body)) as { config: LicenseConfig }
      workspaceRequests.push(body.config)
      return inFlight && workspaceRequests.length === 1 ? firstResponse : jsonResponse(authPayload(body.config))
    }))

    const { result } = renderHook(() => useToolSession())
    await waitFor(() => expect(result.current.authLoading).toBe(false))
    vi.useFakeTimers()
    const first = { ...baseConfig, desc: 'first' }
    if (inFlight) {
      await act(async () => {
        result.current.setConfigOverride(first)
        vi.advanceTimersByTime(600)
      })
      expect(workspaceRequests).toEqual([first])
    }
    const invalid = preset === 'products' ? {
      ...baseConfig,
      product_requirements: { ...baseConfig.product_requirements, manufacturing_stations: { gold: 3, exp: 2 } },
    } : normalizeConfig(CONFIG_PRESETS[preset])
    act(() => result.current.setConfigOverride(invalid))
    await act(async () => {
      vi.advanceTimersByTime(600)
      if (inFlight) resolveFirst(jsonResponse(authPayload(first)))
    })
    let saved: boolean | undefined
    await act(async () => { saved = await result.current.flushConfigSave() })
    expect(saved).toBe(false)
    expect(workspaceRequests).toEqual(inFlight ? [first] : [])
    expect(result.current.configOverride).toEqual(invalid)
    expect(result.current.configSyncStatus).toBe('pending')
    expect(result.current.workspace?.config).toEqual(baseConfig)

    const corrected = preset === 'products' ? { ...baseConfig, desc: 'corrected' } : { ...invalid, facility_layout: [...FACILITY_IDS] }
    await act(async () => {
      result.current.setConfigOverride(corrected)
      vi.advanceTimersByTime(600)
    })
    expect(workspaceRequests).toEqual(inFlight ? [first, corrected] : [corrected])
    expect(result.current.configOverride).toBeNull()
    expect(result.current.configSyncStatus).toBe('idle')
    expect(result.current.workspace?.config).toEqual(corrected)
  })

  it('keeps a newer draft while an older request completes', async () => {
    let resolveFirst!: (response: Response) => void
    const firstResponse = new Promise<Response>((resolve) => { resolveFirst = resolve })
    const workspaceRequests: LicenseConfig[] = []
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/announcement') return Promise.resolve(new Response(null, { status: 204 }))
      if (url === '/api/auth/me') return Promise.resolve(jsonResponse(authPayload(baseConfig)))
      const body = JSON.parse(String(init?.body)) as { config: LicenseConfig }
      workspaceRequests.push(body.config)
      return workspaceRequests.length === 1 ? firstResponse : Promise.resolve(jsonResponse(authPayload(body.config)))
    }))

    const { result } = renderHook(() => useToolSession())
    await waitFor(() => expect(result.current.authLoading).toBe(false))
    vi.useFakeTimers()
    const first = { ...baseConfig, desc: 'first' }
    const latest = { ...baseConfig, desc: 'latest' }
    await act(async () => {
      result.current.setConfigOverride(first)
      vi.advanceTimersByTime(600)
      await Promise.resolve()
    })
    act(() => result.current.setConfigOverride(latest))
    await act(async () => {
      resolveFirst(jsonResponse(authPayload(first)))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect((result.current.configOverride ?? result.current.license?.config)?.desc).toBe('latest')
    expect(workspaceRequests).toEqual([first, latest])
  })

  it('preserves pending configuration edits when the same profile data is refreshed', async () => {
    const workspaceRequests: LicenseConfig[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/announcement') return new Response(null, { status: 204 })
      if (url === '/api/auth/me') return jsonResponse(authPayload(baseConfig))
      const body = JSON.parse(String(init?.body)) as { config: LicenseConfig }
      workspaceRequests.push(body.config)
      return jsonResponse(authPayload(body.config))
    }))
    const { result } = renderHook(() => useToolSession())
    await waitFor(() => expect(result.current.authLoading).toBe(false))
    vi.useFakeTimers()
    const latest = { ...baseConfig, desc: 'unsaved edit' }
    act(() => {
      result.current.setConfigOverride(latest)
      result.current.applyAuthPayload(authPayload(baseConfig))
    })
    expect(result.current.configOverride).toEqual(latest)
    expect(result.current.configSyncStatus).toBe('pending')
    await act(async () => { vi.advanceTimersByTime(600) })
    expect(workspaceRequests).toEqual([latest])
    expect(result.current.workspace?.config).toEqual(latest)
    expect(result.current.configSyncStatus).toBe('idle')
  })

  it('keeps configuration edits when a save response omits the user', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/announcement') return new Response(null, { status: 204 })
      if (url === '/api/auth/me') return jsonResponse(authPayload(baseConfig))
      return jsonResponse({ workspace: { config: baseConfig } })
    }))
    const { result } = renderHook(() => useToolSession())
    await waitFor(() => expect(result.current.authLoading).toBe(false))
    vi.useFakeTimers()
    const latest = { ...baseConfig, desc: 'unsaved edit' }
    act(() => { result.current.setConfigOverride(latest) })
    await act(async () => { vi.advanceTimersByTime(600) })
    expect(result.current.configSyncStatus).toBe('failed')
    expect(result.current.configOverride).toEqual(latest)
    expect(result.current.workspace?.config).toEqual(baseConfig)
    let saved: boolean | undefined
    await act(async () => { saved = await result.current.flushConfigSave() })
    expect(saved).toBe(false)
    await act(async () => { await result.current.handleLogout() })
    expect(result.current.user).not.toBeNull()
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url) === '/api/auth/logout')).toBe(false)
  })

  it('waits for the latest in-flight configuration before logging out', async () => {
    let resolveFirst!: (response: Response) => void
    const firstSave = new Promise<Response>((resolve) => { resolveFirst = resolve })
    const requests: string[] = []
    const savedConfigs: LicenseConfig[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/announcement') return new Response(null, { status: 204 })
      if (url === '/api/auth/me') return jsonResponse(authPayload(baseConfig))
      requests.push(url)
      if (url === '/api/auth/logout') return new Response(null, { status: 204 })
      const body = JSON.parse(String(init?.body)) as { config: LicenseConfig }
      savedConfigs.push(body.config)
      return savedConfigs.length === 1 ? firstSave : jsonResponse(authPayload(body.config))
    }))
    const { result } = renderHook(() => useToolSession())
    await waitFor(() => expect(result.current.authLoading).toBe(false))
    vi.useFakeTimers()
    const first = { ...baseConfig, desc: 'first' }
    const latest = { ...baseConfig, desc: 'latest' }
    act(() => { result.current.setConfigOverride(first) })
    let flush!: Promise<boolean>
    await act(async () => {
      flush = result.current.flushConfigSave()
      await Promise.resolve()
    })
    act(() => { result.current.setConfigOverride(latest) })
    let logout!: Promise<void>
    await act(async () => {
      logout = result.current.handleLogout()
      await Promise.resolve()
    })
    expect(requests).toEqual(['/api/user/workspace'])
    await act(async () => {
      resolveFirst(jsonResponse(authPayload(first)))
      await logout
    })
    expect(await flush).toBe(true)
    expect(savedConfigs).toEqual([first, latest])
    expect(requests).toEqual(['/api/user/workspace', '/api/user/workspace', '/api/auth/logout'])
    expect(result.current.user).toBeNull()
  })

  it('ignores a workspace mutation response after switching profiles', async () => {
    let resolveWorkspacePatch!: (response: Response) => void
    const delayedWorkspacePatch = new Promise<Response>((resolve) => { resolveWorkspacePatch = resolve })
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/announcement') return Promise.resolve(new Response(null, { status: 204 }))
      if (url === '/api/auth/me?profile_id=profile-1') return Promise.resolve(jsonResponse(authPayload(baseConfig, 'profile-1')))
      if (url === '/api/auth/me?profile_id=profile-2') return Promise.resolve(jsonResponse(authPayload({ ...baseConfig, desc: 'profile-2' }, 'profile-2')))
      if (url === '/api/user/workspace') return delayedWorkspacePatch
      throw new Error(`Unexpected request: ${url}`)
    }))

    const { result, rerender } = renderHook(
      ({ profileId }) => useToolSession(profileId),
      { initialProps: { profileId: 'profile-1' } },
    )
    await waitFor(() => expect(result.current.activeProfile?.id).toBe('profile-1'))
    let mutation!: Promise<AuthSuccessResponse | void>
    act(() => {
      mutation = result.current.persistWorkspacePatch({ elite_overrides: {} })
    })

    rerender({ profileId: 'profile-2' })
    await waitFor(() => expect(result.current.activeProfile?.id).toBe('profile-2'))
    await act(async () => {
      resolveWorkspacePatch(jsonResponse(authPayload({ ...baseConfig, desc: 'late-profile-1' }, 'profile-1')))
      await mutation
    })

    expect(result.current.activeProfile?.id).toBe('profile-2')
    expect(result.current.workspace?.config?.desc).toBe('profile-2')
  })

})

describe('useToolSession profile navigation', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

  it('retains pending configuration when navigation adds the already loaded profile to the URL', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/announcement') return new Response(null, { status: 204 })
      if (url.startsWith('/api/auth/me')) return jsonResponse(authPayload(baseConfig))
      throw new Error(`Unexpected request: ${url}`)
    }))
    const { result, rerender } = renderHook(({ profileId }) => useToolSession(profileId), { initialProps: { profileId: null as string | null } })
    await waitFor(() => expect(result.current.authStatus).toBe('authenticated'))
    vi.useFakeTimers()
    const edited = { ...baseConfig, desc: 'pending changes' }
    act(() => result.current.setConfigOverride(edited))
    rerender({ profileId: 'profile-1' })
    expect(result.current.authStatus).toBe('authenticated')
    expect(result.current.configOverride).toEqual(edited)
    expect(result.current.configSyncStatus).toBe('pending')
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).startsWith('/api/auth/me'))).toHaveLength(1)
    act(() => result.current.retryAuth())
    await act(async () => { await Promise.resolve() })
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).startsWith('/api/auth/me'))).toHaveLength(2)
  })
})
