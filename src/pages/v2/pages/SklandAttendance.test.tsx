// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '../../../test/query-render'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { attendanceCopy as text } from '../../../copy/zh-CN/attendance'
import type { AttendanceSettings, AttendanceStatus } from '../../../lib/skland-attendance'
import type { UserGameAccount } from '../../../lib/types'
import SklandAttendance from './SklandAttendance'

const profile: UserGameAccount = { id: 'profile', user_id: 'user', kind: 'cdk', permission: 'advanced', status: 'active', display_name: '测试档案', cdk_order_hash: null, note: '', operator_count: 0, updated_at: null, created_at: '2026-12-01',
  skland_binding: { uid: '123', nickname: '测试博士', channel_name: '官服', bound_at: '2026-12-01', last_imported_at: null, credential_status: 'available', credential_invalid_at: null, credential_invalid_reason: null } }
const today: NonNullable<AttendanceStatus['today']> = { game: 'arknights', roles: [], day: '2026-12-05', state: 'unknown', attempted_at: '2026-12-05T02:00:00+08:00', finished_at: null, auto_attempts: 0, retry_at: null, error: '签到结果待确认，可能已经完成，请在可再次请求后继续签到。', awards: null,
  diagnostic: { id: '6c9b309e-bfbf-4db8-b0de-1fb628b0a676', at: '2026-12-05T02:00:00+08:00', region: 'hangzhou', stage: 'submit', category: 'timeout', http_status: null, upstream_code: null, verification: 'unavailable', uncertain: true, verification_failure: null } }
function response(): AttendanceStatus { return { uid: '123', settings: null, today: structuredClone(today), history: [], endfield: { today: null, history: [] }, eligible: true, available: true, reason: null, execution_profile: null, next_at: null, retry_after: null } }
function settings(scheduledTime: string): AttendanceSettings {
  return { user_id: 'user', uid: '123', profile_id: null, enabled: false, scheduled_time: scheduledTime, endfield_enabled: false, requires_confirmation: false, pause_reason: null, issue_since: null, last_request_at: null, retry_after: null, enabled_at: null, updated_at: new Date().toISOString() }
}
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('uses one consented sign-in action to finish an unknown result and shows already-completed status', async () => {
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
  expect(screen.queryByRole('button', { name: /核实/ })).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: text.sign }))
  await screen.findByText(text.unknownAwards)
  expect(requests).toEqual([{ action: 'sign', profile_id: profile.id, consent: true }])
  expect(screen.getByRole('button', { name: text.states.already })).toBeDisabled()
})

it('saves a daily time without signing, retains failed edits and reads the saved time again', async () => {
  const data = response(), requests: unknown[] = []
  let fail = true
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body))
      requests.push(body)
      if (fail) return Response.json({ error: '暂时无法保存，请重试。' }, { status: 503 })
      data.settings = settings(body.scheduled_time)
    }
    return Response.json(data)
  }))
  const user = userEvent.setup()
  render(<SklandAttendance userId="user" profile={profile} onAuthorize={vi.fn()} />)
  const time = await screen.findByLabelText(text.timeLabel)
  fireEvent.change(time, { target: { value: '09:35' } })
  await user.click(screen.getByRole('button', { name: text.saveTime }))
  await screen.findByText('暂时无法保存，请重试。')
  expect(time).toHaveValue('09:35')
  fail = false
  await user.click(screen.getByRole('button', { name: text.saveTime }))
  await screen.findByText(text.timeSaved)
  expect(requests).toEqual(Array(2).fill({ action: 'schedule', profile_id: profile.id, scheduled_time: '09:35' }))
  expect(screen.getByRole('switch', { name: text.automatic })).not.toBeChecked()
  cleanup()
  render(<SklandAttendance userId="user" profile={profile} onAuthorize={vi.fn()} />)
  expect(await screen.findByLabelText(text.timeLabel)).toHaveValue('09:35')
  expect(screen.getByText(text.scheduleAt('09:35'))).toBeVisible()
})

it('saves the chosen time with explicit enabling consent even without a separate time-save action', async () => {
  const data = response(), requests: unknown[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body))
      requests.push(body)
      data.settings = { ...settings(body.scheduled_time), enabled: true, profile_id: profile.id }
    }
    return Response.json(data)
  }))
  const user = userEvent.setup()
  render(<SklandAttendance userId="user" profile={profile} onAuthorize={vi.fn()} />)
  fireEvent.change(await screen.findByLabelText(text.timeLabel), { target: { value: '23:59' } })
  await user.click(screen.getByRole('switch', { name: text.automatic }))
  await user.click(screen.getByRole('button', { name: text.enable }))
  expect(requests).toHaveLength(0)
  await user.click(screen.getByRole('checkbox', { name: text.consent }))
  await user.click(screen.getByRole('button', { name: text.enable }))
  await waitFor(() => expect(screen.getByRole('switch', { name: text.automatic })).toBeChecked())
  expect(requests).toEqual([{ action: 'enable', profile_id: profile.id, consent: true, endfield_enabled: false, scheduled_time: '23:59' }])
  expect(screen.getByLabelText(text.timeLabel)).toHaveValue('23:59')
})

it('keeps sign-in subject to the shared cooldown and shows diagnostic information with a copyable ID', async () => {
  const data = response()
  data.retry_after = new Date(Date.now() + 120000).toISOString()
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(data)))
  const user = userEvent.setup()
  render(<SklandAttendance userId="user" profile={profile} onAuthorize={vi.fn()} />)
  await screen.findByText(text.states.unknown)
  expect(screen.getByRole('button', { name: text.sign })).toBeDisabled()
  await user.click(screen.getByText(text.diagnostics.title))
  expect(screen.getByText(text.diagnostics.stages.submit)).toBeVisible()
  expect(screen.getByText(today.diagnostic!.id)).toBeVisible()
  await user.click(screen.getByRole('button', { name: text.diagnostics.copy }))
  await waitFor(() => expect(screen.getByText(text.diagnostics.copied)).toBeVisible())
  expect(await navigator.clipboard.readText()).toBe(today.diagnostic!.id)
})
