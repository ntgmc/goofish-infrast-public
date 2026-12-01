import { getSklandRegionOptions } from '../skland-transport'
import { jsonResponse } from './user-auth'

export default async function sklandRegionsHandler(req: Request): Promise<Response> {
  if (req.method !== 'GET') return jsonResponse({ error: 'Method not allowed' }, 405)
  return jsonResponse(getSklandRegionOptions(), 200, { 'Cache-Control': 'no-store' })
}
