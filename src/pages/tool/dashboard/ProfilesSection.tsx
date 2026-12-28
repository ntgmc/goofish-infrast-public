import { useState } from 'react'
import type { AuthSuccessResponse, UserGameAccount } from '../../../lib/types'
import { ApiError, apiJson, getApiErrorMessage } from '../../../lib/api-client'
import { isFreePreviewProfile, isFreePreviewTrialActive } from '../tool-utils'
import { copy } from '../../../copy/index'
import { usePersonalUseDeclaration } from '../../../hooks/usePersonalUseDeclaration'
import { METERED_BILLING_AVAILABLE } from '../../../lib/site-features'



export function useProfiles({ profiles, onEdit, meteredEnabled = false }: {
  profiles: UserGameAccount[]
  onEdit: (payload: AuthSuccessResponse) => void
  meteredEnabled?: boolean
}) {
  profiles = profiles.filter((profile) => METERED_BILLING_AVAILABLE || !profile.kind.startsWith('metered_'))
  meteredEnabled = METERED_BILLING_AVAILABLE && meteredEnabled
  const [meteredBusy, setMeteredBusy] = useState(false)
  const [meteredError, setMeteredError] = useState<string | null>(null)
  const { guard: guardPersonalUseDeclaration, declarationDialog } = usePersonalUseDeclaration({
    enabled: meteredEnabled,
    onError: setMeteredError,
  })
  const submitMetered = async (profileId?: string) => {
    setMeteredBusy(true); setMeteredError(null)
    try {
      await apiJson('/api/user/profiles/metered-personal', {
        method: 'POST', json: profileId ? { profile_id: profileId } : {},
        fallbackMessage: copy.metered.personal_profiles.open_failed,
      })
      onEdit(await apiJson<AuthSuccessResponse>('/api/user/profiles'))
    } catch (caught) { setMeteredError(getApiErrorMessage(caught, copy.metered.personal_profiles.open_failed)) }
    finally { setMeteredBusy(false) }
  }
  const createMetered = (profileId?: string) => {
    void guardPersonalUseDeclaration(
      'metered_personal_create',
      () => submitMetered(profileId),
      profileId ?? null,
    )
  }
  return { profiles, meteredEnabled, meteredBusy, meteredError, createMetered, declarationDialog }
}

export function useProfileDetails(profile: UserGameAccount, fallbackName: string, onSaved: (payload: AuthSuccessResponse) => void) {
  const [base, setBase] = useState<Pick<UserGameAccount, 'display_name' | 'note'> | null>(null)
  const [conflict, setConflict] = useState<Pick<UserGameAccount, 'display_name' | 'note' | 'updated_at'> | null>(null)
  const [displayName, setDisplayName] = useState(profile.display_name || fallbackName)
  const [note, setNote] = useState(profile.note)
  const [error, setError] = useState<string | null>(null)
  const activeTrial = isFreePreviewTrialActive(profile) ? profile.trial : null
  const description = profile.note || (activeTrial
    ? null
    : isFreePreviewProfile(profile)
      ? copy.dashboard.pages_tool_dashboard_ProfilesSection_006
      : copy.dashboard.pages_tool_dashboard_ProfilesSection_007)

  const setEditing = (open: boolean) => {
    setBase(open ? profile : null)
    setDisplayName(profile.display_name || fallbackName)
    setNote(profile.note)
    setConflict(null)
    setError(null)
  }
  const save = async () => {
    if (!base) return
    const renamed = displayName !== (base.display_name || fallbackName)
    const annotated = (note ?? '') !== (base.note ?? '')
    if (!renamed && !annotated) { setEditing(false); return }
    setError(null)
    let data: AuthSuccessResponse
    try {
      data = await apiJson<AuthSuccessResponse>('/api/user/profiles', {
        method: 'PATCH',
        json: { profile_id: profile.id,
          ...(renamed && { display_name: displayName, expected_display_name: (conflict ?? base).display_name }),
          ...(annotated && { note, expected_note: (conflict ?? base).note ?? '' }) },
        fallbackMessage: copy.dashboard.pages_tool_dashboard_ProfilesSection_004,
      })
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'profile_metadata_conflict') {
        setConflict((caught.data as { current: typeof conflict }).current)
      }
      setError(getApiErrorMessage(caught, copy.dashboard.pages_tool_dashboard_ProfilesSection_005))
      return
    }
    onSaved(data)
    setEditing(false)
  }

  return { editing: Boolean(base), setEditing, conflict, displayName, setDisplayName, note, setNote, error, activeTrial, description, save }
}
