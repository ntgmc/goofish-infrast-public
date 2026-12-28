import catalog from '../product/catalog.json'

export const profileSkus = {
  month: 'single_account_monthly',
  half_year: 'single_account_half_year',
  year: 'single_account_annual',
  lifetime: 'single_account_lifetime',
} as const
export type ProfileCdkDuration = keyof typeof profileSkus
export const profileDurations = Object.keys(profileSkus) as ProfileCdkDuration[]

export function profileDuration(value: unknown): ProfileCdkDuration | null {
  if (value === undefined) return 'lifetime'
  return profileDurations.find(duration => duration === value) ?? null
}

export function profilePlan(duration: ProfileCdkDuration) {
  const sku = catalog.skus[profileSkus[duration]]
  return {
    days: sku.duration_days,
    comparisons: catalog.policies.metered_billing.scenario_quotas[duration],
    archives: sku.archive_slots,
  }
}
