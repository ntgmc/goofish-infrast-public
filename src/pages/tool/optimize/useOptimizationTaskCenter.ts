import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { type InfiniteData, useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import type { OptimizationJobListItem, OptimizationJobListResponse } from '../../../lib/optimization-contracts'
import { copy } from '../../../copy/index'
import { cancelOptimizationJob, listOptimizationJobs } from './optimization-api'
import {
  optimizationNotificationsEnabled,
  publishOptimizationJobUpdate,
  setOptimizationAppBadge,
  setOptimizationNotificationsEnabled,
  subscribeOptimizationJobUpdates,
} from './optimization-job-events'

export interface OptimizationTaskCenterController {
  jobs: OptimizationJobListItem[];
  activeCount: number;
  attentionCount: number;
  loading: boolean;
  readFailed: boolean;
  refreshing: boolean;
  loadingMore: boolean;
  error: string | null;
  notice: string | null;
  busyJobId: string | null;
  notificationsEnabled: boolean;
  hasMore: boolean;
  refresh: () => Promise<void>;
  loadMore: () => Promise<void>;
  cancel: (job: OptimizationJobListItem) => Promise<void>;
  toggleNotifications: () => Promise<void>;
}

export function useOptimizationTaskCenter(
  userId: string,
  profileId: string,
  dialogOpen: boolean,
  polledJobId?: string,
): OptimizationTaskCenterController {
  const queryClient = useQueryClient()
  const [error, setError] = useState<string | null>(null)
  const [busyJobId, setBusyJobId] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [notificationsEnabled, setNotificationsEnabledState] = useState(optimizationNotificationsEnabled)
  const refreshTimerRef = useRef<number | null>(null)
  const queryKey = useMemo(() => ['user', userId, profileId, 'optimization-jobs'], [userId, profileId])
  const query = useInfiniteQuery({
    queryKey,
    queryFn: async ({ pageParam, signal }) => {
      const page = await listOptimizationJobs(profileId, pageParam, signal)
      const cached = queryClient.getQueryData<InfiniteData<OptimizationJobListResponse>>(queryKey)
      const known = new Map(cached?.pages.flatMap(item => item.jobs.map(job => [job.id, job] as const)))
      return { ...page, fetchedAt: Date.now(), jobs: page.jobs.map(job => {
        const tracked = known.get(job.id)
        if (!tracked || (job.status !== 'queued' && job.status !== 'running')) return job
        if (tracked.status !== 'queued' && tracked.status !== 'running') return tracked
        if (tracked.cancellationRequested && !job.cancellationRequested) return tracked
        return olderProgress(tracked, job.attemptCount, job.timestamps?.stageUpdatedAt) ? tracked : job
      }) }
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled: Boolean(userId && profileId),
    refetchOnWindowFocus: 'always',
    refetchInterval: (current) => {
      const active = current.state.data?.pages.flatMap((page) => page.jobs)
        .filter((job) => job.status === 'queued' || job.status === 'running') ?? []
      const untracked = active.filter((job) => job.id !== polledJobId)
      if (active.length && !untracked.length) {
        // Progress broadcasts update the cache and restart the timer, but do not discover other jobs.
        const lastRead = current.state.data?.pages[0]?.fetchedAt ?? Date.now()
        // Leave room for network and rendering within the 30-second discovery target.
        return Math.max(1000, 25_000 - (Date.now() - lastRead))
      }
      if (untracked.length && untracked.every((job) => job.status === 'queued' && job.estimate?.serviceUnavailable)) return 30_000
      return dialogOpen || active.length ? 10_000 : 30_000
    },
  })
  const { refetch, fetchNextPage, hasNextPage, isFetching } = query
  const jobs = useMemo(() => dedupeJobs(query.data?.pages.flatMap((page) => page.jobs) ?? []), [query.data])
  const activeCount = useMemo(
    () => jobs.filter((job) => job.status === 'queued' || job.status === 'running').length,
    [jobs],
  )
  const attentionCount = useMemo(
    () => jobs.filter((job) => job.status === 'failed' || job.status === 'dead_lettered').length,
    [jobs],
  )
  const refresh = useCallback(async () => {
    setError(null)
    await refetch({ cancelRefetch: false })
  }, [refetch])
  const loadMore = useCallback(async () => {
    if (hasNextPage && !isFetching) await fetchNextPage({ cancelRefetch: false })
  }, [fetchNextPage, hasNextPage, isFetching])

  useEffect(() => {
    setNotice(null)
    setError(null)
    setBusyJobId(null)
    return subscribeOptimizationJobUpdates((event) => {
      if (event.profileId !== profileId || document.visibilityState === 'hidden') return
      const job = queryClient.getQueryData<InfiniteData<OptimizationJobListResponse>>(queryKey)?.pages
        .flatMap((page) => page.jobs).find((item) => item.id === event.jobId)
      const { status, progress } = event
      if (job && (status === 'running' || status === 'queued')) {
        if (job.status !== 'running' && job.status !== 'queued') return
        if (progress) {
          const attemptCount = progress.attemptCount ?? job.attemptCount
          const stageUpdatedAt = progress.stageUpdatedAt ?? job.timestamps?.stageUpdatedAt
          if (olderProgress(job, attemptCount, stageUpdatedAt)) return
          const next: OptimizationJobListItem = {
            ...job, status, attemptCount, queuePosition: progress.queuePosition, calculationStage: progress.calculationStage,
            timestamps: { ...job.timestamps, stageUpdatedAt },
            estimate: { ...job.estimate, serviceUnavailable: progress.serviceUnavailable },
            executionPhase: progress.executionPhase ?? job.executionPhase,
            cancellationRequested: job.cancellationRequested || Boolean(progress.cancellationRequested),
          }
          if (job.status === status && job.queuePosition === next.queuePosition && job.calculationStage === next.calculationStage
            && job.attemptCount === attemptCount && job.timestamps?.stageUpdatedAt === stageUpdatedAt
            && job.estimate?.serviceUnavailable === progress.serviceUnavailable
            && job.executionPhase === next.executionPhase && job.cancellationRequested === next.cancellationRequested) return
          queryClient.setQueryData<InfiniteData<OptimizationJobListResponse>>(queryKey, (data) => data && ({
            ...data, pages: data.pages.map((page) => ({
              ...page, jobs: page.jobs.map((item) => item.id === next.id ? next : item),
            })),
          }))
          return
        }
      }
      if (job?.status === status || refreshTimerRef.current !== null) return
      refreshTimerRef.current = window.setTimeout(() => {
        refreshTimerRef.current = null
        if (document.visibilityState !== 'hidden') void refresh()
      }, 250)
    })
  }, [profileId, queryClient, queryKey, refresh])

  useEffect(() => () => {
    if (refreshTimerRef.current !== null) window.clearTimeout(refreshTimerRef.current)
    refreshTimerRef.current = null
  }, [profileId, userId])

  useEffect(() => {
    setOptimizationAppBadge(activeCount)
    return () => setOptimizationAppBadge(0)
  }, [activeCount])

  const cancel = useCallback(async (job: OptimizationJobListItem) => {
    if (!window.confirm(copy.optimize.pages_tool_optimize_OptimizationTaskCenter_031)) return
    setBusyJobId(job.id)
    setNotice(null)
    try {
      const snapshot = await cancelOptimizationJob(job.id)
      if (snapshot.status !== 'succeeded') {
        const updated: OptimizationJobListItem = { ...snapshot, resultAvailable: false }
        queryClient.setQueryData<InfiniteData<OptimizationJobListResponse>>(queryKey, (data) => data && ({
          ...data, pages: data.pages.map(page => ({ ...page, jobs: page.jobs.map(item =>
            item.id === updated.id && (item.status === 'queued' || item.status === 'running') ? updated : item) })),
        }))
      }
      await queryClient.invalidateQueries({ queryKey })
      publishOptimizationJobUpdate(profileId, snapshot)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : copy.optimize.pages_tool_optimize_OptimizationTaskCenter_029)
    } finally {
      setBusyJobId(null)
    }
  }, [profileId, queryClient, queryKey])

  const toggleNotifications = useCallback(async () => {
    const enabled = await setOptimizationNotificationsEnabled(!notificationsEnabled)
    setNotificationsEnabledState(enabled ? !notificationsEnabled : false)
    if (!enabled && !notificationsEnabled) setNotice(copy.optimize.pages_tool_optimize_OptimizationTaskCenter_008)
  }, [notificationsEnabled])

  return {
    jobs,
    activeCount,
    attentionCount,
    loading: query.isLoading,
    readFailed: query.isError,
    refreshing: query.isRefetching && !query.isFetchingNextPage,
    loadingMore: query.isFetchingNextPage,
    error: error ?? (query.error ? query.error instanceof Error ? query.error.message : copy.optimize.pages_tool_optimize_OptimizationTaskCenter_028 : null),
    notice,
    busyJobId,
    notificationsEnabled,
    hasMore: hasNextPage,
    refresh,
    loadMore,
    cancel,
    toggleNotifications,
  }
}

function olderProgress(job: OptimizationJobListItem, attempt: number, stage?: string | null) {
  return attempt < job.attemptCount || (attempt === job.attemptCount && job.timestamps?.stageUpdatedAt
    && (!stage || stage < job.timestamps.stageUpdatedAt))
}

function dedupeJobs(jobs: OptimizationJobListItem[]): OptimizationJobListItem[] {
  const seen = new Set<string>()
  return jobs.filter((job) => {
    if (seen.has(job.id)) return false
    seen.add(job.id)
    return true
  })
}
