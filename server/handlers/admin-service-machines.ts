import { randomUUID } from 'node:crypto'
import { authenticateAdminRequest } from './admin-auth'
import { jsonResponse } from './license-utils'
import { getValidatedJson } from '../security/request-validation'
import { requestSchemas } from '../security/request-policy'
import { getRequestClientIp } from '../security/client-ip'
import { changeServiceMachine, listServiceMachines } from '../storage/service-machine-store'
import { invalidateSklandConnectorRegistry } from '../skland-transport'

export default async function adminServiceMachinesHandler(req: Request): Promise<Response> {
  const authentication = await authenticateAdminRequest(req, req.method === 'GET' ? 'optimization_view' : { capability: 'admin_manage', requireRecentLogin: true })
  if (!authentication.ok) return authentication.response
  if (req.method === 'GET') return noStore(jsonResponse({ machines: await listServiceMachines() }))
  if (req.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405)

  const body = await getValidatedJson(req, requestSchemas.adminServiceMachines)
  try {
    if (body.action !== 'delete' && body.endpoint_url !== undefined) body.endpoint_url = validateEndpointUrl(body.endpoint_url)
    const result = await changeServiceMachine(body, {
      actorUsername: authentication.username, requestId: req.headers.get('x-request-id')?.trim() || randomUUID(),
      clientIp: getRequestClientIp(req), reason: body.reason,
    })
    if (result === 'conflict') return jsonResponse({ error: '配置已变更，请刷新列表并核对最新配置后重试。' }, 409)
    if (result === 'disable_first') return jsonResponse({ error: '只能删除已停用的森空岛连接服务。' }, 409)
    if (result === 'invalid') return jsonResponse({ error: '排班服务不能配置连接地址、地区或令牌。' }, 400)
    invalidateSklandConnectorRegistry()
    return noStore(jsonResponse({ ok: true, ...result }, body.action === 'create_skland_connector' && !result.replayed ? 201 : 200))
  } catch (error) {
    if (error instanceof Error && error.message === 'invalid_endpoint') return jsonResponse({ error: '连接服务地址必须是 HTTPS，或本机回环 HTTP 地址。' }, 400)
    console.error('admin service machines error:', error instanceof Error ? error.name : 'UnknownError')
    return jsonResponse({ error: 'Internal server error' }, 500)
  }
}

function validateEndpointUrl(value: string): string {
  let parsed: URL
  try { parsed = new URL(value) } catch { throw new Error('invalid_endpoint') }
  if (parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/'
    || (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(parsed.hostname)))) {
    throw new Error('invalid_endpoint')
  }
  return parsed.origin
}

function noStore(response: Response): Response {
  response.headers.set('Cache-Control', 'no-store')
  return response
}
