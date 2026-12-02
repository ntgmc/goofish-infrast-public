import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { CloseIcon, InfoIcon } from '../../components/icons'
import Link from '../../components/InternalLink'
import { copy } from '../../copy'
import { useSiteFeatures } from '../../lib/site-feature-context'
import type { UserGameAccount } from '../../lib/types'
import { formatShanghaiDateTime } from '../tool/tool-utils'
import { v2Path } from './navigation'
import { useInboxState } from '../../lib/inbox-query'

const DAY_MS = 86_400_000
const text = copy.dashboard.profile_expiry
const historySchema = z.object({ seen: z.array(z.enum(['week', 'day', 'expired'])).max(3), snoozedUntil: z.number().finite().nonnegative() })
type ReminderHistory = z.infer<typeof historySchema>
const sessionHistory = new Map<string, ReminderHistory>()

export default function ProfileExpiryBanner({ userId, profile, onRenew }: {
  userId: string
  profile: UserGameAccount
  onRenew: () => void
}) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const refresh = () => setNow(Date.now())
    const timer = window.setInterval(refresh, 60_000)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => { window.clearInterval(timer); window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', refresh) }
  }, [])
  const expiresAt = profile.kind === 'cdk' ? profile.expires_at : profile.kind === 'free_preview' ? profile.trial?.ends_at : null
  if (!expiresAt || !Number.isFinite(Date.parse(expiresAt)) || profile.status !== 'active' || profile.archived_at) return null
  return <Reminder key={`${userId}:${profile.id}:${expiresAt}`} storageKey={`maatool:profile-expiry-reminder:v2:${userId}:${profile.id}:${expiresAt}`}
    userId={userId} profile={profile} expiresAt={expiresAt} now={now} onRenew={onRenew} />
}

function Reminder({ storageKey, userId, profile, expiresAt, now, onRenew }: {
  storageKey: string
  userId: string
  profile: UserGameAccount
  expiresAt: string
  now: number
  onRenew: () => void
}) {
  const [history, setHistory] = useState(() => readHistory(storageKey))
  const [visible, setVisible] = useState<string | null>(null)
  const remote = useInboxState(userId)
  const attempted = useRef<string | null>(null)
  const remoteHistory = remote.data?.reminders.find((entry) => entry.profile_id === profile.id && entry.cycle === expiresAt)
  const remoteSnoozedUntil = remoteHistory?.snoozed_until ? Date.parse(remoteHistory.snoozed_until) : 0
  const remaining = Date.parse(expiresAt) - now
  const stage = remaining <= 0 ? 'expired' : remaining <= DAY_MS ? 'day' : remaining <= 7 * DAY_MS ? 'week' : null
  useEffect(() => {
    if (now < remoteSnoozedUntil) { setVisible(null); return }
    if (visible === stage) return
    setVisible(null)
    if (!remote.data || !stage || attempted.current === stage || document.visibilityState === 'hidden' || history.seen.includes(stage) || history.seen.length >= 3 || now < history.snoozedUntil || remoteHistory?.seen.includes(stage) || (remoteHistory?.seen.length ?? 0) >= 3) return
    attempted.current = stage
    void remote.update({ action: 'reminder_seen', profile_id: profile.id, cycle: expiresAt, stage }).then((response) => {
      if (!response.claimed) return
      const next: ReminderHistory = { ...history, seen: [...history.seen, stage] }
      saveHistory(storageKey, next); setHistory(next); setVisible(stage)
    }).catch(() => { attempted.current = null })
  }, [stage, history, now, storageKey, visible, remote.data, remoteSnoozedUntil, profile.id, expiresAt])
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key !== storageKey && event.key !== null) return
      setHistory(readHistory(storageKey)); setVisible(null)
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [storageKey])
  if (!stage || visible !== stage) return null
  return <ProfileExpiryNotice name={profile.display_name || text.unnamed} expiresAt={expiresAt} trial={profile.kind === 'free_preview'} expired={stage === 'expired'} profileId={profile.id}
    onRenew={onRenew} onDismiss={() => {
      const next = { ...history, snoozedUntil: Date.now() + 7 * DAY_MS }
      saveHistory(storageKey, next); setHistory(next); setVisible(null)
      void remote.update({ action: 'snooze', profile_id: profile.id, cycle: expiresAt }).catch(() => undefined)
    }} />
}

export function ProfileExpiryNotice({ name, expiresAt, trial, expired, profileId, onRenew, onDismiss, onLearnBenefits }: {
  name: string
  expiresAt: string
  trial: boolean
  expired: boolean
  profileId?: string
  onRenew: () => void
  onDismiss: () => void
  onLearnBenefits?: () => void
}) {
  const { features } = useSiteFeatures()
  return <section className="v2-expiry-banner" aria-label={text.title}>
    <InfoIcon size={20} aria-hidden="true" />
    <div className="v2-expiry-banner-content">
      <p role="status">{expired ? text.expired(name, trial) : <>
        {text.before_expiry(name, trial)}<strong>{formatShanghaiDateTime(expiresAt)}</strong>{text.after_expiry}
      </>}</p>
      <div className="v2-expiry-banner-actions">
        {features.cdk_redemption && features.profiles && <button type="button" className="v2-text-button" onClick={onRenew}>{trial ? text.upgrade : text.renew}</button>}
        {onLearnBenefits ? <button type="button" className="v2-text-button" onClick={onLearnBenefits}>{text.benefits}</button> : <Link className="v2-text-button" to={v2Path('pricing', profileId)}>{text.benefits}</Link>}
      </div>
    </div>
    <button type="button" className="v2-icon-button" aria-label={text.close} onClick={onDismiss}><CloseIcon size={18} aria-hidden="true" /></button>
  </section>
}

function readHistory(key: string): ReminderHistory {
  try {
    const stored = localStorage.getItem(key)
    if (stored) {
      const parsed = historySchema.safeParse(JSON.parse(stored))
      if (parsed.success) return parsed.data
    }
    return sessionHistory.get(key) ?? { seen: [], snoozedUntil: 0 }
  } catch {
    return sessionHistory.get(key) ?? { seen: [], snoozedUntil: 0 }
  }
}

function saveHistory(key: string, history: ReminderHistory) {
  try { localStorage.setItem(key, JSON.stringify(history)); sessionHistory.delete(key) }
  catch { sessionHistory.set(key, history) }
}
