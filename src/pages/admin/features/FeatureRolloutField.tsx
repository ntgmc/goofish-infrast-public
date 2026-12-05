import { useState } from 'react'
import { useAdminPanelQuery } from '../../../lib/admin-panel-query'
import { FEATURE_ROLLOUT_ACCOUNT_LIMIT, type FeatureRollout, type SiteFeatureKey } from '../../../lib/site-features'
import { copy } from '../../../copy'

type Account = { id: string; email: string; status: string }
export default function FeatureRolloutField({ feature, rollout, disabled, onChange }: {
  feature: SiteFeatureKey; rollout?: FeatureRollout; disabled: boolean; onChange: (rollout: FeatureRollout) => void
}) {
  const members = rollout?.user_ids ?? []
  const selected = rollout?.mode === 'selected'
  const text = copy.features.rollout
  const [input, setInput] = useState('')
  const [search, setSearch] = useState('')
  const users = useAdminPanelQuery<{ app_users: Account[] }>(`feature-members-${feature}`,
    `/api/admin/users?page=1&page_size=20&search=${encodeURIComponent(search)}`, selected && Boolean(search))
  const id = `rollout-${feature}`
  return <div className="admin-feature-rollout">
    <label className="grid gap-2 text-sm" htmlFor={id}><span>{text.audience}</span>
      <select id={id} aria-label={`${copy.features.feature_labels[feature]}的${text.audience}`} className="tool-field" value={selected ? 'selected' : 'all'} disabled={disabled}
        onChange={(event) => onChange({ mode: event.currentTarget.value as FeatureRollout['mode'], user_ids: members })}>
        <option value="all">{text.all}</option><option value="selected">{text.selected}</option>
      </select>
    </label>
    {selected && <>
      <p className="text-xs leading-5 text-ink-secondary">{text.member_count(members.length)}{members.length === 0 ? ` · ${text.empty}` : ''}</p>
      <form className="grid gap-2" onSubmit={(event) => { event.preventDefault(); setSearch(input.trim()); if (search === input.trim()) void users.refetch() }}>
        <label className="grid gap-2 text-sm" htmlFor={`${id}-search`}><span>{text.search}</span><input id={`${id}-search`} name="search" type="search" className="tool-field" maxLength={200} value={input} disabled={disabled}
          onChange={(event) => setInput(event.currentTarget.value)} /></label>
        <button type="submit" className="tool-secondary-action" disabled={disabled || !input.trim() || users.isFetching}>{users.isFetching ? text.searching : text.find}</button>
      </form>
      {users.error && <p className="text-sm text-error" role="alert">{text.search_failed}</p>}
      {search && users.data?.app_users.length === 0 && <p role="status" className="text-sm text-ink-secondary">{text.no_results}</p>}
      {search && users.data?.app_users.map((user) => <div key={user.id} className="admin-feature-member">
        <span className="min-w-0 break-all text-sm">{user.email}<small className="block text-ink-muted">{user.id}</small></span>
        <button type="button" className="tool-secondary-action" disabled={disabled || user.status !== 'active' || members.includes(user.id) || members.length >= FEATURE_ROLLOUT_ACCOUNT_LIMIT}
          onClick={() => onChange({ mode: 'selected', user_ids: [...members, user.id] })}>{members.includes(user.id) ? text.added : text.add}</button>
      </div>)}
      {members.length > 0 && <details><summary className="cursor-pointer py-2 text-sm">{text.members}</summary><ul className="max-h-64 overflow-y-auto">
        {members.map((member) => <li key={member} className="admin-feature-member"><span className="min-w-0 break-all text-sm">{users.data?.app_users.find((user) => user.id === member)?.email ?? member}</span>
          <button type="button" className="tool-secondary-action" disabled={disabled} aria-label={text.remove_account(member)} onClick={() => onChange({ mode: 'selected', user_ids: members.filter((id) => id !== member) })}>{text.remove}</button></li>)}
      </ul></details>}
    </>}
  </div>
}
