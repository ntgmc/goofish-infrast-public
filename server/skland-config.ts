import { ensureSklandCredentialSecret } from './handlers/skland-client'
import { isSklandRegion } from '../shared/skland-region'
import { validateConnectorUrl } from './skland-transport'
import { decryptMachineSecret, listSklandConnectorDirectory, touchServiceMachine } from './storage/service-machine-store'
import { initializeSklandConnectorRegistry, setSklandConnectorRegistryLoader, setSklandConnectorMachineToucher } from './skland-registry'

const MIN_UID_HASH_SECRET_LENGTH = 32

export class SklandConfigurationError extends Error {
  readonly code = 'skland_service_not_configured'

  constructor() {
    super('森空岛服务配置无效，请联系管理员。')
    this.name = 'SklandConfigurationError'
  }
}

export function ensureSklandServiceConfiguration(): void {
  try {
    ensureSklandCredentialSecret()
    getFreePreviewUidHashSecret()
  } catch (error) {
    if (error instanceof SklandConfigurationError) throw error
    throw new SklandConfigurationError()
  }
}

export async function initializeSklandServiceConfiguration(): Promise<void> {
  setSklandConnectorRegistryLoader(async () => (await listSklandConnectorDirectory()).map(row => {
    if (!isSklandRegion(row.region) || row.region === 'local') throw new SklandConfigurationError()
    if (row.machine_id !== null) {
      try {
        const token = decryptMachineSecret(row.encrypted_token)
        if (token.length < 32 || /\s/.test(token)) throw new SklandConfigurationError()
        return { machineId: row.machine_id, region: row.region, url: validateConnectorUrl(row.endpoint_url), token, revision: row.revision }
      } catch {
        // A bad token must not hand this region back to environment configuration.
      }
    }
    return { region: row.region }
  }))
  setSklandConnectorMachineToucher(touchServiceMachine)
  await initializeSklandConnectorRegistry()
}

export function getFreePreviewUidHashSecret(): string {
  const secret = process.env.FREE_PREVIEW_UID_HASH_SECRET?.trim()
  if (!secret || secret.length < MIN_UID_HASH_SECRET_LENGTH) {
    throw new SklandConfigurationError()
  }
  return secret
}
