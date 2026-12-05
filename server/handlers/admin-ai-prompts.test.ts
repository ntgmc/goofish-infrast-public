import { beforeEach, expect, it, vi } from 'vitest'
import handler from './admin-ai-prompts'
import { SettingsConflictError } from '../storage/settings-conflict'
const mocks = vi.hoisted(() => ({ auth: vi.fn(), get: vi.fn(), save: vi.fn() }))
vi.mock('./admin-auth', () => ({ authenticateAdminRequest: mocks.auth }))
vi.mock('../storage/ai-settings-store', () => ({ getAdminAiPrompts: mocks.get, saveAdminAiPrompt: mocks.save }))
const body = { task: 'changes', prompt: '先说需要操作的变化', expected_revision: 3, reason: '精简回答' }
const call = (data?: unknown) => handler(new Request('https://site.test/api/admin/ai-prompts', data ? { method: 'PUT', headers: { 'content-type': 'application/json', 'x-request-id': 'request1' }, body: JSON.stringify(data) } : {}))
beforeEach(() => { vi.resetAllMocks(); mocks.auth.mockResolvedValue({ ok: true, username: 'admin' }); mocks.get.mockResolvedValue({ revision: 4, prompts: { changes: body.prompt } }) })
it('requires admin_manage and only publishes a validated prompt with a reason and expected revision', async () => {
  mocks.auth.mockResolvedValueOnce({ ok: false, response: Response.json({}, { status: 403 }) })
  expect((await call(body)).status).toBe(403)
  expect((await call({ ...body, reason: '' })).status).toBe(400)
  expect((await call({ ...body, prompt: 'a'.repeat(12001) })).status).toBe(400)
  expect(mocks.save).not.toHaveBeenCalled()
  const response = await call(body)
  expect(response.headers.get('Cache-Control')).toBe('no-store')
  expect(mocks.save).toHaveBeenCalledWith(body, 'admin', 'request1')
  expect(mocks.auth).toHaveBeenCalledWith(expect.any(Request), 'admin_manage')
})
it('preserves stale drafts through explicit conflicts and conceals internal errors', async () => {
  mocks.save.mockRejectedValueOnce(new SettingsConflictError())
  expect((await call(body)).status).toBe(409)
  mocks.save.mockRejectedValueOnce(new Error('private-api-secret'))
  const response = await call(body)
  expect(response.status).toBe(503)
  expect(await response.text()).not.toContain('private-api-secret')
})
