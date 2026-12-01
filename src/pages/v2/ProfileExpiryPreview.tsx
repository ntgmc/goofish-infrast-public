import { useEffect, useState } from 'react'
import { copy } from '../../copy'
import { ProfileExpiryDialog } from '../tool/ProfileExpiryPrompt'
import { useAdminPreviewSession } from './useAdminPreviewSession'

const text = copy.v2.profileExpiryPreview

export default function ProfileExpiryPreview() {
  const authorized = useAdminPreviewSession()
  const [scenario, setScenario] = useState<{ trial: boolean; expiresAt: string } | null>(null)
  useEffect(() => { if (!authorized) setScenario(null) }, [authorized])
  function preview(trial: boolean) {
    setScenario({ trial, expiresAt: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString() })
  }
  if (!authorized) return null
  return <section>
    <h3 className="text-base font-semibold text-ink-primary">{text.title}</h3>
    <p className="mt-2 text-sm leading-6 text-ink-secondary">{text.description}</p>
    <div className="v2-actions mt-4">
      <button type="button" className="v2-button v2-button-secondary min-w-0 max-w-full whitespace-normal!" onClick={() => preview(false)}>{text.paid}</button>
      <button type="button" className="v2-button v2-button-secondary min-w-0 max-w-full whitespace-normal!" onClick={() => preview(true)}>{text.trial}</button>
    </div>
    {scenario && <ProfileExpiryDialog
      open
      displayName={text.profile}
      expiresAt={scenario.expiresAt}
      trial={scenario.trial}
      previewNotice={text.notice}
      onDismiss={() => setScenario(null)}
      onOpenExport={() => setScenario(null)}
    />}
  </section>
}
