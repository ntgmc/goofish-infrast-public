import { randomUUID } from 'node:crypto'
import { getFeatureTestPlans } from '../../src/lib/feature-test-plans'
import { requestSchemas } from '../security/request-policy'
import { getValidatedJson } from '../security/request-validation'
import { getSiteFeatureSettings, saveFeatureTestPlans } from '../storage/feature-settings-store'
import { query } from '../storage/postgres'
import { AiSettingsValidationError } from '../storage/ai-enablement'
import { SettingsConflictError } from '../storage/settings-conflict'
import { authenticateAdminRequest } from './admin-auth'
import { AdminPaginationError, buildAdminPagination, parseAdminPageRequest } from './admin-pagination'
import { jsonResponse } from './user-auth'

export default async function adminFeatureTestPlansHandler(req: Request): Promise<Response> {
  const authentication = await authenticateAdminRequest(req, 'admin_manage')
  if (!authentication.ok) return authentication.response
  try {
    if (req.method === 'GET') {
      const url = new URL(req.url)
      if (url.searchParams.get('view') === 'users') return await searchUsers(url)
      return settingsResponse(await getSiteFeatureSettings())
    }
    if (req.method !== 'PUT') return jsonResponse({ error: 'Method not allowed' }, 405)
    const parsed = requestSchemas.adminFeatureTestPlans.safeParse(await getValidatedJson(req, requestSchemas.adminFeatureTestPlans))
    if (!parsed.success) return jsonResponse({ error: parsed.error.issues[0].message, code: 'invalid_request' }, 400)
    const { test_plans, enable_features, expected_revision, reason } = parsed.data
    const members = [...new Set(test_plans.flatMap((plan) => plan.user_ids))]
    if (members.length) {
      const users = await query<{ id: string }>('select id from user_accounts where id = any($1::text[])', [members])
      if (users.rows.length !== members.length) return jsonResponse({ error: '测试计划包含已删除或不存在的用户，请重新加载后选择。', code: 'rollout_user_not_found' }, 400)
    }
    const settings = await saveFeatureTestPlans(test_plans, expected_revision, {
      actorUsername: authentication.username, reason, requestId: req.headers.get('x-request-id')?.trim() || randomUUID(),
    }, enable_features)
    return settingsResponse(settings)
  } catch (error) {
    if (error instanceof AiSettingsValidationError) return jsonResponse({ error: error.message, code: 'ai_settings_incomplete' }, 400)
    if (error instanceof SettingsConflictError) return jsonResponse({ error: '功能配置或测试计划已更新，请重新加载后再保存。', code: 'settings_conflict' }, 409)
    if (error instanceof AdminPaginationError) return jsonResponse({ error: error.message, code: 'invalid_request' }, 400)
    throw error
  }
}

async function searchUsers(url: URL): Promise<Response> {
  const { page, pageSize, search } = parseAdminPageRequest(url)
  if (!search) return jsonResponse({ error: '请输入邮箱或用户 ID。', code: 'invalid_request' }, 400)
  const pattern = `%${search.replace(/[\\%_]/g, '\\$&')}%`
  const [users, count] = await Promise.all([
    query('select id, email, status from user_accounts where email ilike $1 or id ilike $1 order by email, id limit $2 offset $3', [pattern, pageSize, (page - 1) * pageSize]),
    query<{ total: number }>('select count(*)::integer as total from user_accounts where email ilike $1 or id ilike $1', [pattern]),
  ])
  return jsonResponse({ accounts: users.rows, pagination: buildAdminPagination(page, pageSize, count.rows[0].total) }, 200, { 'Cache-Control': 'no-store' })
}

async function settingsResponse(settings: Awaited<ReturnType<typeof getSiteFeatureSettings>>): Promise<Response> {
  const test_plans = getFeatureTestPlans(settings)
  const members = [...new Set(test_plans.flatMap((plan) => plan.user_ids))]
  const accounts = members.length ? (await query('select id, email, status from user_accounts where id = any($1::text[]) order by email, id', [members])).rows : []
  return jsonResponse({ settings: { ...settings, test_plans }, accounts }, 200, { 'Cache-Control': 'no-store' })
}
