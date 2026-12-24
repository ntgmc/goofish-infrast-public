import { getSklandRegionOptions } from '../skland-transport'
import { jsonResponse } from './user-auth'

export default async function sklandRegionsHandler(req: Request): Promise<Response> {
  if (req.method !== 'GET') return jsonResponse({ error: 'Method not allowed' }, 405)
  const options = await getSklandRegionOptions()
  const headers = { 'Cache-Control': 'no-store' }
  if (!options.regions.length) return jsonResponse({ error: '森空岛暂无可用地区，请稍后重试。' }, 503, headers)
  return jsonResponse(options, 200, headers)
}
