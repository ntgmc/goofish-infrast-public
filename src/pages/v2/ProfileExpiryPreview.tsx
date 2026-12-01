import { useEffect, useState } from 'react'
import { copy } from '../../copy'
import { ProfileExpiryNotice } from './ProfileExpiryBanner'
import ProfileRenewalDialog from './ProfileRenewalDialog'
import { useAdminPreviewSession } from './useAdminPreviewSession'

const text = copy.v2.profileExpiryPreview

export default function ProfileExpiryPreview() {
  const authorized = useAdminPreviewSession()
  const [trial, setTrial] = useState(false)
  const [scenario, setScenario] = useState<{ kind: 'upcoming' | 'expired' | 'feature'; expiresAt: string } | null>(null)
  useEffect(() => { if (!authorized) setScenario(null) }, [authorized])
  function preview(kind: NonNullable<typeof scenario>['kind']) {
    setScenario({ kind, expiresAt: new Date(Date.now() + (kind === 'upcoming' ? 2 : -1) * 86_400_000).toISOString() })
  }
  if (!authorized) return null
  return <section>
    <h3 className="text-base font-semibold text-ink-primary">{text.title}</h3>
    <p className="mt-2 text-sm leading-6 text-ink-secondary">{text.description}</p>
    <label className="v2-field mt-4"><span>{text.type}</span><select className="v2-input" value={trial ? 'trial' : 'paid'} onChange={(event) => { setTrial(event.target.value === 'trial'); setScenario(null) }}>
      <option value="paid">{text.paid}</option><option value="trial">{text.trial}</option>
    </select></label>
    <div className="v2-actions mt-4 flex-wrap [&_button]:min-w-0 [&_button]:max-w-full [&_button]:whitespace-normal!">
      <button type="button" className="v2-button v2-button-secondary" onClick={() => preview('upcoming')}>{text.upcoming}</button>
      <button type="button" className="v2-button v2-button-secondary" onClick={() => preview('expired')}>{text.expired}</button>
      {!trial && <button type="button" className="v2-button v2-button-secondary" onClick={() => preview('feature')}>{text.feature}</button>}
    </div>
    {scenario && <p className="mt-2 mb-4 text-sm leading-6 text-ink-secondary">{text.notice}</p>}
    {scenario && scenario.kind !== 'feature' && <ProfileExpiryNotice name={text.profile} expiresAt={scenario.expiresAt} trial={trial} expired={scenario.kind === 'expired'}
      onRenew={() => setScenario(null)} onLearnBenefits={() => setScenario(null)} onDismiss={() => setScenario(null)} />}
    {scenario?.kind === 'feature' && <ProfileRenewalDialog feature={copy.v2.trainingTab} name={text.profile} expiresAt={scenario.expiresAt}
      onDismiss={() => setScenario(null)} onRenew={() => setScenario(null)} />}
  </section>
}
