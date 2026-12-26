import { useCallback, useMemo, useRef, useState, type SyntheticEvent } from 'react'
import { useAnimate } from 'motion/react'
import { useQuery } from '@tanstack/react-query'
import { useInventoryQuery } from '../../../lib/inventory-query'
import { useAppReducedMotion } from '../../../lib/motion-preference'
import { copy } from '../../../copy/index'
import { filterSearch } from '../../../lib/search'
import { apiJson, getApiErrorMessage } from '../../../lib/api-client'
import { useSiteFeatures } from '../../../lib/site-feature-context'
import type { SklandPayload } from '../../../components/SklandBindingDialog'
import type { AuthSuccessResponse } from '../../../lib/types'
import { formatShanghaiDateTime } from '../tool-utils'
import {
  itemIconPath,
  type InventoryResponse,
  type InventoryReward,
  type InventoryStack,
  type OnboardingTaskView,
  type ProfileCapacitySummary,
} from '../../../lib/inventory-contracts'
import { markInventoryStale } from '../../../lib/inventory-refresh'

type Category = 'all' | 'consumable' | 'capacity_upgrade' | 'gift_pack' | 'license_voucher'
type UseResponse = {
  rewards?: InventoryReward[]
  operation_id?: string
  item_code?: string
  profile_id?: string
  permission?: string
  starts_at?: string
  ends_at?: string
  previous_limit?: number
  next_limit?: number
  maximum?: number
  auth?: AuthSuccessResponse
}
type LimitedProfileUseResponse = UseResponse & {
  operation_id: string
  item_code: 'limited_profile_voucher'
  profile_id: string
  permission: 'advanced'
  starts_at: string
  ends_at: string
  auth: AuthSuccessResponse
}
type InventoryNotice = { message: string; action?: 'profiles' }

export function useInventory({ userId, activeProfileId, onPayload, onLifetimeProfileCreated }: {
  userId: string
  activeProfileId: string | null
  onPayload: (payload: AuthSuccessResponse) => void
  onLifetimeProfileCreated?: () => void
}) {
  const [selected, setSelected] = useState<InventoryStack | null>(null)
  const [category, setCategory] = useState<Category>('all')
  const [search, setSearch] = useState('')
  const [profileId, setProfileId] = useState('')
  const [quantity, setQuantity] = useState(1)
  const [selectedRewardCodes, setSelectedRewardCodes] = useState<string[]>([])
  const [highlightedReward, setHighlightedReward] = useState<number | null>(null)
  const [lifetimeDisplayName, setLifetimeDisplayName] = useState('')
  const [lifetimeNote, setLifetimeNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<InventoryNotice | null>(null)
  const [rewards, setRewards] = useState<UseResponse['rewards']>(undefined)
  const [lifetimeDialogOpen, setLifetimeDialogOpen] = useState(false)
  const selectedTriggerRef = useRef<HTMLButtonElement | null>(null)
  const itemIdempotencyKeyRef = useRef(crypto.randomUUID())
  const pendingItemKeysRef = useRef(new Map<string, string>())
  const [chestScope, animate] = useAnimate<HTMLFieldSetElement>()
  const reduceMotion = useAppReducedMotion()
  const { features } = useSiteFeatures()

  const inventoryQuery = useInventoryQuery(userId, activeProfileId)
  const tasksQuery = useQuery({
    queryKey: ['user', userId, activeProfileId, 'onboarding-tasks'],
    queryFn: ({ signal }) => apiJson<{ tasks: OnboardingTaskView[] }>('/api/user/onboarding-tasks', { signal }),
    enabled: Boolean(userId) && features.onboarding_tasks,
  })
  const inventory = inventoryQuery.data ?? null
  const tasks = features.onboarding_tasks ? tasksQuery.data?.tasks ?? [] : []
  const loading = inventoryQuery.isFetching
  const load = useCallback(async () => {
    setError(null)
    await Promise.all([
      inventoryQuery.refetch({ cancelRefetch: false }),
      ...(features.onboarding_tasks ? [tasksQuery.refetch({ cancelRefetch: false })] : []),
    ])
  }, [inventoryQuery.refetch, tasksQuery.refetch, features.onboarding_tasks])

  const filtered = useMemo(() => filterSearch((inventory?.stacks ?? []).filter((stack) => category === 'all' || stack.item.kind === category), search, (stack) => stack.item.name), [category, inventory?.stacks, search])

  const runItemAction = async () => {
    if (!selected || busy || !canUseSelected) return
    const request = {
      item_code: selected.item.code,
      quantity,
      ...(profileId && { profile_id: profileId }),
      ...(selected.gift_pack_version_id && { gift_pack_version_id: selected.gift_pack_version_id }),
      ...(selected.gift_pack?.opening_rule.mode === 'choice' && { selected_item_codes: [...selectedRewardCodes].sort() }),
    }
    const requestJson = JSON.stringify(request)
    const idempotencyKey = pendingItemKeysRef.current.get(requestJson) ?? crypto.randomUUID()
    pendingItemKeysRef.current.set(requestJson, idempotencyKey)
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const response = await apiJson<UseResponse>('/api/user/inventory', {
        method: 'POST',
        json: {
          ...request,
          idempotency_key: idempotencyKey,
        },
      })
      if (selected.gift_pack?.opening_rule.mode === 'random' && response.rewards?.length && !reduceMotion) {
        const contents = selected.gift_pack.contents
        const target = Math.max(0, contents.findIndex((reward) => reward.item_code === response.rewards![0].item_code))
        const end = contents.length * 3 + target
        await animate(0, [0, end, end], {
          duration: 3,
          times: [0, 0.85, 1],
          ease: ['easeInOut', 'linear'],
          onUpdate: (value) => setHighlightedReward(Math.floor(value) % contents.length),
        })
      }
      pendingItemKeysRef.current.delete(requestJson)
      setRewards(response.rewards)
      markInventoryStale()
      if (isLimitedProfileUseResponse(response)) {
        const activatedProfile = response.auth.profiles.find((profile) => profile.id === response.profile_id)
          ?? response.auth.active_profile
        const profileName = activatedProfile?.display_name || copy.inventory.limited_profile_fallback
        onPayload(response.auth)
        setNotice({
          message: copy.inventory.limited_activation_done(profileName, formatShanghaiDateTime(response.ends_at)),
          action: 'profiles',
        })
      } else {
        setNotice({
          message: typeof response.previous_limit === 'number' && typeof response.next_limit === 'number'
            ? copy.inventory.capacity_expansion_done(response.previous_limit, response.next_limit, response.maximum ?? response.next_limit)
            : copy.inventory.operation_done,
        })
      }
      setSelected(null)
    } catch (caught) {
      setError(getApiErrorMessage(caught, copy.inventory.load_failed))
    } finally {
      setHighlightedReward(null)
      setBusy(false)
    }
  }

  const claimTask = async (task: OnboardingTaskView) => {
    setBusy(true)
    setError(null)
    try {
      await apiJson(`/api/user/onboarding-tasks/${encodeURIComponent(task.code)}/claim`, {
        method: 'POST',
        json: { idempotency_key: crypto.randomUUID() },
      })
      setNotice({ message: copy.inventory.claim_done })
      markInventoryStale()
    } catch (caught) {
      setError(getApiErrorMessage(caught, copy.inventory.load_failed))
    } finally {
      setBusy(false)
    }
  }

  const createLifetimeProfileWithJson = async () => {
    if (selected?.item.code !== 'lifetime_profile_voucher') return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const response = await apiJson<AuthSuccessResponse>('/api/user/inventory/lifetime-profile', {
        method: 'POST',
        json: {
          idempotency_key: itemIdempotencyKeyRef.current,
          ...(lifetimeDisplayName.trim() && { display_name: lifetimeDisplayName.trim() }),
          ...(lifetimeNote.trim() && { note: lifetimeNote.trim() }),
        },
        fallbackMessage: copy.inventory.lifetime_create_failed,
      })
      itemIdempotencyKeyRef.current = crypto.randomUUID()
      setSelected(null)
      setLifetimeDisplayName('')
      setLifetimeNote('')
      setNotice({ message: copy.inventory.lifetime_json_created })
      markInventoryStale()
      onPayload(response)
      if (onLifetimeProfileCreated) onLifetimeProfileCreated()
      else await load()
    } catch (caught) {
      setError(getApiErrorMessage(caught, copy.inventory.lifetime_create_failed))
    } finally {
      setBusy(false)
    }
  }

  const selectedCapacity = selected ? capacityForItem(selected.item.code, profileId, inventory?.capacities ?? []) : null
  const maximumQuantity = Math.min(selected?.quantity ?? 0, 100,
    selected?.item.kind === 'capacity_upgrade' ? Math.max(0, (selectedCapacity?.maximum ?? 0) - (selectedCapacity?.limit ?? 0))
      : selected?.item.kind === 'gift_pack' ? 100 : 1)
  const canUseSelected = Number.isInteger(quantity) && quantity >= 1 && quantity <= maximumQuantity && ((selected?.item.kind === 'gift_pack' && (selected.gift_pack?.opening_rule.mode !== 'choice' || selectedRewardCodes.length === selected.gift_pack.opening_rule.count))
    || selected?.actions.includes('bind')
    || (selected?.item.kind === 'license_voucher' && selected.actions.includes('use'))
    || (selected?.item.kind === 'capacity_upgrade' && Boolean(selectedCapacity) && selectedCapacity!.limit < selectedCapacity!.maximum))

  const handleLifetimePayload = (payload: SklandPayload) => {
    if (!payload.user) return
    setLifetimeDialogOpen(false)
    setNotice({ message: copy.inventory.lifetime_bound })
    markInventoryStale()
    onPayload(payload)
    if (onLifetimeProfileCreated) onLifetimeProfileCreated()
    else void load()
  }

  return { inventory, tasks, selected, setSelected, category, setCategory, search, setSearch, profileId, setProfileId,
    quantity, setQuantity, selectedRewardCodes, setSelectedRewardCodes, highlightedReward, lifetimeDisplayName, setLifetimeDisplayName,
    lifetimeNote, setLifetimeNote, loading, busy, error: error ?? (inventoryQuery.error ? getApiErrorMessage(inventoryQuery.error, copy.inventory.load_failed) : null), notice, rewards, setRewards, lifetimeDialogOpen, setLifetimeDialogOpen,
    selectedTriggerRef, chestScope, filtered, runItemAction, claimTask, createLifetimeProfileWithJson, selectedCapacity,
    maximumQuantity, canUseSelected, handleLifetimePayload, load }
}

export function categoryLabel(category: Category): string {
  if (category === 'consumable') return copy.inventory.consumable
  if (category === 'capacity_upgrade') return copy.inventory.capacity
  if (category === 'gift_pack') return copy.inventory.packs
  if (category === 'license_voucher') return copy.inventory.license_vouchers
  return copy.inventory.all
}

function capacityForItem(code: string, profileId: string, profiles: ProfileCapacitySummary[]) {
  const profile = profiles.find((candidate) => candidate.profile_id === profileId)
  if (!profile) return null
  if (code === 'plan_capacity_certificate') return profile.plan_slots
  if (code === 'history_capacity_certificate') return profile.history_slots
  if (code === 'result_archive_folder') return profile.archive_slots
  return null
}

export function ledgerEventLabel({ event_type: eventType, metadata }: InventoryResponse['recent_events'][number]): string {
  if (eventType === 'refund' && metadata?.restored === false) {
    const date = metadata.original_expires_at
    return copy.inventory.ledger_expired(typeof date === 'string' && Number.isFinite(Date.parse(date)) ? formatShanghaiDateTime(date) : null)
  }
  if (eventType === 'grant') return copy.inventory.ledger_grant
  if (eventType === 'reserve') return copy.inventory.ledger_reserve
  if (eventType === 'consume') return copy.inventory.ledger_consume
  if (eventType === 'refund') return copy.inventory.ledger_refund
  if (eventType === 'revoke') return copy.inventory.ledger_revoke
  if (eventType === 'gift_open') return copy.inventory.ledger_gift_open
  return copy.inventory.ledger_capacity_effective
}

function isLimitedProfileUseResponse(response: UseResponse): response is LimitedProfileUseResponse {
  return typeof response.operation_id === 'string'
    && response.item_code === 'limited_profile_voucher'
    && typeof response.profile_id === 'string'
    && response.permission === 'advanced'
    && typeof response.starts_at === 'string'
    && Number.isFinite(Date.parse(response.starts_at))
    && typeof response.ends_at === 'string'
    && Number.isFinite(Date.parse(response.ends_at))
    && Boolean(response.auth?.user)
    && Array.isArray(response.auth?.profiles)
    && Object.prototype.hasOwnProperty.call(response.auth, 'active_profile')
    && Object.prototype.hasOwnProperty.call(response.auth, 'workspace')
}

export function fallbackItemIcon(event: SyntheticEvent<HTMLImageElement>): void {
  event.currentTarget.onerror = null
  event.currentTarget.src = itemIconPath('placeholder')
}
