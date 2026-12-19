import { useEffect, useMemo, useState } from 'react'
import type { LicenseConfig, LicenseOperator, OptimizeResult, WorkspaceResultHistoryItem } from '../../../lib/types'
import { allowsInventoryProductRebalance, normalizeConfig } from '../../../lib/config'
import { canonicalJson, scheduleOperatorDigest } from '../../../lib/crypto'
import { APP_BUILD_META } from '../../../lib/build-meta'
import { describeConfigDiff } from '../../../lib/workspace-history'
import { buildOptimizeSignature } from './workflow-utils'

type ResultCheck = 'checking' | 'current' | 'manual' | 'unverified' | 'operators' | 'config' | 'both'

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
  const generated = Boolean(currentResult || finalResult)
  const resultConfig = generated ? generatedConfig : historyItem?.config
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

  const hasResult = generated || Boolean(historyItem)
  const historyDigest = !generated && historyItem?.source === 'generated'
    && historyItem.match_data_version === APP_BUILD_META.data_version
    ? historyItem.operator_digest : undefined
  const [checked, setChecked] = useState<{ operators: LicenseOperator[]; digest: string | null } | null>(null)
  useEffect(() => {
    if (!historyDigest) return
    let active = true
    void scheduleOperatorDigest(mergedOperators).catch(() => null).then(digest => {
      if (active) setChecked({ operators: mergedOperators, digest })
    })
    return () => { active = false }
  }, [historyDigest, mergedOperators])

  // Hold the generated configuration fixed to isolate local operator changes.
  const localOperatorsChanged = useMemo(() => generated && generatedConfig && lastGeneratedSignature
    ? buildOptimizeSignature(mergedOperators, generatedConfig) !== lastGeneratedSignature : false,
  [generated, generatedConfig, lastGeneratedSignature, mergedOperators])
  function compareResult(): ResultCheck | null {
    if (!hasResult) return null
    if (generated && lastGeneratedSignature === optimizeSignature) return 'current'
    if (!generated && historyItem?.source === 'manual') return 'manual'
    if (historyDigest && checked?.operators !== mergedOperators) return 'checking'
    const digest = historyDigest && checked?.digest
    if (localOperatorsChanged || (digest && digest !== historyDigest)) return resultConfigChanged ? 'both' : 'operators'
    if (resultConfigChanged) return 'config'
    if (digest && resultConfig) return 'current'
    return 'unverified'
  }
  const resultCheck = compareResult()
  return { hasResult, resultCheck, resultIsCurrent: resultCheck === 'current', resultConfigChanged, configDiffRows }
}

function normalizeResultConfig(config: LicenseConfig, canEditConfig: boolean): LicenseConfig {
  const normalized = normalizeConfig(config)
  // Saved results include inventory defaults resolved by the server.
  normalized.allow_product_rebalance = allowsInventoryProductRebalance(normalized, canEditConfig)
  normalized.auto_balance_source = normalized.allow_product_rebalance ? 'intermediate_inventory' : 'limited_config'
  return normalized
}
