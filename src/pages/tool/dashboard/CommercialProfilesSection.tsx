import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import type { UserGameAccount } from '../../../lib/types'
import { apiJson, getApiErrorMessage } from '../../../lib/api-client'
import { copy } from '../../../copy/index'

type Limits = {
  active: number
  total: number
  active_limit: number
  total_limit: number
  suspended: boolean
  suspension_reason: string | null
  revision: number
  as_of: string
  inflight_jobs: number
  inflight_reserved: string
}
type Page = { profiles: UserGameAccount[]; next_cursor: string | null; limits: Limits }
type EditDraft = { profileId: string; displayName: string; note: string }

export function useCommercialProfiles(userId: string, profileId: string | null) {
  const queryClient = useQueryClient()
  const [state, setState] = useState<'active' | 'archived'>('active')
  const [draftQuery, setDraftQuery] = useState('')
  const [appliedQuery, setAppliedQuery] = useState('')
  const query = useInfiniteQuery({
    queryKey: ['user', userId, profileId, 'commercial-profiles', state, appliedQuery],
    enabled: Boolean(userId),
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({ state, limit: '20' })
      if (appliedQuery) params.set('q', appliedQuery)
      if (pageParam) params.set('cursor', pageParam)
      return apiJson<Page>(`/api/user/commercial/profiles?${params}`, { signal, fallbackMessage: copy.metered.commercial_profiles.load_failed })
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.next_cursor ?? undefined,
  })
  const page = useMemo(() => {
    if (!query.data) return null
    const seen = new Set<string>()
    return {
      ...query.data.pages[query.data.pages.length - 1]!,
      profiles: query.data.pages.flatMap((page) => page.profiles).filter((profile) => {
        if (seen.has(profile.id)) return false
        seen.add(profile.id)
        return true
      }),
    }
  }, [query.data])
  const loading = query.isFetching
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [editDraft, setEditDraft] = useState<EditDraft | null>(null)
  const batchRequest = useRef<{ signature: string; operationId: string } | null>(null)
  const { refetch, fetchNextPage, hasNextPage } = query
  const load = useCallback(async () => {
    if (!userId) return
    setError(null)
    const result = await refetch({ cancelRefetch: false })
    if (result.isSuccess) setSelectedIds(new Set())
  }, [refetch, userId])
  const loadMore = async () => {
    if (!hasNextPage || loading) return
    setError(null)
    await fetchNextPage({ cancelRefetch: false })
  }
  const refreshProfiles = async () => {
    await queryClient.invalidateQueries({
      predicate: ({ queryKey }) => queryKey[0] === 'user' && queryKey[1] === userId && queryKey[3] === 'commercial-profiles',
    })
    setSelectedIds(new Set())
  }
  useEffect(() => {
    setSelectedIds(new Set())
    setEditDraft(null)
    setError(null)
  }, [userId, profileId, state, appliedQuery])
  useEffect(() => { batchRequest.current = null; setNotice(null) }, [userId, profileId])

  const create = async () => {
    if (!page) return
    setBusy('create'); setError(null); setNotice(null)
    try {
      await apiJson('/api/user/commercial/profiles', { method: 'POST', json: {}, fallbackMessage: copy.metered.commercial_profiles.create_failed })
      await refreshProfiles()
    } catch (caught) { setError(getApiErrorMessage(caught, copy.metered.commercial_profiles.create_failed)) }
    finally { setBusy(null) }
  }

  const mutate = async (profile: UserGameAccount, action: 'archive' | 'restore' | 'delete') => {
    if (action === 'delete' && !window.confirm(copy.metered.commercial_profiles.delete_confirm(profile.display_name))) return
    setBusy(profile.id); setError(null); setNotice(null)
    try {
      await apiJson('/api/user/commercial/profiles', action === 'delete' ? {
        method: 'DELETE', json: { profile_id: profile.id, confirm_permanent_delete: true },
      } : { method: 'PATCH', json: { profile_id: profile.id, action } })
      await refreshProfiles()
    } catch (caught) { setError(getApiErrorMessage(caught, copy.metered.commercial_profiles.update_failed)) }
    finally { setBusy(null) }
  }

  const saveEdit = async () => {
    if (!editDraft) return
    const displayName = editDraft.displayName.trim()
    if (!displayName) {
      setError(copy.metered.commercial_profiles.name_required)
      return
    }
    setBusy(editDraft.profileId); setError(null); setNotice(null)
    try {
      await apiJson('/api/user/commercial/profiles', {
        method: 'PATCH',
        json: { profile_id: editDraft.profileId, action: 'update', display_name: displayName, note: editDraft.note.trim() },
        fallbackMessage: copy.metered.commercial_profiles.update_failed,
      })
      setEditDraft(null)
      setNotice(copy.metered.commercial_profiles.edit_success)
      await refreshProfiles()
    } catch (caught) { setError(getApiErrorMessage(caught, copy.metered.commercial_profiles.update_failed)) }
    finally { setBusy(null) }
  }

  const search = (event: FormEvent) => {
    event.preventDefault()
    const next = draftQuery.trim()
    if (next === appliedQuery) void load()
    else setAppliedQuery(next)
  }

  const batchArchive = async () => {
    const profileIds = [...selectedIds].sort()
    if (profileIds.length === 0 || !window.confirm(copy.metered.commercial_profiles.batch_confirm(profileIds.length))) return
    const signature = profileIds.join(':')
    const request = batchRequest.current?.signature === signature
      ? batchRequest.current
      : { signature, operationId: crypto.randomUUID() }
    batchRequest.current = request
    setBusy('batch'); setError(null); setNotice(null)
    try {
      const result = await apiJson<{ results: Array<{ profile_id: string; status: 'archived' }>; replayed: boolean }>('/api/user/commercial/profiles', {
        method: 'PATCH',
        json: { action: 'batch_archive', profile_ids: profileIds, operation_id: request.operationId },
        fallbackMessage: copy.metered.commercial_profiles.batch_failed,
      })
      batchRequest.current = null
      setNotice(copy.metered.commercial_profiles.batch_success(result.results.length))
      await refreshProfiles()
    } catch (caught) { setError(getApiErrorMessage(caught, copy.metered.commercial_profiles.batch_partial)) }
    finally { setBusy(null) }
  }

  const activeProfiles = state === 'active' ? page?.profiles ?? [] : []
  const allVisibleSelected = activeProfiles.length > 0 && activeProfiles.every((profile) => selectedIds.has(profile.id))
  return { page, state, setState, draftQuery, setDraftQuery, loading, busy,
    error: error ?? (query.error ? getApiErrorMessage(query.error, copy.metered.commercial_profiles.load_failed) : null), notice, selectedIds, setSelectedIds,
    editDraft, setEditDraft, load, loadMore, create, mutate, saveEdit, search, batchArchive, activeProfiles, allVisibleSelected }
}
