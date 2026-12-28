import { useState, useCallback, useEffect, useMemo, useRef } from 'react'
import type { AuthSuccessResponse, LicenseConfig, LicenseFile, OptimizeJobStatusResponse, OptimizeResult, UpgradeSuggestion, UserGameAccount, UserWorkspace, WorkspaceResultHistoryItem, WorkspaceResultHistorySummary } from '../../../lib/types'
import type { SystemItemCode } from '../../../lib/inventory-contracts'
import { mergeOperators } from '../../../lib/license'
import { canonicalJson } from '../../../lib/crypto'
import { apiJson } from '../../../lib/api-client'
import { CONFIG_PRESETS, presetMatches, normalizeConfig, validateConfig, validateScheduleConfig, normalizeScheduleMode, normalizeDormitoryRule, resolveConfigLayout } from '../../../lib/config'
import type { ScheduleProgressState } from '../../../components/ScheduleProgress'
import { buildOptimizeJobStorageKey, readActiveOptimizeJob, isActiveOptimizeJob, clearActiveOptimizeJob, clearLegacyOptimizeJobStorage, isOptimizeJobPollCancelled } from './job-progress'
import { getOptimizationFailureJobId, getOptimizationFailureRecovery, isOptimizationJobCancelledError, useOptimizationJob } from './useOptimizationJob'
import type { OptimizeSection } from './types'
import type { ConfigSyncStatus, WorkspacePatch } from '../useToolSession'
import { useLicenseSync } from './useLicenseSync'
import { useOptimizeWorkspace } from './useOptimizeWorkspace'
import { buildOptimizeSignature, formatConfigPresetLabel, formatOptimizeError, normalizeUpgradeSuggestions } from './workflow-utils'
import { copy } from '../../../copy/index'
import { isProfileExpired } from '../../../lib/product-catalog'
import { usePersonalUseDeclaration } from '../../../hooks/usePersonalUseDeclaration'
import { type ResultDownloadNotice, useResultDownloads } from './useResultDownloads'
import { submitWithMeteredBillingQuote } from './useMeteredBillingQuote'
import { useOptimizeQueries } from './useOptimizeQueries'
import { useScheduleResultView } from './useScheduleResultView'

export interface Props {
  profileId: string;
  profile: UserGameAccount;
  license: LicenseFile;
  workspace: UserWorkspace | null;
  eliteOverrides: Record<string, number>;
  configOverride: LicenseConfig | null;
  setConfigOverride: (v: LicenseConfig | null) => void;
  configSyncStatus: ConfigSyncStatus;
  flushConfigSave: () => Promise<boolean>;
  getSavedWorkspace: () => UserWorkspace | null;
  retryConfigSave: () => void;
  onWorkspacePatch: (patch: WorkspacePatch) => Promise<AuthSuccessResponse | void>;
  onWorkspaceUpdated: (profileId: string, workspace: UserWorkspace) => void;
  onSectionChange: (section: OptimizeSection) => void;
}

export function useOptimizeWorkflow(props: Props) {
  const {
    profileId, profile, license, workspace, eliteOverrides, configOverride, setConfigOverride, configSyncStatus,
    flushConfigSave, getSavedWorkspace, retryConfigSave, onWorkspacePatch, onWorkspaceUpdated, onSectionChange: setSection,
  } = props
  const { queries, commands: queryCommands, incremental } = useOptimizeQueries(profile, profileId, license, workspace)
  const {
    isPreviewProfile, userCanEditConfig, userCanUseIntermediateAutoConfig, userCanExportMaaWithoutCoupon,
    userCanUseUpgradeFeatures, billingQuote, billingQuoteError, scenarioQuoteRequired: addOnQuoteRequired,
    itemBalances, priorityCouponBalance, inventoryError, latestWorkspaceResult,
  } = queries
  const { refreshBillingQuote: loadBillingQuote, refreshInventory } = queryCommands
  const { quote: incrementalBillingQuote, error: incrementalBillingQuoteError, refresh: refreshIncrementalBillingQuote } = incremental
  const [suggestions, setSuggestions] = useState<UpgradeSuggestion[]>([])
  const [currentResult, setCurrentResult] = useState<OptimizeResult | null>(null)
  const [finalResult, setFinalResult] = useState<OptimizeResult | null>(null)
  const [historyItem, setHistoryItem] = useState<WorkspaceResultHistoryItem | null>(null)
  const [loading, setLoading] = useState(false)
  const [progress, setProgress] = useState<ScheduleProgressState | null>(null)

  const {
    syncing: licenseSyncing,
    flushPendingSync: flushPendingLicenseSync,
  } = useLicenseSync(profileId, license.order_hash)

  const [inlineError, setInlineError] = useState<{ scope: 'generate' | 'apply'; message: string; retry?: 'save'; jobId?: string; code?: string; recoveryAction?: OptimizeJobStatusResponse['recovery_action'] } | null>(null)
  useEffect(() => {
    if (configSyncStatus === 'idle') setInlineError((error) => error?.retry === 'save' ? null : error)
  }, [configSyncStatus])
  const [configToast, setConfigToast] = useState<{ id: number; message: string } | null>(null)
  const [notice, setWorkspaceNotice] = useState<string | ResultDownloadNotice | null>(null)
  const downloadNotice = typeof notice === 'string' ? null : notice
  const workspaceNotice = typeof notice === 'string' ? notice : null
  const [workspaceFailure, setWorkspaceError] = useState<string | null | { message: string; read: WorkspaceResultHistorySummary }>(null)
  const workspaceError = typeof workspaceFailure === 'string' ? workspaceFailure : workspaceFailure?.message ?? null
  const failedRead = typeof workspaceFailure === 'object' ? workspaceFailure?.read : undefined
  const [workspaceBusyAction, setWorkspaceBusyAction] = useState<string | null>(null)
  const [usePriorityCoupon, setUsePriorityCoupon] = useState(false)
  const [useTrainingDiagnosisCoupon, setUseTrainingDiagnosisCoupon] = useState(false)

  const [lastGeneratedSignature, setLastGeneratedSignature] = useState<string | null>(null)
  const [generatedSource, setGeneratedSource] = useState<{ id?: string; config: LicenseConfig; created_at: string } | null>(null)
  const progressRef = useRef<ScheduleProgressState | null>(null)
  const optimizeInFlightRef = useRef(false)
  const workflowGeneration = useRef(0)
  useEffect(() => {
    workflowGeneration.current += 1
    return () => {
      workflowGeneration.current += 1
      optimizeInFlightRef.current = false
    }
  }, [profileId, license.order_hash])
  const isConfigReadOnly = useCallback(() => optimizeInFlightRef.current, [])
  const optimizeRestoreKeyRef = useRef<string | null>(null)
  const configToastTimerRef = useRef<number | null>(null)
  const configToastIdRef = useRef(0)

  const { guard: guardPersonalUseDeclaration, declarationDialog } = usePersonalUseDeclaration({
    enabled: isPreviewProfile || profile.kind === 'metered_personal',
    profileId,
    onError: setWorkspaceError,
  })
  const guardGeneratedResultExport = useCallback(async (run: () => void | Promise<void>, onError: (message: string) => void) => {
    await guardPersonalUseDeclaration('generated_result_export', run, profileId, onError)
  }, [guardPersonalUseDeclaration, profileId])

  useEffect(() => {
      progressRef.current = progress
    }, [progress])

  const activeConfig = useMemo(
      () => normalizeConfig(configOverride ?? license.config),
      [configOverride, license.config]
    )

  const activeConfigRef = useRef(activeConfig)
  useEffect(() => { activeConfigRef.current = activeConfig }, [activeConfig])

  const baseConfig = useMemo(() => normalizeConfig(license.config), [license.config])

  const configChanged = useMemo(
      () => canonicalJson(activeConfig) !== canonicalJson(baseConfig),
      [activeConfig, baseConfig]
    )

  const configValidation = useMemo(() => validateScheduleConfig(activeConfig), [activeConfig])

  const configValidationMessage = configValidation.ok === false ? configValidation.message : null

  const configPresetLabel = useMemo(() => formatConfigPresetLabel(activeConfig), [activeConfig])

  const normalizeAllowedConfigOverride = useCallback((nextConfig: LicenseConfig): LicenseConfig => {
      const next = normalizeConfig(nextConfig)
      if (userCanEditConfig || isPreviewProfile) return next
  
      const preset = userCanUseIntermediateAutoConfig && !presetMatches(next, baseConfig)
        ? Object.values(CONFIG_PRESETS).find(candidate => presetMatches(next, candidate)) : undefined
      const limited = normalizeConfig(preset ?? baseConfig)
      if (next.calculation_mode === 'quick') limited.calculation_mode = 'quick'
      else delete limited.calculation_mode
      limited.allow_product_rebalance = next.allow_product_rebalance
      limited.facility_layout = next.facility_layout?.slice()
      limited.schedule_mode = normalizeScheduleMode(next.schedule_mode)
      limited.dormitory_rule = normalizeDormitoryRule(next.dormitory_rule)
      if (limited.schedule_mode !== 'rotation' && userCanUseIntermediateAutoConfig && (next.allow_product_rebalance !== undefined || next.auto_balance_source === 'intermediate_inventory' || next.auto_balance_source === 'limited_config')) {
        limited.intermediate_inventory = next.intermediate_inventory
        limited.auto_balance_source = next.auto_balance_source
        limited.drones = next.drones
      }
  
      return limited
    }, [baseConfig, isPreviewProfile, userCanEditConfig, userCanUseIntermediateAutoConfig])

  const clearConfigValidationToast = useCallback(() => {
      if (configToastTimerRef.current !== null) {
        window.clearTimeout(configToastTimerRef.current)
        configToastTimerRef.current = null
      }
      setConfigToast(null)
    }, [])

  const showConfigValidationToast = useCallback((message: string) => {
      if (configToastTimerRef.current !== null) {
        window.clearTimeout(configToastTimerRef.current)
      }
      configToastIdRef.current += 1
      setConfigToast({ id: configToastIdRef.current, message })
      configToastTimerRef.current = window.setTimeout(() => {
        setConfigToast(null)
        configToastTimerRef.current = null
      }, 4200)
    }, [])

  useEffect(() => {
      return () => {
        if (configToastTimerRef.current !== null) {
          window.clearTimeout(configToastTimerRef.current)
        }
      }
    }, [])

  useEffect(() => {
      setLoading(false)
      setSuggestions([])
      setCurrentResult(null)
      setFinalResult(null)
      setHistoryItem(null)
      setProgress(null)
      setInlineError(null)
      setWorkspaceNotice(null)
      setWorkspaceError(null)
      setLastGeneratedSignature(null)
      setGeneratedSource(null)
      setUsePriorityCoupon(false)
      setUseTrainingDiagnosisCoupon(false)
  }, [profileId, workspace?.profile_id])

  useEffect(() => {
    if (inventoryError || !priorityCouponBalance?.available) setUsePriorityCoupon(false)
  }, [inventoryError, priorityCouponBalance?.available])

  useEffect(() => {
    if ((itemBalances.training_diagnosis_coupon ?? 0) < 1) setUseTrainingDiagnosisCoupon(false)
  }, [itemBalances.training_diagnosis_coupon])

  const mergedOperators = useMemo(
      () => mergeOperators(license.operators, eliteOverrides),
      [license.operators, eliteOverrides]
    )

  const optimizeSignature = useMemo(
      () => buildOptimizeSignature(mergedOperators, activeConfig),
      [activeConfig, mergedOperators]
    )

  const resultSource = currentResult || finalResult ? generatedSource : historyItem
  const resultView = useScheduleResultView({
    currentResult, finalResult, historyItem, activeConfig, generatedConfig: generatedSource?.config ?? null, userCanEditConfig,
    mergedOperators, optimizeSignature, lastGeneratedSignature,
  })
  const { hasResult } = resultView

  const updateConfig = useCallback((mutate: (config: LicenseConfig) => void) => {
      if (isConfigReadOnly()) return
      const draft = normalizeConfig(activeConfig)
      mutate(draft)
      draft.layout = resolveConfigLayout(draft)
      const next = normalizeAllowedConfigOverride(draft)
      setConfigOverride(next)
      const nextValidation = validateConfig(next)
      if (nextValidation.ok) {
        clearConfigValidationToast()
      } else {
        showConfigValidationToast(nextValidation.message)
      }
      setInlineError(null)
    }, [activeConfig, clearConfigValidationToast, isConfigReadOnly, normalizeAllowedConfigOverride, setConfigOverride, showConfigValidationToast])

  const handleApplyScenarioConfig = useCallback((scenarioConfig: LicenseConfig) => {
    if (isConfigReadOnly()) return
    updateConfig((draft) => {
      for (const key of Object.keys(draft)) delete (draft as Record<string, unknown>)[key]
      Object.assign(draft, JSON.parse(JSON.stringify(scenarioConfig)) as LicenseConfig)
    })
    configToastIdRef.current += 1
    setConfigToast({ id: configToastIdRef.current, message: copy.optimize.pages_tool_optimize_useOptimizeWorkflow_010 })
    setSection('config')
  }, [isConfigReadOnly, updateConfig])

  const workspaceRefresh = useRef<AbortController | null>(null)
  useEffect(() => () => workspaceRefresh.current?.abort(), [profileId, license.order_hash, workspace])
  const refreshWorkspaceResults = useCallback(() => {
    workspaceRefresh.current?.abort()
    const controller = new AbortController()
    workspaceRefresh.current = controller
    void apiJson<AuthSuccessResponse>(
      `/api/user/workspace?profile_id=${encodeURIComponent(profileId)}`,
      { signal: controller.signal, fallbackMessage: copy.common.pages_tool_useToolSession_002 },
    ).then(({ workspace }) => {
      if (!controller.signal.aborted && workspace?.profile_id === profileId) onWorkspaceUpdated(profileId, workspace)
    }).catch((error) => {
      if (!controller.signal.aborted) setWorkspaceError(error instanceof Error ? error.message : copy.common.pages_tool_useToolSession_002)
    })
  }, [onWorkspaceUpdated, profileId])

  const { downloadMaaResult, downloadFullResult, exportFailure } = useResultDownloads({
    userId: profile.user_id,
    profileId,
    guardExport: guardGeneratedResultExport,
    canExportMaaWithoutCoupon: userCanExportMaaWithoutCoupon,
    maaExportCouponBalance: itemBalances.maa_export_trial_coupon ?? 0,
    refreshInventory,
    setWorkspaceNotice,
    setWorkspaceError,
    setWorkspaceBusyAction,
  })

  const workspaceCommands = useOptimizeWorkspace({
    userId: profile.user_id,
    profileId,
    activeConfig,
    isConfigReadOnly,
    normalizeAllowedConfigOverride,
    onWorkspacePatch,
    onWorkspaceUpdated,
    refreshInventory,
    setConfigOverride,
    setCurrentResult,
    setFinalResult,
    setHistoryItem,
    setSuggestions,
    setLastGeneratedSignature,
    setInlineError,
    setWorkspaceNotice,
    setWorkspaceError,
    setWorkspaceBusyAction,
    setSection,
    onDownloadMaaResult: downloadMaaResult,
  })

  const {
      pollOptimizationJob: pollOptimizeJob,
      runOptimizationJob: runOptimizeJob,
    } = useOptimizationJob({
      profileId,
      orderHash: license.order_hash,
      progressRef,
      setProgress,
    })

  const publishResult = useCallback((result: OptimizeResult, mode: ScheduleProgressState['mode'], config: LicenseConfig, startedAt: number, signature: string) => {
    const completedAt = Date.now()
    setProgress(previous => ({
      ...previous, mode, startedAt: previous?.startedAt ?? startedAt, completedAt, lastUpdatedAt: completedAt,
      estimatedRemainingMs: 0, estimatePhase: 'completed', calculationStage: 'completed', estimateAdjustment: undefined,
      upgradeSuggestionsStatus: result.upgrade_suggestions_status,
    }))
    // The next job replaces progress before it produces a result. Keep the receipt with its output.
    setGeneratedSource({ id: progressRef.current?.historyResultId ?? progressRef.current?.jobId, config, created_at: new Date(completedAt).toISOString() })
    if (mode === 'apply') {
      setFinalResult(result)
    } else {
      setCurrentResult(result)
      setFinalResult(null)
      setHistoryItem(null)
      setSuggestions(normalizeUpgradeSuggestions(result.upgrade_suggestions))
    }
    setSection('result')
    setLastGeneratedSignature(signature)
    refreshWorkspaceResults()
  }, [refreshWorkspaceResults])

  useEffect(() => {
      if (optimizeInFlightRef.current) return
      const modes: ScheduleProgressState['mode'][] = ['apply', 'generate']
      const active = modes
        .map((mode) => {
          const storageKey = buildOptimizeJobStorageKey(profileId, license.order_hash, optimizeSignature, mode)
          clearLegacyOptimizeJobStorage(profileId, license.order_hash, optimizeSignature, mode)
          return { mode, storageKey, entry: readActiveOptimizeJob(storageKey) }
        })
        .find(({ entry }) => isActiveOptimizeJob(entry?.job ?? null))
      if (!active || !active.entry || !isActiveOptimizeJob(active.entry.job)) return
      if (optimizeRestoreKeyRef.current === active.storageKey) return
      const activeJob = active.entry.job
      const restoredConfig = activeConfigRef.current
      const startedAt = active.entry.progress?.startedAt ?? (Date.parse(activeJob.submitted_at) || Date.now())
  
      optimizeRestoreKeyRef.current = active.storageKey
      optimizeInFlightRef.current = true
      setLoading(true)
      setInlineError(null)
      progressRef.current = active.entry.progress ?? null
  
      let cancelled = false
      void (async () => {
        let completed = false
        try {
          const result = await pollOptimizeJob(
            activeJob,
            active.storageKey,
            active.mode,
            active.mode === 'apply' ? copy.optimize.pages_tool_optimize_useOptimizeWorkflow_011 : copy.optimize.pages_tool_optimize_useOptimizeWorkflow_012,
            () => cancelled,
          )
          if (cancelled) return
          completed = true
          publishResult(result, active.mode, restoredConfig, startedAt, optimizeSignature)
        } catch (error) {
          if (!cancelled && !isOptimizeJobPollCancelled(error)) {
            clearActiveOptimizeJob(active.storageKey)
            if (!isOptimizationJobCancelledError(error)) {
              setInlineError({
                scope: active.mode === 'apply' ? 'apply' : 'generate',
                message: formatOptimizeError(error instanceof Error ? error.message : String(error)),
                jobId: getOptimizationFailureJobId(error),
                ...getOptimizationFailureRecovery(error),
              })
            }
          }
        } finally {
          if (!cancelled) {
            void refreshInventory()
            optimizeInFlightRef.current = false
            setLoading(false)
            flushPendingLicenseSync()
            if (!completed && progressRef.current?.estimatePhase !== 'cancelled'
              && progressRef.current?.billing?.status !== 'released') {
              progressRef.current = null
              setProgress(null)
            }
          }
        }
      })()
  
      return () => {
        cancelled = true
        optimizeInFlightRef.current = false
        if (optimizeRestoreKeyRef.current === active.storageKey) optimizeRestoreKeyRef.current = null
      }
    }, [flushPendingLicenseSync, license.order_hash, optimizeSignature, pollOptimizeJob, profileId, publishResult, refreshInventory])

  const runOptimize = useCallback(async (input: { config: LicenseConfig; operators: LicenseFile['operators']; signature: string }, includeUpgradeSuggestions: boolean, useItems: SystemItemCode[] = [], billingOperation: 'main_schedule' | 'incremental_recompute' = 'main_schedule', baselineHistoryId?: string) => {
      const quote = billingOperation === 'incremental_recompute' ? incrementalBillingQuote : billingQuote
      const quoteError = billingOperation === 'incremental_recompute' ? incrementalBillingQuoteError : billingQuoteError
      const refreshQuote = billingOperation === 'incremental_recompute' ? refreshIncrementalBillingQuote : loadBillingQuote
      return await submitWithMeteredBillingQuote({
        profileKind: profile.kind, quote, quoteError, refreshQuote,
        requireQuote: billingOperation === 'incremental_recompute' && addOnQuoteRequired,
        submit: async (quote) => runOptimizeJob({
          kind: 'schedule',
          identity: { type: 'profile', profileId },
          operators: input.operators,
          config: input.config,
          includeUpgradeSuggestions,
          ...(billingOperation !== 'main_schedule' && { billing_operation: billingOperation }),
          ...(baselineHistoryId && { baseline_history_id: baselineHistoryId }),
          ...(useItems.length > 0 && { use_items: useItems }),
          ...(quote && { billing_quote_id: quote.quote_id, pricing_version: quote.pricing_version, accepted_max_points: quote.charge }),
        }, 'generate', copy.optimize.pages_tool_optimize_useOptimizeWorkflow_013, input.signature),
      })
    }, [addOnQuoteRequired, billingQuote, billingQuoteError, incrementalBillingQuote, incrementalBillingQuoteError, loadBillingQuote, profile.kind, profileId, refreshIncrementalBillingQuote, runOptimizeJob])

  const executeGeneration = useCallback(async (billingOperation: 'main_schedule' | 'incremental_recompute') => {
      const generation = workflowGeneration.current
      const current = () => generation === workflowGeneration.current
      await guardPersonalUseDeclaration('optimization_generate', async () => {
      if (!current() || licenseSyncing || loading || optimizeInFlightRef.current) return
      setWorkspaceError(null)
      if (billingOperation === 'incremental_recompute' && !latestWorkspaceResult) {
        setInlineError({ scope: 'generate', message: copy.optimize.pages_tool_optimize_useOptimizeWorkflow_024 })
        return
      }
      if (configValidationMessage) {
        showConfigValidationToast(configValidationMessage)
        return
      }
      workspaceRefresh.current?.abort()
      optimizeInFlightRef.current = true
      setInlineError(null)
      setLoading(true)
      const saved = await flushConfigSave().catch(() => false)
      if (!current()) return
      // A successful save may have merged edits from another tab before React renders them.
      const confirmed = saved ? getSavedWorkspace() : null
      const config = confirmed?.config && normalizeConfig(confirmed.config)
      if (confirmed?.profile_id !== profileId || !confirmed.operators || !config || !validateScheduleConfig(config).ok) {
        setInlineError({ scope: 'generate', message: copy.optimize.generation.save_failed, retry: 'save' })
        optimizeInFlightRef.current = false
        setLoading(false)
        return
      }
      const operators = mergeOperators(confirmed.operators, confirmed.elite_overrides ?? {})
      const signature = buildOptimizeSignature(operators, config)
      if (billingOperation === 'incremental_recompute') {
        const baseline = confirmed.latest_result ?? confirmed.result_history[0]
        const unchanged = hasResult && lastGeneratedSignature === signature
        if (unchanged || baseline?.id !== latestWorkspaceResult?.id) {
          setInlineError({ scope: 'generate', message: unchanged ? copy.optimize.pages_tool_optimize_useOptimizeWorkflow_025 : copy.optimize.pages_tool_optimize_useOptimizeWorkflow_024 })
          optimizeInFlightRef.current = false
          setLoading(false)
          return
        }
      }
      let completed = false
      const selectedItems: SystemItemCode[] = []
      if (billingOperation === 'main_schedule') {
        if (usePriorityCoupon && (priorityCouponBalance?.available ?? 0) > 0) selectedItems.push('priority_compute_coupon')
        if (!isProfileExpired(profile) && useTrainingDiagnosisCoupon && !userCanUseUpgradeFeatures && (itemBalances.training_diagnosis_coupon ?? 0) > 0) selectedItems.push('training_diagnosis_coupon')
      }
      const includeSuggestions = userCanUseUpgradeFeatures || selectedItems.includes('training_diagnosis_coupon')
      const startedAt = Date.now()
      const initialProgress: ScheduleProgressState = {
        mode: 'generate', startedAt, lastUpdatedAt: startedAt,
        upgradeSuggestionsRequested: includeSuggestions, upgradeSuggestionsAllowed: includeSuggestions,
      }
      progressRef.current = initialProgress
      setProgress(initialProgress)
      try {
        const generated = await runOptimize(
          { config, operators, signature },
          includeSuggestions,
          selectedItems,
          billingOperation,
          billingOperation === 'incremental_recompute' ? latestWorkspaceResult?.id : undefined,
        )
        if (!current()) return
        completed = true
        publishResult(generated, 'generate', config, startedAt, signature)
      } catch (e) {
        if (current() && !isOptimizationJobCancelledError(e)) {
          setInlineError({ scope: 'generate', message: formatOptimizeError((e as Error).message), jobId: getOptimizationFailureJobId(e), ...getOptimizationFailureRecovery(e) })
        }
      } finally {
        if (!current()) return
        setUsePriorityCoupon(false)
        setUseTrainingDiagnosisCoupon(false)
        void refreshInventory()
        optimizeInFlightRef.current = false
        setLoading(false)
        flushPendingLicenseSync()
        if (!completed && progressRef.current?.estimatePhase !== 'cancelled'
          && progressRef.current?.billing?.status !== 'released') {
          progressRef.current = null
          setProgress(null)
        }
      }
      })
    }, [getSavedWorkspace, profileId, configValidationMessage, flushConfigSave, flushPendingLicenseSync, guardPersonalUseDeclaration, hasResult, itemBalances.training_diagnosis_coupon, lastGeneratedSignature, latestWorkspaceResult, licenseSyncing, loading, priorityCouponBalance?.available, profile, publishResult, refreshInventory, runOptimize, showConfigValidationToast, usePriorityCoupon, useTrainingDiagnosisCoupon, userCanUseUpgradeFeatures])

  const handleGenerate = useCallback(() => executeGeneration('main_schedule'), [executeGeneration])
  const handleIncrementalRecompute = useCallback(() => executeGeneration('incremental_recompute'), [executeGeneration])

  const resultId = resultSource ? resultSource.id : latestWorkspaceResult?.id
  const handleDownloadMAA = useCallback(() => { void downloadMaaResult(resultId) }, [downloadMaaResult, resultId])
  const handleDownloadFullResult = useCallback(() => { void downloadFullResult(resultId) }, [downloadFullResult, resultId])

  return {
    queries,
    commands: {
      ...workspaceCommands, updateConfig, retryConfigSave, handleApplyScenarioConfig, handleGenerate, handleIncrementalRecompute,
      handleDownloadMAA, handleDownloadFullResult, downloadMaaResult, downloadFullResult,
      setUsePriorityCoupon, setUseTrainingDiagnosisCoupon, ...queryCommands,
    },
    state: {
      progress, suggestions, currentResult, finalResult, historyItem, loading, licenseSyncing, configSyncStatus,
      workspaceBusyAction, usePriorityCoupon, useTrainingDiagnosisCoupon, activeConfig, mergedOperators,
    },
    view: {
      inlineError, configToast, workspaceNotice, workspaceError, failedRead, configChanged, configValidation, configPresetLabel,
      ...resultView, resultSource, exportFailure, downloadNotice, declarationDialog,
    },
  }
}
