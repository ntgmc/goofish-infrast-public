import { useCallback, useMemo, useRef, useState, type ReactNode, type SyntheticEvent } from 'react'
import { useAnimate } from 'motion/react'
import { useQuery } from '@tanstack/react-query'
import { useInventoryQuery } from '../../../lib/inventory-query'
import { useAppReducedMotion } from '../../../lib/motion-preference'
import { copy } from '../../../copy/index'
import { matchesSearch } from '../../../lib/search'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../../../components/ui/dialog'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../../../components/ui/tooltip'
import { apiJson, getApiErrorMessage } from '../../../lib/api-client'
import { useSiteFeatures } from '../../../lib/site-feature-context'
import SklandBindingDialog, { type SklandPayload } from '../../../components/SklandBindingDialog'
import SklandIcon from '../../../components/SklandIcon'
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

  const filtered = useMemo(() => (inventory?.stacks ?? []).filter((stack) => {
    if (category !== 'all' && stack.item.kind !== category) return false
    return matchesSearch(stack.item.name, search)
  }), [category, inventory?.stacks, search])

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

export default function InventorySection({ userId, activeProfileId, onPayload, onLifetimeProfileCreated, onViewProfiles, loadingFallback }: {
  userId: string
  activeProfileId: string | null
  onPayload: (payload: AuthSuccessResponse) => void
  onLifetimeProfileCreated?: () => void
  onViewProfiles?: () => void
  loadingFallback?: ReactNode
}) {
  const { inventory, tasks, selected, setSelected, category, setCategory, search, setSearch, profileId, setProfileId,
    quantity, setQuantity, selectedRewardCodes, setSelectedRewardCodes, highlightedReward, lifetimeDisplayName, setLifetimeDisplayName,
    lifetimeNote, setLifetimeNote, loading, busy, error, notice, rewards, setRewards, lifetimeDialogOpen, setLifetimeDialogOpen,
    selectedTriggerRef, chestScope, filtered, runItemAction, claimTask, createLifetimeProfileWithJson, selectedCapacity,
    maximumQuantity, canUseSelected, handleLifetimePayload } = useInventory({ userId, activeProfileId, onPayload, onLifetimeProfileCreated })
  if (loading && !inventory) return loadingFallback ?? <div className="tool-panel p-6 text-sm text-ink-secondary" role="status">{copy.inventory.loading}</div>
  return (
    <div className="workspace-inventory space-y-5">
      <section className="workspace-inventory-summary tool-panel p-5 sm:p-6">
        <p className="tool-eyebrow">{copy.inventory.eyebrow}</p>
        <h2 className="mt-2 text-xl font-semibold text-ink-primary">{copy.inventory.title}</h2>
        <p className="mt-2 max-w-3xl text-sm leading-6 text-ink-secondary">{copy.inventory.description}</p>
        {error && <div className="tool-alert tool-alert--error mt-4" role="alert">{error}</div>}
        {notice && (
          <div className="tool-alert tool-alert--success mt-4" role="status" aria-live="polite">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <span>{notice.message}</span>
              {notice.action === 'profiles' && onViewProfiles && (
                <button type="button" className="tool-secondary-action shrink-0" onClick={onViewProfiles}>
                  {copy.inventory.view_profiles}
                </button>
              )}
            </div>
          </div>
        )}
      </section>

      {tasks.some((task) => task.enabled) && (
        <section className="workspace-inventory-tasks tool-panel p-5 sm:p-6" aria-labelledby="inventory-tasks-title">
          <h3 id="inventory-tasks-title" className="text-base font-semibold text-ink-primary">{copy.inventory.tasks}</h3>
          <div className="mt-4 grid gap-3 md:grid-cols-3">
            {tasks.filter((task) => task.enabled).map((task) => (
              <article key={task.code} className="tool-inset p-4">
                <h4 className="flex items-center gap-2 text-sm font-semibold text-ink-primary">{task.code === 'bind_skland' && <SklandIcon />}{task.title}</h4>
                <p className="mt-1 text-xs leading-5 text-ink-secondary">{task.description}</p>
                <ul className="mt-3 space-y-2" aria-label={copy.inventory.task_rewards_label(task.title)}>
                  {task.rewards.map((reward) => <li key={reward.item_code} className="flex items-center gap-2 text-xs text-ink-secondary">
                    <img src={itemIconPath(reward.icon_key)} onError={fallbackItemIcon} alt="" width={28} height={28} className="h-7 w-7 object-contain" />
                    <span>{reward.name} × {reward.quantity} · {reward.expiry.mode === 'never' ? copy.inventory.permanent : copy.inventory.expires_after_days(reward.expiry.days)}</span>
                  </li>)}
                </ul>
                <button type="button" className="tool-secondary-action mt-4 w-full" disabled={busy || task.status !== 'claimable'} onClick={() => void claimTask(task)}>
                  {task.status === 'claimed' ? copy.inventory.claimed : task.status === 'claimable' ? copy.inventory.claim : task.status === 'disabled' ? copy.inventory.disabled : copy.inventory.incomplete}
                </button>
              </article>
            ))}
          </div>
        </section>
      )}

      <section className="workspace-inventory-catalog tool-panel p-5 sm:p-6">
        <div className="workspace-inventory-toolbar flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap gap-2" role="group" aria-label={copy.inventory.title}>
            {(['all', 'license_voucher', 'consumable', 'capacity_upgrade', 'gift_pack'] as Category[]).map((value) => (
              <button key={value} type="button" aria-pressed={category === value} onClick={() => setCategory(value)} className={category === value ? 'tool-primary-action' : 'tool-secondary-action'}>
                {categoryLabel(value)}
              </button>
            ))}
          </div>
          <label className="sr-only" htmlFor="inventory-search">{copy.inventory.search}</label>
          <input id="inventory-search" className="tool-field sm:max-w-xs" value={search} onChange={(event) => setSearch(event.currentTarget.value)} placeholder={copy.inventory.search} />
        </div>
        {filtered.length === 0 ? (
          <div className="tool-inset mt-5 p-8 text-center text-sm text-ink-muted">{copy.inventory.empty}</div>
        ) : (
          <div className="workspace-inventory-items mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {filtered.map((stack) => (
              <button key={stack.stack_id} type="button" onClick={(event) => { selectedTriggerRef.current = event.currentTarget; setSelected(stack); setQuantity(1); setSelectedRewardCodes([]); setProfileId(''); setLifetimeDisplayName(''); setLifetimeNote('') }} className="workspace-inventory-item tool-inset min-w-0 p-4 text-left transition hover:border-brand-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400">
                <img src={itemIconPath(stack.item.icon_key)} onError={fallbackItemIcon} alt="" width={64} height={64} className="mx-auto h-16 w-16 object-contain" />
                <span className="workspace-inventory-item-content">
                  <strong className="mt-3 block truncate text-sm text-ink-primary">{stack.item.name}</strong>
                  <span className="mt-1 block text-xs text-ink-secondary">{copy.inventory.quantity} × {stack.quantity}</span>
                  <span className="mt-1 block truncate text-[11px] text-ink-muted">{stack.next_expiry_at ? `${copy.inventory.expires}${formatShanghaiDateTime(stack.next_expiry_at)}` : copy.inventory.permanent}</span>
                </span>
              </button>
            ))}
          </div>
        )}
      </section>

      <Dialog open={Boolean(selected)} onOpenChange={(open) => { if (!open && !busy) setSelected(null) }}>
        <DialogContent
          preventOutsideDismiss={busy || Boolean(profileId || selectedRewardCodes.length || lifetimeDisplayName || lifetimeNote || quantity !== 1)}
          className="block sm:max-w-2xl"
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            if (!lifetimeDialogOpen && !rewards?.length) {
              const target = selectedTriggerRef.current?.isConnected ? selectedTriggerRef.current : document.getElementById('inventory-search')
              target?.focus()
            }
          }}
        >
          {selected && <>
            <div className="flex gap-4">
              <img src={itemIconPath(selected.item.icon_key)} onError={fallbackItemIcon} alt="" width={64} height={64} className="h-16 w-16 object-contain" />
              <div className="min-w-0"><DialogTitle className="text-ink-primary">{selected.item.name}</DialogTitle><DialogDescription className="mt-1">{selected.item.description}</DialogDescription></div>
            </div>
              <h4 className="mt-5 text-sm font-semibold text-ink-primary">{copy.inventory.batches}</h4>
              <ul className="mt-2 space-y-2 text-sm text-ink-secondary">
                {selected.expiry_buckets.map((bucket, index) => <li key={`${bucket.expires_at ?? 'never'}-${index}`} className="tool-inset flex justify-between p-3"><span>× {bucket.quantity}</span><span>{bucket.expires_at ? formatShanghaiDateTime(bucket.expires_at) : copy.inventory.permanent}</span></li>)}
              </ul>
              {selected.item.kind === 'capacity_upgrade' && <>
                <label htmlFor="inventory-profile" className="mt-5 block text-sm font-medium text-ink-primary">{copy.inventory.choose_profile}</label>
                <select id="inventory-profile" className="tool-field mt-2 w-full" disabled={busy} value={profileId} onChange={(event) => { setProfileId(event.currentTarget.value); setQuantity(1) }}>
                  <option value="">{copy.inventory.choose_profile}</option>
                  {(inventory?.capacities ?? []).map((profile) => <option key={profile.profile_id} value={profile.profile_id}>{profile.display_name}</option>)}
                </select>
                {selectedCapacity && <div className="tool-inset mt-3 grid grid-cols-3 gap-2 p-3 text-center text-xs"><span>{copy.inventory.current}<strong className="mt-1 block text-sm">{selectedCapacity.limit}</strong></span><span>{copy.inventory.after_use}<strong className="mt-1 block text-sm">{Math.min(selectedCapacity.maximum, selectedCapacity.limit + quantity)}</strong></span><span>{copy.inventory.maximum}<strong className="mt-1 block text-sm">{selectedCapacity.maximum}</strong></span></div>}
              </>}
            {(selected.item.kind === 'capacity_upgrade' || selected.item.kind === 'gift_pack') && selected.quantity > 1 && <div className="mt-5">
              <label htmlFor="inventory-quantity" className="block text-sm font-medium text-ink-primary">{copy.inventory.use_quantity}</label>
              <input id="inventory-quantity" type="number" min={1} max={maximumQuantity} step={1} disabled={busy || maximumQuantity === 0} className="tool-field mt-2 w-full" value={quantity} onChange={(event) => setQuantity(Number(event.currentTarget.value))} aria-describedby="inventory-quantity-limit" />
              <p id="inventory-quantity-limit" className="mt-2 text-xs text-ink-muted">{copy.inventory.quantity_limit(maximumQuantity)}</p>
            </div>}
            {selected.gift_pack && <TooltipProvider delayDuration={200}><fieldset ref={chestScope} className="tool-inset mt-5 p-4" disabled={busy} aria-busy={highlightedReward !== null}>
              <legend className="px-1 text-sm font-semibold text-ink-primary">{selected.gift_pack.opening_rule.mode === 'choice' ? copy.inventory.chest_choice(selected.gift_pack.opening_rule.count, selected.gift_pack.opening_rule.allow_duplicates) : selected.gift_pack.opening_rule.mode === 'random' ? copy.inventory.chest_random(selected.gift_pack.opening_rule.count, selected.gift_pack.opening_rule.allow_duplicates) : copy.inventory.chest_all}</legend>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {selected.gift_pack.contents.map((reward, index) => <Tooltip key={reward.item_code}>
                  <TooltipTrigger asChild>
                    <label tabIndex={selected.gift_pack!.opening_rule.mode === 'choice' ? undefined : 0} className={`tool-inset relative flex min-w-0 flex-col items-center gap-2 p-3 text-center text-sm text-ink-secondary transition focus-within:ring-2 focus-within:ring-brand-400 ${selected.gift_pack!.opening_rule.mode === 'choice' ? 'cursor-pointer hover:border-brand-400' : ''} ${highlightedReward === index ? 'border-brand-400 bg-brand-400/10 shadow-lg shadow-brand-400/40 ring-2 ring-brand-400' : selectedRewardCodes.includes(reward.item_code) ? 'border-brand-400 bg-brand-400/10 ring-2 ring-brand-400' : ''}`}>
                      {selected.gift_pack!.opening_rule.mode === 'choice' && !selected.gift_pack!.opening_rule.allow_duplicates && <input type="checkbox" className="absolute right-2 top-2 accent-brand-500" checked={selectedRewardCodes.includes(reward.item_code)} disabled={!selectedRewardCodes.includes(reward.item_code) && selectedRewardCodes.length >= selected.gift_pack!.opening_rule.count} onChange={(event) => {
                        const checked = event.currentTarget.checked
                        setSelectedRewardCodes((current) => checked ? [...current, reward.item_code] : current.filter((code) => code !== reward.item_code))
                      }} />}
                      <img src={itemIconPath(reward.icon_key)} onError={fallbackItemIcon} alt="" width={56} height={56} className="h-14 w-14 object-contain" />
                      <span className="font-medium text-ink-primary">{reward.name} × {reward.quantity}</span>
                      <span className="text-xs text-ink-muted">{reward.expiry.mode === 'never' ? copy.inventory.permanent : copy.inventory.chest_reward_expiry(reward.expiry.days)}</span>
                      {selected.gift_pack!.opening_rule.mode === 'choice' && selected.gift_pack!.opening_rule.allow_duplicates && <>
                        <span className="text-xs text-ink-secondary">{copy.inventory.chest_selection_quantity}</span>
                        <input
                          type="number" min={0} max={selected.gift_pack!.opening_rule.count - selectedRewardCodes.length + selectedRewardCodes.filter((code) => code === reward.item_code).length} step={1}
                          className="tool-field w-full text-center" aria-label={copy.inventory.chest_reward_selection(reward.name)}
                          value={selectedRewardCodes.filter((code) => code === reward.item_code).length}
                          onChange={(event) => {
                            const count = Number(event.currentTarget.value)
                            const rule = selected.gift_pack!.opening_rule
                            if (rule.mode !== 'choice' || !Number.isInteger(count) || count < 0 || count > rule.count) return
                            setSelectedRewardCodes((current) => {
                              const others = current.filter((code) => code !== reward.item_code)
                              return others.length + count <= rule.count ? [...others, ...Array<string>(count).fill(reward.item_code)] : current
                            })
                          }} />
                      </>}
                    </label>
                  </TooltipTrigger>
                  {reward.description && <TooltipContent>{reward.description}</TooltipContent>}
                </Tooltip>)}
              </div>
              {highlightedReward !== null && <p role="status" className="mt-3 text-xs text-ink-muted">{copy.inventory.chest_revealing}</p>}
              {selected.gift_pack.opening_rule.mode === 'choice' && <p role="status" className="mt-3 text-xs text-ink-muted">{copy.inventory.chest_selected(selectedRewardCodes.length, selected.gift_pack.opening_rule.count)}</p>}
            </fieldset></TooltipProvider>}
            {selected.actions.includes('context_only') && <div className="tool-alert mt-5">{copy.inventory.context_only}</div>}
              {selected.item.code === 'lifetime_profile_voucher' && <>
                <div className="tool-alert mt-5">{copy.inventory.lifetime_use_help}</div>
                <div className="tool-inset mt-4 space-y-3 p-4">
                  <div>
                    <label htmlFor="lifetime-profile-name" className="block text-sm font-medium text-ink-primary">{copy.inventory.lifetime_profile_name}</label>
                    <input id="lifetime-profile-name" className="tool-field mt-2 w-full" maxLength={40} value={lifetimeDisplayName} onChange={(event) => setLifetimeDisplayName(event.currentTarget.value)} placeholder={copy.inventory.lifetime_profile_name_placeholder} />
                  </div>
                  <div>
                    <label htmlFor="lifetime-profile-note" className="block text-sm font-medium text-ink-primary">{copy.inventory.lifetime_profile_note}</label>
                    <textarea id="lifetime-profile-note" className="tool-field mt-2 w-full resize-y" maxLength={500} rows={2} value={lifetimeNote} onChange={(event) => setLifetimeNote(event.currentTarget.value)} placeholder={copy.inventory.lifetime_profile_note_placeholder} />
                  </div>
                </div>
              </>}
              {selected.item.code === 'limited_profile_voucher' && <div className="tool-alert mt-5">{copy.inventory.limited_use_help}</div>}
            <div className="mt-6 flex flex-wrap justify-end gap-3">
              <DialogClose disabled={busy} className="tool-secondary-action">{copy.inventory.close}</DialogClose>
              {selected.item.code === 'lifetime_profile_voucher' ? <>
                <button type="button" disabled={busy || !canUseSelected} onClick={() => void createLifetimeProfileWithJson()} className="tool-secondary-action">
                  {busy ? copy.inventory.processing : copy.inventory.create_with_json}
                </button>
                <button type="button" disabled={busy || !canUseSelected} onClick={() => { setSelected(null); setLifetimeDialogOpen(true) }} className="tool-primary-action">
                  <SklandIcon />{copy.inventory.bind_and_use}
                </button>
              </> : !selected.actions.includes('context_only') && <button type="button" disabled={busy || !canUseSelected} onClick={() => void runItemAction()} className="tool-primary-action">{busy ? copy.inventory.processing : selected.item.kind === 'gift_pack' ? selected.gift_pack && selected.gift_pack.opening_rule.mode !== 'all' ? copy.inventory.open_chest : copy.inventory.open : copy.inventory.use}</button>}
            </div>
          </>}
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(rewards?.length)} onOpenChange={(open) => { if (!open) setRewards(undefined) }}>
        <DialogContent className="sm:max-w-2xl" onCloseAutoFocus={(event) => {
          event.preventDefault()
          const target = selectedTriggerRef.current?.isConnected ? selectedTriggerRef.current : document.getElementById('inventory-search')
          target?.focus()
        }}>
          <DialogTitle>{copy.inventory.rewards_received}</DialogTitle>
          <DialogDescription>{copy.inventory.rewards_received_help}</DialogDescription>
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {rewards?.map((reward) => <li key={`${reward.item_code}:${reward.expires_at ?? 'never'}`} className="tool-inset flex min-w-0 flex-col items-center gap-2 p-4 text-center">
              <img src={itemIconPath(reward.icon_key)} onError={fallbackItemIcon} alt="" width={64} height={64} className="h-16 w-16 object-contain" />
              <strong className="text-sm text-ink-primary">{reward.name} × {reward.quantity}</strong>
              <span className="text-xs text-ink-muted">{reward.expires_at ? formatShanghaiDateTime(reward.expires_at) : copy.inventory.permanent}</span>
            </li>)}
          </ul>
          <div className="flex justify-end"><DialogClose className="tool-primary-action">{copy.inventory.close}</DialogClose></div>
        </DialogContent>
      </Dialog>
      {(inventory?.recent_events.length ?? 0) > 0 && <details className="workspace-inventory-events tool-panel p-5 sm:p-6" aria-labelledby="inventory-events-title">
        <summary className="min-h-11 cursor-pointer content-center rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/45">
          <h3 id="inventory-events-title" className="inline text-base font-semibold text-ink-primary">{copy.inventory.recent_events}</h3>
        </summary>
        <ul className="mt-3 space-y-2">{inventory!.recent_events.map((event) => <li key={event.id} className="tool-inset flex items-center gap-3 p-3 text-sm text-ink-secondary">
          <img src={itemIconPath(event.icon_key ?? 'placeholder')} onError={fallbackItemIcon} alt="" width={36} height={36} className="h-9 w-9 object-contain" />
          <span className="min-w-0 flex-1"><strong className="text-ink-primary">{event.item_name ?? event.item_code}</strong><span className="ml-2">{ledgerEventLabel(event.event_type)} × {event.quantity}</span><span className="mt-1 block text-xs text-ink-muted">{formatShanghaiDateTime(event.created_at)}</span></span>
        </li>)}</ul>
      </details>}
      <SklandBindingDialog
        open={lifetimeDialogOpen}
        profile={null}
        context="lifetime_voucher_use"
        claimProfileMeta={{ displayName: lifetimeDisplayName, note: lifetimeNote }}
        onOpenChange={setLifetimeDialogOpen}
        onPayload={handleLifetimePayload}
      />
    </div>
  )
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

export function ledgerEventLabel(eventType: InventoryResponse['recent_events'][number]['event_type']): string {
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
