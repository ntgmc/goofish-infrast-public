import { useEffect, useMemo, useState } from 'react'
import { z } from 'zod'
import { canonicalJson } from '../../../lib/crypto'
import { normalizeConfig } from '../../../lib/config'
import { NextIcon as ArrowRight, RevenueIcon as ChartNoAxesCombined, OperationTimeIcon as Clock3, RestrictedIcon as LockKeyhole, AddIcon as Plus, RemoveIcon as X, TradeoffIcon } from '../../../components/icons'
import { copy } from '../../../copy'
import { expandScenarioComparison, getCurrentScenarioProductionPlan, getFixedScenarioProductionPlan, SCENARIO_COMPARISON_MAX_ADDITIONAL_CONFIGS, SCENARIO_DRONE_LABELS, SCENARIO_LAYOUT_LABELS, type ScenarioComparisonFactors, type ScenarioCombinationFactors, type ScenarioLayout, type ScenarioProductionPlan } from '../../../lib/scenario-comparison'
import { DEFAULT_FACTORS, restoreScenarioComparisonJob, useScenarioComparison } from '../../tool/optimize/scenario-lab/useScenarioComparison'
import { formatWorkspaceDate } from '../../../lib/workspace-history'
import { LAYOUTS, SCHEDULES, DRONES, buildPlan, planLabel, planKey } from '../../tool/optimize/scenario-lab/ScenarioFactors'
import ComparisonResults from './ComparisonResults'
import ScheduleProgress from '../../../components/ScheduleProgress'
import FeedbackButton from '../../../components/FeedbackDialog'
import ProductIcon from '../../../components/ProductIcon'
import { PRODUCT_LABELS } from '../../../components/result-panel/labels'
import type { V2Workflow } from '../WorkspaceSections'
import { EmptyState, Loading, Notice, SectionTitle } from '../components/WorkspaceUI'
import Link from '../../../components/InternalLink'
import { useSiteFeatures } from '../../../lib/site-feature-context'
import { productPolicies } from '../../../lib/product-catalog'
import WorkspaceAssistant from '../WorkspaceAssistant'
import { comparisonAssistantContext, comparisonAssistantFactors, comparisonGoalSchema } from '../../../lib/workspace-assistant'
import type { LicenseConfig } from '../../../lib/types'
import { comparisonMetricLabels } from './ComparisonResults'

const text = copy.optimize
const ui = copy.v2.comparison
const adoptedDraftSchema = z.object({ requestId: z.uuid(), goal: comparisonGoalSchema.nullable(), configIdentity: z.string() })

export default function Comparison({ workflow: w, onConfig }: { workflow: V2Workflow; onConfig: () => void }) {
  return w.queries.userCanUseScenarioLab ? <ComparisonWorkspace key={w.queries.profile.id} workflow={w} onConfig={onConfig} /> : <ComparisonPreview baseline={w.view.configPresetLabel} />
}

function ComparisonWorkspace({ workflow: w, onConfig }: { workflow: V2Workflow; onConfig: () => void }) {
  const model = useScenarioComparison({ profileId: w.queries.profile.id, operators: w.state.mergedOperators, config: w.state.activeConfig, onSettled: w.commands.refreshInventory, allowDisabledDrones: true })
  const expansion = useMemo(() => { try { return { value: expandScenarioComparison(w.state.activeConfig, model.factors), error: null } } catch (caught) { return { value: null, error: caught instanceof Error ? caught.message : String(caught) } } }, [w.state.activeConfig, model.factors])
  const [useCoupon, setUseCoupon] = useState(false)
  const adoptedKey = `comparison-assistant-draft:${w.queries.profile.user_id}:${w.queries.profile.id}`
  const [adopted, setAdopted] = useState<z.infer<typeof adoptedDraftSchema> | null>(() => {
    try { return adoptedDraftSchema.parse(JSON.parse(sessionStorage.getItem(adoptedKey) ?? 'null')) } catch { return null }
  })
  const draftContextChanged = Boolean(adopted?.goal && adopted.configIdentity !== JSON.stringify(w.state.activeConfig))
  const draftGoal = draftContextChanged ? null : adopted?.goal
  function rememberDraft(requestId: string, goal: z.infer<typeof comparisonGoalSchema> | null) {
    const value = { requestId, goal, configIdentity: JSON.stringify(w.state.activeConfig) }
    setAdopted(value)
    try { sessionStorage.setItem(adoptedKey, JSON.stringify(value)) } catch { /* The current draft remains available on this page. */ }
  }
  const assistant = copy.v2.workspaceAssistant
  const { status, features } = useSiteFeatures()
  const checkOnSubmit = status === 'ready' && !features.inventory && w.queries.userHasScenarioLabCapability
  const couponBalance = w.queries.itemBalances.scenario_simulation_coupon ?? 0
  const remaining = w.queries.scenarioCouponRequired ? couponBalance : w.queries.profile.kind === 'cdk' ? w.queries.profileCapacity?.scenario_comparison_remaining : null
  useEffect(() => {
    if (!w.queries.scenarioCouponRequired || couponBalance < 1) setUseCoupon(false)
  }, [couponBalance, w.queries.scenarioCouponRequired])
  const history = w.optimizationTasks
  const historyResults = history?.jobs.filter((job) => job.kind === 'scenario_comparison' && job.status === 'succeeded') ?? []
  const skippedCount = expansion.value?.skipped.reduce((sum, item) => sum + item.count, 0) ?? 0
  const quoteUnavailable = w.queries.scenarioQuoteRequired && (!w.queries.scenarioBillingQuote || w.queries.scenarioBillingQuoteLoading || !w.queries.scenarioBillingQuote.sufficient)
  const resultInputChanged = model.result?.input && (canonicalJson(model.result.input.factors) !== canonicalJson(model.factors)
    || canonicalJson(normalizeConfig(model.result.input.config)) !== canonicalJson(normalizeConfig(w.state.activeConfig)))
  const allowanceUnknown = !checkOnSubmit && !w.queries.scenarioQuoteRequired && (!w.queries.inventoryLoaded || Boolean(w.queries.inventoryError) || remaining === undefined)
  return <div className="v2-comparison-workspace space-y-5">
  <WorkspaceAssistant key={JSON.stringify(w.state.activeConfig)} task="comparison" title={assistant.comparison} userId={w.queries.profile.user_id} profileId={w.queries.profile.id} description={assistant.comparisonHelp} example={assistant.comparisonExample} disabled={model.loading}
    buildRequest={(question) => ({ task: 'comparison', profile_id: w.queries.profile.id, question, config: w.state.activeConfig, context: comparisonAssistantContext(w.state.activeConfig) })}
    onReply={(reply, requestId) => {
      if (!('plans' in reply) || adopted?.requestId === requestId) return
      const factors = comparisonAssistantFactors(reply, w.state.activeConfig)
      model.setFactors(factors)
      rememberDraft(requestId, reply.goal)
    }}
    renderReply={(reply) => {
      if ('reason' in reply) return <p>{reply.reason}</p>
      if (!('plans' in reply)) return null
      try {
        const factors = comparisonAssistantFactors(reply, w.state.activeConfig)
        const { scenarios, skipped } = expandScenarioComparison(w.state.activeConfig, factors)
        if (scenarios.length < 2) return <Notice>{assistant.comparisonTooFew}</Notice>
        return <><div className="v2-assistant-scenario-result">
          <h3>{assistant.preview(scenarios.length)}</h3><p>{reply.answer}</p>
          {reply.preserve && reply.preserve.length > 0 && <p>{assistant.preservedConditions}：{reply.preserve.map((condition) => assistant.preservedCondition[condition]).join('、')}</p>}
          <dl><div><dt>{assistant.comparisonFocus}</dt><dd>{reply.goal.metrics.map((metric) => comparisonMetricLabels[metric]).join('、')}</dd></div>
            {reply.goal.priority && <div><dt>{assistant.comparisonFirst}</dt><dd>{comparisonMetricLabels[reply.goal.priority]}</dd></div>}</dl>
          <ol>{scenarios.map((scenario) => <li key={scenario.id}>{scenario.label}</li>)}</ol>
          {skipped.length > 0 && <ul>{skipped.map((item) => <li key={`${item.code}:${item.droneStrategy}`}>{ui.skippedItem(item.message, item.count)}</li>)}</ul>}
          </div>
        </>
      } catch (error) { return <Notice error>{error instanceof Error ? error.message : assistant.failed}</Notice> }
    }} />
  <section className="v2-experiment-builder"><SectionTitle title={'variants' in model.factors ? ui.boundPlans : ui.builderTitle} description={'variants' in model.factors ? ui.boundPlansHelp : ui.builderDescription} /><Factors factors={model.factors} config={w.state.activeConfig} disabled={model.loading} onChange={(factors) => { model.setFactors(factors); if (adopted) rememberDraft(adopted.requestId, null) }} />
    {expansion.value && <ScenarioPreview labels={expansion.value.scenarios.map((scenario) => scenario.label)} />}
    {w.queries.scenarioCouponRequired && <label className="v2-factor-choice">
      <input type="checkbox" checked={useCoupon} disabled={model.loading || couponBalance < 1} onChange={(event) => setUseCoupon(event.currentTarget.checked)} />
      <span><strong>{copy.inventory.scenario_coupon}</strong><small>{copy.inventory.scenario_coupon_help} {copy.inventory.coupon_available}{couponBalance}</small></span>
    </label>}
    {w.queries.scenarioCouponRequired && !useCoupon && <Notice>{copy.inventory.scenario_coupon_required}</Notice>}
    <div className="v2-experiment-run" aria-label={assistant.confirmComparison}>
      <div aria-live="polite" aria-atomic="true">{expansion.value ? <strong>{ui.scenarioCount(expansion.value.scenarios.length)}</strong> : <Notice error>{expansion.error}</Notice>}
        {(checkOnSubmit || w.queries.scenarioQuoteRequired || remaining !== null) && <p className="v2-muted">{ui.delivery}</p>}
        {w.queries.profile.kind === 'cdk' && w.queries.profile.expires_at && !w.queries.scenarioCouponRequired && <p className="v2-muted">{ui.rollover}</p>}
        {!checkOnSubmit && !w.queries.scenarioQuoteRequired && <p className="v2-muted">{ui.remainingRuns}：{allowanceUnknown ? '—' : remaining === null ? <span aria-label={ui.unlimitedRuns}>∞</span> : remaining}</p>}
        {w.queries.scenarioBillingQuote ? <p>{copy.metered.quote.summary(w.queries.scenarioBillingQuote.charge, w.queries.scenarioBillingQuote.available, w.queries.scenarioBillingQuote.tier, w.queries.scenarioBillingQuote.sufficient)}</p>
          : checkOnSubmit ? <p>{ui.checkOnSubmit}</p>
          : !w.queries.scenarioQuoteRequired && <p>{assistant.usage} · {w.queries.scenarioCouponRequired ? assistant.usageCoupon : allowanceUnknown ? assistant.usageUnknown : remaining === null ? assistant.usageNoLimit : assistant.usageQuota}</p>}
        {allowanceUnknown && !w.queries.inventoryLoading && <button type="button" className="v2-text-button" onClick={() => void w.commands.refreshInventory()}>{copy.v2.retry}</button>}
      </div>
      {draftContextChanged && <Notice>{assistant.contextChanged}</Notice>}
      <button type="button" className="v2-button v2-button-primary" aria-busy={model.loading} disabled={model.loading || draftContextChanged || !expansion.value || (w.queries.scenarioCouponRequired && (!useCoupon || couponBalance < 1)) || (!checkOnSubmit && remaining === 0) || quoteUnavailable || allowanceUnknown} onClick={() => void model.run(w.queries.scenarioCouponRequired && useCoupon, w.queries.scenarioBillingQuote, draftGoal ?? undefined)}>{model.loading ? ui.running : ui.run}</button>
    </div>
    {skippedCount > 0 && <details className="v2-comparison-skips"><summary>{ui.skippedCount(skippedCount)}</summary><ul>{expansion.value?.skipped.map((item) => <li key={`${item.code}:${item.droneStrategy}`}>{ui.skippedItem(item.message, item.count)}</li>)}</ul></details>}
    {w.queries.scenarioQuoteRequired && <Notice>{w.queries.scenarioBillingQuoteLoading ? text.pages_tool_optimize_ScenarioLabSection_055 : w.queries.scenarioBillingQuoteError ?? (w.queries.scenarioBillingQuote?.sufficient === false ? text.pages_tool_optimize_ScenarioLabSection_056 : text.pages_tool_optimize_ScenarioLabSection_057)}{w.queries.scenarioBillingQuoteError && <button className="v2-text-button" onClick={() => void w.commands.refreshScenarioBillingQuote()}>{text.pages_tool_optimize_ScenarioLabSection_058}</button>}</Notice>}
    <Notice error>{model.error}{model.error && (model.job?.status === 'failed' || model.job?.status === 'dead_lettered') && <div className="v2-actions"><FeedbackButton key={model.job.id} failureJobId={model.job.id} className="v2-button v2-button-secondary" /></div>}</Notice>
  </section>
  {model.progress && <div className="v2-experiment-progress"><ScheduleProgress progress={model.progress} variant="focus" />{model.canCancel && <button className="v2-button v2-button-secondary" disabled={model.cancelling} onClick={() => { if (window.confirm(text.pages_tool_optimize_ScenarioLabSection_052)) void model.cancel() }}>{model.cancelling ? text.pages_tool_optimize_ScenarioLabSection_053 : text.pages_tool_optimize_ScenarioLabSection_051}</button>}</div>}
  {!model.result && !model.progress && <EmptyState title={copy.v2.comparison.emptyTitle}>{copy.v2.comparison.emptyDescription}</EmptyState>}
  {resultInputChanged && <Notice>{ui.previousInput}</Notice>}
  {model.result && <ComparisonResults key={model.job?.id} currentConfig={w.state.activeConfig} result={model.result} goal={model.resultGoal} disabled={w.state.loading || model.loading || !w.queries.userCanEditConfig} onApply={(config) => { w.commands.handleApplyScenarioConfig(config); onConfig() }} />}
  {history && <section className="v2-generation-history" aria-label={ui.historyTitle}>
    <SectionTitle title={ui.historyTitle} description={ui.historyDescription} action={<button type="button" className="v2-button v2-button-secondary" disabled={history.loading || history.refreshing || history.loadingMore} onClick={() => void history.refresh()}>{text.pages_tool_optimize_OptimizationTaskCenter_003}</button>} />
    <Notice error>{history.error}</Notice>
    {history.loading ? <Loading label={text.pages_tool_optimize_OptimizationTaskCenter_004} skeleton="records" /> : <>
      {historyResults.map((job) => <article key={job.id} className="v2-record" aria-current={model.job?.id === job.id ? 'true' : undefined}>
        <div className="v2-record-select"><time dateTime={job.timestamps.finishedAt ?? job.timestamps.submittedAt}>{formatWorkspaceDate(job.timestamps.finishedAt ?? job.timestamps.submittedAt)}</time><strong>{ui.historyResult(formatWorkspaceDate(job.timestamps.submittedAt))}</strong>{!job.resultAvailable && <span>{text.pages_tool_optimize_OptimizationTaskCenter_041}</span>}</div>
        <button type="button" className="v2-text-button" disabled={model.loading || !job.resultAvailable} onClick={() => { if (adopted) rememberDraft(adopted.requestId, null); restoreScenarioComparisonJob(w.queries.profile.id, job.id, true) }}>{text.pages_tool_optimize_OptimizationTaskCenter_037}</button>
      </article>)}
      {historyResults.length === 0 && !history.error && <EmptyState title={ui.historyEmpty} />}
      {history.hasMore && <button type="button" className="v2-button v2-button-secondary" disabled={history.loadingMore || history.refreshing} onClick={() => void history.loadMore()}>{history.loadingMore ? text.pages_tool_optimize_result_history_loading : text.pages_tool_optimize_result_history_load_more}</button>}
    </>}
  </section>}
  </div>
}

function ScenarioPreview({ labels }: { labels: string[] }) {
  return <details className="v2-goal-preview"><summary>{copy.v2.workspaceAssistant.preview(labels.length)}</summary><ol>{labels.map((label, index) => <li key={index}>{label}</li>)}</ol></details>
}

function Factors(props: { factors: ScenarioComparisonFactors; config: LicenseConfig; disabled: boolean; onChange: (next: ScenarioComparisonFactors) => void }) {
  return 'variants' in props.factors
    ? <button type="button" className="v2-text-button" disabled={props.disabled} onClick={() => props.onChange(DEFAULT_FACTORS)}>{ui.manualPlans}</button>
    : <CombinationFactors {...props} factors={props.factors} />
}

function CombinationFactors({ factors, config, disabled, onChange }: { factors: ScenarioCombinationFactors; config: LicenseConfig; disabled: boolean; onChange: (next: ScenarioComparisonFactors) => void }) {
  const [layoutId, setLayoutId] = useState<ScenarioLayout | 'current'>('243')
  const [orundum, setOrundum] = useState(0)
  const [shard, setShard] = useState(0)
  const [gold, setGold] = useState(2)
  const layout = layoutId === 'current' ? { trading: config.trading_stations_count, manufacturing: config.manufacturing_stations_count } : LAYOUTS.find((item) => item.id === layoutId)!
  const fixedPlan = layoutId === 'current' ? getCurrentScenarioProductionPlan(config) : getFixedScenarioProductionPlan(layoutId)
  const draft = fixedPlan ?? buildPlan(layout, Math.min(orundum, layout.trading), Math.min(shard, layout.manufacturing), Math.min(gold, layout.manufacturing - Math.min(shard, layout.manufacturing)))
  const count = factors.layouts.reduce((sum, entry) => sum + (entry.layout === 'current' ? 1 : entry.plans.length), 0)
  const existing = factors.layouts.find((entry) => entry.layout === layoutId)
  const duplicate = existing && (layoutId === 'current' || existing.plans.some((plan) => planKey(plan) === planKey(draft)))
  const hasMaa = factors.maaSchedules.length > 0

  return <fieldset className="v2-experiment-factors" disabled={disabled}>
    <legend className="sr-only">{ui.builderTitle}</legend>
    <section className="v2-production-builder">
      <div className="v2-comparison-section-heading"><h3>{ui.productionPlans}</h3></div>
      <div className="v2-production-workspace">
      <div className="v2-production-draft">
        <div className="v2-production-draft-heading"><h4>{ui.draftPlan}</h4>
        <label className="v2-field"><span>{ui.layout}</span>
          <select className="v2-input" aria-label={ui.layout} value={layoutId} onChange={(event) => setLayoutId(event.target.value as ScenarioLayout | 'current')}>
            <option value="current">{SCENARIO_LAYOUT_LABELS.current}</option>
            {LAYOUTS.map((item) => <option key={item.id} value={item.id}>{SCENARIO_LAYOUT_LABELS[item.id]}</option>)}
          </select>
        </label>
        </div>
        <div className="v2-production-editor">
        <fieldset className="v2-production-allocation" disabled={Boolean(fixedPlan)}><legend>{ui.tradingStations}<small>{ui.stationCount(layout.trading)}</small></legend>
          <div>
            <ProductCount product="Orundum" value={draft.trading.orundum} max={layout.trading} onChange={setOrundum} />
            <ProductCount product="LMD" value={draft.trading.lmd} />
          </div>
        </fieldset>
        <fieldset className="v2-production-allocation" disabled={Boolean(fixedPlan)}><legend>{ui.manufacturingStations}<small>{ui.stationCount(layout.manufacturing)}</small></legend>
          <div>
            <ProductCount product="Originium Shard" value={draft.manufacturing.originiumShard} max={layout.manufacturing} onChange={setShard} />
            <ProductCount product="Pure Gold" value={draft.manufacturing.pureGold} max={layout.manufacturing - draft.manufacturing.originiumShard} onChange={setGold} />
            <ProductCount product="Battle Record" value={draft.manufacturing.battleRecord} />
          </div>
        </fieldset>
      </div>
      <div className="v2-production-add"><p>{layoutId === 'current' ? ui.currentProduction : fixedPlan ? copy.domain.scenario252FixedProduction : ui.allocationHelp}</p>
        <button type="button" className="v2-button v2-button-secondary" disabled={duplicate || count >= SCENARIO_COMPARISON_MAX_ADDITIONAL_CONFIGS} onClick={() => {
          const layouts = factors.layouts.filter((item) => item.layout !== layoutId)
          layouts.push({ layout: layoutId, plans: layoutId === 'current' ? [] : [...(existing?.plans ?? []), draft].sort((a, b) => planKey(a).localeCompare(planKey(b))) })
          onChange({ ...factors, layouts: layouts.sort((a, b) => a.layout.localeCompare(b.layout)) })
        }}><Plus size={16} aria-hidden="true" />{duplicate ? ui.duplicatePlan : count >= SCENARIO_COMPARISON_MAX_ADDITIONAL_CONFIGS ? ui.planLimit : ui.addPlan}</button>
      </div>
      </div>
      <section className="v2-production-selected" aria-label={ui.selectedPlansTitle}>
        <div className="v2-production-selected-heading"><h4>{ui.selectedPlansTitle}</h4><span>{ui.selectedPlans(count, SCENARIO_COMPARISON_MAX_ADDITIONAL_CONFIGS)}</span></div>
        {count === 0 ? <p className="v2-muted">{ui.noPlans}</p> : <ul className="v2-production-plans">
          {factors.layouts.flatMap((entry) => (entry.layout === 'current' ? [getCurrentScenarioProductionPlan(config)] : entry.plans).map((plan) => <li key={`${entry.layout}:${planKey(plan)}`}>
            <div className="v2-production-plan-heading"><b>{SCENARIO_LAYOUT_LABELS[entry.layout]}</b>
            <button type="button" className="v2-icon-button" aria-label={`${text.pages_tool_optimize_scenario_lab_ScenarioFactors_026}${SCENARIO_LAYOUT_LABELS[entry.layout]} ${planLabel(plan)}`} onClick={() => onChange({ ...factors, layouts: factors.layouts.filter((row) => row.layout !== 'current' || entry.layout !== 'current').map((row) => row.layout === entry.layout ? { ...row, plans: row.plans.filter((item) => planKey(item) !== planKey(plan)) } : row).filter((row) => row.layout === 'current' || row.plans.length > 0) })}><X size={16} aria-hidden="true" /></button></div>
            <ProductionSummary plan={plan} />
          </li>))}
        </ul>}
      </section>
      </div>
    </section>
    <section className="v2-experiment-strategies">
    <div className="v2-comparison-section-heading"><h3>{ui.strategiesTitle}</h3><p>{ui.strategiesHelp}</p></div>
    <div className="v2-experiment-options">
      <fieldset><legend>{ui.schedules}<small>{ui.multipleChoice}</small></legend>
        <div className="v2-schedule-choices">
          {SCHEDULES.map((item) => <label className="v2-factor-choice" key={item.id}>
            <input type="checkbox" checked={factors.maaSchedules.includes(item.id)} onChange={() => onChange({ ...factors, maaSchedules: factors.maaSchedules.includes(item.id) ? factors.maaSchedules.filter((id) => id !== item.id) : [...factors.maaSchedules, item.id].sort((a, b) => ['variable', '8x3'].indexOf(a) - ['variable', '8x3'].indexOf(b)) })} />
            <span><strong>{ui.scheduleOptions[item.id].label}</strong><small>{ui.scheduleOptions[item.id].detail}</small></span>
          </label>)}
          <label className="v2-factor-choice"><input type="checkbox" checked={factors.includeRotation} onChange={() => onChange({ ...factors, includeRotation: !factors.includeRotation })} /><span><strong>{ui.scheduleOptions.rotation.label}</strong><small>{ui.scheduleOptions.rotation.detail}</small></span></label>
        </div>
      </fieldset>
      <fieldset disabled={!hasMaa}><legend>{ui.drones}<small>{ui.multipleChoice}</small></legend>
        <div className="v2-drone-choices">
          {[...DRONES, { id: 'off' as const, label: SCENARIO_DRONE_LABELS.off }].map((item) => <label className="v2-factor-choice" key={item.id}>
            <input type="checkbox" checked={factors.droneStrategies.includes(item.id)} onChange={() => onChange({ ...factors, droneStrategies: factors.droneStrategies.includes(item.id) ? factors.droneStrategies.filter((id) => id !== item.id) : [...factors.droneStrategies, item.id] })} />
            <span>{item.label}</span>
          </label>)}
        </div>
        <p className="v2-muted">{hasMaa ? ui.dronesHelp : ui.dronesInactive}</p>
      </fieldset>
    </div>
    </section>
  </fieldset>
}

function ProductCount({ product, value, max = 0, onChange }: { product: string; value: number; max?: number; onChange?: (value: number) => void }) {
  const label = ui.productCount(PRODUCT_LABELS[product])
  return <label className="v2-product-count">
    <span><ProductIcon product={product} size={24} />{PRODUCT_LABELS[product]}</span>
    {onChange ? <select className="v2-input" aria-label={label} value={value} onChange={(event) => onChange(Number(event.target.value))}>
      {Array.from({ length: max + 1 }, (_, i) => <option key={i} value={i}>{ui.stationCount(i)}</option>)}
    </select> : <output aria-label={label}><strong>{ui.stationCount(value)}</strong><small>{ui.automatic}</small></output>}
  </label>
}

function ProductionSummary({ plan }: { plan: ScenarioProductionPlan }) {
  return <dl className="v2-production-summary">{([
    [ui.tradingStations, [['LMD', plan.trading.lmd], ['Orundum', plan.trading.orundum]]],
    [ui.manufacturingStations, [['Pure Gold', plan.manufacturing.pureGold], ['Battle Record', plan.manufacturing.battleRecord], ['Originium Shard', plan.manufacturing.originiumShard]]],
  ] as const).map(([station, products]) => <div key={station}><dt>{station}</dt><dd>{products.filter(([, count]) => count > 0).map(([product, count]) => <span key={product}><ProductIcon product={product} size={20} />{PRODUCT_LABELS[product]}<b>×{count}</b></span>)}</dd></div>)}</dl>
}

function ComparisonPreview({ baseline }: { baseline: string }) {
  const { features } = useSiteFeatures()
  const preview = ui.preview
  return <div className="v2-comparison-preview">
    <SectionTitle title={preview.title} description={preview.description} action={<span className="v2-comparison-preview-badge"><LockKeyhole size={14} aria-hidden="true" />{preview.readonly}</span>} />
    <div className="v2-comparison-preview-panel">
      <section className="v2-comparison-preview-settings" aria-label={ui.builderTitle}>
        <h3>{ui.builderTitle}</h3>
        <fieldset disabled className="v2-preview-fields">
          <legend className="sr-only">{text.paid_preview.readonly}</legend>
          <label className="v2-field"><span>{text.paid_preview.baseline}</span><input className="v2-input" value={baseline} readOnly /><small>{preview.baselineHelp}</small></label>
          <label className="v2-field"><span>{text.paid_preview.alternative}</span><select className="v2-input"><option>{text.paid_preview.add}</option></select><small>{preview.alternativeHelp}</small></label>
          <div className="v2-comparison-preview-run"><button type="button" className="v2-button v2-button-secondary"><LockKeyhole size={16} aria-hidden="true" />{ui.run}</button><small>{preview.runHelp}</small></div>
        </fieldset>
      </section>
      <section className="v2-comparison-preview-results" aria-label={ui.results}>
        <div className="v2-comparison-preview-results-heading"><h3>{ui.results}</h3><span>{preview.pending}</span></div>
        <dl className="v2-comparison-preview-metrics">
          <div><dt><ChartNoAxesCombined size={18} aria-hidden="true" />{preview.income}</dt><dd>—</dd><dd>{preview.incomeHelp}</dd></div>
          <div><dt><Clock3 size={18} aria-hidden="true" />{preview.operations}</dt><dd>—</dd><dd>{preview.operationsHelp}</dd></div>
        </dl>
        <div className="v2-comparison-preview-tradeoff"><TradeoffIcon size={20} aria-hidden="true" /><div><h4>{preview.tradeoff}</h4><p>{preview.tradeoffHelp}</p></div></div>
      </section>
    </div>
    <div className="v2-comparison-preview-entitlement">
      <div><strong>{preview.entitlement}</strong><span className="v2-comparison-preview-badge">{text.paid_preview.advanced}</span><p>{text.paid_preview.quotas(productPolicies.metered_billing.scenario_quotas.month, productPolicies.metered_billing.scenario_quotas.half_year, productPolicies.metered_billing.scenario_quotas.year)}</p></div>
      {features.pricing && <Link className="v2-button v2-button-primary" to="/pricing">{text.paid_preview.compare}<ArrowRight size={16} aria-hidden="true" /></Link>}
    </div>
  </div>
}
