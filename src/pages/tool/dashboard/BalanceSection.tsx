import { useCallback, useMemo, useState, type FormEvent } from 'react'
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import { copy } from '../../../copy/index'
import { ApiError, apiJson, getApiErrorMessage } from '../../../lib/api-client'
import { formatPoints, type BalancePage, type PublicBalanceTransaction } from '../../../lib/balance-contracts'

type RedeemResponse = {
  balance: { currency: 'points'; available: string }
  transaction: PublicBalanceTransaction
  cdk: { cdk_type: 'balance'; amount: string }
  replayed: boolean
}

export function useBalance(userId: string, profileId: string | null) {
  const queryClient = useQueryClient()
  const query = useInfiniteQuery({
    queryKey: ['user', userId, profileId, 'balance'],
    queryFn: ({ pageParam, signal }) => apiJson<BalancePage>(`/api/user/balance${pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : ''}`, { signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.next_cursor ?? undefined,
    enabled: Boolean(userId),
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
  })
  const page = useMemo(() => {
    if (!query.data) return null
    const seen = new Set<string>()
    return {
      ...query.data.pages[query.data.pages.length - 1]!,
      transactions: query.data.pages.flatMap((entry) => entry.transactions).filter((transaction) => {
        if (seen.has(transaction.id)) return false
        seen.add(transaction.id)
        return true
      }),
    }
  }, [query.data])
  const [cdk, setCdk] = useState('')
  const [pending, setPending] = useState<{ cdk: string; key: string } | null>(null)
  const [redeeming, setRedeeming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [errorTarget, setErrorTarget] = useState<string | null>(null)

  const { refetch, fetchNextPage, hasNextPage, isFetching } = query
  const load = useCallback(async () => {
    setError(null)
    setErrorTarget(null)
    await refetch({ cancelRefetch: false })
  }, [refetch])
  const loadMore = useCallback(async () => {
    if (hasNextPage && !isFetching) await fetchNextPage({ cancelRefetch: false })
  }, [fetchNextPage, hasNextPage, isFetching])

  const redeem = async (event: FormEvent) => {
    event.preventDefault()
    const normalizedCdk = cdk.trim().toUpperCase()
    if (!normalizedCdk) return
    const request = pending?.cdk === normalizedCdk ? pending : { cdk: normalizedCdk, key: crypto.randomUUID() }
    setPending(request)
    setRedeeming(true)
    setError(null)
    setErrorTarget(null)
    setNotice(null)
    try {
      const response = await apiJson<RedeemResponse>('/api/user/balance/redeem', {
        method: 'POST',
        json: { cdk: request.cdk, idempotency_key: request.key },
        fallbackMessage: copy.metered.balance.redeem_failed,
      })
      setCdk('')
      setPending(null)
      setNotice(`${copy.balance.redeem_success}：+${formatPoints(response.cdk.amount)} ${copy.balance.unit}`)
      await queryClient.invalidateQueries({
        predicate: ({ queryKey }) => queryKey[0] === 'user' && queryKey[1] === userId && ['balance', 'schedule-explanation', 'workspace-assistant'].includes(String(queryKey[3])),
      })
    } catch (caught) {
      setError(getApiErrorMessage(caught, copy.metered.balance.redeem_retry))
      setErrorTarget(getSafeErrorTarget(caught))
    } finally {
      setRedeeming(false)
    }
  }

  return { page, cdk, setCdk, setPending, loading: query.isLoading, loadingMore: query.isFetchingNextPage,
    redeeming, error: error ?? (query.error ? getApiErrorMessage(query.error, copy.balance.load_failed) : null),
    notice, errorTarget, load, loadMore, redeem }
}

function getSafeErrorTarget(error: unknown): string | null {
  if (!(error instanceof ApiError) || !error.data || typeof error.data !== 'object') return null
  const target = 'target' in error.data ? (error.data as { target?: unknown }).target : undefined
  return target === '/tool/redeem' ? target : null
}
