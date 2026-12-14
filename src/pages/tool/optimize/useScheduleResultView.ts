import { useEffect, useMemo, useState } from 'react'
import type { LicenseConfig, LicenseOperator, OptimizeResult, WorkspaceResultHistoryItem } from '../../../lib/types'
import { allowsInventoryProductRebalance, normalizeConfig } from '../../../lib/config'
import { canonicalJson, scheduleOperatorDigest } from '../../../lib/crypto'
import { APP_BUILD_META } from '../../../lib/build-meta'
import { describeConfigDiff } from '../../../lib/workspace-history'

export function useScheduleResultView({
  currentResult, finalResult, historyItem, activeConfig, generatedConfig, userCanEditConfig,
  mergedOperators, optimizeSignature, lastGeneratedSignature,
}: {
  currentResult: OptimizeResult | null
  finalResult: OptimizeResult | null
  historyItem: WorkspaceResultHistoryItem | null
  activeConfig: LicenseConfig
  generatedConfig: LicenseConfig | null
  userCanEditConfig: boolean
  mergedOperators: LicenseOperator[]
  optimizeSignature: string
  lastGeneratedSignature: string | null
}) {
  const resultConfig = currentResult || finalResult ? generatedConfig : historyItem?.config
  const comparedConfigs = useMemo(() => ({
    current: normalizeResultConfig(activeConfig, userCanEditConfig),
    previous: resultConfig ? normalizeResultConfig(resultConfig, userCanEditConfig) : null,
  }), [activeConfig, resultConfig, userCanEditConfig])
  const configDiffRows = useMemo(
      () => describeConfigDiff(comparedConfigs.current, comparedConfigs.previous),
      [comparedConfigs]
    )
  const resultConfigChanged = Boolean(comparedConfigs.previous
    && canonicalJson(comparedConfigs.current) !== canonicalJson(comparedConfigs.previous))

  const hasResult = Boolean(finalResult || currentResult || historyItem)

  const historyDigest = historyItem?.source === 'generated' && historyItem.config && !resultConfigChanged
    && historyItem.match_data_version === APP_BUILD_META.data_version
    ? historyItem.operator_digest : undefined
  const [verifiedHistory, setVerifiedHistory] = useState<{ signature: string; digest: string } | null>(null)
  useEffect(() => {
    if (!historyDigest) return
    let active = true
    void scheduleOperatorDigest(mergedOperators).then((digest) => {
      if (active && digest === historyDigest) setVerifiedHistory({ signature: optimizeSignature, digest })
    }).catch(() => { /* Without Web Crypto the history remains available for manual selection. */ })
    return () => { active = false }
  }, [historyDigest, mergedOperators, optimizeSignature])
  const resultIsCurrent = hasResult && (lastGeneratedSignature === optimizeSignature
    || (verifiedHistory?.signature === optimizeSignature && verifiedHistory.digest === historyDigest))

  return { hasResult, resultIsCurrent, resultConfigChanged, configDiffRows }
}

function normalizeResultConfig(config: LicenseConfig, canEditConfig: boolean): LicenseConfig {
  const normalized = normalizeConfig(config)
  // Saved results include inventory defaults resolved by the server.
  normalized.allow_product_rebalance = allowsInventoryProductRebalance(normalized, canEditConfig)
  normalized.auto_balance_source = normalized.allow_product_rebalance ? 'intermediate_inventory' : 'limited_config'
  return normalized
}
