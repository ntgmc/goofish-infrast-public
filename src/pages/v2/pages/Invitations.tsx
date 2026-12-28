import { useEffect, useState } from 'react'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { copy } from '../../../copy'
import { apiJson } from '../../../lib/api-client'
import { markInventoryStale } from '../../../lib/inventory-refresh'
import { useSiteFeatures } from '../../../lib/site-feature-context'
import type { InvitationRewardPreviewItem, InvitationSummary } from '../../../lib/types'
import { formatShanghaiDateTime } from '../../tool/tool-utils'
import { Facts, Loading, Notice, SectionTitle } from '../components/WorkspaceUI'

const text = copy.v2.invitations
const endpoint = '/api/user/invitations'

function rewards(items: InvitationRewardPreviewItem[]) {
  return items.map(item => {
    const detail = !item.available ? text.unavailable : item.expiry.mode === 'relative_days' ? text.days(item.expiry.days) : copy.inventory.permanent
    return `${item.name} × ${item.quantity}（${detail}）`
  }).join('、') || text.none
}

export default function Invitations({ userId, profileId }: { userId: string; profileId: string | null }) {
  const { features } = useSiteFeatures()
  const client = useQueryClient()
  const [message, setMessage] = useState<string | null>(null)
  const registration = useQuery({ queryKey: ['public', 'registration-settings', true], enabled: features.registration,
    queryFn: ({ signal }) => apiJson<{ invite_code_required: boolean }>('/api/auth/registration-settings', { signal }),
    staleTime: 0, refetchOnWindowFocus: true })
  const query = useInfiniteQuery({
    queryKey: ['user', userId, profileId, 'invitations'],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => apiJson<InvitationSummary>(`${endpoint}${pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : ''}`, { signal }),
    getNextPageParam: page => page.next_cursor ?? undefined,
    staleTime: 0, refetchOnWindowFocus: true,
    refetchInterval: current => current.state.data?.pages.some(page => page.campaign_enabled && page.records.some(row => ['activated', 'processing', 'failed'].includes(row.status))) ? 15_000 : false,
  })
  const pages = query.data?.pages
  const data = pages?.[pages.length - 1]
  const rewarded = data?.stats.rewarded_invitations
  useEffect(() => { if (rewarded) markInventoryStale() }, [rewarded])
  const change = useMutation({
    mutationFn: (action: 'ensure' | 'pause' | 'resume' | 'rotate') => apiJson(`${endpoint}/code`, { method: 'POST', json: { action }, fallbackMessage: text.failed }),
    retry: false,
    onMutate: () => setMessage(null),
    onSettled: () => client.invalidateQueries({ predicate: ({ queryKey: key }) => key[0] === 'user' && key[1] === userId && key[3] === 'invitations' }),
  })
  const refresh = () => {
    change.reset()
    setMessage(null)
    void query.refetch({ cancelRefetch: false })
    if (features.registration) void registration.refetch({ cancelRefetch: false })
  }
  const busy = query.isFetching || registration.isFetching || change.isPending
  const refreshButton = <button className="v2-text-button" disabled={busy} onClick={refresh}>{text.refresh}</button>
  if (query.error || (features.registration && registration.error)) return <Notice error>{text.readFailed} {refreshButton}</Notice>
  if (!data || (features.registration && !registration.data)) return <Loading label={copy.v2.loading} />
  const blocked = !data.campaign_enabled ? text.paused : !features.registration ? text.closed
    : registration.data?.invite_code_required !== false ? text.adminOnly : !data.can_invite ? text.ineligible : null
  const active = data.code_status === 'active'
  const link = !blocked && active && data.share_url ? new URL(data.share_url, window.location.origin).href : null
  const records = new Map(pages?.flatMap(page => page.records.map(row => [row.id, row] as const)))
  return <section className="v2-panel"><div className="space-y-4 p-4 sm:p-6">
    <SectionTitle title={text.title} description={text.help} />
    <Facts items={[[text.registered, data.stats.registered], [text.activated, data.stats.activated], [text.granted, rewarded],
      [text.daily, `${data.daily_limit.used} / ${data.daily_limit.limit}`]]} />
    <Notice>{blocked ?? (data.code_status === 'paused' ? text.codePaused : null)}</Notice>
    {!blocked && <div>
      <p>{text.mine} · {rewards(data.reward_preview.inviter)}</p>
      <p>{text.friend} · {rewards(data.reward_preview.invitee)}</p>
      {active && data.daily_limit.remaining === 0 && <Notice>{text.limit}</Notice>}
      {link && <label className="v2-field"><span>{text.code} · {data.code}</span><input className="v2-input" readOnly aria-label={text.link} value={link} onFocus={event => event.target.select()} /></label>}
    </div>}
    <div className="v2-actions">
      {link && <button className="v2-button v2-button-primary" disabled={busy} onClick={async () => {
        try { await navigator.clipboard.writeText(link); setMessage(text.copied) } catch { setMessage(text.copyFailed) }
      }}>{text.copy}</button>}
      {!blocked && !active && <button className="v2-button v2-button-primary" disabled={busy} onClick={() => change.mutate(data.code ? 'resume' : 'ensure')}>{data.code ? text.resume : text.ensure}</button>}
      {active && <button className="v2-text-button" disabled={busy} onClick={() => change.mutate('pause')}>{text.pause}</button>}
      {link && <button className="v2-text-button" disabled={busy} onClick={() => { if (window.confirm(text.confirm)) change.mutate('rotate') }}>{text.rotate}</button>}
      {refreshButton}
    </div>
    <Notice error>{change.error?.message}</Notice><Notice>{message}</Notice>
    <h3 className="font-semibold">{text.records}</h3>
    {!records.size && <p className="v2-muted">{text.empty}</p>}
    <ul className="divide-y">{[...records.values()].map(row => <li className="py-3" key={row.id}>
      <p>{row.invitee_label} · {text.statuses[row.inviter_reward_status]}</p>
      <small>{text.registered} {formatShanghaiDateTime(row.registered_at)} {row.activated_at && `${text.activated} ${formatShanghaiDateTime(row.activated_at)}`}</small>
      {row.inviter_reward_status === 'granted' && <p>{rewards(row.inviter_rewards)}</p>}
    </li>)}</ul>
    {query.hasNextPage && <button className="v2-text-button" disabled={busy} onClick={() => void query.fetchNextPage({ cancelRefetch: false })}>{text.more}</button>}
  </div></section>
}
