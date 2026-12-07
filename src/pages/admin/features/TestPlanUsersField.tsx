import { useState } from 'react'
import { useAdminPanelQuery } from '../../../lib/admin-panel-query'
import { FEATURE_ROLLOUT_ACCOUNT_LIMIT } from '../../../lib/site-features'
import type { PaginationMeta } from '../contracts'
import { PaginationControls } from '../shared/PaginationControls'

export type TestAccount = { id: string; email: string; status: string }
export default function TestPlanUsersField({ members, accounts, disabled, onAdd, onRemove }: {
  members: string[]; accounts: TestAccount[]; disabled: boolean; onAdd: (account: TestAccount) => void; onRemove: (id: string) => void
}) {
  const [input, setInput] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(25)
  const users = useAdminPanelQuery<{ accounts: TestAccount[]; pagination: PaginationMeta }>('test-plan-users',
    `/api/admin/feature-test-plans?view=users&page=${page}&page_size=${pageSize}&search=${encodeURIComponent(search)}`, Boolean(search))
  return <section className="admin-test-users" aria-labelledby="test-users-title">
    <h3 id="test-users-title" className="font-semibold">测试用户 <span className="text-sm font-normal text-ink-secondary">{members.length}/{FEATURE_ROLLOUT_ACCOUNT_LIMIT}</span></h3>
    <p className="text-sm text-ink-secondary">按网站账号选择，包含该账号下的全部档案。未添加用户时，该计划不授予测试资格。</p>
    <form role="search" className="admin-test-search" aria-label="查找测试用户" onSubmit={(event) => {
      event.preventDefault()
      const next = input.trim()
      if (next === search && page === 1) void users.refetch()
      setSearch(next); setPage(1)
    }}>
      <label className="grid min-w-0 gap-2 text-sm" htmlFor="test-user-search"><span>邮箱或用户 ID</span>
        <input id="test-user-search" name="search" type="search" className="tool-field" maxLength={100} value={input} disabled={disabled}
          autoCapitalize="none" autoCorrect="off" spellCheck={false} onChange={(event) => setInput(event.currentTarget.value)} /></label>
      <button type="submit" className="tool-secondary-action" disabled={disabled || !input.trim() || users.isFetching}>{users.isFetching ? '正在搜索…' : '搜索用户'}</button>
    </form>
    {users.error && <p className="tool-alert tool-alert--error" role="alert">搜索失败：{users.error.message} 请重试搜索。</p>}
    {search && users.data && <div aria-label="用户搜索结果">
      {users.data.accounts.length === 0 && <p role="status" className="py-3 text-sm text-ink-secondary">没有找到匹配用户，请检查邮箱或用户 ID。</p>}
      {users.data.accounts.map((account) => <div key={account.id} className="admin-feature-member">
        <span className="min-w-0 break-all text-sm">{account.email}<small className="block text-ink-secondary">{account.id}{account.status !== 'active' ? ' · 账号已冻结' : ''}</small></span>
        <button type="button" className="tool-secondary-action" disabled={disabled || account.status !== 'active' || members.includes(account.id) || members.length >= FEATURE_ROLLOUT_ACCOUNT_LIMIT}
          aria-label={`${members.includes(account.id) ? '已添加' : '添加'} ${account.email}`} onClick={() => onAdd(account)}>{members.includes(account.id) ? '已添加' : '添加'}</button>
      </div>)}
      {users.data.pagination.total_pages > 1 && <PaginationControls pagination={users.data.pagination} loading={users.isFetching || disabled} onPageChange={setPage}
        onPageSizeChange={(size) => { setPageSize(size); setPage(1) }} />}
    </div>}
    <details open={members.length > 0}>
      <summary className="cursor-pointer py-3 text-sm font-semibold">已选用户（{members.length}）</summary>
      <ul className="admin-test-members">{members.map((id) => {
        const account = accounts.find((candidate) => candidate.id === id)
        return <li key={id} className="admin-feature-member"><span className="min-w-0 break-all text-sm">{account?.email ?? id}
          {account && <small className="block text-ink-secondary">{id}{account.status !== 'active' ? ' · 账号已冻结' : ''}</small>}</span>
          <button type="button" className="tool-secondary-action" disabled={disabled} aria-label={`移除 ${account?.email ?? id}`} onClick={() => onRemove(id)}>移除</button></li>
      })}</ul>
    </details>
  </section>
}
