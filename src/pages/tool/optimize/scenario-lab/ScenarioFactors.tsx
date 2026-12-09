import { useState } from 'react'
import type {
  ScenarioComparisonFactors,
  ScenarioCombinationFactors,
  ScenarioDroneStrategy,
  ScenarioLayout,
  ScenarioMaaSchedule,
  ScenarioProductionPlan,
} from '../../../../lib/scenario-comparison'
import { getFixedScenarioProductionPlan, SCENARIO_COMPARISON_MAX_ADDITIONAL_CONFIGS, SCENARIO_LAYOUT_LABELS } from '../../../../lib/scenario-comparison'
import { copy } from '../../../../copy/index'


export const LAYOUTS: Array<{ id: ScenarioLayout; trading: number; manufacturing: number }> = [
  { id: '153', trading: 1, manufacturing: 5 },
  { id: '243', trading: 2, manufacturing: 4 },
  { id: '252', trading: 2, manufacturing: 5 },
  { id: '252-1', trading: 2, manufacturing: 5 },
  { id: '252-full', trading: 2, manufacturing: 5 },
  { id: '333', trading: 3, manufacturing: 3 },
]

export const SCHEDULES: Array<{ id: ScenarioMaaSchedule; label: string }> = [
  { id: 'variable', label: copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_001 },
  { id: '8x3', label: copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_002 },
]

export const DRONES: Array<{ id: ScenarioDroneStrategy; label: string }> = [
  { id: 'auto', label: copy.common.droneAutoEfficiency },
  { id: 'inventory_balance', label: copy.common.droneAutoInventoryBalance },
  { id: 'lmd', label: copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_006 },
  { id: 'orundum', label: copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_007 },
  { id: 'pure_gold', label: copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_008 },
  { id: 'battle_record', label: copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_009 },
  { id: 'originium_shard', label: copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_010 },
]

export default function ScenarioFactors({
  factors,
  disabled,
  onChange,
}: {
  factors: ScenarioCombinationFactors;
  disabled: boolean;
  onChange: (next: ScenarioComparisonFactors) => void;
}) {
  const additionalConfigCount = factors.layouts.reduce((sum, entry) => sum + entry.plans.length, 0)
  const toggleSchedule = (value: ScenarioMaaSchedule) => {
    const selected = factors.maaSchedules.includes(value)
    onChange({
      ...factors,
      maaSchedules: selected
        ? factors.maaSchedules.filter((item) => item !== value)
        : [...factors.maaSchedules, value].sort(scheduleOrder),
    })
  }

  const toggleDrone = (value: ScenarioDroneStrategy) => {
    const selected = factors.droneStrategies.includes(value)
    onChange({
      ...factors,
      droneStrategies: selected
        ? factors.droneStrategies.filter((item) => item !== value)
        : [...factors.droneStrategies, value],
    })
  }

  const updatePlans = (layout: ScenarioLayout, plans: ScenarioProductionPlan[]) => {
    const layouts = factors.layouts.filter((item) => item.layout !== layout)
    if (plans.length > 0) layouts.push({ layout, plans: [...plans].sort((left, right) => planKey(left).localeCompare(planKey(right))) })
    onChange({ ...factors, layouts: layouts.sort((left, right) => left.layout.localeCompare(right.layout)) })
  }

  return (
    <fieldset disabled={disabled} className="space-y-5">
      <legend className="sr-only">{copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_011}</legend>
      <div>
        <h3 className="text-sm font-semibold text-ink-primary">{copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_012}</h3>
        <p className="mt-1 text-xs leading-5 text-ink-muted">{copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_013}</p>
        <p className="mt-1 text-xs leading-5 text-ink-secondary">{copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_033(additionalConfigCount, SCENARIO_COMPARISON_MAX_ADDITIONAL_CONFIGS)}</p>
        <div
          data-testid="scenario-layout-grid"
          className="workspace-scenario-layouts mt-3 grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-3"
        >
          {LAYOUTS.map((layout) => (
            <LayoutPlanEditor
              key={layout.id}
              layout={layout}
              plans={factors.layouts.find((item) => item.layout === layout.id)?.plans ?? []}
              canAdd={additionalConfigCount < SCENARIO_COMPARISON_MAX_ADDITIONAL_CONFIGS}
              onChange={(plans) => updatePlans(layout.id, plans)}
            />
          ))}
        </div>
      </div>

      <div className="workspace-scenario-options grid gap-5 xl:grid-cols-2">
        <div>
          <h3 className="text-sm font-semibold text-ink-primary">{copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_014}</h3>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {SCHEDULES.map((schedule) => (
              <CheckOption
                key={schedule.id}
                id={`shift-${schedule.id}`}
                checked={factors.maaSchedules.includes(schedule.id)}
                onChange={() => toggleSchedule(schedule.id)}
              >
                {schedule.label}
              </CheckOption>
            ))}
            <CheckOption
              id="shift-rotation"
              checked={factors.includeRotation}
              onChange={() => onChange({ ...factors, includeRotation: !factors.includeRotation })}
            >
              {copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_015}</CheckOption>
          </div>
          <p className="mt-2 text-xs leading-5 text-ink-muted">{copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_016}</p>
        </div>

        <div>
          <h3 className="text-sm font-semibold text-ink-primary">{copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_017}</h3>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {DRONES.map((drone) => (
              <CheckOption
                key={drone.id}
                id={`drone-${drone.id}`}
                checked={factors.droneStrategies.includes(drone.id)}
                onChange={() => toggleDrone(drone.id)}
              >
                {drone.label}
              </CheckOption>
            ))}
          </div>
          <p className="mt-2 text-xs leading-5 text-ink-muted">{copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_018}</p>
        </div>
      </div>
    </fieldset>
  )
}

function LayoutPlanEditor({
  layout,
  plans,
  canAdd,
  onChange,
}: {
  layout: { id: ScenarioLayout; trading: number; manufacturing: number };
  plans: ScenarioProductionPlan[];
  canAdd: boolean;
  onChange: (plans: ScenarioProductionPlan[]) => void;
}) {
  const [orundum, setOrundum] = useState(0)
  const [originiumShard, setOriginiumShard] = useState(0)
  const [pureGold, setPureGold] = useState(Math.min(2, layout.manufacturing))
  const maxPureGold = layout.manufacturing - originiumShard
  const boundedPureGold = Math.min(pureGold, maxPureGold)
  const fixedPlan = getFixedScenarioProductionPlan(layout.id)
  const draft = fixedPlan ?? buildPlan(layout, orundum, originiumShard, boundedPureGold)
  const duplicate = plans.some((plan) => samePlan(plan, draft))

  return (
    <section className="workspace-scenario-layout tool-inset min-w-0 p-3" aria-labelledby={`layout-${layout.id}-title`}>
      <div className="flex items-center justify-between gap-2">
        <h4 id={`layout-${layout.id}-title`} className="text-sm font-semibold text-ink-primary">{SCENARIO_LAYOUT_LABELS[layout.id]}</h4>
        <span className="tool-status tabular-nums">{copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_019}{plans.length}</span>
      </div>
      <fieldset disabled={Boolean(fixedPlan)} className="workspace-scenario-fields mt-3 grid gap-3">
        <SelectField
          id={`layout-${layout.id}-orundum`}
          label={copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_020}
          value={draft.trading.orundum}
          max={layout.trading}
          onChange={setOrundum}
        />
        <SelectField
          id={`layout-${layout.id}-shard`}
          label={copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_021}
          value={draft.manufacturing.originiumShard}
          max={layout.manufacturing}
          onChange={(value) => {
            setOriginiumShard(value)
            setPureGold((current) => Math.min(current, layout.manufacturing - value))
          }}
        />
        <SelectField
          id={`layout-${layout.id}-gold`}
          label={copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_022}
          value={draft.manufacturing.pureGold}
          max={maxPureGold}
          onChange={setPureGold}
        />
      </fieldset>
      {fixedPlan && <p className="mt-3 text-xs leading-5 text-ink-muted">{copy.domain.scenario252FixedProduction}</p>}
      <p className="mt-3 text-xs leading-5 text-ink-secondary">{planLabel(draft)}</p>
      <button
        type="button"
        disabled={duplicate || !canAdd}
        onClick={() => onChange([...plans, draft])}
        className="tool-secondary-action mt-3 w-full"
      >
        {duplicate ? copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_023 : !canAdd ? copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_034(SCENARIO_COMPARISON_MAX_ADDITIONAL_CONFIGS) : copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_024}
      </button>
      {plans.length > 0 && (
        <ul className="mt-3 space-y-2" aria-label={`${SCENARIO_LAYOUT_LABELS[layout.id]}${copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_025}`}>
          {plans.map((plan) => (
            <li key={planKey(plan)} className="tool-inset flex min-h-11 items-center gap-2 px-3 py-2">
              <span className="min-w-0 flex-1 text-xs leading-5 text-ink-secondary">{planLabel(plan)}</span>
              <button
                type="button"
                onClick={() => onChange(plans.filter((item) => !samePlan(item, plan)))}
                aria-label={`${copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_026}${SCENARIO_LAYOUT_LABELS[layout.id]} ${planLabel(plan)}`}
                className="tool-secondary-action min-h-11 shrink-0 border-error/40 bg-error/10 px-3 text-xs text-error hover:border-error/60 hover:bg-error/15 hover:text-error"
              >
                {copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_027}</button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function SelectField({
  id,
  label,
  value,
  max,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  max: number;
  onChange: (value: number) => void;
}) {
  return (
    <label htmlFor={id} className="grid grid-cols-[minmax(0,1fr)_4rem] items-center gap-2 text-xs text-ink-secondary">
      <span>{label}</span>
      <select
        id={id}
        value={value}
        onChange={(event) => onChange(Number(event.currentTarget.value))}
        className="tool-field tabular-nums"
      >
        {Array.from({ length: max + 1 }, (_, item) => <option key={item} value={item}>{item}</option>)}
      </select>
    </label>
  )
}

function CheckOption({ id, checked, onChange, children }: { id: string; checked: boolean; onChange: () => void; children: React.ReactNode }) {
  return (
    <label htmlFor={id} className={`tool-inset flex min-h-11 cursor-pointer items-center gap-2 px-3 text-sm transition-colors duration-150 ${checked ? 'border-brand-500/55 bg-brand-500/10 text-ink-primary' : 'text-ink-secondary hover:bg-surface-2'}`}>
      <input id={id} type="checkbox" checked={checked} onChange={onChange} className="h-4 w-4 accent-brand-500" />
      {children}
    </label>
  )
}

export function buildPlan(
  layout: { trading: number; manufacturing: number },
  orundum: number,
  originiumShard: number,
  pureGold: number,
): ScenarioProductionPlan {
  return {
    trading: { lmd: layout.trading - orundum, orundum },
    manufacturing: {
      pureGold,
      battleRecord: layout.manufacturing - originiumShard - pureGold,
      originiumShard,
    },
  }
}

export function planLabel(plan: ScenarioProductionPlan): string {
  return `${copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_028}${plan.trading.lmd}${copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_029}${plan.trading.orundum}${copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_030}${plan.manufacturing.pureGold}${copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_031}${plan.manufacturing.battleRecord}${copy.optimize.pages_tool_optimize_scenario_lab_ScenarioFactors_032}${plan.manufacturing.originiumShard}`
}

export function planKey(plan: ScenarioProductionPlan): string {
  return `${plan.trading.lmd}-${plan.trading.orundum}-${plan.manufacturing.pureGold}-${plan.manufacturing.battleRecord}-${plan.manufacturing.originiumShard}`
}

function samePlan(left: ScenarioProductionPlan, right: ScenarioProductionPlan): boolean {
  return planKey(left) === planKey(right)
}

function scheduleOrder(left: ScenarioMaaSchedule, right: ScenarioMaaSchedule): number {
  return ['variable', '8x3'].indexOf(left) - ['variable', '8x3'].indexOf(right)
}
