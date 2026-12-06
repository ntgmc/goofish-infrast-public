// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '../../../test/query-render'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { attendanceCopy as text } from '../../../copy/zh-CN/attendance'
import type { AttendanceStatus } from '../../../lib/skland-attendance'
import type { UserGameAccount } from '../../../lib/types'
import SklandAttendance from './SklandAttendance'

const profile: UserGameAccount = { id: 'profile', user_id: 'user', kind: 'cdk', permission: 'advanced', status: 'active', display_name: '测试档案', cdk_order_hash: null, note: '', operator_count: 0, updated_at: null, created_at: '2026-12-01',
  skland_binding: { uid: '123', nickname: '测试博士', channel_name: '官服', bound_at: '2026-12-01', last_imported_at: null, credential_status: 'available', credential_invalid_at: null, credential_invalid_reason: null } }
const today: NonNullable<AttendanceStatus['today']> = { game: 'arknights', roles: [], day: '2026-12-05', state: 'unknown', attempted_at: '2026-12-05T02:00:00+08:00', finished_at: null, auto_attempts: 0, retry_at: null, error: '签到结果待确认，可能已经完成，请核实今日状态。', awards: null,
  diagnostic: { id: '6c9b309e-bfbf-4db8-b0de-1fb628b0a676', at: '2026-12-05T02:00:00+08:00', region: 'hangzhou', stage: 'submit', category: 'timeout', http_status: null, upstream_code: null, verification: 'unavailable', uncertain: true, verification_failure: null } }
function response(): AttendanceStatus { return { uid: '123', settings: null, today: structuredClone(today), history: [], endfield: { today: null, history: [] }, eligible: true, available: true, reason: null, execution_profile: null, next_at: null, retry_after: null } }
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('checks upstream status through an explicit action and replaces unknown results without submitting sign-in consent', async () => {
  const data = response(), requests: unknown[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
    if (init?.method === 'POST') {
      requests.push(JSON.parse(String(init.body)))
      data.today = { ...data.today!, state: 'already', error: null, diagnostic: null }
      data.endfield.today = { ...data.today, game: 'endfield', state: 'skipped' }
    }
    return Response.json(data)
  }))
  const user = userEvent.setup()
  render(<SklandAttendance userId="user" profile={profile} onAuthorize={vi.fn()} />)
  await screen.findByText(text.states.unknown)
  expect(screen.queryByText(text.unknownAwards)).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: text.check }))
  await screen.findByText(text.unknownAwards)
  expect(requests).toEqual([{ action: 'check', profile_id: profile.id }])
  expect(screen.getByRole('button', { name: text.states.already })).toBeDisabled()
  expect(screen.queryByRole('button', { name: text.check })).not.toBeInTheDocument()
})

it('keeps checking subject to the shared cooldown and shows diagnostic information with a copyable ID', async () => {
  const data = response()
  data.retry_after = new Date(Date.now() + 120000).toISOString()
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(data)))
  const user = userEvent.setup()
  render(<SklandAttendance userId="user" profile={profile} onAuthorize={vi.fn()} />)
  await screen.findByText(text.states.unknown)
  expect(screen.getByRole('button', { name: text.check })).toBeDisabled()
  expect(screen.getByRole('button', { name: text.sign })).toBeDisabled()
  await user.click(screen.getByText(text.diagnostics.title))
  expect(screen.getByText(text.diagnostics.stages.submit)).toBeVisible()
  expect(screen.getByText(today.diagnostic!.id)).toBeVisible()
  await user.click(screen.getByRole('button', { name: text.diagnostics.copy }))
  await waitFor(() => expect(screen.getByText(text.diagnostics.copied)).toBeVisible())
  expect(await navigator.clipboard.readText()).toBe(today.diagnostic!.id)
})
