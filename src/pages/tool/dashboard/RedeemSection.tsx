import { useEffect, useState, type FormEvent } from 'react'
import { useTaskDraft } from '../../../lib/task-drafts'
import type { AuthSuccessResponse } from '../../../lib/types'
import { ApiError, apiJson } from '../../../lib/api-client'
import { markInventoryStale } from '../../../lib/inventory-refresh'
import type { SklandPayload } from '../../../components/SklandBindingDialog'
import { copy } from '../../../copy/index'
import { useSiteFeatures } from '../../../lib/site-feature-context'
import { usePersonalUseDeclaration } from '../../../hooks/usePersonalUseDeclaration'


type AddAccountMode = 'cdk' | 'preview'

type CdkRedeemResponse =
  | { redemption_type: 'profile'; auth: AuthSuccessResponse }
  | { redemption_type: 'inventory'; item: { code: string; name: string; quantity: 1; expires_at: string | null } }

type RedeemProps = { onRedeemed: (payload: AuthSuccessResponse) => void; onInventoryRedeemed?: (itemName: string) => void; preferPreview?: boolean; draftScope?: string }

export function useAccountRedemption({ onRedeemed, onInventoryRedeemed, preferPreview = false, draftScope }: RedeemProps) {
  const { features } = useSiteFeatures()
  const [mode, setMode] = useTaskDraft<AddAccountMode>(draftScope ? `${draftScope}:mode` : null, () => preferPreview && features.free_preview ? 'preview' : features.cdk_redemption ? 'cdk' : 'preview')
  const [cdk, setCdk] = useTaskDraft(draftScope ? `${draftScope}:cdk` : null, '')
  const [displayName, setDisplayName] = useTaskDraft(draftScope ? `${draftScope}:name` : null, '')
  const [note, setNote] = useTaskDraft(draftScope ? `${draftScope}:note` : null, '')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [balanceCdk, setBalanceCdk] = useState<string | null>(null)
  const [claimDialogOpen, setClaimDialogOpen] = useState(false)
  const [idempotencyKey, setIdempotencyKey] = useTaskDraft(draftScope ? `${draftScope}:request` : null, () => crypto.randomUUID())
  const { guard: guardPersonalUseDeclaration, declarationDialog } = usePersonalUseDeclaration({
    enabled: true,
    onError: setError,
  })
  useEffect(() => {
    if (mode === 'cdk' && !features.cdk_redemption && features.free_preview) setMode('preview')
    if (mode === 'preview' && !features.free_preview && features.cdk_redemption) setMode('cdk')
  }, [features.cdk_redemption, features.free_preview, mode])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if ((mode === 'cdk' && !features.cdk_redemption) || (mode === 'preview' && !features.free_preview)) return
    if (mode === 'preview') {
      void guardPersonalUseDeclaration('free_preview_claim', () => {
        setError(null)
        setClaimDialogOpen(true)
      })
      return
    }
    setLoading(true)
    setError(null)
    setBalanceCdk(null)
    try {
      const data = await apiJson<CdkRedeemResponse>('/api/user/cdk/redeem', {
        method: 'POST',
        json: { cdk, display_name: displayName, note, idempotency_key: idempotencyKey },
        fallbackMessage: copy.dashboard.pages_tool_dashboard_RedeemSection_001,
      })
      setCdk('')
      setDisplayName('')
      setNote('')
      setIdempotencyKey(crypto.randomUUID())
      markInventoryStale()
      if (data.redemption_type === 'profile') onRedeemed(data.auth)
      else onInventoryRedeemed?.(data.item.name)
    } catch (caught) {
      setError((caught as Error).message)
      if (caught instanceof ApiError && caught.code === 'cdk_type_mismatch' && caught.data && typeof caught.data === 'object' && 'target' in caught.data && caught.data.target === '/tool/balance') setBalanceCdk(cdk)
    } finally {
      setLoading(false)
    }
  }

  const handleClaimPayload = (payload: SklandPayload) => {
    if (!payload.user) return
    setCdk('')
    setDisplayName('')
    setNote('')
    setClaimDialogOpen(false)
    onRedeemed(payload)
  }

  return { features, mode, setMode, cdk, setCdk, displayName, setDisplayName, note, setNote, loading, error, setError, balanceCdk,
    claimDialogOpen, setClaimDialogOpen, submit, handleClaimPayload, declarationDialog }
}
