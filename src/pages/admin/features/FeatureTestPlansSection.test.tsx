// @vitest-environment jsdom
import { MemoryRouter } from 'react-router'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '../../../test/private-query-render'
import { ApiError } from '../../../lib/api-client'
import { DEFAULT_SITE_FEATURE_SETTINGS, type FeatureTestPlan } from '../../../lib/site-features'
import { buildFeatureRollouts } from '../../../lib/feature-test-plans'

const { adminApiJson } = vi.hoisted(() => ({ adminApiJson: vi.fn() }))
vi.mock('../../../lib/admin-api-client', () => ({ adminApiJson }))
import FeatureTestPlansSection from './FeatureTestPlansSection'

const endpoint = '/api/admin/feature-test-plans'
const account = { id: 'alpha', email: 'alpha@example.test', status: 'active' }
const initial: FeatureTestPlan = { id: 'old', name: '原有计划', status: 'active', features: ['faq'], user_ids: ['alpha'] }
let online: ReturnType<typeof response>
function response(plans: FeatureTestPlan[] = []) { return { settings: { ...DEFAULT_SITE_FEATURE_SETTINGS, revision: 2, test_plans: plans, rollouts: buildFeatureRollouts(plans) }, accounts: [account] } }
const mount = () => render(<MemoryRouter><FeatureTestPlansSection /></MemoryRouter>)
const writes = () => adminApiJson.mock.calls.filter(([, options]) => options?.method === 'PUT')

beforeEach(() => {
  online = response()
  adminApiJson.mockReset().mockImplementation(async (path, options) => {
    if (options?.method === 'PUT') {
      online = { ...online, settings: { ...online.settings, test_plans: options.json.test_plans, rollouts: buildFeatureRollouts(options.json.test_plans), revision: 3,
        features: { ...online.settings.features, ...Object.fromEntries((options.json.enable_features ?? []).map((feature: string) => [feature, true])) } } }
      return online
    }
    if (path.includes('view=users')) return { accounts: [account], pagination: { page: 1, page_size: 25, total: 1, total_pages: 1 } }
    return online
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('FeatureTestPlansSection', () => {
  it('creates a plan, searches users with a valid page size, and saves a separate audited contract', async () => {
    const user = userEvent.setup()
    mount()
    await user.click(await screen.findByRole('button', { name: '创建测试计划' }))
    await user.type(screen.getByLabelText('计划名称（必填）'), '新功能内测')
    await user.type(screen.getByRole('searchbox', { name: '邮箱或用户 ID' }), account.email)
    await user.click(screen.getByRole('button', { name: '搜索用户' }))
    await user.click(await screen.findByRole('button', { name: `添加 ${account.email}` }))
    expect(adminApiJson).toHaveBeenCalledWith(expect.stringContaining('page_size=25&search=alpha%40example.test'), expect.anything())
    await user.type(screen.getByRole('searchbox', { name: '筛选功能' }), '常见问题')
    await user.click(screen.getByRole('checkbox', { name: '常见问题页面' }))
    await user.type(screen.getByLabelText('修改原因（必填）'), '开放新功能测试')
    await user.click(screen.getByRole('button', { name: '保存全部测试计划' }))
    await screen.findByText('测试计划已保存。')
    expect(writes()[0]).toEqual([endpoint, expect.objectContaining({ json: { expected_revision: 2, reason: '开放新功能测试', test_plans: [{ id: expect.any(String), name: '新功能内测', status: 'active', user_ids: ['alpha'], features: ['faq'] }] } })])
    expect(screen.getByText('已与线上配置同步')).toBeInTheDocument()
  })

  it('keeps all drafts and users through plan selection and a recoverable save failure', async () => {
    online = response([initial])
    const user = userEvent.setup()
    mount()
    const name = await screen.findByLabelText('计划名称（必填）')
    await user.clear(name); await user.type(name, '保留的修改')
    await user.click(screen.getByRole('button', { name: '创建测试计划' }))
    await user.type(screen.getByLabelText('计划名称（必填）'), '第二个计划')
    await user.type(screen.getByRole('searchbox', { name: '筛选功能' }), '价格')
    await user.click(screen.getByRole('checkbox', { name: '价格与权益页面' }))
    await user.click(screen.getByRole('button', { name: /保留的修改/ }))
    expect(screen.getByLabelText('计划名称（必填）')).toHaveValue('保留的修改')
    expect(within(screen.getByRole('region', { name: '测试计划编辑' })).getByText(account.email)).toBeInTheDocument()
    await user.type(screen.getByLabelText('修改原因（必填）'), '分组测试')
    adminApiJson.mockRejectedValueOnce(new ApiError('服务暂不可用', 503, {}, endpoint))
    await user.click(screen.getByRole('button', { name: '保存全部测试计划' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('服务暂不可用')
    await waitFor(() => expect(screen.getByRole('alert')).toHaveFocus())
    expect(screen.getByLabelText('计划名称（必填）')).toHaveValue('保留的修改')
    await user.click(screen.getByRole('button', { name: '保存全部测试计划' }))
    await screen.findByText('测试计划已保存。')
    expect(writes()[0][1].json).toEqual(writes()[1][1].json)
    expect(writes()[1][1].json.test_plans).toHaveLength(2)
  })

  it('locks a conflicted draft until explicit reload and keeps paused users in the plan', async () => {
    online = response([initial])
    const user = userEvent.setup()
    mount()
    await user.selectOptions(await screen.findByLabelText('计划状态'), 'paused')
    await user.type(screen.getByLabelText('修改原因（必填）'), '暂停测试')
    adminApiJson.mockRejectedValueOnce(new ApiError('功能配置或测试计划已更新', 409, { code: 'settings_conflict' }, endpoint))
    await user.click(screen.getByRole('button', { name: '保存全部测试计划' }))
    await screen.findByRole('alert')
    await waitFor(() => expect(screen.getByRole('alert')).toHaveFocus())
    expect(writes()[0][1].json.test_plans[0]).toMatchObject({ status: 'paused', user_ids: ['alpha'] })
    expect(screen.getByRole('button', { name: '保存全部测试计划' })).toBeDisabled()
    await user.type(screen.getByLabelText('计划名称（必填）'), '继续编辑')
    expect(screen.getByRole('button', { name: '保存全部测试计划' })).toBeDisabled()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    await user.click(screen.getByRole('button', { name: '重新加载' }))
    await waitFor(() => expect(screen.getByLabelText('计划状态')).toHaveValue('active'))
  })

  it('opens all selected assistants only after confirmation and keeps the draft on failure', async () => {
    online = response([{ ...initial, features: ['ai_credits', 'ai_schedule_explanation', 'schedule_explanation_avatar', 'ai_goal_comparison', 'ai_cultivation_advisor', 'workspace_page_help', 'ai_change_summary'] }])
    online.settings.features = { ...online.settings.features, schedule_explanation_avatar: false, workspace_page_help: false }
    const user = userEvent.setup()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    mount()
    const open = await screen.findByRole('button', { name: '开启所选功能并保存' })
    expect(screen.getByText(/以下所选功能尚未开启：AI 积分/)).toBeInTheDocument()
    await user.click(open)
    expect(screen.getByLabelText('修改原因（必填）')).toHaveFocus()
    expect(confirm).not.toHaveBeenCalled()
    await user.type(screen.getByLabelText('修改原因（必填）'), '开启工作台助手内测')
    await user.click(open)
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('仅向各自测试计划中的测试用户开放'))
    expect(writes()).toHaveLength(0)
    confirm.mockReturnValue(true)
    adminApiJson.mockRejectedValueOnce(new ApiError('服务暂不可用', 503, {}, endpoint))
    await user.click(open)
    expect(await screen.findByRole('alert')).toHaveTextContent('服务暂不可用')
    expect(screen.getByLabelText('修改原因（必填）')).toHaveValue('开启工作台助手内测')
    await user.click(open)
    await screen.findByText('测试计划已保存，所选功能已开启。')
    expect(writes()[0][1].json).toEqual(writes()[1][1].json)
    expect(writes()[1][1].json).toMatchObject({ test_plans: online.settings.test_plans, enable_features: online.settings.test_plans[0].features, expected_revision: 2 })
    expect(screen.queryByRole('button', { name: '开启所选功能并保存' })).not.toBeInTheDocument()
    expect(screen.queryByText(/位用户暂不可用/)).not.toBeInTheDocument()
    expect(screen.getByText('已与线上配置同步')).toBeInTheDocument()
  })

  it('keeps ordinary saves independent of switches and distinguishes disabled parents', async () => {
    online = response([{ ...initial, features: ['ai_credits', 'ai_cultivation_advisor', 'workspace_page_help'] }])
    online.settings.features = { ...online.settings.features, v2: false }
    const user = userEvent.setup()
    mount()
    await user.type(await screen.findByRole('searchbox', { name: '筛选功能' }), '工作台助手')
    expect(screen.getAllByText('功能尚未开启')).toHaveLength(5)
    expect(screen.getAllByText('上级功能尚未开启')).toHaveLength(2)
    await user.type(screen.getByLabelText('修改原因（必填）'), '仅保存名单')
    await user.type(screen.getByLabelText('计划名称（必填）'), '更新')
    await user.click(screen.getByRole('button', { name: '保存全部测试计划' }))
    await screen.findByText('测试计划已保存。')
    expect(writes()[0][1].json).not.toHaveProperty('enable_features')
    expect(online.settings.features.ai_credits).toBe(false)
    expect(screen.getByRole('button', { name: '开启所选功能并保存' })).toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('计划状态'), 'paused')
    expect(screen.queryByRole('button', { name: '开启所选功能并保存' })).not.toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('计划状态'), 'released')
    expect(screen.queryByRole('button', { name: '开启所选功能并保存' })).not.toBeInTheDocument()
  })

  it('requires confirmation before removing the final restriction and does not drop paused member names', async () => {
    online = response([{ ...initial, status: 'paused' }])
    const user = userEvent.setup()
    mount()
    expect(await screen.findByText(account.email)).toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('计划状态'), 'released')
    await user.type(screen.getByLabelText('修改原因（必填）'), '完成测试')
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    await user.click(screen.getByRole('button', { name: '保存全部测试计划' }))
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('常见问题页'))
    expect(writes()).toHaveLength(0)
    confirm.mockReturnValue(true)
    await user.click(screen.getByRole('button', { name: '保存全部测试计划' }))
    await screen.findByText('测试计划已保存。')
    expect(writes()[0][1].json.test_plans[0]).toMatchObject({ status: 'released', user_ids: ['alpha'] })
  })
})
