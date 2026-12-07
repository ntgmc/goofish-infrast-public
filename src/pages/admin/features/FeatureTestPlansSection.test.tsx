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
    if (options?.method === 'PUT') { online = response(options.json.test_plans); online.settings.revision = 3; return online }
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
