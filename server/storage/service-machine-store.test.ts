import { afterEach, describe, expect, it, vi } from 'vitest'

const query = vi.hoisted(() => vi.fn(async () => ({ rows: [], rowCount: 1 })))
vi.mock('./postgres', () => ({ query }))

import {
  createSklandConnectorMachine,
  decryptMachineSecret,
  updateServiceMachine,
} from './service-machine-store'

const originalSecret = process.env.SERVICE_MACHINE_SECRET

afterEach(() => {
  query.mockClear()
  if (originalSecret === undefined) delete process.env.SERVICE_MACHINE_SECRET
  else process.env.SERVICE_MACHINE_SECRET = originalSecret
})

describe('service machine store', () => {
  it('encrypts connector tokens before writing them to PostgreSQL', async () => {
    process.env.SERVICE_MACHINE_SECRET = 'service-machine-test-secret'
    await createSklandConnectorMachine({
      machineId: 'skland-test', displayName: '测试连接器', region: 'guangzhou',
      endpointUrl: 'https://connector.example/', token: 'connector-token-with-more-than-32-characters',
    })
    const encrypted = query.mock.calls[0]?.[1]?.[4]
    expect(encrypted).toEqual(expect.stringMatching(/^SERVICE-MACHINE-V1:/))
    expect(decryptMachineSecret(String(encrypted))).toBe('connector-token-with-more-than-32-characters')
  })

  it('updates only supplied fields so enabling a machine keeps its secret', async () => {
    await updateServiceMachine({ machineId: 'skland-test', enabled: false })
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('set updated_at = now(), enabled = $1'),
      [false, 'skland-test'],
    )
  })
})
