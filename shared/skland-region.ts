export const SKLAND_REGIONS = ['guangzhou', 'hangzhou', 'seoul', 'us', 'local'] as const
export type SklandRegion = typeof SKLAND_REGIONS[number]
export type SklandRegionOptions = { regions: SklandRegion[]; default_region: SklandRegion | null }

export function isSklandRegion(value: unknown): value is SklandRegion {
  return SKLAND_REGIONS.some((region) => region === value)
}
