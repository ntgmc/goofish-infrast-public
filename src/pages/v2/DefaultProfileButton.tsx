import { copy } from '../../copy'
import type { UserGameAccount } from '../../lib/types'
import type { V2Session } from './OptionsDrawer'

const text = copy.v2.accounts

export default function DefaultProfileButton({ session, profile }: { session: V2Session; profile: UserGameAccount }) {
  const isDefault = session.defaultProfileId === profile.id
  const action = isDefault ? text.clearDefault : text.setDefault
  return <button type="button" className="v2-text-button v2-default-profile" title={text.defaultHint}
    aria-label={`${action} · ${profile.display_name}`} onClick={() => session.setDefaultProfile(isDefault ? null : profile.id)}>
    {action}
  </button>
}
