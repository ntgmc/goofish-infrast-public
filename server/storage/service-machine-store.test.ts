import { expect, it, vi } from 'vitest'
import { changeServiceMachine, decryptMachineSecret } from './service-machine-store'

const query = vi.hoisted(() => vi.fn())
vi.mock('./postgres', () => ({ withTransaction: (run: (client: unknown) => unknown) => run({ query }) }))

it('encrypts connector tokens and keeps them out of machine audit snapshots', async () => {
  vi.stubEnv('SERVICE_MACHINE_SECRET', 'service-machine-test-secret')
  const token = 'connector-token-with-more-than-32-characters'
  query.mockResolvedValueOnce({ rowCount: 1 }).mockResolvedValueOnce({ rows: [{ revision: 1 }] })
  try {
    await changeServiceMachine({ action: 'create_skland_connector', operation_id: crypto.randomUUID(), display_name: '测试连接器',
      region: 'guangzhou', endpoint_url: 'https://connector.example', token },
    { actorUsername: 'test', reason: 'test creation', requestId: 'create' })
    const encrypted = query.mock.calls[1][1][4]
    expect(encrypted).toMatch(/^SERVICE-MACHINE-V1:/)
    expect(decryptMachineSecret(encrypted)).toBe(token)
    expect(JSON.stringify(query.mock.calls[2])).not.toContain(token)
    expect(JSON.stringify(query.mock.calls[2])).not.toContain(encrypted)
  } finally { vi.unstubAllEnvs() }
})
