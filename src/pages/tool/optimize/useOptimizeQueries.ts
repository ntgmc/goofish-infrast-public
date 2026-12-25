import { getPermissionMode } from '../../../lib/license'
import { hasCapability, isProfileExpired } from '../../../lib/product-catalog'
import { METERED_BILLING_AVAILABLE } from '../../../lib/site-features'
import type { LicenseFile, UserGameAccount, UserWorkspace } from '../../../lib/types'
import { hasFreePreviewAccess, isFreePreviewTrialActive } from '../tool-utils'
import { useInventoryBalances } from './useInventoryBalances'
import { useMeteredBillingQuote } from './useMeteredBillingQuote'
import { useResultHistoryPagination } from './useResultHistoryPagination'

export function useOptimizeQueries(profile: UserGameAccount, profileId: string, license: LicenseFile, workspace: UserWorkspace | null) {
  const metered = profile.kind === 'metered_personal' || profile.kind === 'metered_commercial'
  const addOnQuoteRequired = METERED_BILLING_AVAILABLE && metered
  const billing = useMeteredBillingQuote(profile.kind, profileId)
  const incremental = useMeteredBillingQuote(profile.kind, profileId, 'incremental_recompute', addOnQuoteRequired)
  const scenario = useMeteredBillingQuote(profile.kind, profileId, 'scenario_comparison', addOnQuoteRequired)
  const inventory = useInventoryBalances(profile.user_id, profileId)
  const history = useResultHistoryPagination(profileId, workspace, profile.user_id)
  const isPreviewProfile = hasFreePreviewAccess(profile)
  const isRestrictedPreview = isPreviewProfile && !isFreePreviewTrialActive(profile)
  const permission = isProfileExpired(profile) ? 'recommended' : getPermissionMode(license)
  const scenarioEligible = !isPreviewProfile && profile.status === 'active' && !profile.archived_at && (!metered || addOnQuoteRequired)
  const userHasScenarioLabCapability = scenarioEligible && hasCapability({ permission }, 'run_scenario_comparison')
  return {
    queries: {
      profile, permission, isPreviewProfile, isRestrictedPreview, userHasScenarioLabCapability,
      userCanEditConfig: hasCapability({ permission }, 'edit_full_config'),
      userCanUseIntermediateAutoConfig: isPreviewProfile || hasCapability({ permission }, 'use_intermediate_auto_config'),
      userCanDownloadFullResult: hasCapability({ kind: profile.kind, permission }, 'export_full_result_json'),
      userCanExportMaaWithoutCoupon: hasCapability({ kind: profile.kind, permission }, 'export_maa_json'),
      userCanViewFullData: hasCapability({ kind: profile.kind, permission }, 'view_full_data'),
      userCanUseUpgradeFeatures: !isRestrictedPreview && hasCapability({ permission }, 'view_upgrade_suggestions'),
      userCanUseScenarioLab: scenarioEligible && (userHasScenarioLabCapability || addOnQuoteRequired || (inventory.balances.scenario_simulation_coupon ?? 0) > 0),
      scenarioCouponRequired: !userHasScenarioLabCapability && !addOnQuoteRequired,
      scenarioQuoteRequired: addOnQuoteRequired,
      billingQuote: billing.quote, billingQuoteLoading: billing.loading, billingQuoteError: billing.error,
      scenarioBillingQuote: scenario.quote, scenarioBillingQuoteLoading: scenario.loading, scenarioBillingQuoteError: scenario.error,
      itemBalances: inventory.balances, priorityCouponBalance: inventory.priorityCouponBalance, profileCapacity: inventory.capacity,
      inventoryLoaded: inventory.loaded, inventoryLoading: inventory.loading, inventoryError: inventory.error,
      savedConfigs: workspace?.saved_configs ?? [], latestWorkspaceResult: workspace?.latest_result ?? history.resultHistory[0] ?? null,
      resultHistory: history.resultHistory, archivedResults: history.archivedResults,
      resultHistoryHasMore: history.resultHistoryHasMore, archivedResultsHasMore: history.archivedResultsHasMore,
      resultHistoryLoadingScope: history.loadingScope, resultHistoryError: history.error,
    },
    commands: {
      refreshInventory: inventory.refresh, refreshBillingQuote: billing.refresh, refreshScenarioBillingQuote: scenario.refresh,
      loadMoreResultHistory: history.loadMoreResultHistory, loadMoreArchivedResults: history.loadMoreArchivedResults,
    },
    incremental,
  }
}
