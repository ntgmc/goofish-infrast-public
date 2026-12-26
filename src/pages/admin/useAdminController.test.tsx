// @vitest-environment jsdom
import { act, cleanup, fireEvent, renderHook, screen, waitFor } from '../../test/query-render'
import { useQueryClient } from '@tanstack/react-query'
import userEvent from '@testing-library/user-event'
import { ApiError } from '../../lib/api-client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FormEvent } from 'react'
import type { Announcement, AnnouncementAdminResponse } from '../../lib/types'
import type { AdminProfileSummary, AdminSection, AdminUserDetail } from './contracts'
import {
  announcementDraftStorageKey,
  readAnnouncementDraft,
  writeAnnouncementDraft,
} from './announcements/announcement-draft'
import { useAdminController } from './useAdminController'
import { createOperationsOverview } from '../../test/operations-overview-fixture'

const adminApi = vi.hoisted(() => ({
  blob: vi.fn(),
  json: vi.fn(),
  void: vi.fn(),
}))
const requestAdminOperationReason = vi.hoisted(() => vi.fn())

vi.mock('../../lib/admin-api-client', () => ({
  ADMIN_SESSION_EXPIRED_EVENT: 'goofish:admin-session-expired',
  adminApiBlob: adminApi.blob,
  adminApiJson: adminApi.json,
  adminApiVoid: adminApi.void,
}))
vi.mock('../../lib/admin-operation-reason', async (importOriginal) => ({ ...await importOriginal<typeof import('../../lib/admin-operation-reason')>(), requestAdminOperationReason }))

let serverAnnouncements: AnnouncementAdminResponse
let sessionUsername: string
let failAnnouncementGet: boolean
let failAnnouncementPut: boolean
let failUserPageGet: boolean
let usageVisits: number
let deferredUsageResponses: Array<ReturnType<typeof deferred<unknown>>>

describe('useAdminController announcement drafts', () => {
  beforeEach(() => {
    window.localStorage.clear()
    vi.stubGlobal('confirm', vi.fn(() => true))
    vi.stubGlobal('prompt', vi.fn(() => '工单 OPS-103 管理员操作'))
    requestAdminOperationReason.mockReset().mockResolvedValue('工单 OPS-103 管理员操作')
    serverAnnouncements = createServerAnnouncements()
    sessionUsername = 'alice'
    failAnnouncementGet = false
    failAnnouncementPut = false
    failUserPageGet = false
    usageVisits = 0
    deferredUsageResponses = []
    adminApi.blob.mockReset().mockResolvedValue(new Blob(['workspace export'], { type: 'application/json' }))
    adminApi.void.mockReset().mockResolvedValue(undefined)
    adminApi.json.mockReset().mockImplementation(async (url: string, init?: { method?: string; json?: unknown }) => {
      if (url === '/api/admin/session') return {
        user: {
          username: sessionUsername,
          role: 'security_admin',
          capabilities: [
            'risk_view',
            'risk_review',
            'risk_config',
            'usage_view',
            'user_view',
            'sensitive_data_view',
            'user_manage',
            'user_delete',
            'optimization_view',
            'optimization_manage',
            'admin_manage',
          ],
          authenticated_at: '2026-08-03T00:00:00.000Z',
        },
      }
      if (url === '/api/admin/announcement') {
        if (init?.method === 'PUT') {
          if (failAnnouncementPut) throw new Error('发布服务不可用')
          const payload = init.json as Pick<AnnouncementAdminResponse, 'banner' | 'announcements'> & { expected_revision: number }
          if (payload.expected_revision !== serverAnnouncements.revision) throw new Error('公告版本冲突')
          serverAnnouncements = {
            banner: payload.banner,
            announcements: payload.announcements,
            revision: serverAnnouncements.revision + 1,
            stats: {},
          }
        }
        if (!init?.method && failAnnouncementGet) throw new Error('线上公告加载失败')
        return serverAnnouncements
      }
      if (url.startsWith('/api/admin/usage-stats')) {
        const pending = deferredUsageResponses.shift()
        if (pending) return pending.promise
        return createOperationsOverview(usageVisits)
      }
      if (url === '/api/admin/risk-settings') return {}
      if (url.startsWith('/api/admin/cdk')) return {}
      if (url.startsWith('/api/admin/users')) {
        if (failUserPageGet && url.includes('page=')) throw new Error('用户列表刷新失败')
        return {}
      }
      throw new Error(`Unexpected admin API request: ${url}`)
    })
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('refreshes a conflicted profile version without replacing the edit or using the workspace timestamp', async () => {
    const oldVersion = '2026-10-01T00:00:00.000Z'
    const newVersion = '2026-10-02T00:00:00.000Z'
    const workspaceVersion = '2026-10-03T00:00:00.000Z'
    const profile = { id: 'profile-1', display_name: '原名称', note: '', updated_at: oldVersion, workspace: { updated_at: workspaceVersion } } as AdminProfileSummary
    const detail = { user: { id: 'user-1', email: 'user@example.test' }, profiles: [profile] } as unknown as AdminUserDetail
    const implementation = adminApi.json.getMockImplementation()!
    let submitted = false
    adminApi.json.mockImplementation(async (url: string, init?: { method?: string; json?: unknown }) => {
      if (url.startsWith('/api/admin/users?user_id=')) return { detail: { ...detail, profiles: [{ ...profile, updated_at: newVersion }] } }
      if (url === '/api/admin/users' && init?.method === 'PATCH') {
        if (!submitted) { submitted = true; throw new ApiError('档案已被其他请求修改，请刷新后重试。', 409, {}, url) }
        return { detail }
      }
      return implementation(url, init)
    })
    const { result } = renderHook(() => useAdminController('users'))
    await waitFor(() => expect(result.current.authenticated).toBe(true))
    act(() => result.current.setSelectedUserDetail(detail))
    let pending!: Promise<void>
    act(() => { pending = result.current.handleUpdateProfile(profile) })
    const user = userEvent.setup()
    await user.clear(screen.getByLabelText('档案名称'))
    await user.type(screen.getByLabelText('档案名称'), '输入的新名称')
    await user.type(screen.getByRole('textbox', { name: '操作原因或工单号' }), '工单 OPS-104')
    await act(async () => { fireEvent.submit(screen.getByRole('button', { name: '保存资料' }).closest('form')!) })
    expect(screen.getByRole('alert')).toHaveTextContent('请刷新后重试')
    await act(async () => { await user.click(screen.getByRole('button', { name: '刷新目标数据' })) })
    expect(screen.getByLabelText('档案名称')).toHaveValue('输入的新名称')
    await act(async () => { fireEvent.submit(screen.getByRole('button', { name: '保存资料' }).closest('form')!); await pending })
    const patches = adminApi.json.mock.calls.filter(([url, init]) => url === '/api/admin/users' && init?.method === 'PATCH')
    expect(patches.map(([, init]) => init.json.expected_updated_at)).toEqual([oldVersion, newVersion])
    expect(patches[1][1].json).toMatchObject({ display_name: '输入的新名称', reason: '工单 OPS-104' })
  })

  it('keeps only the issuance ID through an uncertain response and a remount', async () => {
    const original = adminApi.json.getMockImplementation()!
    const operations: string[] = []
    adminApi.json.mockImplementation(async (url, init) => {
      if (url.includes('view=batch')) return { batch: null }
      if (url === '/api/admin/cdk' && init?.method === 'POST') {
        operations.push(init.json.operation_id)
        if (operations.length === 1) throw new Error('lost response')
        return { replayed: true, count: 2 }
      }
      return original(url, init)
    })
    const key = `maatool:cdk-issuance:${sessionUsername}`
    const form = document.createElement('form')
    const submit = { preventDefault() {}, currentTarget: form }
    try {
      const first = renderHook(() => useAdminController('cdk'))
      await waitForHydration(first.result)
      act(() => first.result.current.setCdkCount('2'))
      await act(() => first.result.current.handleGenerateCdk(submit))
      expect(sessionStorage.getItem(key)).toBe(operations[0])
      expect(operations[0]).toMatch(/^[a-f0-9-]{36}$/)
      first.unmount()
      const second = renderHook(() => useAdminController('cdk'))
      await waitFor(() => expect(second.result.current.batchQuery.data?.batch).toBeNull())
      act(() => second.result.current.setCdkCount('2'))
      await act(() => second.result.current.handleGenerateCdk(submit))
      expect(operations).toEqual([operations[0], operations[0]])
      expect(second.result.current.generatedCodes).toEqual([])
      expect(second.result.current.notice).toContain('没有重复发码')
    } finally { sessionStorage.removeItem(key) }
  })

  it('defaults profile CDK generation to advanced permission', () => {
    const { result } = renderHook(() => useAdminController())

    expect(result.current.cdkType).toBe('profile')
    expect(result.current.permission).toBe('advanced')
  })

  it('clears a detail read error when an automatic refresh recovers', async () => {
    const implementation = adminApi.json.getMockImplementation()!
    const detail = { user: { id: 'user-1' }, profiles: [] } as unknown as AdminUserDetail
    let failed = true
    adminApi.json.mockImplementation(async (url, init) => {
      if (url.startsWith('/api/admin/users?user_id=')) {
        if (failed) throw new Error('详情暂时不可用')
        return { detail }
      }
      return implementation(url, init)
    })
    const { result } = renderHook(() => ({ ...useAdminController('users'), client: useQueryClient() }))
    await waitForHydration(result)
    await act(async () => { await result.current.loadUserDetail(detail.user) })
    await waitFor(() => expect(result.current.error).toBe('详情暂时不可用'))
    failed = false
    await act(async () => { await result.current.client.invalidateQueries({ queryKey: ['admin'], predicate: (query) => query.queryKey[2] === 'details' }) })
    await waitFor(() => expect(result.current.selectedUserDetail).toEqual(detail))
    expect(result.current.error).toBeNull()
  })

  it('opens user details without requesting the retired balance endpoint', async () => {
    const originalImplementation = adminApi.json.getMockImplementation()!
    const detail = { user: { id: 'user-1' }, profiles: [] } as unknown as AdminUserDetail
    adminApi.json.mockImplementation(async (url: string, init?: { method?: string; json?: unknown }) => {
      if (url.startsWith('/api/admin/users?user_id=')) return { detail }
      return originalImplementation(url, init)
    })
    const { result } = renderHook(() => useAdminController('users'))
    await waitForHydration(result)
    await act(async () => result.current.loadUserDetail(detail.user))
    await waitFor(() => expect(result.current.selectedUserDetail).toEqual(detail))
    expect(result.current.selectedUserDetail).toEqual(detail)
    expect(result.current.selectedUserBalance).toBeNull()
    expect(result.current.error).toBeNull()
    expect(adminApi.json.mock.calls.some(([url]) => url.startsWith('/api/admin/balance'))).toBe(false)
  })

  it.each(['alice', 'bob'])('ignores old user details after resetting and logging in as %s', async (nextUser) => {
    const implementation = adminApi.json.getMockImplementation()!
    const pending = deferred<unknown>()
    const detail = { user: { id: 'old-user', cdk_order_hash: 'sensitive-order' }, profiles: [] } as unknown as AdminUserDetail
    adminApi.json.mockImplementation((url, init) => url.startsWith('/api/admin/users?user_id=') ? pending.promise : implementation(url, init))
    const { result } = renderHook(() => useAdminController('users'))
    await waitFor(() => expect(result.current.authenticated).toBe(true))
    let request!: Promise<unknown>
    act(() => { request = result.current.loadUserDetail(detail.user) })
    act(() => window.dispatchEvent(new Event('goofish:admin-session-expired')))
    sessionUsername = nextUser
    act(() => { result.current.setLoginUser(nextUser); result.current.setLoginPassword('password') })
    await act(async () => result.current.handleLogin(formEvent()))
    await act(async () => { pending.resolve({ detail }); await request })
    expect(result.current.selectedUserDetail).toBeNull()
    expect(result.current.busyAction).toBeNull()
  })

  it('keeps the newest detail when two users are selected in one session', async () => {
    const implementation = adminApi.json.getMockImplementation()!
    const pending = deferred<unknown>()
    const first = { user: { id: 'first' }, profiles: [] } as unknown as AdminUserDetail
    const second = { user: { id: 'second' }, profiles: [] } as unknown as AdminUserDetail
    adminApi.json.mockImplementation((url, init) => url.includes('user_id=first') ? pending.promise : url.includes('user_id=second') ? Promise.resolve({ detail: second }) : implementation(url, init))
    const { result } = renderHook(() => useAdminController('users'))
    await waitFor(() => expect(result.current.authenticated).toBe(true))
    let request!: Promise<unknown>
    act(() => { request = result.current.loadUserDetail(first.user) })
    await act(async () => result.current.loadUserDetail(second.user))
    await act(async () => { pending.resolve({ detail: first }); await request })
    expect(result.current.selectedUserDetail?.user.id).toBe('second')
  })

  it('flushes the latest edit before session reset and restores it after login', async () => {
    const { result } = renderHook(() => useAdminController('announcement'))
    await waitForHydration(result)

    act(() => result.current.updateBanner({ title: '会话过期前的草稿' }))
    act(() => window.dispatchEvent(new Event('goofish:admin-session-expired')))

    expect(result.current.authenticated).toBe(false)
    expect(readAnnouncementDraft('alice', window.localStorage).draft?.banner.title).toBe('会话过期前的草稿')

    act(() => result.current.setLoginPassword('password'))
    await act(async () => result.current.handleLogin(formEvent()))
    await waitFor(() => expect(result.current.authenticated).toBe(true))
    await waitFor(() => expect(result.current.announcementDraftRestored).toBe(true))
    expect(result.current.banner.title).toBe('会话过期前的草稿')
    expect(result.current.announcementDraftDirty).toBe(true)
  })

  it('autosaves after the debounce and preserves the published snapshot when revisiting its cached page', async () => {
    const { result, rerender } = renderHook(({ section }) => useAdminController(section), { initialProps: { section: 'announcement' as AdminSection } })
    await waitForHydration(result)

    const popupUntil = '2026-10-20T18:00:00.000Z'
    act(() => result.current.updateAnnouncement('popup-one', { body: '自动保存后的正文', popup_until: popupUntil }))
    await waitFor(() => expect(result.current.announcementDraftStatus).toBe('saved'), { timeout: 1_500 })
    expect(readAnnouncementDraft('alice', window.localStorage).draft?.announcements[0]).toMatchObject({ body: '自动保存后的正文', popup_until: popupUntil })

    await act(async () => result.current.handleSaveAnnouncement(formEvent()))
    expect(result.current.notice).toBe('横幅和公告已发布')
    expect(result.current.announcements[0].popup_until).toBe(popupUntil)
    expect(result.current.announcementDraftDirty).toBe(false)
    expect(window.localStorage.getItem(announcementDraftStorageKey('alice'))).toBeNull()
    expect(adminApi.json).toHaveBeenCalledWith('/api/admin/announcement', expect.objectContaining({ method: 'PUT', json: expect.objectContaining({ announcements: expect.arrayContaining([expect.objectContaining({ popup_until: popupUntil })]) }) }))
    rerender({ section: 'overview' })
    await waitForHydration(result)
    rerender({ section: 'announcement' })
    await waitForHydration(result)
    expect(result.current.announcements[0]).toMatchObject({ body: '自动保存后的正文', popup_until: popupUntil })
    expect(result.current.announcementDraftDirty).toBe(false)
    expect(adminApi.json.mock.calls.filter(([url, init]) => url === '/api/admin/announcement' && !init?.method)).toHaveLength(1)
  })

  it('keeps drafts isolated when another administrator logs in', async () => {
    const { result } = renderHook(() => useAdminController('announcement'))
    await waitForHydration(result)

    act(() => result.current.updateBanner({ title: 'Alice 的本机草稿' }))
    act(() => window.dispatchEvent(new Event('goofish:admin-session-expired')))
    expect(readAnnouncementDraft('alice', window.localStorage).draft?.banner.title).toBe('Alice 的本机草稿')

    sessionUsername = 'bob'
    act(() => {
      result.current.setLoginUser('bob')
      result.current.setLoginPassword('password')
    })
    await act(async () => result.current.handleLogin(formEvent()))
    await waitFor(() => expect(result.current.adminUsername).toBe('bob'))
    await waitFor(() => expect(result.current.banner.title).toBe('线上横幅'))
    expect(result.current.announcementDraftDirty).toBe(false)
    expect(readAnnouncementDraft('alice', window.localStorage).draft?.banner.title).toBe('Alice 的本机草稿')
    expect(readAnnouncementDraft('bob', window.localStorage).draft).toBeNull()
  })

  it('keeps a local draft when publishing fails and removes it after reverting to the server baseline', async () => {
    const { result } = renderHook(() => useAdminController('announcement'))
    await waitForHydration(result)

    act(() => result.current.updateBanner({ title: '尚未发布的草稿' }))
    failAnnouncementPut = true
    await act(async () => result.current.handleSaveAnnouncement(formEvent()))
    expect(result.current.error).toBe('发布服务不可用')
    expect(readAnnouncementDraft('alice', window.localStorage).draft?.banner.title).toBe('尚未发布的草稿')

    act(() => result.current.updateBanner({ title: '线上横幅' }))
    await waitFor(() => expect(result.current.announcementDraftStatus).toBe('clean'))
    expect(window.localStorage.getItem(announcementDraftStorageKey('alice'))).toBeNull()
  })

  it('restores a conflicting draft and discards it only after reloading the server version', async () => {
    const draftBanner = { ...serverAnnouncements.banner!, title: '本机冲突草稿' }
    writeAnnouncementDraft('alice', 'older-server-revision', {
      banner: draftBanner,
      announcements: serverAnnouncements.announcements,
    }, window.localStorage, '2026-07-24T13:00:00.000Z')

    const { result } = renderHook(() => useAdminController('announcement'))
    await waitFor(() => expect(result.current.banner.title).toBe('本机冲突草稿'))
    expect(result.current.announcementDraftConflict).toBe(true)
    expect(result.current.announcementDraftRestored).toBe(true)

    vi.mocked(window.confirm).mockReturnValueOnce(false)
    await act(async () => result.current.handleSaveAnnouncement(formEvent()))
    expect(adminApi.json.mock.calls.some(([url, init]) => url === '/api/admin/announcement' && init?.method === 'PUT')).toBe(false)

    failAnnouncementGet = true
    await act(async () => result.current.handleDiscardAnnouncementDraft())
    expect(result.current.error).toBe('线上公告加载失败')
    expect(result.current.banner.title).toBe('本机冲突草稿')
    expect(window.localStorage.getItem(announcementDraftStorageKey('alice'))).not.toBeNull()

    failAnnouncementGet = false
    await act(async () => result.current.handleDiscardAnnouncementDraft())
    expect(result.current.banner.title).toBe('线上横幅')
    expect(result.current.announcementDraftDirty).toBe(false)
    expect(result.current.notice).toContain('已重新载入线上公告')
    expect(window.localStorage.getItem(announcementDraftStorageKey('alice'))).toBeNull()
  })

  it('keeps announcement edits after a revision conflict and retries explicitly with the new revision', async () => {
    const implementation = adminApi.json.getMockImplementation()!
    let conflict = true
    adminApi.json.mockImplementation(async (url, init) => {
      if (url === '/api/admin/announcement' && init?.method === 'PUT' && conflict) {
        conflict = false
        serverAnnouncements = { ...serverAnnouncements, revision: 2,
          banner: { ...serverAnnouncements.banner!, title: '另一个管理员的更新', updated_at: '2026-10-27T00:00:00Z' } }
        throw new ApiError('公告版本冲突', 409, serverAnnouncements, url)
      }
      return implementation(url, init)
    })
    const { result } = renderHook(() => useAdminController('announcement'))
    await waitForHydration(result)
    act(() => result.current.updateBanner({ title: '本机待发布标题' }))
    await act(async () => result.current.handleSaveAnnouncement(formEvent()))
    expect(result.current.error).toBe('公告版本冲突')
    expect(result.current.banner.title).toBe('本机待发布标题')
    expect(result.current.announcementDraftConflict).toBe(true)
    await act(async () => result.current.handleSaveAnnouncement(formEvent()))
    expect(result.current.announcementDraftDirty).toBe(false)
    expect(result.current.notice).toBe('横幅和公告已发布')
    const writes = adminApi.json.mock.calls.filter(([url, init]) => url === '/api/admin/announcement' && init?.method === 'PUT')
    expect(writes.map(([, init]) => init.json.expected_revision)).toEqual([1, 2])
  })

  it('uses the latest risk revision after a conflict and retains the saved settings when revisiting', async () => {
    const implementation = adminApi.json.getMockImplementation()!
    let settings = { operator_data_risk_enabled: true, revision: 4, can_configure: true, updated_at: null }
    let conflict = true
    adminApi.json.mockImplementation(async (url, init) => {
      if (url !== '/api/admin/risk-settings') return implementation(url, init)
      if (init?.method === 'PUT') {
        if (conflict) {
          conflict = false
          settings = { ...settings, revision: 5 }
          throw new ApiError('风控设置版本冲突', 409, { settings }, url)
        }
        settings = { ...settings, revision: 6, operator_data_risk_enabled: false }
      }
      return { settings }
    })
    const { result, rerender } = renderHook(({ section }) => useAdminController(section), { initialProps: { section: 'risk' as AdminSection } })
    await waitForHydration(result)
    await act(async () => { expect(await result.current.handleSaveRiskSettings({ operator_data_risk_enabled: false }, '工单 OPS-104', 'password')).toBe(false) })
    expect(result.current.riskSettings.revision).toBe(5)
    await act(async () => { expect(await result.current.handleSaveRiskSettings({ operator_data_risk_enabled: false }, '工单 OPS-104', 'password')).toBe(true) })
    expect(result.current.riskSettings).toMatchObject({ revision: 6, operator_data_risk_enabled: false })
    rerender({ section: 'overview' })
    await waitForHydration(result)
    rerender({ section: 'risk' })
    await waitForHydration(result)
    expect(result.current.riskSettings).toMatchObject({ revision: 6, operator_data_risk_enabled: false })
    const writes = adminApi.json.mock.calls.filter(([url, init]) => url === '/api/admin/risk-settings' && init?.method === 'PUT')
    expect(writes.map(([, init]) => init.json.expected_revision)).toEqual([4, 5])
  })

  it('cancels an expired administrator overview read and ignores its late response after another login', async () => {
    const implementation = adminApi.json.getMockImplementation()!
    const pending = deferred<unknown>()
    let oldSignal!: AbortSignal
    adminApi.json.mockImplementation((url, init) => {
      if (url.startsWith('/api/admin/usage-stats') && sessionUsername === 'alice') {
        oldSignal = init.signal
        return pending.promise
      }
      return implementation(url, init)
    })
    const { result } = renderHook(() => useAdminController())
    await waitFor(() => expect(result.current.loading).toBe(true))
    act(() => window.dispatchEvent(new Event('goofish:admin-session-expired')))
    expect(oldSignal.aborted).toBe(true)
    sessionUsername = 'bob'
    usageVisits = 22
    act(() => { result.current.setLoginUser('bob'); result.current.setLoginPassword('password') })
    await act(async () => result.current.handleLogin(formEvent()))
    await waitForHydration(result)
    await act(async () => pending.resolve(createOperationsOverview(11)))
    expect(result.current.businessOverview?.current.successful_users).toBe(22)
    expect(result.current.adminUsername).toBe('bob')
    expect(result.current.error).toBeNull()
  })

  it('reports a CDK mutation success separately from a failed summary refresh', async () => {
    const implementation = adminApi.json.getMockImplementation()!
    let failSummary = false
    adminApi.json.mockImplementation((url, init) => {
      if (failSummary && url === '/api/admin/cdk?view=summary') throw new Error('CDK summary unavailable')
      return implementation(url, init)
    })
    const { result } = renderHook(() => useAdminController('risk'))
    await waitForHydration(result)
    failSummary = true
    await act(async () => result.current.patchCdk(adminCdkRecord('a'.repeat(64)), 'unfreeze'))
    expect(result.current.notice).toBe('CDK 已更新')
    expect(result.current.error).toContain('CDK summary unavailable')
    expect(result.current.overviewPartialFailure).toBe(true)
    expect(result.current.lastSuccessfulSyncAt).not.toBeNull()
    failSummary = false
    await act(async () => result.current.loadDashboard())
    expect(result.current.error).toBeNull()
    expect(result.current.notice).toBe('CDK 已更新')
    expect(adminApi.json.mock.calls.filter(([url, init]) => url === '/api/admin/cdk' && init?.method === 'PATCH')).toHaveLength(1)
  })

  it('warns that clearing a Skland binding also resets the operator baseline', async () => {
    const { result } = renderHook(() => useAdminController('users'))
    await waitForHydration(result)
    const profile = { id: 'profile-1', display_name: 'B 账号' } as AdminProfileSummary
    act(() => result.current.setSelectedUserDetail({ user: { id: 'user-1' } } as AdminUserDetail))

    await act(async () => result.current.handleClearProfileSklandBinding(profile))

    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('旧干员基线也会重置'))
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('下一次有效导入将自动成为新基线'))
    expect(adminApi.json).toHaveBeenCalledWith('/api/admin/users', expect.objectContaining({
      method: 'PATCH',
      json: expect.objectContaining({
        action: 'clear_profile_skland_binding',
        profile_id: 'profile-1',
        reason: '工单 OPS-103 管理员操作',
      }),
    }))
  })

  it.each([
    { profileIds: undefined, query: '' },
    { profileIds: ['profile-1'], query: '&profile_id=profile-1' },
    { profileIds: ['profile-1', 'profile-2'], query: '&profile_id=profile-1&profile_id=profile-2' },
  ])('downloads selected user workspace export with isolated busy and notice state ($query)', async ({ profileIds, query }) => {
    const createObjectURL = vi.fn(() => 'blob:workspace-export')
    const revokeObjectURL = vi.fn()
    let downloadedFilename = ''
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloadedFilename = this.download
    })
    let resolveBlob!: (blob: Blob) => void
    adminApi.blob.mockReturnValueOnce(new Promise<Blob>((resolve) => {
      resolveBlob = resolve
    }))
    const { result } = renderHook(() => useAdminController('users'))
    await waitForHydration(result)
    act(() => result.current.setSelectedUserDetail({ user: { id: 'user-123456789' } } as AdminUserDetail))

    let download!: Promise<boolean>
    act(() => {
      download = result.current.handleDownloadUserWorkspaces(profileIds)
    })
    expect(result.current.busyAction).toBe('user-workspaces-export:user-123456789')
    expect(adminApi.blob).toHaveBeenCalledWith(
      `/api/admin/users?user_id=user-123456789&include=workspaces${query}`,
      { fallbackMessage: '导出完整工作区数据失败' },
    )

    await act(async () => {
      resolveBlob(new Blob(['workspace export'], { type: 'application/json' }))
      await download
    })

    expect(downloadedFilename).toMatch(/^maa-user-workspaces-user-123-\d{8}-\d{6}\.json$/)
    expect(createObjectURL).toHaveBeenCalledOnce()
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:workspace-export')
    expect(result.current.busyAction).toBeNull()
    expect(result.current.error).toBeNull()
    expect(result.current.notice).toBe('已开始下载完整工作区数据')
  })

  it('shows an export error without generating a download', async () => {
    adminApi.blob.mockRejectedValueOnce(new Error('导出服务不可用'))
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    const { result } = renderHook(() => useAdminController('users'))
    await waitForHydration(result)
    act(() => result.current.setSelectedUserDetail({ user: { id: 'user-1' } } as AdminUserDetail))

    await act(async () => result.current.handleDownloadUserWorkspaces())

    expect(click).not.toHaveBeenCalled()
    expect(result.current.busyAction).toBeNull()
    expect(result.current.notice).toBeNull()
    expect(result.current.error).toBe('导出服务不可用')
  })

  it('rejects an empty workspace selection instead of exporting every account', async () => {
    const { result } = renderHook(() => useAdminController('users'))
    await waitForHydration(result)
    act(() => result.current.setSelectedUserDetail({ user: { id: 'user-1' } } as AdminUserDetail))

    await act(async () => {
      expect(await result.current.handleDownloadUserWorkspaces([])).toBe(false)
    })

    expect(adminApi.blob).not.toHaveBeenCalled()
    expect(result.current.error).toBe('请至少选择一个账号。')
    expect(result.current.busyAction).toBeNull()
  })

  it('revokes selected CDKs with one batch request', async () => {
    const firstHash = 'a'.repeat(64)
    const secondHash = 'b'.repeat(64)
    const records = [{ ...adminCdkRecord(firstHash), profile_linked: true }, { ...adminCdkRecord(secondHash), cdk_type: 'item' }]
    const originalImplementation = adminApi.json.getMockImplementation()!
    adminApi.json.mockImplementation(async (url: string, init?: { method?: string; json?: unknown }) => {
      if (url === '/api/admin/cdk' && init?.method === 'PATCH') {
        return {
          succeeded: 2,
          failed: 0,
          results: records.map((record) => ({ code_hash: record.code_hash, ok: true, profile_updated: false })),
        }
      }
      if (url.startsWith('/api/admin/cdk?') && !url.includes('view=summary') && !url.includes('view=risk')) {
        return { cdks: records, pagination: { page: 1, page_size: 25, total: 2, total_pages: 1 } }
      }
      return originalImplementation(url, init)
    })
    const { result } = renderHook(() => useAdminController('cdk'))
    await waitForHydration(result)
    await waitFor(() => expect(result.current.visibleRecords).toHaveLength(2))
    act(() => result.current.setSelectedCdkHashes([firstHash, secondHash]))

    await act(async () => result.current.handleBulkCdk('revoke'))
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('将停用当前绑定的档案'))
    expect(result.current.notice).toContain('续期换码后的期限不变')
    expect(result.current.notice).toContain('已发道具和已使用权益不变')
    await act(async () => result.current.patchCdk({ ...adminCdkRecord(firstHash), cdk_type: 'balance' }, 'revoke'))
    expect(result.current.notice).toContain('积分余额不变')

    const batchCalls = adminApi.json.mock.calls.filter(([url, init]) => url === '/api/admin/cdk' && init?.method === 'PATCH')
    expect(batchCalls).toHaveLength(2)
    expect(batchCalls[0]?.[1]).toMatchObject({
      json: { action: 'revoke', code_hashes: [firstHash, secondHash] },
    })
  })

  it('deletes unused selected CDKs and keeps only failed targets selected', async () => {
    const hashes = ['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64)]
    const records = hashes.map((hash, index) => ({ ...adminCdkRecord(hash), status: index === 2 ? 'used' : 'unused' }))
    const originalImplementation = adminApi.json.getMockImplementation()!
    adminApi.json.mockImplementation(async (url: string, init?: { method?: string; json?: unknown }) => {
      if (url === '/api/admin/cdk' && init?.method === 'DELETE') return {
        succeeded: 1, failed: 1, results: [
          { code_hash: hashes[0], ok: true }, { code_hash: hashes[1], ok: false, error: '已被兑换' },
        ],
      }
      if (url.startsWith('/api/admin/cdk?') && !url.includes('view=')) return { cdks: records }
      return originalImplementation(url, init)
    })
    const { result } = renderHook(() => useAdminController('cdk'))
    await waitForHydration(result)
    await waitFor(() => expect(result.current.visibleRecords).toHaveLength(3))
    act(() => result.current.setSelectedCdkHashes(hashes))
    await act(async () => result.current.handleBulkCdk('delete'))
    expect(adminApi.json).toHaveBeenCalledWith('/api/admin/cdk', expect.objectContaining({
      method: 'DELETE', json: { code_hashes: hashes.slice(0, 2) },
    }))
    expect(result.current.selectedCdkHashes).toEqual([hashes[1]])
    expect(result.current.notice).toContain('成功 1 个，跳过 1 个，失败 1 个')
    expect(result.current.error).toContain('已被兑换')
  })

  it('clears CDK selections when filters change', async () => {
    const { result } = renderHook(() => useAdminController())
    await waitForHydration(result)
    act(() => result.current.setSelectedCdkHashes(['a'.repeat(64)]))
    act(() => result.current.setStatusFilter('used'))
    expect(result.current.selectedCdkHashes).toEqual([])
  })

  it('sends combined user filters to the server and clears selections on filter or page changes', async () => {
    const { result } = renderHook(() => useAdminController('users'))
    await waitForHydration(result)
    act(() => result.current.setSelectedUserIds(['user-1']))
    act(() => result.current.setUserFilters({
      ...result.current.userFilters, permission: 'advanced', registered_from: '2026-10-01', sort: 'last_seen_desc',
    }))
    await waitFor(() => expect(adminApi.json.mock.calls.some(([url]) => (
      url.startsWith('/api/admin/users?') && url.includes('permission=advanced') && url.includes('registered_from=2026-10-01') && url.includes('sort=last_seen_desc')
    ))).toBe(true))
    expect(result.current.selectedUserIds).toEqual([])
    act(() => { result.current.setSelectedUserIds(['user-1']); result.current.setUserPage(2) })
    expect(result.current.selectedUserIds).toEqual([])
  })

  it('copies selected user IDs for item grants and freezes eligible users in one audited batch', async () => {
    const users = [
      { id: 'user-1', email: 'first@example.test', status: 'active' },
      { id: 'user-2', email: 'second@example.test', status: 'active' },
      { id: 'user-3', email: 'third@example.test', status: 'frozen' },
    ]
    const writeText = vi.fn(async () => undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const originalImplementation = adminApi.json.getMockImplementation()!
    adminApi.json.mockImplementation(async (url: string, init?: { method?: string; json?: unknown }) => {
      if (url === '/api/admin/users' && init?.method === 'PATCH') return {
        succeeded: 1, failed: 1,
        results: [{ user_id: 'user-1', ok: true }, { user_id: 'user-2', ok: false, error: '用户已注销' }],
      }
      if (url.startsWith('/api/admin/users?')) return { app_users: users }
      return originalImplementation(url, init)
    })
    const { result } = renderHook(() => useAdminController('users'))
    await waitForHydration(result)
    await waitFor(() => expect(result.current.appUsers).toHaveLength(3))
    act(() => result.current.setSelectedUserIds(users.map((user) => user.id)))
    await act(async () => result.current.handleCopyUsers('id'))
    expect(writeText).toHaveBeenCalledWith('user-1\nuser-2\nuser-3')
    await act(async () => result.current.handleBulkUsers('freeze'))
    expect(adminApi.json).toHaveBeenCalledWith('/api/admin/users', expect.objectContaining({
      method: 'PATCH', json: {
        action: 'batch_freeze_accounts', user_ids: ['user-1', 'user-2'], reason: '工单 OPS-103 管理员操作',
      },
    }))
    expect(result.current.selectedUserIds).toEqual(['user-2'])
    expect(result.current.notice).toContain('跳过 1 个，失败 1 个')
    expect(result.current.error).toContain('用户已注销')
  })

  it('loads the business snapshot without coupling it to announcement, CDK or user list availability', async () => {
    usageVisits = 42
    failAnnouncementGet = true
    failUserPageGet = true
    const { result } = renderHook(() => useAdminController())
    await waitForHydration(result)

    expect(result.current.businessOverview?.current.successful_users).toBe(42)
    expect(result.current.overviewPartialFailure).toBe(false)
    expect(result.current.lastSuccessfulSyncAt).not.toBeNull()
    expect(result.current.error).toBeNull()
    expect(adminApi.json.mock.calls.some(([url]) => url.includes('view=business') && url.includes('range=30d'))).toBe(true)
    expect(adminApi.json.mock.calls.some(([url]) => url.startsWith('/api/admin/announcement') || url.startsWith('/api/admin/cdk') || url.startsWith('/api/admin/users'))).toBe(false)
  })

  it.each(['csv', 'json'] as const)('exports the completed business snapshot and blocks export during refresh (%s)', async (format) => {
    const createObjectURL = vi.fn((_blob: Blob) => 'blob:business-report')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL })
    let filename = ''
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { filename = this.download })
    const { result } = renderHook(() => useAdminController())
    await waitForHydration(result)
    const pending = deferred<unknown>()
    deferredUsageResponses.push(pending)
    let refresh!: Promise<void>
    act(() => { refresh = result.current.loadDashboard() })
    await act(() => result.current.handleExportUsageReport(format))
    expect(createObjectURL).not.toHaveBeenCalled()
    const snapshot = createOperationsOverview(22)
    await act(async () => { pending.resolve(snapshot); await refresh })
    await waitFor(() => expect(result.current.businessOverview).toEqual(snapshot))
    await act(() => result.current.handleExportUsageReport(format))
    expect(filename).toBe(`admin-business-report-${snapshot.current.from}_${snapshot.current.to}.${format}`)
    const blob = createObjectURL.mock.calls[0]?.[0] as unknown as Blob
    const text = await new Promise<string>((resolve) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.readAsText(blob) })
    if (format === 'json') expect(JSON.parse(text)).toEqual(snapshot)
    else {
      expect(text).toContain('"usage","successful_users","","22","32"')
      expect(text).toContain('"coverage","complete","","true","true"')
      expect(text).toContain('"metadata","metrics_version","","business.v1"')
    }
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:business-report')
  })

  it('does not let an older overview response overwrite a newer range response', async () => {
    const { result } = renderHook(() => useAdminController())
    await waitForHydration(result)
    const older = deferred<unknown>()
    const newer = deferred<unknown>()
    deferredUsageResponses.push(older, newer)

    let olderLoad!: Promise<void>
    let newerLoad!: Promise<void>
    act(() => {
      olderLoad = result.current.loadDashboard()
      newerLoad = result.current.loadDashboard()
    })
    await act(async () => {
      newer.resolve(createOperationsOverview(22))
      await newerLoad
    })
    await waitFor(() => expect(result.current.businessOverview?.current.successful_users).toBe(22))
    await act(async () => {
      older.resolve(createOperationsOverview(11))
      await olderLoad
    })

    expect(result.current.businessOverview?.current.successful_users).toBe(22)
  })

  it('reports a successful user mutation separately from a failed background refresh', async () => {
    const { result } = renderHook(() => useAdminController('users'))
    await waitForHydration(result)
    failUserPageGet = true
    const target = {
      id: 'user-1',
      email: 'user@example.test',
      status: 'active',
    } as Parameters<typeof result.current.handleFreezeAppUser>[0]

    await act(async () => result.current.handleFreezeAppUser(target))

    expect(adminApi.json).toHaveBeenCalledWith('/api/admin/users', expect.objectContaining({
      method: 'PATCH',
      json: expect.objectContaining({
        action: 'freeze_account',
        reason: '工单 OPS-103 管理员操作',
      }),
    }))
    expect(result.current.notice).toBe('已冻结账号：user@example.test')
    expect(result.current.error).toContain('用户列表刷新失败')
    failUserPageGet = false
    await act(async () => result.current.loadDashboard())
    expect(result.current.error).toBeNull()
    expect(result.current.notice).toBe('已冻结账号：user@example.test')
  })
})

async function waitForHydration(result: { current: ReturnType<typeof useAdminController> }) {
  await waitFor(() => expect(result.current.authenticated).toBe(true))
  await waitFor(() => {
    expect(result.current.loading).toBe(false)
    expect(result.current.cdkLoading).toBe(false)
    expect(result.current.usersLoading).toBe(false)
  })
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function formEvent(): FormEvent {
  return { preventDefault: vi.fn() } as unknown as FormEvent
}

function createServerAnnouncements(): AnnouncementAdminResponse {
  const banner = createAnnouncement('banner-one', 'banner', '线上横幅', '线上横幅正文', '2026-07-24T10:00:00.000Z')
  const announcements = [
    createAnnouncement('popup-one', 'popup', '线上公告', '线上公告正文', '2026-07-24T11:00:00.000Z'),
  ]
  return { banner, announcements, revision: 1, stats: {} }
}

function createAnnouncement(
  id: string,
  kind: Announcement['kind'],
  title: string,
  body: string,
  updatedAt: string,
): Announcement {
  return {
    id,
    kind,
    active: true,
    title,
    body,
    created_at: updatedAt,
    updated_at: updatedAt,
  }
}

function adminCdkRecord(codeHash: string) {
  return {
    code_hash: codeHash,
    cdk_id: codeHash.slice(0, 12),
    cdk_type: 'profile' as const,
    permission: 'growth' as const,
    amount: null,
    status: 'used' as const,
    created_at: '2026-01-01T00:00:00.000Z',
    used_at: '2026-01-02T00:00:00.000Z',
    revoked_at: null,
    order_note: null,
    license_order_hash: null,
    operator_count: null,
    config_desc: null,
  }
}
