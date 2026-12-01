export const SKLAND_REGIONS = ['hangzhou', 'guangzhou'] as const
export type SklandRegion = typeof SKLAND_REGIONS[number]
export const DEFAULT_SKLAND_REGION: SklandRegion = 'hangzhou'

export function isSklandRegion(value: unknown): value is SklandRegion {
  return value === 'hangzhou' || value === 'guangzhou'
}
