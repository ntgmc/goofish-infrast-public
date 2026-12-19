// @vitest-environment jsdom

import { MemoryRouter } from 'react-router'
import type { ReactElement } from 'react'
import { cleanup, render as renderScoped, screen, waitFor } from '../../../test/private-query-render'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../../lib/api-client'
import { v3Wrapper } from '../../../test/interface-version'
import { DEFAULT_SITE_FEATURE_SETTINGS, computeEffectiveSiteFeatures } from '../../../lib/site-features'

const { adminApiJson } = vi.hoisted(() => ({ adminApiJson: vi.fn() }))
vi.mock('../../../lib/admin-api-client', () => ({ adminApiJson }))

import FeatureSettingsSection from './FeatureSettingsSection'

const render = (ui: ReactElement) => renderScoped(<MemoryRouter>{ui}</MemoryRouter>)

async function saveSettings(user: ReturnType<typeof userEvent.setup>) {
  const reason = screen.getByLabelText('修改原因')
  if (!(reason as HTMLInputElement).value) await user.type(reason, '灰度测试')
  await user.click(screen.getByRole('button', { name: '保存功能开关' }))
}

describe('FeatureSettingsSection', () => {
  beforeEach(() => {
    const settings = { ...DEFAULT_SITE_FEATURE_SETTINGS, revision: 2 }
    adminApiJson.mockReset()
    adminApiJson.mockResolvedValue({
      settings,
      effective_features: computeEffectiveSiteFeatures(settings),
    })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('preserves child switches and displays effective dependency state', async () => {
    const user = userEvent.setup()
    render(<FeatureSettingsSection />)
    await user.click(await screen.findByRole('tab', { name: '公开工具' }))
    const tools = screen.getByRole('checkbox', { name: /公开工具中心/ })
    const depot = screen.getByRole('combobox', { name: '仓库价值分析' })
    expect(tools).toBeChecked()
    expect(depot).toHaveValue('open')
    await user.click(tools)
    expect(depot).toHaveValue('open')
    expect(screen.getAllByText(/上级功能关闭/).length).toBeGreaterThan(0)
  })

  it('starts the rating radar closed for legacy settings and persists an explicit choice', async () => {
    const user = userEvent.setup()
    let settings = { ...DEFAULT_SITE_FEATURE_SETTINGS, revision: 5 }
    const { building_rating_radar: _radar, ...legacyFeatures } = settings.features
    adminApiJson.mockResolvedValueOnce({ settings: { ...settings, features: legacyFeatures } })
    adminApiJson.mockImplementation(async (_path, options) => {
      if (options?.method === 'PUT') settings = { ...settings, features: options.json.features, revision: settings.revision + 1 }
      return { settings }
    })
    render(<FeatureSettingsSection />)
    await user.click(await screen.findByRole('tab', { name: '公开工具' }))
    const radar = screen.getByRole('checkbox', { name: /基建评级雷达图/ })
    expect(radar).not.toBeChecked()
    await user.click(radar)
    await saveSettings(user)
    await screen.findByText('功能开关已保存并立即生效。')
    expect(settings.features.building_rating_radar).toBe(true)
    await user.click(screen.getByRole('button', { name: '重新加载' }))
    expect(await screen.findByRole('checkbox', { name: /基建评级雷达图/ })).toBeChecked()
    await user.click(screen.getByRole('checkbox', { name: /基建评级雷达图/ }))
    await saveSettings(user)
    await waitFor(() => expect(settings.features.building_rating_radar).toBe(false))
    expect(adminApiJson).toHaveBeenLastCalledWith('/api/admin/feature-settings', expect.objectContaining({
      json: expect.objectContaining({ expected_revision: 6, features: expect.objectContaining({ building_rating_radar: false }), reason: '灰度测试' }),
    }))
  })

  it('saves the assistant and paused-avatar switches independently', async () => {
    const user = userEvent.setup()
    render(<FeatureSettingsSection />)
    await user.click(await screen.findByRole('tab', { name: '工作台助手' }))
    await user.selectOptions(screen.getByRole('combobox', { name: '按目标比较方案' }), 'open')
    await user.click(screen.getByRole('checkbox', { name: /^暂停生成时保留排班解读头像/ }))
    await user.click(screen.getByRole('checkbox', { name: /^当前页面使用助手/ }))
    await saveSettings(user)
    await waitFor(() => expect(adminApiJson).toHaveBeenLastCalledWith('/api/admin/feature-settings', expect.objectContaining({
      json: expect.objectContaining({ expected_revision: 2, features: expect.objectContaining({
        ai_schedule_explanation: false, schedule_explanation_avatar: false, ai_goal_comparison: true,
        ai_cultivation_advisor: false, workspace_page_help: false, ai_change_summary: false,
      }) }),
    })))
  })

  it('requires a public pause reason and saves pause and hidden states separately', async () => {
    const user = userEvent.setup()
    renderScoped(<MemoryRouter><FeatureSettingsSection /></MemoryRouter>, { wrapper: v3Wrapper('3') })
    const search = await screen.findByRole('searchbox', { name: '搜索功能开关' })
    await user.type(search, '养成项目')
    await user.selectOptions(screen.getByRole('combobox', { name: '养成项目' }), 'paused')
    await user.clear(search)
    await user.type(search, '比较已有排班')
    await user.selectOptions(screen.getByRole('combobox', { name: '比较已有排班' }), 'hidden')
    expect(screen.queryByRole('textbox', { name: '养成项目的暂停说明' })).toBeNull()
    const save = screen.getByRole('button', { name: '保存功能开关' })
    await user.type(screen.getByLabelText('修改原因'), '灰度测试')
    await user.click(save)
    expect(screen.getByRole('alert')).toHaveTextContent('请填写暂停说明后再保存。')
    expect(search).toHaveValue('')
    const reason = screen.getByRole('textbox', { name: '养成项目的暂停说明' })
    await waitFor(() => expect(reason).toHaveFocus())
    expect(adminApiJson).toHaveBeenCalledTimes(1)
    await user.type(reason, '正在更新数据，请稍后再来。')
    await user.click(save)
    expect(adminApiJson).toHaveBeenLastCalledWith('/api/admin/feature-settings', expect.objectContaining({
      json: expect.objectContaining({ features: expect.objectContaining({ cultivation_projects: false, schedule_comparison: false }),
        pause_notices: { cultivation_projects: '正在更新数据，请稍后再来。' } }),
    }))
  })

  it('disables editing until a pending save settles', async () => {
    const user = userEvent.setup()
    render(<FeatureSettingsSection />)
    const registration = await screen.findByRole('checkbox', { name: /用户注册/ })
    await user.click(registration)
    let resolve!: (value: unknown) => void
    adminApiJson.mockReturnValueOnce(new Promise((done) => { resolve = done }))
    await saveSettings(user)
    const login = screen.getByRole('checkbox', { name: /登录与普通会话/ })
    expect(login).toBeDisabled()
    await user.click(login)
    expect(login).toBeChecked()
    resolve({ settings: { ...DEFAULT_SITE_FEATURE_SETTINGS, features: { ...DEFAULT_SITE_FEATURE_SETTINGS.features, registration: false }, revision: 3 } })
    await waitFor(() => expect(login).toBeEnabled())
    expect(registration).not.toBeChecked()
  })

  it('saves the complete feature map', async () => {
    const user = userEvent.setup()
    render(<FeatureSettingsSection />)
    await screen.findByRole('checkbox', { name: /用户注册/ })
    await user.click(screen.getByRole('checkbox', { name: /用户注册/ }))
    await user.click(screen.getByRole('tab', { name: '排班' }))
    const dailyShift = screen.getByRole('checkbox', { name: /一天一换/ })
    expect(dailyShift).not.toBeChecked()
    await user.click(dailyShift)
    const savedSettings = {
      ...DEFAULT_SITE_FEATURE_SETTINGS,
      features: { ...DEFAULT_SITE_FEATURE_SETTINGS.features, registration: false, one_shift_per_day: true },
      revision: 3,
    }
    adminApiJson.mockResolvedValueOnce({
      settings: savedSettings,
      effective_features: computeEffectiveSiteFeatures(savedSettings),
    })
    await saveSettings(user)
    await waitFor(() => expect(adminApiJson).toHaveBeenLastCalledWith('/api/admin/feature-settings', expect.objectContaining({
      method: 'PUT',
      json: expect.objectContaining({ features: expect.objectContaining({ registration: false, login: true, site: true, one_shift_per_day: true }), expected_revision: 2 }),
    })))
    await user.click(screen.getByRole('tab', { name: '账号与档案' }))
    await user.click(screen.getByRole('checkbox', { name: /登录与普通会话/ }))
    await saveSettings(user)
    await waitFor(() => expect(adminApiJson).toHaveBeenLastCalledWith('/api/admin/feature-settings', expect.objectContaining({
      method: 'PUT',
      json: expect.objectContaining({ features: expect.objectContaining({ registration: false, login: false }), expected_revision: 3 }),
    })))
  })

  it('fills legacy settings before saving new switches with the current revision', async () => {
    const user = userEvent.setup()
    adminApiJson.mockResolvedValueOnce({ settings: {
      version: 1, features: { site: true, tools: false, depot_value: false }, updated_at: null, revision: 5,
    } })
    render(<FeatureSettingsSection />)
    await user.click(await screen.findByRole('tab', { name: '公开工具' }))
    const manual = screen.getByRole('combobox', { name: '手动排班与模拟' })
    expect(manual).toHaveValue('open')
    expect(screen.getByRole('checkbox', { name: /公开工具中心/ })).not.toBeChecked()
    await user.click(screen.getByRole('tab', { name: '排班' }))
    expect(screen.getByRole('checkbox', { name: /一天一换/ })).not.toBeChecked()
    await user.click(screen.getByRole('tab', { name: '页面' }))
    expect(screen.queryByRole('checkbox', { name: /V1 旧版入口/ })).not.toBeInTheDocument()
    await user.click(screen.getByRole('checkbox', { name: /排班工作台/ }))
    await saveSettings(user)
    await waitFor(() => expect(adminApiJson).toHaveBeenLastCalledWith('/api/admin/feature-settings', expect.objectContaining({
      json: expect.objectContaining({ expected_revision: 5, features: {
        ...DEFAULT_SITE_FEATURE_SETTINGS.features, tools: false, depot_value: false, v2: false,
      } }),
    })))
  })

  it('defaults legacy event feeds on and saves the event and personal QQ switches independently', async () => {
    const user = userEvent.setup()
    adminApiJson.mockResolvedValueOnce({ settings: {
      version: 1, features: { qqbot: false, login: false }, updated_at: null, revision: 5,
    } })
    render(<FeatureSettingsSection />)
    await user.click(await screen.findByRole('tab', { name: '社区内容' }))
    const events = screen.getByRole('checkbox', { name: /公告与版本群通知/ })
    const personal = screen.getByRole('checkbox', { name: /个人 QQ 绑定与排班通知/ })
    expect(events).toBeChecked()
    expect(events.closest('label')).toHaveTextContent('当前实际开放')
    expect(personal).not.toBeChecked()
    await user.click(events)
    expect(personal).not.toBeChecked()
    await user.click(personal)
    expect(events).not.toBeChecked()

    const saved = {
      ...DEFAULT_SITE_FEATURE_SETTINGS,
      features: { ...DEFAULT_SITE_FEATURE_SETTINGS.features, login: false, website_events: false, qqbot: true },
      revision: 6,
    }
    adminApiJson.mockResolvedValue({ settings: saved })
    await saveSettings(user)
    await waitFor(() => expect(adminApiJson).toHaveBeenLastCalledWith('/api/admin/feature-settings', expect.objectContaining({
      method: 'PUT',
      json: expect.objectContaining({ features: saved.features, expected_revision: 5 }),
    })))
    await screen.findByText('功能开关已保存并立即生效。')
    await user.click(screen.getByRole('button', { name: '重新加载' }))
    expect(await screen.findByRole('checkbox', { name: /公告与版本群通知/ })).not.toBeChecked()
    expect(screen.getByRole('checkbox', { name: /个人 QQ 绑定与排班通知/ })).toBeChecked()
  })

  it('does not expose settings or save when the initial load fails', async () => {
    const user = userEvent.setup()
    adminApiJson.mockRejectedValueOnce(new Error('数据库不可用'))
    render(<FeatureSettingsSection />)
    expect(await screen.findByRole('alert')).toHaveTextContent('数据库不可用')
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '保存功能开关' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '重新加载' }))
    expect(await screen.findByRole('checkbox', { name: /用户注册/ })).toBeChecked()
    await user.click(screen.getByRole('tab', { name: '排班' }))
    expect(screen.queryByRole('checkbox', { name: /按次排班与商用账户/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '保存功能开关' })).toBeInTheDocument()
  })

  it('keeps audience editing in test plans and saves switches without overwriting their lists', async () => {
    const user = userEvent.setup()
    const settings = { ...DEFAULT_SITE_FEATURE_SETTINGS, revision: 2, rollouts: { ai_schedule_explanation: { mode: 'selected', user_ids: ['alpha'] } } }
    adminApiJson.mockResolvedValue({ settings })
    render(<FeatureSettingsSection />)
    await user.click(await screen.findByRole('tab', { name: '工作台助手' }))
    expect(screen.getByRole('link', { name: /前往测试计划/ })).toHaveAttribute('href', '/admin/test-plans')
    expect(screen.queryByRole('combobox', { name: /开放范围/ })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '保存功能开关' }))
    expect(screen.getByRole('alert')).toHaveTextContent('请填写至少两个字')
    await user.selectOptions(screen.getByRole('combobox', { name: 'AI 排班解读' }), 'paused')
    await user.type(screen.getByRole('textbox', { name: 'AI 排班解读的暂停说明' }), '暂停测试')
    await saveSettings(user)
    const payload = adminApiJson.mock.calls.find(([, options]) => options?.method === 'PUT')?.[1].json
    expect(payload).toMatchObject({ reason: '灰度测试', pause_notices: { ai_schedule_explanation: '暂停测试' } })
    expect(payload).not.toHaveProperty('rollouts')
    expect(payload).not.toHaveProperty('test_plans')
  })

  it('keeps the local draft when a stale revision conflicts', async () => {
    const user = userEvent.setup()
    render(<FeatureSettingsSection />)
    const registration = await screen.findByRole('checkbox', { name: /用户注册/ })
    await user.click(registration)
    adminApiJson.mockRejectedValueOnce(new ApiError('conflict', 409, { code: 'settings_conflict' }, '/api/admin/feature-settings'))
    await saveSettings(user)
    expect(await screen.findByRole('alert')).toHaveTextContent('功能配置或测试计划已更新')
    expect(registration).not.toBeChecked()
    await user.click(registration)
    expect(screen.getByRole('button', { name: '保存功能开关' })).toBeDisabled()
    await user.click(registration)
    const reload = screen.getByRole('button', { name: '重新加载线上配置' })
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    await user.click(reload)
    expect(confirm).toHaveBeenCalledOnce()
    expect(adminApiJson).toHaveBeenCalledTimes(2)
    expect(registration).not.toBeChecked()

    confirm.mockReturnValue(true)
    await user.click(reload)
    await waitFor(() => expect(adminApiJson).toHaveBeenCalledTimes(3))
  })
})
