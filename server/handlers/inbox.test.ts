import { beforeEach, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ admin: vi.fn(), user: vi.fn(), preview: vi.fn(), create: vi.fn(), mutate: vi.fn(), preferences: vi.fn(), archive: vi.fn(), click: vi.fn(), state: vi.fn(), claim: vi.fn() }))
vi.mock('./admin-auth', () => ({ authenticateAdminRequest: mocks.admin }))
vi.mock('./user-auth', () => ({ requireUserSession: mocks.user, jsonResponse: (body: unknown, status = 200, headers = {}) => Response.json(body, { status, headers }) }))
vi.mock('../storage/inbox-admin-store', () => ({ previewInboxCampaign: mocks.preview, createInboxCampaign: mocks.create, mutateInboxCampaign: mocks.mutate, listInboxCampaigns: vi.fn(), listInboxDeliveries: vi.fn(), listInboxTemplates: vi.fn(), saveInboxTemplate: vi.fn() }))
vi.mock('../storage/inbox-store', () => ({ InboxError: class extends Error {}, getInboxState: mocks.state, saveInboxPreferences: mocks.preferences, updateInboxMessage: mocks.archive, recordInboxClick: mocks.click, snoozeInboxProfile: vi.fn(), claimInboxReminder: mocks.claim }))
import adminMessagesHandler from './admin-messages'
import userInboxHandler from './user-inbox'
import { MessageVariableError } from '../../src/lib/inbox-contracts'
const content = { title: '消息', body: '正文', category: 'system', important: false, ctas: [] }
const request = (path: string, body: unknown) => new Request(`http://localhost/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
beforeEach(() => { vi.clearAllMocks(); mocks.admin.mockResolvedValue({ ok: true, username: 'root' }); mocks.user.mockResolvedValue({ user: { id: 'user-1' } }); mocks.state.mockResolvedValue({ preferences: { system: true, marketing: true, important_only: false }, reminders: [] }) })
it('requires the message-management capability before inspecting or sending messages', async () => {
  mocks.admin.mockResolvedValue({ ok: false, response: Response.json({ error: 'denied' }, { status: 403 }) })
  expect((await adminMessagesHandler(request('admin/messages', {}))).status).toBe(403)
  expect(mocks.admin).toHaveBeenCalledWith(expect.any(Request), 'admin_manage')
  expect(mocks.preview).not.toHaveBeenCalled(); expect(mocks.create).not.toHaveBeenCalled()
})
it('ties previews to the authenticated administrator and reports missing variables as an actionable input error', async () => {
  mocks.preview.mockRejectedValue(new MessageVariableError('缺少档案名称'))
  const response = await adminMessagesHandler(request('admin/messages', { action: 'preview', content, audience: { recipients: ['user-1'] } }))
  expect(response.status).toBe(400)
  expect(mocks.preview).toHaveBeenCalledWith('root', content, expect.objectContaining({ recipients: ['user-1'] }))
  expect(await response.json()).toEqual({ error: '缺少档案名称' })
})
it('always scopes user state and archived actions to the authenticated user', async () => {
  const response = await userInboxHandler(request('user/inbox', { action: 'archive', id: 'message-1' }))
  expect(response.status).toBe(200); expect(response.headers.get('Cache-Control')).toBe('no-store')
  expect(mocks.archive).toHaveBeenCalledWith('user-1', 'message-1', true)
})
it('requires login for message preferences and prevents unauthenticated actions', async () => {
  mocks.user.mockResolvedValue(null)
  expect((await userInboxHandler(request('user/inbox', { action: 'preferences', preferences: {} }))).status).toBe(401)
  expect(mocks.preferences).not.toHaveBeenCalled()
})
it('claims a reminder for the current user and returns the server claim result', async () => {
  mocks.claim.mockResolvedValue(false)
  const response = await userInboxHandler(request('user/inbox', { action: 'reminder_seen', profile_id: 'profile-1', cycle: '2026-12-08T10:00:00Z', stage: 'week' }))
  expect(mocks.claim).toHaveBeenCalledWith('user-1', 'profile-1', '2026-12-08T10:00:00Z', 'week')
  expect(await response.json()).toMatchObject({ claimed: false })
})
