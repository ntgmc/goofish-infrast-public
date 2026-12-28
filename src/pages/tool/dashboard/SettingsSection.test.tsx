// @vitest-environment jsdom
import { cleanup, fireEvent, render as renderUi, screen, waitFor, within } from '../../../test/query-render'
import { createMemoryRouter, MemoryRouter, RouterProvider } from 'react-router'
import type { ReactNode } from 'react'
import AccountSafetyPage from '../../AccountSafetyPage'
import { formatAccountDeletionDeadline } from '../../../lib/account-lifecycle-client'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Settings from '../../v2/pages/Settings'
import AccountDataSettings from '../../v2/AccountDataSettings'
import { useAccountSettings } from '../../../hooks/useAccountSettings'
import type { V2Session } from '../../v2/OptionsDrawer'

function SettingsSection({ safetyOnly, ...props }: Parameters<typeof useAccountSettings>[0] & { safetyOnly?: boolean }) {
  const model = useAccountSettings(props)
  const session = { profiles: props.profiles, activeProfile: props.activeProfileId ? { id: props.activeProfileId } : null, applyAuthPayload: props.onPayload } as V2Session
  return safetyOnly ? <AccountDataSettings model={model} safetyOnly /> : <Settings session={session} />
}
import { disableDebugMode } from '../../../lib/debug-diagnostics'
import { copy } from '../../../copy'

vi.mock('../../v2/useAdminPreviewSession', () => ({ useAdminPreviewSession: () => false }))

vi.mock('../../../components/QqBotSettingsPanel', () => ({ default: () => null }))

function render(ui: ReactNode) {
  return renderUi(<MemoryRouter>{ui}</MemoryRouter>)
}

afterEach(() => {
  cleanup()
  disableDebugMode()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('SettingsSection privacy controls', () => {
  it('retries a failed personal download without sending a deletion or credential request', async () => {
    const user = userEvent.setup()
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ error: '请联系管理员分批处理。' }, { status: 413 }))
      .mockResolvedValueOnce(Response.json({ version: 4, profiles: [] }))
    vi.stubGlobal('fetch', fetch)
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    vi.stubGlobal('URL', class extends URL { static createObjectURL() { return 'blob:fixture' }; static revokeObjectURL() {} })
    render(<SettingsSection profiles={[]} onPayload={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: copy.dashboard.settings.data }))
    const button = screen.getByRole('button', { name: '下载个人数据' })
    await user.click(button)
    await screen.findByText(/分批处理/)
    expect(click).not.toHaveBeenCalled()
    await user.click(button)
    await screen.findByText(/已请求下载/)
    expect(click).toHaveBeenCalledOnce()
    expect(fetch.mock.calls.map(([path]) => path)).toEqual(['/api/user/data/export', '/api/user/data/export'])
  })

  it('keeps the safety-only page limited to safety actions', () => {
    render(<SettingsSection safetyOnly profiles={[]} onPayload={vi.fn()} />)
    expect(screen.queryByRole('button', { name: '下载个人数据' })).toBeNull()
  })

  it('collapses inactive diagnostics and keeps active diagnostics and feedback expanded', async () => {
    disableDebugMode()
    const user = userEvent.setup()
    const props = { profiles: [], onPayload: vi.fn() }
    const { unmount } = render(<SettingsSection {...props} />)
    await user.click(screen.getByRole('button', { name: copy.dashboard.settings.preferences }))
    const toggle = screen.getByText('调试模式').closest('summary')!
    expect(toggle.closest('details')).not.toHaveAttribute('open')
    await user.click(toggle)
    await user.click(screen.getByRole('button', { name: '开启调试模式' }))
    expect(toggle.closest('details')).toHaveAttribute('open')
    expect(screen.getByRole('status')).toHaveTextContent('调试模式已开启。')

    unmount()
    render(<SettingsSection {...props} />)
    await user.click(screen.getByRole('button', { name: copy.dashboard.settings.preferences }))
    const diagnostics = screen.getByText('调试模式').closest('details')!
    expect(diagnostics).toHaveAttribute('open')
    await user.click(screen.getByRole('button', { name: '关闭并清空' }))
    expect(diagnostics).toHaveAttribute('open')
    expect(screen.getByRole('status')).toHaveTextContent('调试模式已关闭')
  })

  it('limits all change-password fields and reports oversized passwords', async () => {
    const user = userEvent.setup()
    render(<SettingsSection profiles={[]} onPayload={vi.fn()} />)
    const oldPassword = within(screen.getByRole('button', { name: '修改密码' }).closest('form')!).getByLabelText('当前密码')
    const newPassword = screen.getByLabelText('新密码')
    const confirmation = screen.getByLabelText('确认新密码')

    for (const field of [oldPassword, newPassword, confirmation]) {
      expect(field).toHaveAttribute('maxlength', '128')
      fireEvent.change(field, { target: { value: 'p'.repeat(129) } })
    }
    await user.click(screen.getByRole('button', { name: '修改密码' }))
    expect(screen.getAllByText('密码不能超过 128 位')).toHaveLength(3)
  })

  it.each(['profile-1', 'profile-2'])('preserves current profile %s when clearing a credential', async (activeProfileId) => {
    const user = userEvent.setup()
    const onPayload = vi.fn()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ user: { id: 'user-1' }, profiles: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))
    vi.stubGlobal('fetch', fetchMock)
    render(<SettingsSection profiles={[{
      id: 'profile-1', user_id: 'user-1', kind: 'cdk', permission: 'growth', status: 'active', cdk_order_hash: 'order-1',
      display_name: '账号 1', note: '', operator_count: 0, created_at: '2026-01-01T00:00:00.000Z', updated_at: null,
      skland_binding: {
        uid: '12345678', nickname: '博士', channel_name: '官服', bound_at: '2026-01-01T00:00:00.000Z',
        last_imported_at: null, credential_status: 'available', credential_invalid_at: null, credential_invalid_reason: null,
      },
    }]} activeProfileId={activeProfileId} onPayload={onPayload} />)

    await user.click(screen.getByRole('button', { name: copy.dashboard.settings.data }))
    await user.click(screen.getByRole('button', { name: '清除授权信息' }))

    await waitFor(() => expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/user/data/credential/clear', `/api/auth/me?profile_id=${activeProfileId}`]))
    expect(onPayload).toHaveBeenCalledOnce()
    expect(screen.getByRole('status')).toHaveTextContent('森空岛授权信息已清除')
    expect(screen.queryByRole('button', { name: '清除授权信息' })).not.toBeInTheDocument()
    expect(screen.getByText(/再次导入数据时，请使用相同 UID 重新授权/)).toBeInTheDocument()
    expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/user/data/credential/clear', expect.any(Object))
    expect(fetchMock).toHaveBeenNthCalledWith(2, `/api/auth/me?profile_id=${activeProfileId}`, expect.any(Object))
  })

  it('automatically leaves settings and shows the server deletion deadline after signing out', async () => {
    const user = userEvent.setup()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      ok: true,
      scheduled_for: '2026-08-07T00:00:42.000Z',
    }), { status: 202, headers: { 'Content-Type': 'application/json' } })))
    const router = createMemoryRouter([
      { path: '/settings', element: <SettingsSection safetyOnly profiles={[]} onPayload={vi.fn()} /> },
      { path: '/account-safety', element: <AccountSafetyPage /> },
    ], { initialEntries: ['/settings'] })
    renderUi(<RouterProvider router={router} />)

    await user.click(screen.getByText('注销账号'))
    const email = screen.getByLabelText('确认邮箱')
    expect(email).toHaveAttribute('type', 'email')
    expect(email).toHaveAttribute('maxlength', '254')
    await user.type(email, 'user@example.test')
    await user.type(screen.getByLabelText('当前密码'), 'password')
    await user.selectOptions(screen.getByLabelText('注销原因（必选）'), 'no_longer_needed')
    await user.click(screen.getByRole('button', { name: '申请注销账号' }))

    expect(await screen.findByText('注销申请已受理')).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/account-safety')
    expect(router.state.historyAction).toBe('REPLACE')
    expect(screen.getByText(formatAccountDeletionDeadline('2026-08-07T00:00:42.000Z'))).toBeInTheDocument()
    expect(screen.getByText('你已退出登录，注销申请已生效。')).toBeInTheDocument()
    expect(screen.getByText(/7 天内重新登录会自动取消注销/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '申请注销账号' })).not.toBeInTheDocument()
  })

  it('keeps deletion feedback and entered credentials available when a request fails', async () => {
    const user = userEvent.setup()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: '暂时无法提交注销申请' }), {
      status: 503, headers: { 'Content-Type': 'application/json' },
    })))
    const onDeletionStateChange = vi.fn()
    render(<SettingsSection safetyOnly profiles={[]} onPayload={vi.fn()} onDeletionStateChange={onDeletionStateChange} />)
    await user.click(screen.getByText('注销账号'))
    await user.type(screen.getByLabelText('确认邮箱'), 'user@example.test')
    const password = screen.getByLabelText('当前密码')
    await user.type(password, 'password')
    await user.selectOptions(screen.getByLabelText('注销原因（必选）'), 'privacy')
    await user.click(screen.getByRole('button', { name: '申请注销账号' }))

    const error = await screen.findByRole('alert')
    expect(error.closest('details')).toHaveAttribute('open')
    expect(password).toHaveValue('password')
    expect(screen.getByRole('button', { name: '申请注销账号' })).toBeEnabled()
    expect(onDeletionStateChange.mock.calls).toEqual([['submitting'], ['idle']])
  })
})
