import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { ToolActive } from '../../lib/tool-active'
import { copy } from '../../copy'
import { apiJson } from '../../lib/api-client'
import { useSklandSnapshot } from '../../hooks/useSklandSnapshot'
import { recordSklandSnapshotError } from '../../lib/skland-snapshot-client'
import type { CultivationData } from '../../lib/cultivation-contract'
import { allocateProjectMaterials, buildProjectRoute, projectDaysEarlier, readProjectIncome, validProjectDate, type CultivationProject } from '../../lib/cultivation-projects'
import { readCultivationProjects, readProjectRouteSettings, saveCultivationProjects, saveProjectRouteSettings, subscribeCultivationProjects } from '../../lib/cultivation-project-import'
import type { UserGameAccount } from '../../lib/types'
import { useResultHistoryPagination } from '../tool/optimize/useResultHistoryPagination'
import { useResultHistoryDetailQuery } from '../tool/optimize/result-history-query'
import type { V2Session } from '../v2/OptionsDrawer'

const text = copy.cultivationProjects

export function useCultivationProjects(session: V2Session, profile: UserGameAccount) {
  const userId = session.user!.id
  const active = useContext(ToolActive)
  const scope = { userId, profileId: profile.id }
  const [projects, setProjectState] = useState<CultivationProject[]>(() => {
    try { return readCultivationProjects(scope) } catch { return [] }
  })
  const projectRef = useRef(projects)
  const [storageError, setStorageError] = useState(false)
  useEffect(() => subscribeCultivationProjects({ userId, profileId: profile.id }, () => {
    try {
      const next = readCultivationProjects({ userId, profileId: profile.id })
      projectRef.current = next
      setProjectState(next)
      setStorageError(false)
    } catch { setStorageError(true) }
  }), [userId, profile.id])
  function setProjects(update: CultivationProject[] | ((rows: CultivationProject[]) => CultivationProject[])) {
    const next = typeof update === 'function' ? update(projectRef.current) : update
    projectRef.current = next
    setProjectState(next)
    try { saveCultivationProjects(scope, next); setStorageError(false) }
    catch { setStorageError(true) }
  }
  const snapshot = useSklandSnapshot(userId, profile)
  const calculatedVersion = useRef('')
  const [data, setData] = useState<CultivationData | null>(null)
  const [phase, setPhase] = useState<'syncing' | 'calculating' | null>(null)
  const busy = phase !== null
  const [error, setError] = useState<string | null>(null)
  const [savedSettings] = useState(() => readProjectRouteSettings(scope))
  const [dailySanity, setDailySanity] = useState(savedSettings?.dailySanity ?? '240')
  const [startDate, setStartDate] = useState(() => savedSettings?.startDate ?? new Date(Date.now() + 4 * 3600000).toISOString().slice(0, 10))
  const [allOpen, setAllOpen] = useState(savedSettings?.allOpen ?? false)
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])
  useEffect(() => {
    if (snapshot.available === false) { request.current?.abort(); calculatedVersion.current = ''; setData(null); setPhase(null) }
  }, [snapshot.available])
  const pages = useResultHistoryPagination(profile.id, session.workspace, userId)
  const [normalId, setNormalId] = useState(savedSettings?.normalId ?? pages.resultHistory.find(row => row.source !== 'manual')?.id ?? '')
  const [temporaryId, setTemporaryId] = useState(savedSettings?.temporaryId ?? '')
  const normalQuery = useResultHistoryDetailQuery(userId, profile.id, normalId || undefined)
  const temporaryQuery = useResultHistoryDetailQuery(userId, profile.id, temporaryId || undefined)
  const sources = new Map(pages.resultHistory.map(row => [row.id, row]))
  for (const row of pages.archivedResults) if (!sources.has(row.id)) sources.set(row.id, row)
  const normal = normalQuery.data, temporary = temporaryQuery.data
  const history: { id: string; name: string; created_at: string; archived?: boolean }[] = [...sources.values()].filter(row => row.source !== 'manual')
  for (const row of [normal, temporary]) {
    if (row && row.source !== 'manual' && (row.id === normalId || row.id === temporaryId) && !history.some(item => item.id === row.id)) {
      history.push(row)
    }
  }
  const invalidSource = [normalId, temporaryId].some(id => id && sources.get(id)?.source === 'manual')
    || Boolean(normal && (normal.id !== normalId || normal.source === 'manual') || temporary && (temporary.id !== temporaryId || temporary.source === 'manual'))
  const failure = (normalQuery.error ?? temporaryQuery.error)?.message ?? (invalidSource ? text.invalidSource : undefined)
  const loading = normalQuery.isLoading || temporaryQuery.isLoading
  const production = useMemo(() => loading ? null : ({ normal: failure ? null : normal ?? null, temporary: failure ? null : temporary ?? null, error: failure }),
    [normal, temporary, failure, loading])
  const currentProduction = production
  const normalIncome = readProjectIncome(currentProduction?.normal?.result.daily_production)
  const temporaryIncome = readProjectIncome(currentProduction?.temporary?.result.daily_production)
  const productionInvalid = !currentProduction || Boolean(currentProduction.error) || Boolean(normalId && !normalIncome || temporaryId && !temporaryIncome)
  const validSettings = dailySanity.trim() !== '' && Number.isInteger(Number(dailySanity)) && Number(dailySanity) >= 0 && Number(dailySanity) <= 2000 && validProjectDate(startDate)
  useEffect(() => {
    if (!validSettings) return
    try { saveProjectRouteSettings({ userId, profileId: profile.id }, { dailySanity, startDate, allOpen, normalId, temporaryId }); setStorageError(false) }
    catch { setStorageError(true) }
  }, [userId, profile.id, validSettings, dailySanity, startDate, allOpen, normalId, temporaryId])
  const settings = { dailySanity: Number(dailySanity), startDate, days: 180, allOpen }
  const plans = useMemo(() => {
    if (!active || !data || snapshot.expired || !validSettings || productionInvalid) return null
    const baseline = buildProjectRoute(data, projects, settings, normalIncome)
    const alternative = temporaryIncome ? buildProjectRoute(data, projects, settings, normalIncome, temporaryIncome) : null
    const gain = alternative ? projectDaysEarlier(baseline.rows[0]?.estimatedDate ?? null, alternative.rows[0]?.estimatedDate ?? null) : null
    const useTemporary = Boolean(alternative?.rows[0]?.estimatedDate && (!baseline.rows[0]?.estimatedDate || gain !== null && gain > 0))
    const route = useTemporary ? alternative! : baseline
    const pauseGains = Object.fromEntries(projects.filter((row) => !row.paused).slice(1).map((project) => {
      const paused = projects.map((row) => row.operatorId === project.operatorId ? { ...row, paused: true } : row)
      const without = buildProjectRoute(data, paused, settings, normalIncome)
      const changed = temporaryIncome ? buildProjectRoute(data, paused, settings, normalIncome, temporaryIncome) : null
      const earlier = changed?.rows[0]?.estimatedDate && (!without.rows[0]?.estimatedDate || changed.rows[0].estimatedDate < without.rows[0].estimatedDate) ? changed : without
      return [project.operatorId, projectDaysEarlier(route.rows[0]?.estimatedDate ?? null, earlier.rows[0]?.estimatedDate ?? null)]
    }))
    return { baseline, alternative, gain, route, pauseGains, useTemporary }
    // Settings and income objects are small values; use their contents to avoid repeating simulations on unrelated renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, data, projects, validSettings, productionInvalid, dailySanity, startDate, allOpen, production, snapshot.expired])
  const materials = useMemo(() => active && data && !snapshot.expired ? allocateProjectMaterials(data, projects) : [], [active, data, projects, snapshot.expired])
  const pendingRefresh = materials.some((row) => !row.candidate)

  async function load(nextProjects = projectRef.current, refresh = true) {
    if (busy) return
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setPhase(refresh ? 'syncing' : 'calculating')
    setError(null)
    try {
      if (refresh && !await snapshot.refresh()) return
      if (controller.signal.aborted) return
      setPhase('calculating')
      const result = await apiJson<CultivationData>('/api/cultivation-plan', { method: 'POST', json: { profile_id: profile.id, projects: nextProjects },
        signal: controller.signal, timeoutMs: 90000, fallbackMessage: text.failed })
      if (!controller.signal.aborted) setData(result)
    } catch (caught) {
      if (!controller.signal.aborted) {
        recordSklandSnapshotError(userId, profile, caught)
        setError(caught instanceof Error ? caught.message : text.failed)
      }
    } finally {
      if (request.current === controller) { request.current = null; setPhase(null) }
    }
  }
  useEffect(() => {
    if (!active || snapshot.busy) return
    const version = snapshot.data?.version ?? data?.snapshotVersion ?? data?.importedAt
    const matching = projects.every((project) => data?.candidates.some((row) => row.operatorId === project.operatorId
      && row.target.elite === project.elite && row.target.level === project.level && row.target.skill === project.skill && row.target.skillLevel === project.skillLevel))
    const key = `${version}:${JSON.stringify(projects.map(({ operatorId, elite, level, skill, skillLevel }) => ({ operatorId, elite, level, skill, skillLevel })))}`
    if (snapshot.available === false || snapshot.expired || !version || busy || matching && (data?.snapshotVersion ?? data?.importedAt) === version || calculatedVersion.current === key) return
    let cancelled = false
    // Wait for mount cleanup before marking this snapshot as requested.
    queueMicrotask(() => {
      if (cancelled) return
      calculatedVersion.current = key
      void load(projectRef.current, false)
    })
    return () => { cancelled = true }
  }, [active, snapshot.busy, snapshot.data?.version, snapshot.available, snapshot.expired, busy, projects, data]) // eslint-disable-line react-hooks/exhaustive-deps

  return { projects, setProjects, data, busy: busy || snapshot.busy, phase: phase ?? (snapshot.busy ? 'syncing' : null), error: snapshot.error || error || null, load, storageError, dailySanity, setDailySanity, startDate, setStartDate, allOpen, setAllOpen,
    pages, history, normalId, setNormalId, temporaryId, setTemporaryId, production: currentProduction, productionInvalid, normalIncome, temporaryIncome,
    retryProduction: () => { if (normalId) void normalQuery.refetch({ cancelRefetch: false }); if (temporaryId) void temporaryQuery.refetch({ cancelRefetch: false }) }, validSettings, materials, plans, pendingRefresh }
}
