// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '../test/query-render'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { copy } from '../copy/index'
import type { UserGameAccount } from '../lib/types'
import { ApiError, apiJson, apiVoid } from '../lib/api-client'
import SklandBindingDialog from './SklandBindingDialog'

const loadRegions = vi.hoisted(() => vi.fn())
vi.mock('../lib/skland-region-query', async (importOriginal) => ({ sklandRegionsQueryOptions: {
  ...(await importOriginal<typeof import('../lib/skland-region-query')>()).sklandRegionsQueryOptions, queryFn: loadRegions,
} }))
beforeEach(() => loadRegions.mockReset().mockResolvedValue({ regions: ['hangzhou', 'guangzhou'], default_region: 'hangzhou' }))

vi.mock('../lib/api-client', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/api-client')>(),
  apiJson: vi.fn(),
  apiVoid: vi.fn(),
}))

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  vi.clearAllMocks()
})

describe('SklandBindingDialog accessibility', () => {
  it('uses modal semantics, focuses its close action, and returns focus after Escape', async () => {
    const user = userEvent.setup()
    const root = document.createElement('div')
    const opener = document.createElement('button')
    opener.textContent = '打开森空岛导入'
    const container = document.createElement('div')
    root.append(opener, container)
    document.body.append(root)
    opener.focus()

    render(<DialogHarness />, { container })

    const dialog = screen.getByRole('dialog', { name: '森空岛导入' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(dialog).toHaveAccessibleDescription(copy.workspace.components_SklandBindingDialog_010)
    expect(dialog).toHaveAttribute('data-slot', 'dialog-content')
    expect(dialog).toHaveClass('block', 'max-w-2xl')
    expect(document.querySelector('[data-slot="dialog-overlay"]')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: '关闭森空岛导入' })).toHaveFocus())

    await user.keyboard('{Escape}')

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(opener).toHaveFocus()
  })

  it('requires an explicit account choice and previews the selected uid', async () => {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()
    const mockedApiJson = vi.mocked(apiJson)
    let resolveAccount!: (value: unknown) => void
    let rejectImport!: (reason: Error) => void
    mockedApiJson
      .mockResolvedValueOnce({
        status: 'account_selection_required',
        selection_id: 'selection-1',
        skland_accounts: [
          { uid: '12345678', nickname: '默认博士', channel_name: '官服', is_default: true },
          { uid: '87654321', nickname: '另一个博士', channel_name: 'B服', is_default: false },
        ],
        warning: '检测到多个明日方舟账号，请选择要导入的账号。',
      })
      .mockImplementationOnce(() => new Promise((resolve) => { resolveAccount = resolve }))
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectImport = reject }))

    render(
      <SklandBindingDialog
        open
        profile={createProfile()}
        onOpenChange={onOpenChange}
        onPayload={vi.fn()}
      />,
    )

    await user.click(screen.getByRole('button', { name: '粘贴凭据' }))
    const consoleGuide = screen.getByText('如何打开浏览器控制台').closest('details')
    expect(consoleGuide).toHaveAttribute('open')
    expect(screen.getByText(/Windows \/ Linux 按 F12 或 Ctrl \+ Shift \+ J/)).toBeInTheDocument()
    expect(screen.getByText(/右键页面选择“检查”/)).toBeInTheDocument()
    expect(screen.getByText(/allow pasting/)).toBeInTheDocument()
    await user.type(screen.getByPlaceholderText('粘贴森空岛凭据'), 'credential-value')
    await user.click(document.querySelector('[data-slot="dialog-overlay"]')!)
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.getByPlaceholderText('粘贴森空岛凭据')).toHaveValue('credential-value')
    await user.click(screen.getByRole('button', { name: '读取账号预览' }))

    const defaultAccount = await screen.findByRole('radio', { name: /默认博士/ })
    const otherAccount = screen.getByRole('radio', { name: /另一个博士/ })
    const continueButton = screen.getByRole('button', { name: '读取所选账号' })
    expect(defaultAccount).not.toBeChecked()
    expect(otherAccount).not.toBeChecked()
    expect(continueButton).toBeDisabled()
    await waitFor(() => expect(defaultAccount).toHaveFocus())

    await user.click(otherAccount)
    expect(otherAccount).toBeChecked()
    expect(continueButton).toBeEnabled()
    await user.click(continueButton)

    await waitFor(() => expect(mockedApiJson).toHaveBeenNthCalledWith(2, '/api/user/skland/account/select', expect.objectContaining({
      method: 'POST',
      json: {
        profile_id: 'profile-1',
        selection_id: 'selection-1',
        uid: '87654321',
      },
    })))
    expect(otherAccount).toBeChecked()
    expect(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByRole('status')).toHaveTextContent(copy.workspace.hooks_useSklandBinding_021)
    await act(async () => resolveAccount({
      status: 'confirm_required', confirmation_id: 'confirmation-1',
      skland_preview: { uid: '87654321', nickname: '另一个博士', channel_name: 'B服', operator_count: 88 },
    }))
    expect(await screen.findByText('88 名')).toBeInTheDocument()
    expect(document.querySelector('[role="status"][aria-busy="false"]')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '确认保存并导入' })).toBeEnabled()
    expect(screen.queryByRole('radio')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '确认保存并导入' }))
    expect(document.querySelector('[role="status"][aria-busy="true"]')).toBeInTheDocument()
    expect(screen.getByText('88 名')).toBeInTheDocument()
    await act(async () => rejectImport(new ApiError('导入暂时失败', 400, { code: 'skland_confirm_invalid' }, '/confirm')))
    expect(await screen.findByRole('alert')).toHaveTextContent('导入暂时失败')
    expect(document.querySelector('[role="status"][aria-busy="true"]')).not.toBeInTheDocument()
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('starts a free-preview QR login with the selected region', async () => {
    const user = userEvent.setup()
    const mockedApiJson = vi.mocked(apiJson)
    mockedApiJson.mockResolvedValueOnce({
      scan_id: 'scan-1',
      qr_data_url: 'data:image/png;base64,qr',
    })

    render(
      <SklandBindingDialog
        open
        profile={null}
        context="free_preview_claim"
        claimProfileMeta={{ displayName: '免费档案', note: '新用户' }}
        onOpenChange={vi.fn()}
        onPayload={vi.fn()}
      />,
    )

    await user.click(screen.getByRole('button', { name: '生成授权二维码' }))

    await waitFor(() => expect(mockedApiJson).toHaveBeenCalledWith(
      '/api/user/skland/free-preview/login/start',
      expect.objectContaining({ method: 'POST' }),
    ))
    expect(mockedApiJson.mock.calls[0]?.[1]?.json).toEqual({ region: 'hangzhou' })
    expect(await screen.findByAltText('森空岛扫码授权二维码')).toHaveAttribute('src', 'data:image/png;base64,qr')
    expect(screen.getByRole('button', { name: '立即检查授权' })).toBeEnabled()
  })

  it.each([['free_preview_claim', 'free-preview'], ['lifetime_voucher_use', 'lifetime-voucher']] as const)('sends profile metadata while previewing %s and only confirmation fields on final save', async (context, endpoint) => {
    const user = userEvent.setup()
    const mockedApiJson = vi.mocked(apiJson)
    mockedApiJson
      .mockResolvedValueOnce({
        status: 'account_selection_required',
        selection_id: 'selection-free',
        skland_accounts: [
          { uid: '12345678', nickname: '免费博士', channel_name: '官服', is_default: true },
        ],
      })
      .mockResolvedValueOnce({
        status: 'confirm_required',
        confirmation_id: 'confirmation-free',
        skland_preview: {
          uid: '12345678',
          nickname: '免费博士',
          channel_name: '官服',
          operator_count: 42,
        },
      })
      .mockRejectedValueOnce(new ApiError('timeout', 0, { code: 'request_timeout' }, '/confirm'))
      .mockResolvedValueOnce({ status: 'unconfirmed' })
      .mockResolvedValueOnce({ user: { id: 'user-free' } })

    render(
      <SklandBindingDialog
        open
        profile={null}
        context={context}
        claimProfileMeta={{ displayName: '免费档案', note: '新用户' }}
        onOpenChange={vi.fn()}
        onPayload={vi.fn()}
      />,
    )

    await user.click(screen.getByRole('button', { name: '粘贴凭据' }))
    await user.type(screen.getByPlaceholderText('粘贴森空岛凭据'), 'credential-value')
    await user.click(screen.getByRole('button', { name: '读取账号预览' }))

    await waitFor(() => expect(mockedApiJson).toHaveBeenNthCalledWith(
      1,
      `/api/user/skland/${endpoint}/credential/preview`,
      expect.objectContaining({
        method: 'POST',
        json: {
          display_name: '免费档案',
          note: '新用户',
          region: 'hangzhou',
          credential_text: 'credential-value',
          source: 'manual',
        },
      }),
    ))

    await user.click(await screen.findByRole('radio', { name: /免费博士/ }))
    await user.click(screen.getByRole('button', { name: '读取所选账号' }))

    await waitFor(() => expect(mockedApiJson).toHaveBeenNthCalledWith(
      2,
      `/api/user/skland/${endpoint}/account/select`,
      expect.objectContaining({
        method: 'POST',
        json: { selection_id: 'selection-free', uid: '12345678' },
      }),
    ))

    await user.click(await screen.findByRole('button', { name: '确认保存并导入' }))

    await waitFor(() => expect(mockedApiJson).toHaveBeenNthCalledWith(
      3,
      `/api/user/skland/${endpoint}/login/confirm`,
      expect.objectContaining({
        method: 'POST',
        json: {
          confirmation_id: 'confirmation-free',
          idempotency_key: expect.any(String),
        },
        timeoutMs: 55_000,
        signal: expect.any(AbortSignal),
      }),
    ))
    const original = mockedApiJson.mock.calls[2][1]?.json
    await user.click(await screen.findByRole('button', { name: '查询保存结果' }))
    expect(mockedApiJson.mock.calls[3][1]?.json).toEqual({ ...original as object, receipt_only: true })
    await user.click(await screen.findByRole('button', { name: '重试本次确认' }))
    expect(mockedApiJson.mock.calls[4][1]?.json).toEqual(original)
    expect(mockedApiJson).toHaveBeenCalledTimes(5)
  })

  it('shows a rate-limit recovery message without appending a generic QR failure', async () => {
    const user = userEvent.setup()
    vi.mocked(apiJson).mockRejectedValueOnce(new ApiError(
      '森空岛请求过于频繁，请 42 秒后重试。',
      429,
      { code: 'rate_limited' },
      '/api/user/skland/login/start',
    ))

    render(
      <SklandBindingDialog
        open
        profile={createProfile()}
        onOpenChange={vi.fn()}
        onPayload={vi.fn()}
      />,
    )

    await user.click(screen.getByRole('button', { name: '生成授权二维码' }))

    expect(await screen.findByText('森空岛请求过于频繁，请 42 秒后重试。')).toBeInTheDocument()
    expect(screen.queryByText(/二维码生成失败/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '重新生成二维码' })).toBeEnabled()
  })

  it('shows only domestic regions and clears the old QR before starting in another region', async () => {
    const user = userEvent.setup()
    const mockedApiJson = vi.mocked(apiJson)
    mockedApiJson.mockResolvedValueOnce({ scan_id: 'hangzhou-scan', qr_data_url: 'data:image/png;base64,hz' })
      .mockResolvedValueOnce({ scan_id: 'guangzhou-scan', qr_data_url: 'data:image/png;base64,gz' })
    render(<SklandBindingDialog open profile={createProfile()} onOpenChange={vi.fn()} onPayload={vi.fn()} />)
    const region = screen.getByRole('combobox', { name: copy.skland.authorizationRegion })
    await waitFor(() => expect(region).toHaveValue('hangzhou'))
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['中国 · 杭州', '中国 · 广州'])
    expect(region).not.toHaveAttribute('aria-describedby')
    await user.click(screen.getByRole('button', { name: '生成授权二维码' }))
    await screen.findByAltText('森空岛扫码授权二维码')
    const oldSignal = mockedApiJson.mock.calls[0][1]?.signal
    await user.selectOptions(region, 'guangzhou')
    expect(oldSignal?.aborted).toBe(true)
    expect(screen.queryByAltText('森空岛扫码授权二维码')).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(copy.skland.regionChanged)
    await user.click(screen.getByRole('button', { name: '生成授权二维码' }))
    expect(mockedApiJson.mock.calls[1][1]?.json).toEqual({ profile_id: 'profile-1', region: 'guangzhou' })
    expect(await screen.findByAltText('森空岛扫码授权二维码')).toHaveAttribute('src', 'data:image/png;base64,gz')
    await user.click(screen.getByRole('button', { name: '关闭森空岛导入' }))
  })

  it('refreshes cached options before restarting an offline Hangzhou profile in Guangzhou', async () => {
    const profile = createProfile()
    profile.skland_binding = { region: 'hangzhou', uid: '123', nickname: '博士', channel_name: '官服',
      bound_at: '2026-01-01', last_imported_at: null, credential_status: 'available', credential_invalid_at: null, credential_invalid_reason: null }
    const props = { profile, onOpenChange: vi.fn(), onPayload: vi.fn() }
    const view = render(<SklandBindingDialog {...props} open />)
    await waitFor(() => expect(screen.getByRole('combobox')).toHaveValue('hangzhou'))
    view.rerender(<SklandBindingDialog {...props} open={false} />)
    let resolveRegions!: (value: unknown) => void
    loadRegions.mockImplementationOnce(() => new Promise((resolve) => { resolveRegions = resolve }))
    view.rerender(<SklandBindingDialog {...props} open autoStart />)
    expect(screen.getByRole('combobox')).toBeDisabled()
    expect(apiJson).not.toHaveBeenCalled()
    vi.mocked(apiJson).mockResolvedValueOnce({ scan_id: 'scan', qr_data_url: 'data:image/png;base64,gz' })
    await act(async () => resolveRegions({ regions: ['guangzhou', 'seoul'], default_region: 'guangzhou' }))
    await screen.findByAltText('森空岛扫码授权二维码')
    expect(screen.getByRole('combobox')).toHaveValue('guangzhou')
    expect(screen.getByRole('combobox')).toHaveAccessibleDescription(copy.skland.hangzhouUnavailable)
    expect(apiJson).toHaveBeenCalledTimes(1)
    expect(vi.mocked(apiJson).mock.calls[0][1]?.json).toMatchObject({ region: 'guangzhou' })
  })

  it('requires an explicit choice when only overseas regions are ready', async () => {
    const user = userEvent.setup()
    loadRegions.mockResolvedValueOnce({ regions: ['seoul', 'us'], default_region: null })
    render(<SklandBindingDialog open autoStart profile={createProfile()} onOpenChange={vi.fn()} onPayload={vi.fn()} />)
    const select = screen.getByRole('combobox')
    await waitFor(() => expect(select).toBeEnabled())
    expect(select).toHaveValue('')
    expect(select).toHaveAccessibleDescription(copy.skland.overseasRegionHelp)
    expect(screen.getByRole('button', { name: '生成授权二维码' })).toBeDisabled()
    expect(apiJson).not.toHaveBeenCalled()
    await user.selectOptions(select, 'us')
    expect(screen.getByText(copy.skland.overseasRegionHelp)).toBeInTheDocument()
    vi.mocked(apiJson).mockResolvedValueOnce({ scan_id: 'scan', qr_data_url: 'data:image/png;base64,us' })
    await user.click(screen.getByRole('button', { name: '生成授权二维码' }))
    expect(vi.mocked(apiJson).mock.calls[0][1]?.json).toMatchObject({ region: 'us' })
  })

  it('waits for deployment options before automatically authorizing through local egress', async () => {
    let resolveRegions!: (value: unknown) => void
    loadRegions.mockImplementationOnce(() => new Promise((resolve) => { resolveRegions = resolve }))
    vi.mocked(apiJson).mockResolvedValueOnce({ scan_id: 'local-scan', qr_data_url: 'data:image/png;base64,local' })
    render(<SklandBindingDialog open autoStart profile={createProfile()} onOpenChange={vi.fn()} onPayload={vi.fn()} />)
    expect(screen.getByRole('combobox')).toBeDisabled()
    expect(apiJson).not.toHaveBeenCalled()
    await act(async () => resolveRegions({ regions: ['local'], default_region: 'local' }))
    await screen.findByAltText('森空岛扫码授权二维码')
    expect(screen.getByRole('combobox')).toHaveValue('local')
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['本地'])
    expect(screen.getByText(copy.skland.localRegionHelp)).toBeInTheDocument()
    expect(apiJson).toHaveBeenCalledWith('/api/user/skland/login/start', expect.objectContaining({ json: { profile_id: 'profile-1', region: 'local' } }))
  })

  it('blocks authorization until region discovery recovers after retry', async () => {
    const user = userEvent.setup()
    loadRegions.mockRejectedValueOnce(new Error('offline'))
    render(<SklandBindingDialog open autoStart profile={createProfile()} onOpenChange={vi.fn()} onPayload={vi.fn()} />)
    expect(await screen.findByRole('alert')).toHaveTextContent(copy.skland.regionsFailed)
    expect(apiJson).not.toHaveBeenCalled()
    loadRegions.mockResolvedValue({ regions: ['local'], default_region: 'local' })
    vi.mocked(apiJson).mockResolvedValueOnce({ scan_id: 'local-scan', qr_data_url: 'data:image/png;base64,local' })
    await user.click(screen.getByRole('button', { name: copy.skland.retryRegions }))
    await screen.findByAltText('森空岛扫码授权二维码')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(apiJson).toHaveBeenCalledWith('/api/user/skland/login/start', expect.objectContaining({ json: { profile_id: 'profile-1', region: 'local' } }))
  })

  it('resets a previous profile’s selected region before automatically starting another profile', async () => {
    const user = userEvent.setup()
    const props = { open: true, onOpenChange: vi.fn(), onPayload: vi.fn() }
    const view = render(<SklandBindingDialog {...props} profile={createProfile()} />)
    await waitFor(() => expect(screen.getByRole('combobox')).toBeEnabled())
    await user.selectOptions(screen.getByRole('combobox'), 'guangzhou')
    vi.mocked(apiJson).mockResolvedValueOnce({ scan_id: 'second-scan', qr_data_url: 'data:image/png;base64,second' })
    view.rerender(<SklandBindingDialog {...props} autoStart profile={{ ...createProfile(), id: 'profile-2' }} />)
    await screen.findByAltText('森空岛扫码授权二维码')
    expect(screen.getByRole('combobox')).toHaveValue('hangzhou')
    expect(apiJson).toHaveBeenCalledWith('/api/user/skland/login/start', expect.objectContaining({ json: { profile_id: 'profile-2', region: 'hangzhou' } }))
  })

  it('uses the bound region for automatic reauthorization and cancels a pending preview on region change', async () => {
    const user = userEvent.setup()
    vi.mocked(apiVoid).mockResolvedValue(undefined)
    vi.mocked(apiJson).mockResolvedValueOnce({ scan_id: 'bound-scan', qr_data_url: 'data:image/png;base64,qr' })
      .mockResolvedValueOnce({ status: 'confirm_required', confirmation_id: 'pending-gz',
        skland_preview: { uid: '123', nickname: '博士', channel_name: '官服', operator_count: 0 } })
    const profile = createProfile()
    profile.skland_binding = { region: 'guangzhou', uid: '123', nickname: '博士', channel_name: '官服',
      bound_at: '2026-01-01', last_imported_at: null, credential_status: 'invalid', credential_invalid_at: null, credential_invalid_reason: null }
    render(<SklandBindingDialog open autoStart purpose="reauthorize" profile={profile} onOpenChange={vi.fn()} onPayload={vi.fn()} />)
    await screen.findByAltText('森空岛扫码授权二维码')
    expect(screen.getByRole('combobox')).toHaveValue('guangzhou')
    expect(vi.mocked(apiJson).mock.calls[0][1]?.json).toEqual({ profile_id: 'profile-1', region: 'guangzhou' })
    await user.click(screen.getByRole('button', { name: '粘贴凭据' }))
    await user.type(screen.getByLabelText('森空岛凭据'), 'credential')
    await user.click(screen.getByRole('button', { name: '读取账号预览' }))
    await screen.findByRole('button', { name: '确认授权' })
    expect(vi.mocked(apiJson).mock.calls[1][1]?.json).toMatchObject({ region: 'guangzhou', purpose: 'reauthorize' })
    await user.selectOptions(screen.getByRole('combobox'), 'hangzhou')
    expect(screen.queryByRole('button', { name: '确认授权' })).not.toBeInTheDocument()
    expect(apiVoid).toHaveBeenCalledWith('/api/user/skland/pending/cancel', expect.objectContaining({ json: { profile_id: 'profile-1', pending_id: 'pending-gz' } }))
  })

  it('aborts the active flow and cancels server pending state when closed', async () => {
    const user = userEvent.setup()
    vi.mocked(apiVoid).mockResolvedValue(undefined)
    vi.mocked(apiJson).mockResolvedValueOnce({
      status: 'confirm_required',
      confirmation_id: 'confirmation-cancel',
      skland_preview: {
        uid: '12345678',
        nickname: '待取消博士',
        channel_name: '官服',
        operator_count: 2,
      },
    })

    render(
      <SklandBindingDialog
        open
        profile={null}
        context="free_preview_claim"
        onOpenChange={vi.fn()}
        onPayload={vi.fn()}
      />,
    )
    await user.click(screen.getByRole('button', { name: '粘贴凭据' }))
    await user.type(screen.getByLabelText('森空岛凭据'), 'credential-value')
    await user.click(screen.getByRole('button', { name: '读取账号预览' }))
    await screen.findByRole('button', { name: '确认保存并导入' })

    const requestSignal = vi.mocked(apiJson).mock.calls[0]?.[1]?.signal
    expect(requestSignal).toBeInstanceOf(AbortSignal)
    expect(requestSignal?.aborted).toBe(false)

    await user.click(screen.getByRole('button', { name: '关闭森空岛导入' }))

    expect(requestSignal?.aborted).toBe(true)
    expect(vi.mocked(apiVoid)).toHaveBeenCalledWith(
      '/api/user/skland/free-preview/pending/cancel',
      expect.objectContaining({
        method: 'POST',
        keepalive: true,
        json: { pending_id: 'confirmation-cancel' },
      }),
    )
  })
})

function DialogHarness() {
  const [open, setOpen] = useState(true)
  return (
    <SklandBindingDialog
      open={open}
      profile={createProfile()}
      onOpenChange={setOpen}
      onPayload={vi.fn()}
    />
  )
}

function createProfile(): UserGameAccount {
  return {
    id: 'profile-1',
    user_id: 'user-1',
    kind: 'cdk',
    permission: 'advanced',
    status: 'active',
    cdk_order_hash: 'order-hash',
    display_name: '测试档案',
    note: '',
    skland_binding: null,
    operator_count: 0,
    updated_at: null,
    created_at: '2026-07-15T00:00:00.000Z',
  }
}
