import { useState, type FormEvent } from 'react'
import { useTaskDraft } from '../../lib/task-drafts'
import { Link, useSearchParams } from 'react-router'
import { RedemptionIcon, NextIcon } from '../../components/icons'
import { copy } from '../../copy'
import { getApiErrorMessage } from '../../lib/api-client'
import { useSiteFeatures } from '../../lib/site-feature-context'
import type { AuthSuccessResponse, UserGameAccount } from '../../lib/types'
import { upgradeProfileWithCdk } from '../tool/profile-redemption'
import { formatShanghaiDateTime, getProfileAccessLabel, isFreePreviewProfile } from '../tool/tool-utils'
import type { V2Session } from './OptionsDrawer'
import { Field, Notice, SectionTitle } from './components/WorkspaceUI'
import { v2Path } from './navigation'

const text = copy.v2.profileUpgrade

export function ProfileUpgradeEntry({ profile, onUpgrade, disabled = false }: {
  profile: UserGameAccount
  onUpgrade?: () => void
  disabled?: boolean
}) {
  const { features } = useSiteFeatures()
  const [params] = useSearchParams()
  if (!isFreePreviewProfile(profile) || !features.site || !features.profiles || (!features.cdk_redemption && !features.pricing)) return null
  return <section className="v2-profile-upgrade-entry" aria-label={text.title}>
    <div><strong>{getProfileAccessLabel(profile)}</strong><p>{text.description}</p></div>
    <div className="v2-actions">
      {features.cdk_redemption && (onUpgrade
        ? <button type="button" className="v2-button v2-button-primary" disabled={disabled} onClick={onUpgrade}><RedemptionIcon size={16} aria-hidden="true" />{text.action}</button>
        : <Link className="v2-button v2-button-primary" to={`${v2Path('add-account', profile.id)}&mode=upgrade`}><RedemptionIcon size={16} aria-hidden="true" />{text.action}</Link>)}
      {features.pricing && <Link className="v2-text-button" to={v2Path('pricing', params.get('profile_id'))}>{text.pricing}<NextIcon size={16} aria-hidden="true" /></Link>}
    </div>
  </section>
}

export default function ProfileUpgrade({ session, onUpgraded, renewing = false }: {
  session: V2Session
  onUpgraded: (payload: AuthSuccessResponse) => Promise<void>
  renewing?: boolean
}) {
  const { features } = useSiteFeatures()
  const formText = renewing ? copy.v2.profileRenewal : text
  const failureMessage = renewing ? copy.v2.profileRenewal.failed : copy.optimize.pages_tool_optimize_useOptimizeWorkflow_023
  const draftKey = `profile-${renewing ? 'renewal' : 'upgrade'}:${session.user!.id}:${session.activeProfile!.id}`
  const [cdk, setCdk] = useTaskDraft(`${draftKey}:cdk`, '')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [request, setRequest] = useTaskDraft<{ cdk: string; idempotencyKey: string } | null>(`${draftKey}:request`, null)
  const profile = session.activeProfile!

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (loading || !features.cdk_redemption) return
    setLoading(true)
    setError(null)
    try {
      if (!await session.flushConfigSave()) throw new Error(copy.v2.saveFailed)
      const normalizedCdk = cdk.trim()
      const pending = request?.cdk === normalizedCdk ? request : { cdk: normalizedCdk, idempotencyKey: crypto.randomUUID() }
      setRequest(pending)
      const payload = await upgradeProfileWithCdk({ profileId: profile.id, cdk: normalizedCdk, idempotencyKey: pending.idempotencyKey, fallbackMessage: failureMessage })
      setRequest(null)
      setCdk('')
      await onUpgraded(payload)
    } catch (caught) {
      setError(getApiErrorMessage(caught, failureMessage))
    } finally {
      setLoading(false)
    }
  }

  return <form className="v2-account-registration v2-profile-upgrade-form" aria-label={formText.title} onSubmit={submit}>
    <SectionTitle title={profile.display_name || copy.v2.account} description={formText.description} />
    {renewing && profile.expires_at && <p className="v2-lead">{copy.v2.profileRenewal.validity(formatShanghaiDateTime(profile.expires_at), Date.parse(profile.expires_at) <= Date.now())}</p>}
    {renewing && features.scenario_comparison && <p className="v2-muted">{copy.v2.comparison.rollover}</p>}
    <Field label={renewing ? copy.v2.profileRenewal.cdkLabel : copy.workspace.pages_tool_WorkspaceSetupPage_054} value={cdk} maxLength={256} required autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={loading} onChange={(event) => { setRequest(null); setCdk(event.target.value) }} placeholder="MAA-XXXX-XXXX-XXXX" />
    <Notice error>{error}</Notice>
    <div className="v2-actions"><button type="submit" className="v2-button v2-button-primary" disabled={loading} aria-busy={loading}>{loading ? copy.workspace.pages_tool_WorkspaceSetupPage_055 : renewing ? copy.v2.profileRenewal.action : copy.workspace.pages_tool_WorkspaceSetupPage_056}</button>
      {features.pricing && <Link className="v2-button v2-button-secondary" to={v2Path('pricing', profile.id)}>{text.pricing}</Link>}
    </div>
    <div className="v2-actions"><Link className="v2-text-button" to={`${v2Path('add-account', profile.id)}&mode=cdk`}>{text.newProfile}<NextIcon size={16} aria-hidden="true" /></Link></div>
  </form>
}
