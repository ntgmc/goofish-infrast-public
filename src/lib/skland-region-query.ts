import { queryOptions } from '@tanstack/react-query'
import { z } from 'zod'
import { apiJson } from './api-client'
import { SKLAND_REGIONS } from './skland-region'
import { copy } from '../copy'

const regionOptionsSchema = z.object({
  regions: z.array(z.enum(SKLAND_REGIONS)).min(1),
  default_region: z.enum(['guangzhou', 'hangzhou', 'local']).nullable(),
}).refine((options) => options.default_region === null || options.regions.includes(options.default_region))

export const sklandRegionsQueryOptions = queryOptions({
  queryKey: ['public', 'skland-regions'],
  staleTime: 0,
  refetchOnReconnect: false,
  queryFn: async ({ signal }) => regionOptionsSchema.parse(await apiJson('/api/skland/regions', {
    signal, fallbackMessage: copy.skland.regionsFailed,
  })),
})
