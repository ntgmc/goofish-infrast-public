import { type Ref, useEffect, useId, useImperativeHandle, useRef, useState } from 'react'
import { DormitoryIcon as BedDouble, ManufactureIcon as Factory, FiammettaIcon as Flame, TradingStationIcon as Store, PowerPlantIcon as Zap, DroneIcon, SelectedIcon as Check, ConfigIcon, NextIcon as ArrowRight, ExpandIcon as ChevronDown, ErrorIcon, ServiceOverloadedIcon, SuccessIcon, FacilitiesIcon, InventoryIcon, RecyclingStationIcon } from './icons'
import { Tabs } from './ui/tabs'
import { useInterfaceVersion } from '../lib/theme'
import {
  CONFIG_PRESETS,
  allowsInventoryProductRebalance,
  get252Products,
  getRightFull252Variant,
  set252Products,
  isFullBlood252Config,
  isFiammettaShiftHoursSupported,
  isValidShiftHours,
  isVariableShiftScheduleEnabled,
  normalizeConfig,
  normalizeDroneAutoStrategy,
  normalizeDormitoryRule,
  normalizeScheduleMode,
  parseShiftHours,
  presetMatches,
  resolveConfigLayout,
  validateConfig,
} from '../lib/config'
import { hasConfirmedFacilityLayout, MANUFACTURING_PRODUCTS, sklandFacilityConfigSchema, TRADING_PRODUCTS } from '../lib/facility-layout'
import { apiJson } from '../lib/api-client'
import SklandIcon from './SklandIcon'
import { BASE_DAILY_SANITY_BUDGET, MONTHLY_CARD_DAILY_SANITY_BONUS, normalizeOrundumPlanning } from '../lib/orundum-economy'
import type { IntermediateProduct, LicenseConfig, PermissionMode } from '../lib/types'
import { useSiteFeatures } from '../lib/site-feature-context'
import { copy } from '../copy/index'
import InputNumber from './InputNumber'
import FacilityLayoutEditor from './FacilityLayoutEditor'
import ProductIcon from './ProductIcon'
import { Switch } from './ui/switch'
import './ConfigEditor.css'

const text = copy.v2.configEditor
const STATION_ICONS = { trading: Store, manufacturing: Factory }
const PRODUCT_LABELS: Record<string, string> = {
  LMD: copy.common.components_ConfigEditor_001,
  Orundum: copy.common.components_ConfigEditor_002,
  'Pure Gold': copy.common.components_ConfigEditor_003,
  'Battle Record': copy.common.components_ConfigEditor_004,
  'Originium Shard': copy.common.components_ConfigEditor_005,
}
const SCHEDULE_MODE_LABELS = {
  maa: copy.common.components_ConfigEditor_006,
  rotation: copy.common.components_ConfigEditor_007,
}
const DORMITORY_RULE_LABELS = {
  fixed: copy.common.components_ConfigEditor_009,
  maa_autofill: copy.common.components_ConfigEditor_010,
  maa_pure_autofill: copy.common.components_ConfigEditor_097,
}
const SHIFT_SCHEDULE_OPTIONS = [
  { id: '8x3', label: copy.common.components_ConfigEditor_087, hours: [8, 8, 8] },
  { id: '12x3', label: copy.common.components_ConfigEditor_088, hours: [12, 12, 12] },
  { id: '24x3', label: copy.common.components_ConfigEditor_089, hours: [24, 24, 24] },
  { id: 'variable', label: copy.common.components_ConfigEditor_090 },
  { id: 'custom', label: copy.common.components_ConfigEditor_091 },
] as const
const PERMISSION_LABELS: Record<PermissionMode, string> = {
  recommended: copy.common.components_ConfigEditor_011,
  growth: copy.common.components_ConfigEditor_012,
  advanced: copy.common.components_ConfigEditor_013,
  metered_advanced: copy.metered.permission_label,
  ultimate: copy.common.components_ConfigEditor_014,
  admin: copy.common.components_ConfigEditor_015,
}
const PRESET_GROUPS = [
  { label: copy.common.components_ConfigEditor_110, presets: [
    ['243', copy.common.components_ConfigEditor_030, 'balanced', ['Pure Gold', 'Battle Record']],
    ['333-lmd', copy.common.components_ConfigEditor_107, 'gold', ['LMD']],
  ] },
  { label: text.orundum, presets: [
    ['243-1', copy.common.components_ConfigEditor_031, 'orundum', ['Orundum']],
    ['333', copy.common.components_ConfigEditor_032, 'orundum', ['Orundum']],
  ] },
  { label: copy.common.components_ConfigEditor_111, presets: [
    ['252-1', CONFIG_PRESETS['252-1'].desc, 'balanced', ['Pure Gold', 'Battle Record']],
    ['252', CONFIG_PRESETS['252'].desc, 'balanced', ['Pure Gold', 'Battle Record']],
    ['252-full', copy.common.components_ConfigEditor_108, 'balanced', ['Pure Gold', 'Battle Record']],
  ] },
] as const

function applyCounts(config: LicenseConfig): void {
  const variant = getRightFull252Variant(config)
  config.layout = resolveConfigLayout(config)
  if (config.station_products || config.desc === copy.v2.configCustomPreset) return
  config.desc = isFullBlood252Config(config)
    ? copy.common.components_ConfigEditor_108
    : variant
      ? CONFIG_PRESETS[variant].desc
      : `${config.layout}${copy.common.components_ConfigEditor_019}`
}

function normalizeIntermediateInventory(value: LicenseConfig['intermediate_inventory']): Record<IntermediateProduct, number> & { LMD?: number } {
  const next: Record<IntermediateProduct, number> & { LMD?: number } = {
    'Originium Shard': 0, 'Pure Gold': 0, 'Orirock Cube': 0,
    ...(value?.LMD !== undefined ? { LMD: 0 } : {}),
  }
  for (const product of Object.keys(next) as Array<IntermediateProduct | 'LMD'>) {
    const count = Number(value?.[product])
    next[product] = Number.isFinite(count) ? Math.max(0, Math.round(count * 100) / 100) : 0
  }
  return next
}

function bindAutoDrones(config: LicenseConfig): void {
  config.drones = {
    ...config.drones,
    enable: true,
    auto: true,
    auto_strategy: normalizeDroneAutoStrategy(config.drones?.auto_strategy),
    order: config.drones?.order ?? 'pre',
    targets: Array.isArray(config.drones?.targets) ? config.drones.targets : [],
  }
  delete config.drones.auto_target_product
}

interface ConfigEditorProps {
  profileId?: string
  sklandActions?: React.ReactNode
  sklandAuthorizationMessage?: { title: string; detail: string }
  onSklandError?: (error: unknown) => void
  config: LicenseConfig
  canEdit: boolean
  readOnly?: boolean
  readOnlyMessage?: string
  canEditIntermediateInventory?: boolean
  canSelectPreset?: boolean
  canEditFixedShiftHours?: boolean
  showOrundumPreference?: boolean
  changed?: boolean
  permission?: PermissionMode
  validation: { ok: true } | { ok: false; message: string }
  onUpdate: (mutate: (config: LicenseConfig) => void) => void
  note?: string
  embedded?: boolean
  hideHeader?: boolean
  hidePresetActions?: boolean
  hideValidation?: boolean
  guideSklandImport?: boolean
  reviewLayoutRef?: Ref<() => void>
}

export default function ConfigEditor({
  profileId, sklandActions, sklandAuthorizationMessage, onSklandError, config, canEdit, readOnly = false, readOnlyMessage = copy.common.configGenerationReadOnly, canEditIntermediateInventory,
  canSelectPreset = false, canEditFixedShiftHours = false, showOrundumPreference = false, changed = false, permission,
  validation, onUpdate, note, embedded = false, hideHeader = false,
  hidePresetActions = false, hideValidation = false, guideSklandImport = false, reviewLayoutRef,
}: ConfigEditorProps) {
  const version = useInterfaceVersion()
  const modern = version !== '2.5'
  const [section, setSection] = useState('common')
  const [presetsOpen, setPresetsOpen] = useState(false)
  const [reviewedOrundumKey, setReviewedOrundumKey] = useState('')
  const [importing, setImporting] = useState(false)
  const [importFeedback, setImportFeedback] = useState<{ kind: 'imported'; previousDataTime?: string } | { kind: 'error'; message: string } | null>(null)
  const importRequest = useRef<AbortController | null>(null)
  useEffect(() => {
    setImporting(false)
    setImportFeedback(null)
    return () => importRequest.current?.abort()
  }, [profileId, readOnly, sklandAuthorizationMessage])
  const roomsTabRef = useRef<HTMLButtonElement>(null)
  const roomsPanelRef = useRef<HTMLDivElement>(null)
  const confirmLayoutRef = useRef<HTMLButtonElement>(null)
  const orundumTabRef = useRef<HTMLButtonElement>(null)
  const executionHeadingRef = useRef<HTMLHeadingElement>(null)
  const executionReviewRef = useRef<HTMLDivElement>(null)
  const canUseIntermediateInventory = canEdit || Boolean(canEditIntermediateInventory)
  const supported252 = getRightFull252Variant(config) !== null || isFullBlood252Config(config)
  const needsLayout = !hasConfirmedFacilityLayout(config)
  const tradingProducts = [...new Set([...TRADING_PRODUCTS, ...Object.keys(config.product_requirements.trading_stations)])]
  const manufacturingProducts = [...new Set([...MANUFACTURING_PRODUCTS, ...Object.keys(config.product_requirements.manufacturing_stations)])]
  const rotationMode = normalizeScheduleMode(config.schedule_mode) === 'rotation'
  const variableShiftMode = isVariableShiftScheduleEnabled(config)
  const dormitoryRule = normalizeDormitoryRule(config.dormitory_rule)
  const fiammettaSupported = !variableShiftMode && isFiammettaShiftHoursSupported(config.shift_hours)
  const fiammettaInterval = fiammettaSupported
    ? `${Math.max(...(parseShiftHours(config.shift_hours) ?? [8]))}${copy.common.components_ConfigEditor_099}`
    : copy.common.components_ConfigEditor_100
  const inventory = normalizeIntermediateInventory(config.intermediate_inventory)
  const orundumPlanning = normalizeOrundumPlanning(config)
  const showOrundum = (config.product_requirements.trading_stations.Orundum ?? 0) > 0
    || (config.product_requirements.manufacturing_stations['Originium Shard'] ?? 0) > 0
  const presetId = config.desc === copy.v2.configCustomPreset ? '' : Object.keys(CONFIG_PRESETS).find((id) => presetMatches(config, CONFIG_PRESETS[id])) ?? ''
  const presetLabel = config.station_products ? config.desc : presetId ? CONFIG_PRESETS[presetId].desc : copy.v2.configCustomPreset
  const activeSection = section === 'orundum' && !showOrundum ? 'common' : section
  const orundumKey = JSON.stringify([profileId, config.product_requirements])
  const rebalanceInventory = allowsInventoryProductRebalance(config, canEdit)

  const update = (mutate: (next: LicenseConfig) => void) => {
    if (!readOnly) onUpdate(mutate)
  }
  useImperativeHandle(reviewLayoutRef, () => () => {
    setSection('rooms')
    requestAnimationFrame(() => {
      const button = confirmLayoutRef.current
      if (!button || roomsTabRef.current?.getAttribute('aria-selected') !== 'true') return
      button.focus({ preventScroll: true })
      if (button.getClientRects().length) button.scrollIntoView({ block: 'center', behavior: 'instant' })
    })
  })
  const showRooms = () => {
    setSection('rooms')
    requestAnimationFrame(() => {
      const tab = roomsTabRef.current
      if (tab?.getAttribute('aria-selected') !== 'true') return
      tab.focus({ preventScroll: true })
      const panel = roomsPanelRef.current
      if (guideSklandImport && panel?.getClientRects().length) panel.scrollIntoView({ block: 'start', behavior: 'instant' })
    })
  }
  const showOrundumInventory = () => {
    setSection('orundum')
    setReviewedOrundumKey(orundumKey)
    requestAnimationFrame(() => {
      const tab = orundumTabRef.current
      if (tab?.getAttribute('aria-selected') === 'true') tab.focus()
    })
  }
  const showExecution = () => {
    setSection('common')
    requestAnimationFrame(() => {
      const heading = executionHeadingRef.current
      if (!heading?.getClientRects().length) return
      heading.focus({ preventScroll: true })
      executionReviewRef.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' })
    })
  }
  const importSklandConfig = async () => {
    if (!profileId || readOnly || importRequest.current) return
    const controller = new AbortController()
    importRequest.current = controller
    setImporting(true)
    setImportFeedback(null)
    try {
      const response = await apiJson<{ configuration: unknown; configuration_error?: string; fetched_at: string; refresh_warning?: string }>('/api/user/skland/facilities', {
        method: 'POST', json: { profile_id: profileId }, signal: controller.signal, timeoutMs: 90_000, fallbackMessage: copy.common.facilityLayoutReadFailed,
      })
      if (controller.signal.aborted) return
      if (!response.configuration) throw new Error(response.configuration_error || copy.common.facilityLayoutReadFailed)
      const parsed = sklandFacilityConfigSchema.safeParse(response.configuration)
      if (!parsed.success) throw new Error(copy.common.facilityLayoutReadFailed)
      const imported = parsed.data
      if (!canEdit && !presetMatches(config, imported)) throw new Error(copy.skland.configPresetRequired)
      const applyImport = (next: LicenseConfig) => {
        delete next.trading_station_levels
        delete next.manufacturing_station_levels
        delete next.facility_layout
        delete next.station_products
        Object.assign(next, imported)
        if (imported.station_products) set252Products(next, imported.station_products)
      }
      const merged = { ...config }
      applyImport(merged)
      const validation = validateConfig(merged)
      if (!validation.ok) throw new Error(validation.message)
      update(applyImport)
      setImportFeedback({ kind: 'imported', previousDataTime: response.refresh_warning ? new Date(response.fetched_at).toLocaleString('zh-CN') : undefined })
      if (!guideSklandImport) showRooms()
    } catch (error) {
      if (!controller.signal.aborted) {
        onSklandError?.(error)
        setImportFeedback({ kind: 'error', message: error instanceof Error ? error.message : copy.common.facilityLayoutReadFailed })
      }
    } finally {
      if (importRequest.current === controller) importRequest.current = null
      if (!controller.signal.aborted) setImporting(false)
    }
  }
  const applyPreset = (id: string) => {
    const preset = CONFIG_PRESETS[id]
    if (!preset) return
    if (guideSklandImport) setImportFeedback(null)
    setReviewedOrundumKey('')
    update((next) => {
      const stock = normalizeIntermediateInventory(next.intermediate_inventory)
      if (next.station_products) {
        delete next.allow_product_rebalance
        delete next.auto_balance_source
      }
      const autoBalanceEnabled = next.allow_product_rebalance !== undefined
        || next.auto_balance_source === 'intermediate_inventory' || next.auto_balance_source === 'limited_config'
      const droneStrategy = normalizeDroneAutoStrategy(next.drones?.auto_strategy)
      const normalized = normalizeConfig(preset)
      normalized.drones!.auto_strategy = droneStrategy
      delete next.trading_station_levels
      delete next.manufacturing_station_levels
      delete next.facility_layout
      delete next.station_products
      delete next.optimization_mode
      delete next.optimizer_search
      Object.assign(next, normalized)
      next.intermediate_inventory = stock
      if (autoBalanceEnabled) {
        next.auto_balance_source = 'intermediate_inventory'
        bindAutoDrones(next)
      }
    })
  }
  const setStationCounts = (trading: number, manufacturing: number) => update((next) => {
    next.trading_stations_count = trading
    next.manufacturing_stations_count = manufacturing
    delete next.trading_station_levels
    delete next.manufacturing_station_levels
    delete next.facility_layout
    next.product_requirements.trading_stations = fitProductCounts(next.product_requirements.trading_stations, tradingProducts, trading, 'LMD')
    next.product_requirements.manufacturing_stations = fitProductCounts(next.product_requirements.manufacturing_stations, manufacturingProducts, manufacturing, 'Pure Gold')
    applyCounts(next)
  })
  const updateInventory = (product: IntermediateProduct | 'LMD', value: number) => update((next) => {
    next.intermediate_inventory = { ...normalizeIntermediateInventory(next.intermediate_inventory), [product]: Number.isFinite(value) ? Math.max(0, value) : 0 }
    next.allow_product_rebalance = allowsInventoryProductRebalance(next, canEdit)
    next.auto_balance_source = next.station_products ? 'limited_config' : 'intermediate_inventory'
    bindAutoDrones(next)
    applyCounts(next)
  })
  const changeHours = (hours: number[]) => update((next) => {
    next.schedule_mode = 'maa'
    next.shift_hours = hours
    if (!isFiammettaShiftHoursSupported(hours)) next.Fiammetta = { ...(next.Fiammetta ?? {}), enable: false }
    next.variable_shift_schedule = { ...next.variable_shift_schedule, enable: false, enabled: false }
    applyCounts(next)
  })

  const imported = importFeedback?.kind === 'imported' ? importFeedback : null
  const importError = importFeedback?.kind === 'error' ? importFeedback.message : null
  const previousDataTime = imported?.previousDataTime
  const review = copy.skland.configReview
  const ImportIcon = importError ? ErrorIcon : previousDataTime ? ServiceOverloadedIcon : imported ? SuccessIcon : SklandIcon
  const importTitle = importError ? review.failed : previousDataTime ? review.previousTitle : imported ? review.success : review.title
  const importDetail = previousDataTime ? review.previousData(previousDataTime) : imported ? null : importError ?? review.importHelp
  const importMessageId = useId()

  return (
    <Tabs.Root value={activeSection} onValueChange={(value) => {
      setSection(value)
      if (modern) roomsTabRef.current?.closest('.v2-drawer-body')?.scrollTo?.({ top: 0 })
      if (value === 'orundum') setReviewedOrundumKey(orundumKey)
    }} className={`config-editor min-w-0 ${embedded ? '' : 'tool-panel p-5 sm:p-6'}`}>
      {!hideHeader && <header className="config-editor-header">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-lg font-semibold text-ink-primary">{copy.common.components_ConfigEditor_021}</h2>
          {changed && <span className="tool-status tool-status--warning">{copy.common.components_ConfigEditor_022}</span>}
        </div>
        <p>{note ?? (canEdit ? copy.common.components_ConfigEditor_023
          : canUseIntermediateInventory
            ? `${copy.common.components_ConfigEditor_024}${permission ? PERMISSION_LABELS[permission] : copy.common.components_ConfigEditor_026}${copy.common.components_ConfigEditor_025}`
            : `${copy.common.components_ConfigEditor_027}${permission ? PERMISSION_LABELS[permission] : copy.common.components_ConfigEditor_029}${copy.common.components_ConfigEditor_028}`)}</p>
      </header>}
      {hideHeader && note && <p className="config-help">{note}</p>}
      {readOnly && <p className="tool-alert tool-alert--info" role="status">{readOnlyMessage}</p>}
      <Tabs.List className="config-task-tabs" aria-label={text.navigation}>
        <Tabs.Trigger value="common">{modern && <ConfigIcon size={17} aria-hidden="true" />}{text.common}</Tabs.Trigger>
        <Tabs.Trigger ref={roomsTabRef} value="rooms">{modern && <FacilitiesIcon size={17} aria-hidden="true" />}{text.rooms}{needsLayout && <span className="config-task-pending" aria-label={text.needsLayout} />}</Tabs.Trigger>
        <Tabs.Trigger value="inventory">{modern && <InventoryIcon size={17} aria-hidden="true" />}{text.inventory}</Tabs.Trigger>
        {showOrundum && <Tabs.Trigger ref={orundumTabRef} value="orundum">{modern && <ProductIcon product="Orundum" size={17} />}{text.orundum}{reviewedOrundumKey !== orundumKey && <span className="config-task-pending config-task-pending--orundum" aria-label={text.needsOrundumReview} />}</Tabs.Trigger>}
        <Tabs.Trigger value="strategy">{modern && <DroneIcon size={17} aria-hidden="true" />}{text.strategy}</Tabs.Trigger>
      </Tabs.List>
      {profileId && <div className={guideSklandImport ? 'config-skland-import' : 'config-field mt-4'}>
        {guideSklandImport && <div id={importMessageId} role="status" aria-atomic="true" className="config-skland-feedback"
          data-kind={importError ? 'error' : previousDataTime ? 'previous' : imported ? 'success' : undefined}>
          <ImportIcon size={20} aria-hidden="true" />
          <div>
            <strong>{sklandAuthorizationMessage?.title ?? importTitle}</strong>
            {(sklandAuthorizationMessage || importDetail) && <p>{sklandAuthorizationMessage?.detail ?? importDetail}</p>}
            {importError && <p>{review.retained}</p>}
          </div>
        </div>}
        <div className="config-skland-actions">
          {sklandActions}
          {!sklandAuthorizationMessage && <button type="button" className="tool-secondary-action min-h-11 px-4 config-skland-trigger" disabled={readOnly || (!guideSklandImport && importing)}
            aria-busy={importing} aria-disabled={guideSklandImport && importing ? true : undefined} aria-describedby={guideSklandImport ? importMessageId : undefined}
            onClick={() => void importSklandConfig()}>{!guideSklandImport && <SklandIcon />}{importing ? copy.skland.importingConfig : guideSklandImport && importError ? review.retry : guideSklandImport && imported ? text.reimportConfig : copy.skland.importConfig}</button>}
          {guideSklandImport && imported && <button type="button" className="tool-secondary-action" onClick={showExecution}>{review.reviewExecution}<ArrowRight size={16} aria-hidden="true" /></button>}
        </div>
        {!guideSklandImport && <p className="config-help">{copy.skland.importConfigHelp}</p>}
      </div>}
      {!guideSklandImport && sklandAuthorizationMessage && <p role="status" className="config-help">{sklandAuthorizationMessage.detail}</p>}
      {!guideSklandImport && !sklandAuthorizationMessage && (importError || imported) && <p role="status" className="tool-alert mt-3">{importError ?? (imported?.previousDataTime ? copy.skland.configWarning(imported.previousDataTime) : copy.skland.importConfigSuccess)}</p>}
      <fieldset disabled={readOnly || importing} aria-busy={importing} className="config-editor-fields" aria-label={copy.common.components_ConfigEditor_021}>
        <Tabs.Content value="common" forceMount hidden={activeSection !== 'common'} className="config-task-panel config-task-panel--common">
          <h3 className="sr-only">{text.commonTitle}</h3>
          {!hidePresetActions && <section className="config-field config-preset-section" data-tour-target="config-preset-actions" aria-label={copy.v2.configPreset}>
            {version === '3' ? <div className="v3-config-current">
              <button type="button" onClick={showRooms}>
                <span>{text.productionMix}</span>
                <span>{[config.product_requirements.trading_stations, config.product_requirements.manufacturing_stations].flatMap(group =>
                  Object.entries(group).filter(([, count]) => count > 0).map(([product, count]) => <strong key={product}>
                    <ProductIcon product={product} size={20} />{PRODUCT_LABELS[product] ?? product} × {count}
                  </strong>))}</span>
                <ArrowRight size={16} aria-hidden="true" />
              </button>
              <button type="button" aria-expanded={presetsOpen} onClick={() => setPresetsOpen(open => !open)}>
                <span>{text.choosePreset}</span><strong>{presetLabel}</strong><ChevronDown size={16} aria-hidden="true" />
              </button>
            </div> : <h4>{copy.v2.configPreset}</h4>}
            {(version !== '3' || presetsOpen) && <div className="config-preset-groups">
              {PRESET_GROUPS.map((group) => <div key={group.label} className="config-preset-group" role="group" aria-label={group.label}>
                <span>{group.label}</span>
                <div>{group.presets.map(([id, label, tone, products]) => <button key={id} type="button"
                  className={`tool-secondary-action config-preset config-preset--${tone}`} aria-pressed={presetId === id}
                  disabled={!canEdit && !canSelectPreset} onClick={() => applyPreset(id)}>
                  <span className="config-preset-icons">{products.map((product) => <ProductIcon key={product} product={product} size={20} />)}</span>
                  {label}
                  {presetId === id && <Check size={16} aria-hidden="true" />}
                </button>)}</div>
              </div>)}
              {canEdit && <div className="config-preset-group" role="group" aria-label={text.customGroup}>
                <span>{text.customGroup}</span>
                <div><button type="button" className="tool-secondary-action config-preset config-preset--balanced"
                  aria-pressed={!presetId} onClick={() => {
                    if (!config.station_products) update((next) => { next.desc = copy.v2.configCustomPreset })
                  }}>
                  <ConfigIcon size={20} aria-hidden="true" />{copy.v2.configCustomPreset}
                  {!presetId && <Check size={16} aria-hidden="true" />}
                </button></div>
              </div>}
            </div>}
            <p className={version === '3' ? 'sr-only' : 'config-help'} role="status">{text.currentPreset(presetLabel)}</p>
          </section>}
          <div className="config-execution-settings">
            <section aria-labelledby="config-calculation-heading" className="config-field">
              <h4 id="config-calculation-heading">{copy.common.calculationModeLabel}</h4>
              <div className="config-execution-options" role="group" aria-label={copy.common.calculationModeLabel} aria-describedby="config-calculation-help">
                {(['standard', 'quick'] as const).map((mode) => <button key={mode} type="button"
                  aria-pressed={(config.calculation_mode ?? 'standard') === mode}
                  className={`tool-secondary-action ${(config.calculation_mode ?? 'standard') === mode ? 'tool-option-selected' : ''}`}
                  onClick={() => update((next) => { if (mode === 'quick') next.calculation_mode = mode; else delete next.calculation_mode })}>
                  {mode === 'quick' ? copy.common.quickCalculationLabel : copy.common.standardCalculationLabel}
                </button>)}
              </div>
              <p id="config-calculation-help" className="config-help">{copy.common.quickCalculationHelp}</p>
            </section>
            <div ref={executionReviewRef} className="config-execution-review config-review-anchor" data-imported={guideSklandImport && imported ? true : undefined}>
              <section aria-labelledby="config-schedule-heading" className="config-field">
                <h4 id="config-schedule-heading" ref={executionHeadingRef} tabIndex={guideSklandImport ? -1 : undefined}>{copy.v2.configExecution}</h4>
                <div className="config-execution-options" role="group" aria-label={copy.common.components_ConfigEditor_061}>
                  {(['maa', 'rotation'] as const).map((mode) => <button key={mode} type="button"
                    aria-pressed={mode === 'rotation' ? rotationMode : !rotationMode}
                    className={`tool-secondary-action ${rotationMode === (mode === 'rotation') ? 'tool-option-selected' : ''}`}
                    onClick={() => update((next) => { next.schedule_mode = mode; applyCounts(next) })}>
                    {SCHEDULE_MODE_LABELS[mode]}
                  </button>)}
                </div>
                <p className="config-help">{rotationMode ? copy.common.components_ConfigEditor_062 : text.maaHelp}</p>
              </section>
              {!rotationMode && <ShiftHoursEditor value={config.shift_hours} variableMode={variableShiftMode} canEdit={canEdit}
                canEditFixedShiftHours={canEditFixedShiftHours} onChange={changeHours}
                onSelectVariable={() => update((next) => {
                  next.schedule_mode = 'variable'
                  next.shift_hours = [8, 8, 8]
                  next.Fiammetta = { ...next.Fiammetta, enable: false }
                  next.variable_shift_schedule = {
                    ...next.variable_shift_schedule, enable: true, enabled: true, max_shifts: 4,
                    shift_step_minutes: 60, min_low_hours: 3, beam_width: 4,
                    trace_variable_shifts: false, trace_mood_cycle: false,
                  }
                  applyCounts(next)
                })} />}
              {guideSklandImport && imported && <button type="button" className="tool-secondary-action config-skland-room-review" onClick={showRooms}>
                {copy.skland.configReview.reviewRooms}<ArrowRight size={16} aria-hidden="true" />
              </button>}
            </div>
          </div>
          {needsLayout && !(guideSklandImport && imported) && <button key={presetId || 'custom'} type="button" className="tool-secondary-action config-layout-notice" onClick={showRooms}>
            <span>{text.confirmLayout}</span>
            <span className="config-layout-arrows" aria-hidden="true">{[0, 1, 2].map((index) => <ArrowRight key={index} size={16} />)}</span>
          </button>}
        </Tabs.Content>
        <Tabs.Content ref={roomsPanelRef} value="rooms" forceMount hidden={activeSection !== 'rooms'} className={`config-task-panel config-review-anchor${guideSklandImport ? ' config-rooms-panel' : ''}`}>
          <FacilityLayoutEditor confirmRef={confirmLayoutRef} showLayoutPreview={guideSklandImport} key={JSON.stringify([profileId, config.trading_stations_count, config.manufacturing_stations_count, config.trading_station_levels, config.manufacturing_station_levels])}
            config={config} readOnly={readOnly} onUpdate={update} />
          <div className={guideSklandImport ? 'config-room-options' : 'contents'}>
          {supported252 && <StationProducts config={config} canEdit={canEdit && !readOnly} onChange={(type, index, product) => update(next => {
            const products = get252Products(next)
            products[type][index] = product
            set252Products(next, products)
          })} />}
          <details className="config-room-settings">
            <summary>
              {guideSklandImport && <FacilitiesIcon className="config-room-summary-icon" aria-hidden="true" />}
              <span><strong>{text.roomSettings}</strong><small>{text.roomSummary(config.trading_stations_count, config.manufacturing_stations_count, config.layout.split('-')[2])}</small></span>
              <ChevronDown className="config-room-chevron" size={18} aria-hidden="true" />
            </summary>
            <div className="config-room-settings-body">
              {supported252 && !guideSklandImport && <p className="tool-alert tool-alert--warning text-xs leading-5" role="note">{copy.common.components_ConfigEditor_109}</p>}
              {!supported252 && <section aria-labelledby="config-room-layout-heading">
                <h3 id="config-room-layout-heading" className="config-section-title">{copy.common.components_ConfigEditor_042}</h3>
                <div className="config-room-counts">
                  <CounterField station="trading" id="trading-stations-count" label={copy.common.components_ConfigEditor_044} value={config.trading_stations_count}
                    canEdit={canEdit} onChange={(value) => setStationCounts(value, 6 - value)} />
                  <CounterField station="manufacturing" id="manufacturing-stations-count" label={copy.common.components_ConfigEditor_045} value={config.manufacturing_stations_count}
                    canEdit={canEdit} onChange={(value) => setStationCounts(6 - value, value)} />
                  <div className="config-field config-station config-station--power">
                    <span className="config-station-heading"><Zap aria-hidden="true" />{copy.common.components_ConfigEditor_094}</span>
                    <strong className="config-station-count">{config.layout.split('-')[2]}</strong>
                  </div>
                </div>
              </section>}
              <section aria-labelledby="config-product-counts-heading" className={guideSklandImport && supported252 ? 'config-products-readonly' : undefined}>
                <h3 id="config-product-counts-heading" className={guideSklandImport && supported252 ? 'sr-only' : 'config-section-title'}>{copy.common.components_ConfigEditor_048}</h3>
                <div className="config-product-groups">
                  <ProductGroupEditor station="trading" label={copy.common.components_ConfigEditor_049} products={tradingProducts}
                    counts={config.product_requirements.trading_stations} canEdit={canEdit && !supported252}
                    onChange={(product, value) => update((next) => { next.product_requirements.trading_stations[product] = value; applyCounts(next) })} />
                  <ProductGroupEditor station="manufacturing" label={copy.common.components_ConfigEditor_050} products={manufacturingProducts}
                    counts={config.product_requirements.manufacturing_stations} canEdit={canEdit && !supported252}
                    onChange={(product, value) => update((next) => { next.product_requirements.manufacturing_stations[product] = value; applyCounts(next) })} />
                </div>
              </section>
              {supported252 && guideSklandImport && <details className="config-252-note config-explanation">
                <summary>{text.layout252Help}</summary>
                <p>{copy.common.components_ConfigEditor_109}</p>
              </details>}
            </div>
          </details>
          <section className={guideSklandImport ? 'config-editor-card config-recycling-card' : 'config-field config-field--inline'} aria-labelledby="config-recycling-label">
            <label id="config-recycling-label" htmlFor="config-recycling-level" className={guideSklandImport ? 'config-strategy-heading' : 'config-section-title'}>
              {guideSklandImport && <RecyclingStationIcon aria-hidden="true" />}{copy.domain.recycling.level}
            </label>
            <select id="config-recycling-level" aria-describedby="config-recycling-help" className="tool-field" value={config.recycling_station_level ?? 0} disabled={readOnly}
              onChange={(event) => { const level = Number(event.currentTarget.value); update((next) => { next.recycling_station_level = level }) }}>
              <option value={0}>{copy.domain.recycling.disabled}</option>
              {[1, 2, 3].map((level) => <option key={level} value={level}>Lv.{level}</option>)}
            </select>
            <p id="config-recycling-help" className="config-help">{guideSklandImport && profileId ? text.recyclingHelp : `${copy.domain.recycling.help}${profileId ? copy.skland.configRecyclingManual : ''}`}</p>
          </section>
          </div>
        </Tabs.Content>
        <Tabs.Content value="inventory" forceMount hidden={activeSection !== 'inventory'} className={`config-task-panel${guideSklandImport ? ' config-stock-panel' : ''}`}>
          <section aria-labelledby="config-inventory-heading" className={guideSklandImport ? 'config-editor-card config-stock-card' : undefined}>
            <h3 id="config-inventory-heading" className={guideSklandImport ? 'config-strategy-heading' : 'config-section-title'}>
              {guideSklandImport && <InventoryIcon aria-hidden="true" />}{guideSklandImport ? text.schedulingInventory : copy.common.components_ConfigEditor_077}
            </h3>
            <div className="config-inventory-grid">
              <IntermediateInventoryField product="Pure Gold" label={PRODUCT_LABELS['Pure Gold']}
                value={inventory['Pure Gold']} canEdit={canUseIntermediateInventory} onChange={updateInventory} />
            </div>
            {guideSklandImport && showOrundum && <button type="button" className="tool-secondary-action config-stock-link" onClick={showOrundumInventory}>
              {text.openOrundumInventory}<ArrowRight size={16} aria-hidden="true" />
            </button>}
          </section>
          <section aria-labelledby="config-rebalance-label" className={guideSklandImport ? 'config-editor-card config-rebalance-card' : undefined}>
            <label className="config-switch-row">
              <span id="config-rebalance-label">{copy.common.inventoryProductRebalanceLabel}</span>
              <Switch checked={rebalanceInventory} disabled={!canUseIntermediateInventory || rotationMode || Boolean(config.station_products)} aria-describedby="config-rebalance-help"
                onChange={(event) => {
                  const enabled = event.currentTarget.checked
                  update((next) => {
                    next.allow_product_rebalance = enabled
                    next.auto_balance_source = enabled ? 'intermediate_inventory' : 'limited_config'
                    next.intermediate_inventory = normalizeIntermediateInventory(next.intermediate_inventory)
                    applyCounts(next)
                  })
                }} />
            </label>
            <p id="config-rebalance-help" className="config-help">{config.station_products ? text.fixedProducts : rotationMode ? copy.common.inventoryProductRebalanceRotation : guideSklandImport
              ? rebalanceInventory ? text.inventoryRebalanceOn : text.inventoryRebalanceOff
              : copy.common.inventoryProductRebalanceHelp}</p>
          </section>
        </Tabs.Content>
        {showOrundum && <Tabs.Content value="orundum" forceMount hidden={activeSection !== 'orundum'} className="config-task-panel">
          {showOrundumPreference && (config.product_requirements.trading_stations.Orundum ?? 0) > 0 && <fieldset className="config-orundum-preference" disabled={!canUseIntermediateInventory}>
            <legend className="config-section-title">{copy.v2.orundumPreference}</legend>
            {(['production', 'economy'] as const).map((preference) => <label key={preference} className="config-preference-option">
              <input type="radio" name="orundum-preference" value={preference}
                checked={(config.orundum_planning?.preference ?? 'production') === preference}
                onChange={() => update((next) => {
                  next.orundum_planning = { ...next.orundum_planning, preference }
                })} />
              <span><strong>{copy.v2.orundumPreferences[preference]}</strong><span className="config-help">{copy.v2.orundumPreferenceHelp[preference]}</span></span>
            </label>)}
          </fieldset>}
          <section aria-labelledby="config-orundum-stock-heading">
            <h3 id="config-orundum-stock-heading" className="config-section-title">{text.orundumInventory}</h3>
            <div className="config-inventory-grid">
              {(['Originium Shard', 'Orirock Cube', 'LMD'] as const).map((product) => <IntermediateInventoryField
                key={product} product={product} label={product === 'Orirock Cube' ? copy.common.components_ConfigEditor_080 : PRODUCT_LABELS[product]}
                value={inventory[product] ?? 0} canEdit={canUseIntermediateInventory} onChange={updateInventory} />)}
            </div>
          </section>
          <section aria-labelledby="config-orundum-heading" className="config-section-divider">
            <h3 id="config-orundum-heading" className="config-section-title">{copy.common.components_ConfigEditor_052}</h3>
            <label className="config-switch-row"><span>{copy.common.components_ConfigEditor_056}</span>
              <Switch checked={orundumPlanning.monthly_card} disabled={!canEdit} onChange={(event) => {
                const enabled = event.currentTarget.checked
                update((next) => {
                  next.orundum_planning = { ...next.orundum_planning, daily_sanity_budget: normalizeOrundumPlanning(next).daily_sanity_budget, monthly_card: enabled }
                  applyCounts(next)
                })
              }} />
            </label>
            <label className="config-switch-row"><span>{copy.common.components_ConfigEditor_057}</span>
              <input type="number" min={0} step={1} value={orundumPlanning.daily_sanity_budget} disabled={!canEdit}
                className="number-input-clean tool-field w-24 text-right" onChange={(event) => {
                  const value = Number(event.currentTarget.value)
                  update((next) => {
                    next.orundum_planning = { ...next.orundum_planning, daily_sanity_budget: Number.isFinite(value) ? Math.max(0, value) : BASE_DAILY_SANITY_BUDGET }
                    applyCounts(next)
                  })
                }} />
            </label>
            <details className="config-explanation"><summary>{copy.common.components_ConfigEditor_059_details_summary}</summary>
              <p>{copy.common.components_ConfigEditor_053}{BASE_DAILY_SANITY_BUDGET}{copy.common.components_ConfigEditor_054}{MONTHLY_CARD_DAILY_SANITY_BONUS}{copy.common.components_ConfigEditor_055}</p>
              <p>{copy.common.components_ConfigEditor_058}{orundumPlanning.total_daily_sanity_budget}{copy.common.components_ConfigEditor_059}</p>
            </details>
          </section>
        </Tabs.Content>}
        <Tabs.Content value="strategy" forceMount hidden={activeSection !== 'strategy'} className="config-task-panel config-strategy-panel">
          <section aria-labelledby="config-dormitory-heading" className="config-field config-strategy-section config-strategy-section--dormitory">
            <h3 id="config-dormitory-heading" className="config-strategy-heading"><BedDouble aria-hidden="true" />{copy.common.components_ConfigEditor_063}</h3>
            <select className="tool-field" aria-label={copy.common.components_ConfigEditor_063} value={dormitoryRule}
              disabled={rotationMode || (!canEdit && !canUseIntermediateInventory)} onChange={(event) => {
                const rule = normalizeDormitoryRule(event.currentTarget.value)
                update((next) => { next.dormitory_rule = rule; applyCounts(next) })
              }}>
              {Object.entries(DORMITORY_RULE_LABELS).map(([rule, label]) => <option key={rule} value={rule}>{label}</option>)}
            </select>
            <p className="config-help">{rotationMode ? copy.common.components_ConfigEditor_065
              : dormitoryRule === 'maa_pure_autofill' ? copy.common.components_ConfigEditor_098
                : dormitoryRule === 'maa_autofill' ? copy.common.components_ConfigEditor_066 : copy.common.components_ConfigEditor_067}</p>
          </section>
          <section aria-labelledby="config-fiammetta-heading" className="config-strategy-section config-strategy-section--fiammetta">
            <div className="config-switch-row">
              <h3 id="config-fiammetta-heading"><label htmlFor="config-fiammetta-enabled" className="config-strategy-heading"><Flame aria-hidden="true" />{copy.common.components_ConfigEditor_068}</label></h3>
              <Switch id="config-fiammetta-enabled" checked={!rotationMode && fiammettaSupported && (config.Fiammetta?.enable ?? false)}
                disabled={!canEdit || rotationMode || !fiammettaSupported} onChange={(event) => {
                  const enabled = event.currentTarget.checked
                  update((next) => { next.Fiammetta = { enable: enabled }; applyCounts(next) })
                }} />
            </div>
            {rotationMode ? <p className="config-help">{copy.common.components_ConfigEditor_069}</p>
              : (!fiammettaSupported || config.Fiammetta?.enable) && <p className="tool-alert tool-alert--error mt-2 text-xs leading-5" role="note">{copy.common.components_ConfigEditor_070(fiammettaInterval)}</p>}
          </section>
          <section aria-labelledby="config-drones-heading" className="config-strategy-section config-strategy-section--drones">
            <div className="config-switch-row">
              <h3 id="config-drones-heading"><label htmlFor="config-drones-enabled" className="config-strategy-heading"><DroneIcon aria-hidden="true" />{copy.common.components_ConfigEditor_071}</label></h3>
              <Switch id="config-drones-enabled" checked={!rotationMode && (config.drones?.enable ?? false)} disabled={!canEdit || rotationMode}
                onChange={(event) => {
                  const enabled = event.currentTarget.checked
                  update((next) => {
                    next.drones = { ...next.drones, order: next.drones?.order ?? 'pre', targets: next.drones?.targets ?? [], enable: enabled, auto: next.drones?.auto ?? true }
                    applyCounts(next)
                  })
                }} />
            </div>
            {rotationMode ? <p className="config-help">{copy.common.components_ConfigEditor_065}</p> : config.drones?.enable && <div className="config-drone-fields">
              <label className="config-switch-row config-drone-auto-row"><span>{copy.common.components_ConfigEditor_072}</span>
                <Switch checked={config.drones.auto ?? false} disabled={!canEdit} onChange={(event) => {
                  const auto = event.currentTarget.checked
                  update((next) => { next.drones = { ...next.drones!, auto }; applyCounts(next) })
                }} />
              </label>
              {config.drones.auto && <div className="config-field">
                <label htmlFor="drone-auto-strategy">{copy.common.droneAutoStrategyLabel}</label>
                <select id="drone-auto-strategy" className="tool-field" value={normalizeDroneAutoStrategy(config.drones.auto_strategy)} disabled={!canEdit}
                  onChange={(event) => {
                    const strategy = event.currentTarget.value
                    update((next) => { bindAutoDrones(next); next.drones!.auto_strategy = strategy; applyCounts(next) })
                  }}>
                  <option value="efficiency">{copy.common.droneAutoEfficiency}</option>
                  <option value="inventory_balance">{copy.common.droneAutoInventoryBalance}</option>
                </select>
                <p className="config-help">{normalizeDroneAutoStrategy(config.drones.auto_strategy) === 'inventory_balance'
                  ? copy.common.droneAutoInventoryBalanceHelp : copy.common.droneAutoEfficiencyHelp}</p>
              </div>}
              <div className="config-field"><label htmlFor="drone-order">{copy.common.components_ConfigEditor_073}</label>
                <select id="drone-order" className="tool-field" value={config.drones.order ?? 'pre'} disabled={!canEdit} onChange={(event) => {
                  const order = event.currentTarget.value
                  update((next) => { next.drones = { ...next.drones!, order }; applyCounts(next) })
                }}>
                  <option value="pre">{copy.common.components_ConfigEditor_074}</option>
                  <option value="post">{copy.common.components_ConfigEditor_075}</option>
                </select>
              </div>
              {!config.drones.auto && <div className="config-field"><label htmlFor="drone-targets">{copy.common.components_ConfigEditor_076}</label>
                <DroneTargetsInput value={(config.drones.targets ?? []).map((product) => PRODUCT_LABELS[product] ?? product).join('，')} disabled={!canEdit}
                  onChange={(value) => update((next) => {
                    next.drones = { ...next.drones!, targets: value.split(/[，,]/).map((item) => {
                      const name = item.trim()
                      return Object.entries(PRODUCT_LABELS).find(([key, label]) => key === name || label === name)?.[0] ?? name
                    }).filter(Boolean) }
                    applyCounts(next)
                  })} />
              </div>}
            </div>}
          </section>
        </Tabs.Content>
      </fieldset>
      {!hideValidation && !validation.ok && <p className="tool-alert tool-alert--warning" role="alert">{validation.message}</p>}
    </Tabs.Root>
  )
}

function StationProducts({ config, canEdit, onChange }: {
  config: LicenseConfig
  canEdit: boolean
  onChange: (type: 'trading' | 'manufacture', index: number, product: string) => void
}) {
  const products = get252Products(config)
  return <section className="config-editor-card config-station-products" aria-label={text.stationProducts}>
    <h3 className="config-section-title">{text.stationProducts}</h3>
    <p className="config-help">{canEdit ? text.stationProductsHelp : text.stationProductsReadOnly}</p>
    {(['trading', 'manufacture'] as const).map(type => {
      const trading = type === 'trading'
      const levels = trading ? config.trading_station_levels! : config.manufacturing_station_levels!
      const name = trading ? copy.common.facilityLayoutTrading : copy.common.facilityLayoutManufacture
      return levels.map((level, index) => {
        const position = config.facility_layout?.indexOf(`${type}_${index + 1}`) ?? -1
        const choices = trading ? level === 3 ? TRADING_PRODUCTS : ['LMD'] : MANUFACTURING_PRODUCTS
        const product = products[type][index]
        return <label key={`${type}_${index}`}>
          <span>{name} {index + 1} · {level}{copy.common.facilityLayoutLevel}
            {position >= 0 && <small>B{Math.floor(position / 3) + 1} · {copy.common.facilityLayoutColumns[position % 3]}</small>}
          </span>
          <ProductIcon product={product} size={24} />
          <select className="tool-field" value={product} disabled={!canEdit || choices.length === 1}
            onChange={event => onChange(type, index, event.currentTarget.value)}>
            {choices.map(value => <option key={value} value={value}>{PRODUCT_LABELS[value]}</option>)}
          </select>
        </label>
      })
    })}
  </section>
}

function fitProductCounts(current: Record<string, number>, products: string[], total: number, fallbackProduct: string): Record<string, number> {
  const next: Record<string, number> = {}
  let remaining = total
  for (const product of products) {
    const count = Math.max(0, Math.min(remaining, current[product] ?? 0))
    if (count > 0) { next[product] = count; remaining -= count }
  }
  if (remaining > 0) next[fallbackProduct] = (next[fallbackProduct] ?? 0) + remaining
  return next
}

function IntermediateInventoryField({ label, product, value, canEdit, onChange }: {
  label: string; product: IntermediateProduct | 'LMD'; value: number; canEdit: boolean
  onChange: (product: IntermediateProduct | 'LMD', value: number) => void
}) {
  const [draftValue, setDraftValue] = useState(String(value))
  useEffect(() => { setDraftValue(String(value)) }, [value])
  const commitDraft = () => {
    if (!canEdit) return
    const next = draftValue.trim() === '' ? 0 : Number(draftValue)
    if (Number.isFinite(next) && next !== value) onChange(product, next)
    else setDraftValue(String(value))
  }
  return <label className="config-stock-field">
    <span><ProductIcon product={product} />{label}</span>
    <input type="number" min={0} step={1} value={draftValue} disabled={!canEdit}
      className="number-input-clean tool-field" onChange={(event) => {
        const draft = event.currentTarget.value
        setDraftValue(draft)
        if (!canEdit || !draft.trim()) return
        const next = Number(draft)
        if (Number.isFinite(next) && next !== value) onChange(product, next)
      }} onBlur={commitDraft} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }} />
  </label>
}

function ShiftHoursEditor({ value, variableMode, canEdit, canEditFixedShiftHours, onSelectVariable, onChange }: {
  value: LicenseConfig['shift_hours']; variableMode: boolean; canEdit: boolean; canEditFixedShiftHours: boolean
  onSelectVariable: () => void; onChange: (hours: number[]) => void
}) {
  const { features } = useSiteFeatures()
  const id = useId()
  const normalized = parseShiftHours(value) ?? [8, 8, 8]
  const formatted = normalized.join('-')
  const [draftValue, setDraftValue] = useState(formatted)
  const [error, setError] = useState<string | null>(null)
  const [customSelected, setCustomSelected] = useState(false)
  const inferred = variableMode ? 'variable' : SHIFT_SCHEDULE_OPTIONS.find((choice) => 'hours' in choice
    && choice.hours.length === normalized.length && choice.hours.every((hours, index) => Math.abs(hours - normalized[index]!) <= 0.0001))?.id ?? 'custom'
  const selected = customSelected ? 'custom' : inferred
  useEffect(() => { setDraftValue(formatted); setError(null) }, [formatted])
  const commitDraft = () => {
    if (!canEdit) return
    const parsed = parseShiftHours(draftValue)
    if (!features.one_shift_per_day && parsed?.every((hours) => Math.abs(hours - 24) <= 0.0001)) {
      setError(copy.common.components_ConfigEditor_101)
      return
    }
    if (!parsed || !isValidShiftHours(parsed)) { setError(copy.common.components_ConfigEditor_081); return }
    setError(null)
    setDraftValue(parsed.join('-'))
    if (variableMode || parsed.length !== normalized.length || parsed.some((hours, index) => Math.abs(hours - normalized[index]!) > 0.0001)) onChange(parsed)
  }
  return <div className="config-field">
    <label htmlFor={id}>{copy.v2.configShiftFrequency}</label>
    <select id={id} className="tool-field" value={selected} disabled={!canEdit && !canEditFixedShiftHours} onChange={(event) => {
      const choice = SHIFT_SCHEDULE_OPTIONS.find((choice) => choice.id === event.currentTarget.value)
      if (!choice) return
      setCustomSelected(choice.id === 'custom')
      setError(null)
      if (choice.id === 'variable') onSelectVariable()
      else if ('hours' in choice) onChange([...choice.hours])
    }}>
      {SHIFT_SCHEDULE_OPTIONS.map((choice) => <option key={choice.id} value={choice.id}
        disabled={choice.id === '24x3' ? !canEdit || !features.one_shift_per_day : !canEdit && !(canEditFixedShiftHours && 'hours' in choice)}>
        {choice.id === '24x3' && !features.one_shift_per_day ? text.oneShiftDisabled : choice.label}
      </option>)}
    </select>
    {selected === 'custom' ? <div className="config-field">
      <label htmlFor={`${id}-custom`}>{copy.common.components_ConfigEditor_082}</label>
      <div className="config-custom-hours">
        <input id={`${id}-custom`} type="text" inputMode="decimal" value={draftValue} disabled={!canEdit} aria-invalid={Boolean(error)}
          aria-describedby={`${id}-help`} className="tool-field" onChange={(event) => setDraftValue(event.currentTarget.value)}
          onKeyDown={(event) => { if (event.key === 'Enter') commitDraft() }} />
        {canEdit && <button type="button" className="tool-secondary-action" onClick={commitDraft}>{copy.common.components_ConfigEditor_083}</button>}
      </div>
      <p id={`${id}-help`} role={error ? 'alert' : undefined} className={`config-help ${error ? 'text-error' : ''}`}>{error ?? copy.common.components_ConfigEditor_084}</p>
    </div> : selected === 'variable' && <p className="config-help">{copy.common.components_ConfigEditor_092}</p>}
  </div>
}

function DroneTargetsInput({ value, disabled, onChange }: { value: string; disabled: boolean; onChange: (value: string) => void }) {
  const [draftValue, setDraftValue] = useState(value)
  useEffect(() => { setDraftValue(value) }, [value])
  return <>
    <input id="drone-targets" type="text" list="drone-targets-options" value={draftValue} disabled={disabled}
      onChange={(event) => setDraftValue(event.currentTarget.value)} onBlur={() => { if (!disabled && draftValue !== value) onChange(draftValue) }}
      onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }}
      placeholder={copy.common.components_ConfigEditor_085} className="tool-field" />
    <datalist id="drone-targets-options">{[...TRADING_PRODUCTS, ...MANUFACTURING_PRODUCTS].map((product) => <option key={product} value={PRODUCT_LABELS[product]} />)}</datalist>
  </>
}

function CounterField({ station, id, label, value, canEdit, onChange }: {
  station: keyof typeof STATION_ICONS; id: string; label: string; value: number; canEdit: boolean; onChange: (value: number) => void
}) {
  const Icon = STATION_ICONS[station]
  return <div className={`config-field config-station config-station--${station}`}>
    <label htmlFor={id} className="config-station-heading"><Icon aria-hidden="true" />{label}</label>
    {canEdit ? <InputNumber id={id} label={label} value={value} min={1} max={5} onChange={onChange} /> : <strong className="config-station-count">{value}</strong>}
  </div>
}

function ProductGroupEditor({ station, label, products, counts, canEdit, onChange }: {
  station: keyof typeof STATION_ICONS; label: string; products: string[]; counts: Record<string, number>; canEdit: boolean; onChange: (product: string, value: number) => void
}) {
  const Icon = STATION_ICONS[station]
  return <div className={`config-product-group config-station config-station--${station}`}>
    <h4 className="config-station-heading"><Icon aria-hidden="true" />{label}</h4>
    {products.filter((product) => canEdit || (counts[product] ?? 0) > 0).map((product) => <div key={product} className="config-product-row">
      <span><ProductIcon product={product} />{PRODUCT_LABELS[product] ?? product}</span>
      {canEdit ? <InputNumber label={PRODUCT_LABELS[product] ?? product} value={counts[product] ?? 0} min={0} max={6}
        className="config-product-count" onChange={(value) => onChange(product, Math.max(0, Math.min(6, value)))} /> : <strong>{counts[product]}</strong>}
    </div>)}
  </div>
}
