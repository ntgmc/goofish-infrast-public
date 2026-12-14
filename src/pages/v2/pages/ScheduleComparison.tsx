import { useEffect, useMemo, useRef, useState } from 'react'
import GuestAccountLink from '../../../components/GuestAccountLink'
import { ScheduleComparisonIcon, UploadIcon } from '../../../components/icons'
import FacilityLayoutEditor from '../../../components/FacilityLayoutEditor'
import { ScheduleSimulationProgress, scheduleSimulationStage, type ScheduleSimulationStage } from '../../../components/ScheduleSimulationProgress'
import { OperatorAvatarTile } from '../../../components/result-panel/OperatorAvatarStrip'
import { ROOM_LABELS } from '../../../components/result-panel/labels'
import { copy, CURRENT_LOCALE } from '../../../copy'
import { filterSearch } from '../../../lib/search'
import { useOptionalTheme } from '../../../lib/theme'
import { canonicalJson } from '../../../lib/crypto'
import { CONFIG_PRESETS, normalizeConfig } from '../../../lib/config'
import { mergeOperators } from '../../../lib/license'
import { isManualScheduleProfileAvailable, parseManualScheduleJson, UnownedScheduleOperatorsError } from '../../../lib/manual-schedule-tool'
import { createManualPlans } from '../../../lib/manual-schedule'
import { compareScheduleOperators, scheduleProductionMetrics, type ScheduleAssignment } from '../../../lib/schedule-comparison'
import { getOptimizePollRetryDelayMs } from '../../../lib/optimize-poll'
import { useSiteFeatures } from '../../../lib/site-feature-context'
import { useTaskDraft } from '../../../lib/task-drafts'
import type { LicenseConfig, LicenseOperator, OptimizeJobAccepted, OptimizeResult, UserWorkspace } from '../../../lib/types'
import type { CreateOptimizationJobRequest } from '../../../lib/optimization-contracts'
import { useQueryClient } from '@tanstack/react-query'
import { fetchCachedResultHistoryDetail } from '../../tool/optimize/result-history-query'
import { submitOptimizationJob } from '../../tool/optimize/optimization-api'
import { clearOptimizeSubmissionKey, fetchOptimizeJobSnapshotStatus, getOrCreateOptimizeSubmissionKey, isOptimizeJobPollCancelled, isRetryableOptimizePollError, waitForOptimizePoll } from '../../tool/optimize/job-progress'
import { useResultHistoryPagination } from '../../tool/optimize/useResultHistoryPagination'
import type { V2Session } from '../OptionsDrawer'
import { v2Path } from '../navigation'
import Link from '../../../components/InternalLink'
import { Facts, Field, Loading, Notice, SectionTitle } from '../components/WorkspaceUI'
import './schedule-comparison.css'

const text = copy.tools.scheduleComparison
const manual = copy.tools.manualSchedule
const sides = [text.before, text.after]
type Choice = { name: string; source: OptimizeResult; config: LicenseConfig }
type Slot = { selection: string; choice?: Choice; loading?: boolean; error?: string; file?: { name: string; content: string } }

export default function ScheduleComparison({ session, onOpenProfile }: {
  session: V2Session
  onOpenProfile: (profile: V2Session['profiles'][number]) => Promise<void>
}) {
  const { features } = useSiteFeatures()
  const available = session.profiles.filter((profile) => isManualScheduleProfileAvailable(profile) &&
    (features.metered_billing || !profile.kind.startsWith('metered_')))
  const profile = available.find((entry) => entry.id === session.activeProfile?.id) ?? available[0]
  const ready = Boolean(profile && profile.id === session.activeProfile?.id && !session.openingProfileId)
  const operators = useMemo(() => mergeOperators(session.workspace?.operators ?? [], session.eliteOverrides), [session.workspace?.operators, session.eliteOverrides])
  const config = useMemo(() => normalizeConfig(session.workspace?.config ?? CONFIG_PRESETS['243']), [session.workspace?.config])
  return <div className="v2-schedule-comparison">
    <p className="v2-lead">{text.description}</p>
    {session.authLoading ? <Notice>{manual.loading}</Notice> : session.authStatus === 'error' ? <Notice error>{session.authError?.message}<button className="v2-text-button" onClick={session.retryAuth}>{copy.v2.retry}</button></Notice>
      : session.authStatus === 'anonymous' ? <GuestAccountLink label={copy.v2.guestAccount.selectProfile} description={copy.v2.guestAccount.comparisonHelp} />
        : !profile ? <Notice>{text.unavailable}</Notice> : <>
        <label className="v2-field v2-schedule-comparison-profile"><span>{manual.profile}</span>
          <select className="v2-input" value={ready ? profile.id : ''} disabled={Boolean(session.openingProfileId)} onChange={(event) => {
            const next = available.find((entry) => entry.id === event.target.value)
            if (next) void onOpenProfile(next)
          }}><option value="" disabled>{copy.common.pages_tool_useToolSession_004}</option>{available.map((entry) => <option key={entry.id} value={entry.id}>{entry.display_name}</option>)}</select>
        </label>
        <Notice error>{session.workspaceLoadError}{session.workspaceLoadError && <button className="v2-text-button" disabled={Boolean(session.openingProfileId)} onClick={() => void session.refreshProfileWorkspace(profile).catch(() => undefined)}>{manual.retryWorkspace}</button>}</Notice>
        {ready && !operators.some((operator) => operator.own) ? <Notice>{text.operatorsRequired} <Link className="v2-text-button" to={`${v2Path('overview', profile.id)}&panel=operators`}>{manual.setup}</Link></Notice>
          : ready && <ComparisonWorkspace key={profile.id} userId={profile.user_id} profileId={profile.id} operators={operators} config={config} workspace={session.workspace} />}
      </>}
  </div>
}

function ComparisonWorkspace({ userId, profileId, operators, config, workspace }: {
  userId: string; profileId: string; operators: LicenseOperator[]; config: LicenseConfig; workspace: UserWorkspace | null
}) {
  const client = useQueryClient()
  const history = useResultHistoryPagination(profileId, workspace, userId)
  const inputsKey = canonicalJson({ config, operators })
  const draftKey = `schedule-comparison:${userId}:${profileId}:${inputsKey}`
  const [slots, setSlots] = useTaskDraft<Slot[]>(`${draftKey}:slots`, [{ selection: '' }, { selection: '' }])
  const [outputs, setOutputs] = useTaskDraft<(OptimizeResult | null)[]>(`${draftKey}:outputs`, [null, null])
  const [jobs, setJobs] = useTaskDraft<(OptimizeJobAccepted | null)[]>(`${draftKey}:jobs`, [null, null])
  const [progress, setProgress] = useState<{ side: number; stage: ScheduleSimulationStage } | null>(null)
  const busy = progress !== null
  const [error, setError] = useState<string | null>(null)
  const [preset, setPreset] = useTaskDraft(`${draftKey}:preset`, '')
  const [shiftHours, setShiftHours] = useTaskDraft<string | null>(`${draftKey}:hours`, null)
  const [configDraft, setConfigDraft] = useTaskDraft<LicenseConfig | null>(`${draftKey}:config`, null)
  const requests = useRef<(AbortController | null)[]>([null, null])
  const simulationRun = useRef(0)
  const simulationLock = useRef(false)
  const currentInputs = useRef(inputsKey)
  currentInputs.current = inputsKey
  const baseConfig = configDraft ?? (preset ? normalizeConfig(CONFIG_PRESETS[preset]) : config)
  const importConfig: LicenseConfig = { ...baseConfig, shift_hours: shiftHours ?? baseConfig.shift_hours }
  const configuredHours = Array.isArray(importConfig.shift_hours) ? importConfig.shift_hours.join('-') : importConfig.shift_hours ?? '8-8-8'
  const importKey = canonicalJson(importConfig)
  const resolvedSlots = useMemo(() => slots.map((slot) => {
    if (!slot.file) return slot
    try {
      const source = parseManualScheduleJson(slot.file.content, importConfig, operators)
      return { ...slot, error: undefined, choice: { name: slot.file.name, source, config: importConfig } }
    } catch (cause) { return { ...slot, choice: undefined, error: importError(cause) } }
  }), [slots, importKey, operators])
  const previousImportKey = useRef(importKey)
  useEffect(() => {
    if (previousImportKey.current === importKey) return
    previousImportKey.current = importKey
    setOutputs((current) => current.map((output, side) => slots[side].file ? null : output))
    setJobs((current) => current.map((job, side) => slots[side].file ? null : job))
  }, [importKey])
  const left = resolvedSlots[0].choice
  const right = resolvedSlots[1].choice
  const differences = useMemo(() => left && right ? compareScheduleOperators(left.source, right.source) : null, [left, right])

  useEffect(() => {
    setSlots((current) => current.map((slot) => ({ ...slot, loading: false })))
    setProgress(null)
    setError(null)
    simulationLock.current = false
    return () => {
      requests.current.forEach((request) => request?.abort())
      simulationRun.current += 1
    }
  }, [inputsKey])

  async function select(index: number, selection: string, file?: File) {
    requests.current[index]?.abort()
    const controller = new AbortController()
    requests.current[index] = controller
    const current = () => !controller.signal.aborted && currentInputs.current === inputsKey
    setSlots((current) => current.map((slot, side) => side === index ? { selection, loading: true } : slot))
    setOutputs((current) => current.map((output, side) => side === index ? null : output))
    setJobs((current) => current.map((job, side) => side === index ? null : job))
    setError(null)
    try {
      let source: OptimizeResult
      let fallback = importConfig
      let name = file?.name ?? ''
      if (file) {
        if (file.size > 5_000_000) throw new Error(manual.tooLarge)
        const content = await file.text()
        if (!current()) return
        setSlots((current) => current.map((slot, side) => side === index ? { selection, file: { name: file.name, content } } : slot))
        return
      } else {
        const item = await fetchCachedResultHistoryDetail(client, userId, profileId, selection)
        if (!current()) return
        fallback = normalizeConfig(item.config ?? importConfig)
        source = parseManualScheduleJson(JSON.stringify(item.result), fallback, operators)
        name = item.name
      }
      if (current()) setSlots((current) => current.map((slot, side) => side === index ? { selection, choice: { name, source, config: fallback } } : slot))
    } catch (cause) {
      if (!current()) return
      const message = importError(cause)
      setSlots((current) => current.map((slot, side) => side === index ? { selection, error: message } : slot))
    }
  }

  async function simulate() {
    if (!left || !right || simulationLock.current) return
    simulationLock.current = true
    const run = ++simulationRun.current
    const isCancelled = () => simulationRun.current !== run || currentInputs.current !== inputsKey
    setError(null)
    let index = 0
    try {
      for (; index < 2; index += 1) {
        const side = index
        if (outputs[side]) continue
        const choice = [left, right][side]
        const storageKey = `${draftKey}:side:${side}`
        const report = (stage: ScheduleSimulationStage) => setProgress((current) => current?.side === side && current.stage === stage ? current : { side, stage })
        report('submitting')
        const payload: CreateOptimizationJobRequest = {
          kind: 'schedule', identity: { type: 'profile', profileId }, operators, config: choice.config,
          includeUpgradeSuggestions: false, manualSchedule: { source: choice.source, plans: createManualPlans(choice.source), purpose: 'comparison' },
        }
        const accepted = jobs[side] ?? await submitOptimizationJob(payload, text.failed, getOrCreateOptimizeSubmissionKey(storageKey, payload))
        if (isCancelled()) return
        setJobs((current) => current.map((job, i) => i === side ? accepted : job))
        report(scheduleSimulationStage(accepted))
        let failures = 0
        while (!isCancelled()) {
          try {
            const job = await fetchOptimizeJobSnapshotStatus<OptimizeResult>(accepted.job_id, text.failed, accepted.poll_token, isCancelled)
            if (isCancelled()) return
            failures = 0
            if (job.status === 'succeeded') {
              setOutputs((current) => current.map((output, i) => i === side ? job.result : output))
              break
            }
            if (job.status !== 'queued' && job.status !== 'running') {
              clearOptimizeSubmissionKey(storageKey)
              setJobs((current) => current.map((entry, i) => i === side ? null : entry))
              throw new Error(job.error.message)
            }
            report(scheduleSimulationStage(job))
            await waitForOptimizePoll(job.pollAfterMs ?? 1000, isCancelled)
          } catch (cause) {
            if (isOptimizeJobPollCancelled(cause)) return
            if (!isRetryableOptimizePollError(cause)) throw cause
            report('reconnecting')
            await waitForOptimizePoll(getOptimizePollRetryDelayMs(++failures), isCancelled)
          }
        }
        if (isCancelled()) return
      }
    } catch (cause) {
      if (!isCancelled() && !isOptimizeJobPollCancelled(cause)) setError(text.progress(sides[index], cause instanceof Error ? cause.message : text.failed))
    } finally {
      if (!isCancelled()) {
        simulationLock.current = false
        setProgress(null)
      }
    }
  }

  return <>
    <p className="v2-muted">{text.basis}</p>
    <div className="v2-schedule-comparison-inputs">{resolvedSlots.map((slot, index) => <section key={index} aria-label={sides[index]}>
      <SectionTitle title={sides[index]} />
      <label className="v2-field"><span>{text.select}</span><select className="v2-input" aria-label={`${sides[index]} · ${text.select}`} value={slot.selection} disabled={busy} onChange={(event) => void select(index, event.target.value)}>
        <option value="" disabled>{text.placeholder}</option>
        {slot.selection === 'json' && <option value="json" disabled>{slot.choice?.name ?? text.import}</option>}
        <optgroup label={text.active}>{history.resultHistory.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</optgroup>
        <optgroup label={text.archived}>{history.archivedResults.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</optgroup>
      </select></label>
      <label className="v2-button v2-button-secondary v2-schedule-comparison-upload" aria-disabled={busy}>
        <UploadIcon size={16} aria-hidden="true" />{text.import}<input type="file" accept=".json,application/json" aria-label={`${sides[index]} · ${text.import}`} disabled={busy} onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) void select(index, 'json', file)
          event.target.value = ''
        }} />
      </label>
      {slot.loading && <Loading label={text.loading} />}
      <Notice error>{slot.error}</Notice>
      {slot.choice && <div className="v2-schedule-comparison-choice"><strong>{slot.choice.name}</strong><p>{text.summary(slot.choice.source.plans.length, slot.choice.source.total_schedule_hours ?? 24)}</p></div>}
    </section>)}</div>
    {(history.resultHistoryHasMore || history.archivedResultsHasMore) && <div className="v2-actions">
      {history.resultHistoryHasMore && <button className="v2-text-button" disabled={history.loadingScope !== null} onClick={() => void history.loadMoreResultHistory()}>{copy.optimize.pages_tool_optimize_result_history_load_more}</button>}
      {history.archivedResultsHasMore && <button className="v2-text-button" disabled={history.loadingScope !== null} onClick={() => void history.loadMoreArchivedResults()}>{copy.inventory.archive_title} · {copy.optimize.pages_tool_optimize_result_history_load_more}</button>}
    </div>}
    <Notice error>{history.error}</Notice>
    <details className="v2-disclosure v2-schedule-comparison-settings"><summary>{text.importSettings}</summary><p>{text.importHint}</p>
      <div className="v2-schedule-comparison-inputs"><label className="v2-field"><span>{manual.layout}</span><select className="v2-input" value={preset} disabled={busy} onChange={(event) => { setPreset(event.target.value); setConfigDraft(null) }}>
        <option value="">{manual.currentLayout}</option>{Object.entries(CONFIG_PRESETS).map(([key, value]) => <option key={key} value={key}>{value.desc}</option>)}
      </select></label><Field label={manual.shiftHours} help={manual.shiftHint} value={configuredHours} disabled={busy} onChange={(event) => setShiftHours(event.target.value)} /></div>
      <FacilityLayoutEditor key={JSON.stringify([baseConfig.trading_stations_count, baseConfig.manufacturing_stations_count, baseConfig.trading_station_levels, baseConfig.manufacturing_station_levels])}
        config={baseConfig} readOnly={busy} onUpdate={(mutate) => { const next = structuredClone(baseConfig); mutate(next); setConfigDraft(next) }} />
    </details>
    <div className="v2-schedule-comparison-run">
      <button className="v2-button v2-button-primary" disabled={busy || !left || !right || outputs.every(Boolean)} onClick={() => void simulate()}><ScheduleComparisonIcon size={18} aria-hidden="true" />{text.start}</button>
      {progress && <ScheduleSimulationProgress stage={progress.stage} side={progress.side} steps={sides.map((label, index) => ({ label, complete: Boolean(outputs[index]) }))} />}
      <p className="sr-only" role="status">{!busy && outputs.every(Boolean) ? text.simulated : ''}</p>
    </div>
    <Notice error>{error}</Notice>
    {!busy && left && right && outputs.some(Boolean) && <ProductionComparison outputs={outputs} names={[left?.name ?? '', right?.name ?? '']} />}
    {differences && <OperatorComparison differences={differences} operators={operators} />}
  </>
}

function importError(cause: unknown): string {
  return cause instanceof Error && (cause instanceof UnownedScheduleOperatorsError ||
    [manual.tooLarge, manual.importMissingProduct, manual.fiammettaInvalid,
      copy.common.facilityLayoutRequired, copy.domain.lib_config_035].some((message) => message === cause.message)) ? cause.message : manual.importFailed
}

function ProductionComparison({ outputs, names }: { outputs: (OptimizeResult | null)[]; names: string[] }) {
  const values = outputs.map(scheduleProductionMetrics)
  return <section className="v2-schedule-comparison-results" aria-label={text.production}>
    <SectionTitle title={text.production} description={text.productionHint} />
    {outputs.some((output) => output && !output.daily_production) && <Notice error>{text.missingProduction}</Notice>}
    <div className="v2-comparison-table" role="region" aria-label={`${text.production} · ${text.metric}`} tabIndex={0}><table>
      <thead><tr><th scope="col">{text.metric}</th><th scope="col">{text.before}<small>{names[0]}</small></th><th scope="col">{text.after}<small>{names[1]}</small></th><th scope="col">{text.delta}</th><th scope="col">{text.percent}</th></tr></thead>
      <tbody>{Object.entries(text.metrics).map(([key, label]) => {
        const metric = key as keyof NonNullable<ReturnType<typeof scheduleProductionMetrics>>
        const before = values[0]?.[metric]
        const after = values[1]?.[metric]
        const delta = before != null && after != null ? after - before : null
        return <tr key={key}><th scope="row">{label}</th><td>{format(before)}</td><td>{format(after)}</td><td>{format(delta, true)}</td><td>{before != null && before > 0 && delta != null ? `${format(delta / before * 100, true)}%` : '—'}</td></tr>
      })}</tbody>
    </table></div>
  </section>
}

function OperatorComparison({ differences, operators }: { differences: ReturnType<typeof compareScheduleOperators>; operators: LicenseOperator[] }) {
  const [showUnchanged, setShowUnchanged] = useState(false)
  const modern = useOptionalTheme()?.version === '3'
  const [search, setSearch] = useState('')
  const visible = modern && search.trim() ? filterSearch(differences, search, item => item.name)
    : differences.filter((item) => showUnchanged || item.status !== 'unchanged')
  const assignment = (entries: ScheduleAssignment[]) => entries.length ? <ul>{entries.map((entry, index) => <li key={index}>{text.assignment(entry.start, entry.end,
    entry.roomType === 'fiammetta' ? text.fiammetta : entry.roomType === 'fiammetta-target' ? manual.fiammettaTarget : `${ROOM_LABELS[entry.roomType] ?? entry.roomType} ${entry.roomIndex + 1}`)}</li>)}</ul> : text.notAssigned
  return <section className="v2-schedule-comparison-results" aria-label={text.operators}>
    <SectionTitle title={text.operators} description={text.operatorHint} />
    <Facts items={(['added', 'removed', 'changed', 'unchanged'] as const).map((status) => [text.statuses[status], differences.filter((item) => item.status === status).length])} />
    {modern && <input type="search" className="v2-input" aria-label={copy.v2.searchOperators} placeholder={copy.v2.searchOperators} value={search} onChange={event => setSearch(event.target.value)} />}
    {(!modern || !search.trim()) && <label className="v2-schedule-comparison-toggle"><input type="checkbox" checked={showUnchanged} onChange={(event) => setShowUnchanged(event.target.checked)} />{text.showUnchanged}</label>}
    {!visible.length ? <Notice>{modern && search.trim() ? copy.v2.noMatches : text.unchanged}</Notice> : <div className="v2-comparison-table v2-schedule-comparison-operators" role="region" aria-label={`${text.operators} · ${text.operator}`} tabIndex={0}><table>
      <thead><tr><th scope="col">{text.operator}</th><th scope="col">{text.status}</th><th scope="col">{text.before}</th><th scope="col">{text.after}</th></tr></thead>
      <tbody>{visible.map((item) => <tr key={item.name}><th scope="row"><OperatorAvatarTile operator={operators.find((operator) => operator.name === item.name) ?? { name: item.name }} compact showFullNames /></th><td>{text.statuses[item.status]}</td><td>{assignment(item.before)}</td><td>{assignment(item.after)}</td></tr>)}</tbody>
    </table></div>}
  </section>
}

function format(value: number | null | undefined, signed = false): string {
  return value == null || !Number.isFinite(value) ? '—' : value.toLocaleString(CURRENT_LOCALE, { maximumFractionDigits: 2, signDisplay: signed ? 'exceptZero' : 'auto' })
}
