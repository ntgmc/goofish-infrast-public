import { randomUUID } from 'node:crypto'
import { authenticateAdminRequest } from './admin-auth'
import { jsonResponse } from './license-utils'
import { getValidatedJson } from '../security/request-validation'
import { requestSchemas } from '../security/request-policy'
import { getRequestClientIp } from '../security/client-ip'
import {
  createSklandConnectorMachine,
  deleteServiceMachine,
  listServiceMachines,
  updateServiceMachine,
} from '../storage/service-machine-store'
import { invalidateSklandConnectorRegistry } from '../skland-transport'
import { recordAdminOperationAudit } from '../storage/admin-operation-audit-store'

export default async function adminServiceMachinesHandler(req: Request): Promise<Response> {
  const authentication = await authenticateAdminRequest(req, req.method === 'GET' ? 'optimization_view' : { capability: 'admin_manage', requireRecentLogin: true })
  if (!authentication.ok) return authentication.response
  if (req.method === 'GET') return noStore(jsonResponse({ machines: await listServiceMachines() }))
  if (req.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405)

  try {
    const body = await getValidatedJson(req, requestSchemas.adminServiceMachines)
    const requestId = req.headers.get('x-request-id')?.trim() || randomUUID()
    const clientIp = getRequestClientIp(req)
    if (body.action === 'create_skland_connector') {
      const endpointUrl = validateEndpointUrl(body.endpoint_url)
      const machineId = `skland-${randomUUID()}`
      await createSklandConnectorMachine({
        machineId,
        displayName: body.display_name,
        region: body.region,
        endpointUrl,
        token: body.token,
      })
      invalidateSklandConnectorRegistry()
      await audit(authentication.username, requestId, clientIp, 'service_machine.create', machineId, body.reason, null, {
        service_type: 'skland_connector', display_name: body.display_name, region: body.region, endpoint_url: endpointUrl,
      })
      return noStore(jsonResponse({ ok: true, machine_id: machineId }, 201))
    }

    if (body.action === 'update') {
      const endpointUrl = body.endpoint_url === undefined ? undefined : validateEndpointUrl(body.endpoint_url)
      const updated = await updateServiceMachine({
        machineId: body.machine_id,
        displayName: body.display_name,
        region: body.region,
        endpointUrl,
        token: body.token,
        enabled: body.enabled,
      })
      if (!updated) return jsonResponse({ error: '服务机器不存在或不可修改。' }, 404)
      invalidateSklandConnectorRegistry()
      await audit(authentication.username, requestId, clientIp, 'service_machine.update', body.machine_id, body.reason, null, {
        display_name: body.display_name, region: body.region, endpoint_url: endpointUrl, enabled: body.enabled,
        token_updated: body.token !== undefined,
      })
      return noStore(jsonResponse({ ok: true }))
    }

    const deleted = await deleteServiceMachine(body.machine_id)
    if (!deleted) return jsonResponse({ error: '仅支持删除森空岛连接机器，或机器不存在。' }, 404)
    invalidateSklandConnectorRegistry()
    await audit(authentication.username, requestId, clientIp, 'service_machine.delete', body.machine_id, body.reason, null, null)
    return noStore(jsonResponse({ ok: true }))
  } catch (error) {
    if (error instanceof Error && error.message === 'invalid_endpoint') return jsonResponse({ error: '连接服务地址必须是 HTTPS，或本机回环 HTTP 地址。' }, 400)
    if (isUniqueViolation(error)) return jsonResponse({ error: '服务机器已存在。' }, 409)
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

async function audit(actorUsername: string, requestId: string, clientIp: string | null, action: string, targetId: string, reason: string, before: unknown, after: unknown) {
  await recordAdminOperationAudit({ actorUsername, action, targetType: 'service_machine', targetId, reason, requestId, clientIp, before, after })
}

function isUniqueViolation(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === '23505')
}

function noStore(response: Response): Response {
  response.headers.set('Cache-Control', 'no-store')
  return response
}

