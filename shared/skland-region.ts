export const SKLAND_REGIONS = ['hangzhou', 'guangzhou', 'local'] as const
export type SklandRegion = typeof SKLAND_REGIONS[number]
export type SklandRegionOptions = { regions: SklandRegion[]; default_region: SklandRegion }

export function isSklandRegion(value: unknown): value is SklandRegion {
  return value === 'hangzhou' || value === 'guangzhou' || value === 'local'
}
