import { createServer, type Server } from 'node:http'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApiProcess, resolveApiPort, type ApiProcessHooks } from './api-process'
import { getBackgroundWorkerHealth } from './background-worker-runtime'
import { initializeOptimizeQueueMaintenance, shutdownOptimizeQueueMaintenance, waitForOptimizeQueueMaintenanceIdle } from './optimize-queue-maintenance'
import * as jobs from './storage/optimize-job-store'
import {
  getServiceLifecycleState,
  setServiceLifecycleStateForTesting,
} from './lifecycle'

const servers: Server[] = []
const originalExitCode = process.exitCode

beforeEach(() => {
  setServiceLifecycleStateForTesting('starting')
  vi.spyOn(console, 'log').mockImplementation(() => undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

afterEach(async () => {
  await Promise.all(servers.splice(0).map(closeServer))
  setServiceLifecycleStateForTesting('ready')
  process.exitCode = originalExitCode
  vi.restoreAllMocks()
})

describe('API process lifecycle', () => {
  it('fails fast in production when account deletion cannot hash depot identities', () => {
    const previousNodeEnv = process.env.NODE_ENV
    const previousPublicAppUrl = process.env.PUBLIC_APP_URL
    const previousDepotSecret = process.env.DEPOT_SAMPLE_HASH_SECRET
    const previousTrustedProxies = process.env.TRUSTED_PROXY_ADDRESSES
    process.env.NODE_ENV = 'production'
    process.env.PUBLIC_APP_URL = 'https://example.test'
    process.env.TRUSTED_PROXY_ADDRESSES = '127.0.0.1,::1'
    delete process.env.DEPOT_SAMPLE_HASH_SECRET

    try {
      expect(() => createApiProcess(createHooks(), createDependencies().values))
        .toThrow('DEPOT_SAMPLE_HASH_SECRET is required in production')
    } finally {
      restoreEnvironment('NODE_ENV', previousNodeEnv)
      restoreEnvironment('PUBLIC_APP_URL', previousPublicAppUrl)
      restoreEnvironment('DEPOT_SAMPLE_HASH_SECRET', previousDepotSecret)
      restoreEnvironment('TRUSTED_PROXY_ADDRESSES', previousTrustedProxies)
    }
  })

  it('fails fast in production when Skland secrets are missing or unstable', () => {
    const names = [
      'NODE_ENV',
      'PUBLIC_APP_URL',
      'DEPOT_SAMPLE_HASH_SECRET',
      'SKLAND_CREDENTIAL_SECRET',
      'FREE_PREVIEW_UID_HASH_SECRET',
      'TRUSTED_PROXY_ADDRESSES',
    ] as const
    const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]))
    process.env.NODE_ENV = 'production'
    process.env.PUBLIC_APP_URL = 'https://example.test'
    process.env.DEPOT_SAMPLE_HASH_SECRET = 'stable-depot-hash-secret'
    process.env.FREE_PREVIEW_UID_HASH_SECRET = 'stable-free-preview-hmac-secret-at-least-32'
    process.env.TRUSTED_PROXY_ADDRESSES = '127.0.0.1,::1'
    delete process.env.SKLAND_CREDENTIAL_SECRET

    try {
      expect(() => createApiProcess(createHooks(), createDependencies().values))
        .toThrow('森空岛服务配置无效，请联系管理员。')

      process.env.SKLAND_CREDENTIAL_SECRET = 'stable-skland-credential-secret'
      process.env.FREE_PREVIEW_UID_HASH_SECRET = 'too-short'
      expect(() => createApiProcess(createHooks(), createDependencies().values))
        .toThrow('森空岛服务配置无效，请联系管理员。')
    } finally {
      for (const name of names) restoreEnvironment(name, previous[name])
    }
  })

  it('runs initialization before listening and drains shared resources in order', async () => {
    const hooks = createHooks()
    const dependencies = createDependencies()
    const controller = createApiProcess(hooks, dependencies.values)

    await controller.start()

    expect(getServiceLifecycleState()).toBe('ready')
    expect(controller.server.listening).toBe(true)
    expect(hooks.initialize).toHaveBeenCalledOnce()
    expect(dependencies.ensureDatabase).toHaveBeenCalledOnce()
    expect(dependencies.startAccountDeletion).toHaveBeenCalledOnce()
    expect(dependencies.ensureDatabase.mock.invocationCallOrder[0])
      .toBeLessThan(hooks.initialize.mock.invocationCallOrder[0]!)
    expect(hooks.initialize.mock.invocationCallOrder[0])
      .toBeLessThan(dependencies.startAccountDeletion.mock.invocationCallOrder[0]!)

    await controller.startShutdown('SIGTERM')

    expect(hooks.drain).toHaveBeenCalledOnce()
    expect(hooks.forceDrain).not.toHaveBeenCalled()
    expect(dependencies.stopAccountDeletion).toHaveBeenCalledOnce()
    expect(dependencies.waitForAccountDeletion).toHaveBeenCalledOnce()
    expect(dependencies.closeDatabase).toHaveBeenCalledOnce()
    expect(getServiceLifecycleState()).toBe('stopped')
  })

  it.each(['schema', 'hooks', 'failed hooks'])('quiesces a pending %s before closing the pool', async stage => {
    const hooks = createHooks()
    const dependencies = createDependencies()
    const paused = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const pause = async () => {
      paused.resolve()
      await resume.promise
      if (stage === 'failed hooks') throw new Error('interrupted')
    }
    if (stage === 'schema') dependencies.ensureDatabase.mockImplementationOnce(pause)
    else hooks.initialize.mockImplementationOnce(pause)
    const controller = createApiProcess(hooks, dependencies.values)
    const starting = controller.start().catch(controller.handleStartupFailure)
    await paused.promise
    const shutdown = controller.startShutdown('SIGTERM')
    expect(dependencies.closeDatabase).not.toHaveBeenCalled()
    expect(hooks.drain).not.toHaveBeenCalled()
    resume.resolve()
    await Promise.all([starting, shutdown])
    if (stage === 'schema') expect(hooks.initialize).not.toHaveBeenCalled()
    expect(dependencies.startAccountDeletion).not.toHaveBeenCalled()
    expect(controller.server.listening).toBe(false)
    expect(hooks.drain).toHaveBeenCalledOnce()
    expect(dependencies.closeDatabase).toHaveBeenCalledOnce()
    expect(getServiceLifecycleState()).toBe('stopped')
  })

  it('lets a request finish before stopping its dependencies on the first signal', async () => {
    const hooks = createHooks()
    const dependencies = createDependencies()
    const server = dependencies.values.createServer()
    const started = Promise.withResolvers<() => void>()
    server.removeAllListeners('request')
    server.on('request', (_req, response) => started.resolve(() => response.end('saved')))
    const controller = createApiProcess(hooks, dependencies.values)
    await controller.start()
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('missing test server address')
    const response = fetch(`http://127.0.0.1:${address.port}/`).then((res) => res.text())
    const finish = await started.promise
    const shutdown = controller.startShutdown('SIGTERM')
    await new Promise<void>((resolve) => setImmediate(resolve))
    finish()
    expect(hooks.drain).not.toHaveBeenCalled()
    expect(dependencies.closeDatabase).not.toHaveBeenCalled()
    await expect(response).resolves.toBe('saved')
    await shutdown
    expect(dependencies.closeDatabase).toHaveBeenCalledOnce()
  })

  it('uses forceDrain when a second signal arrives during graceful shutdown', async () => {
    let finishDrain: (() => void) | null = null
    const hooks = createHooks()
    hooks.drain.mockImplementation(() => new Promise<void>((resolveDrain) => {
      finishDrain = resolveDrain
    }))
    const dependencies = createDependencies()
    const controller = createApiProcess(hooks, dependencies.values)
    await controller.start()

    const gracefulShutdown = controller.startShutdown('SIGTERM')
    await vi.waitFor(() => expect(hooks.drain).toHaveBeenCalledOnce())
    const forcedShutdown = controller.startShutdown('SIGINT')

    expect(forcedShutdown).toBe(gracefulShutdown)
    expect(hooks.forceDrain).toHaveBeenCalledOnce()
    expect(process.exitCode).toBe(1)

    finishDrain?.()
    await gracefulShutdown
  })

  it('force-drains hooks and closes shared resources after startup failure', async () => {
    const startupError = new Error('startup failed')
    const hooks = createHooks()
    hooks.initialize.mockRejectedValue(startupError)
    const dependencies = createDependencies()
    const controller = createApiProcess(hooks, dependencies.values)

    await expect(controller.start()).rejects.toBe(startupError)
    await controller.handleStartupFailure(startupError)

    expect(hooks.forceDrain).toHaveBeenCalledOnce()
    expect(dependencies.closeDatabase).toHaveBeenCalledOnce()
    expect(getServiceLifecycleState()).toBe('stopped')
    expect(process.exitCode).toBe(1)
  })

  it('does not initialize hooks or listen when schema validation fails', async () => {
    const schemaError = new Error('schema incompatible')
    const hooks = createHooks()
    const dependencies = createDependencies()
    dependencies.ensureDatabase.mockRejectedValue(schemaError)
    const controller = createApiProcess(hooks, dependencies.values)

    await expect(controller.start()).rejects.toBe(schemaError)

    expect(hooks.initialize).not.toHaveBeenCalled()
    expect(dependencies.startAccountDeletion).not.toHaveBeenCalled()
    expect(controller.server.listening).toBe(false)
  })

  it.each(['0', '-1', '65536', '1.5', 'NaN', 'Infinity'])(
    'rejects an invalid API port: %s',
    (port) => expect(() => resolveApiPort({ PORT: port }))
      .toThrow('PORT must be an integer between 1 and 65535'),
  )

  it('accepts API port boundary values', () => {
    expect(resolveApiPort({ PORT: '1' })).toBe(1)
    expect(resolveApiPort({ PORT: '65535' })).toBe(65_535)
    expect(resolveApiPort({})).toBe(3_000)
  })
})

describe('API startup with optional ECS capacity', () => {
  beforeEach(() => {
    vi.stubEnv('APP_ROLE', 'api')
    vi.stubEnv('OPTIMIZE_WORKER_AUTOSCALING_ENABLED', 'true')
    vi.stubEnv('OPTIMIZE_WORKER_AUTOSCALE_INTERVAL_MS', '1000')
    vi.stubEnv('ALIYUN_ACCESS_KEY_ID', 'fake-id')
    vi.stubEnv('ALIYUN_ACCESS_KEY_SECRET', 'fixture-only')
    vi.stubEnv('ALIYUN_ECS_REGION_ID', 'test-region')
    vi.stubEnv('ALIYUN_ECS_WORKER_INSTANCE_ID', 'test-instance')
    vi.stubEnv('ALIYUN_ECS_ENDPOINT', 'https://ecs.example.test')
    vi.spyOn(jobs, 'getOptimizeQueueLoad').mockResolvedValue({ queued: 1, running: 0, workerInstances: 0 })
    globalThis.__maaOptimizeJobStoreForTesting = jobs.createMemoryOptimizeJobStore()
  })
  afterEach(async () => {
    shutdownOptimizeQueueMaintenance()
    await waitForOptimizeQueueMaintenanceIdle()
    globalThis.__maaOptimizeJobStoreForTesting = undefined
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })
  function api() {
    return createApiProcess({ initialize: initializeOptimizeQueueMaintenance, forceDrain: shutdownOptimizeQueueMaintenance,
      drain: async () => { shutdownOptimizeQueueMaintenance(); await waitForOptimizeQueueMaintenanceIdle() },
    }, createDependencies().values)
  }

  it('serves requests and cancellations after a timeout, then recovers with a single start and drains', async () => {
    const recovered = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const localFetch = globalThis.fetch
    const cloud = vi.fn<typeof fetch>().mockImplementationOnce(async (_url, init) => new Promise((_resolve, reject) => {
      init!.signal!.addEventListener('abort', () => reject(new Error('timeout')), { once: true })
    })).mockImplementation(async () => Response.json({ InstanceStatuses: { InstanceStatus: [{ InstanceId: 'test-instance', Status: 'Stopped' }] } }))
    vi.stubGlobal('fetch', cloud)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const controller = api()
    const started = controller.start()
    await vi.advanceTimersByTimeAsync(10000)
    await started
    expect(getServiceLifecycleState()).toBe('ready')
    const address = controller.server.address()
    if (!address || typeof address === 'string') throw new Error('missing address')
    expect((await localFetch(`http://127.0.0.1:${address.port}/`, { headers: { connection: 'close' } })).ok).toBe(true)
    const store = jobs.getOptimizeJobStore()
    const job = await store.createJob({ priority: 10, owner_key: 'test', permission: 'growth', source: 'account_profile', payload_json: {} })
    expect((await store.getJob(job.id))?.status).toBe('queued')
    expect((await store.requestCancel(job.id))?.status).toBe('cancelled')
    const health = () => getBackgroundWorkerHealth(['optimize_worker_autoscaler'])[0]
    expect(health()).toMatchObject({ initialized: true, healthy: false, consecutive_failures: 1, next_run_at: expect.any(String) })
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('initial run failed'), expect.objectContaining({ next_run_at: expect.any(String) }))
    await vi.advanceTimersByTimeAsync(1999)
    expect(cloud).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(2500)
    expect(health()).toMatchObject({ healthy: true, consecutive_failures: 0, last_success_at: expect.any(String) })
    expect(recovered).toHaveBeenCalledWith('[optimize_worker_autoscaler] recovered')
    expect(cloud.mock.calls.filter(([url]) => new URL(String(url)).searchParams.get('Action') === 'StartInstance')).toHaveLength(1)
    await controller.startShutdown('SIGTERM')
    const calls = cloud.mock.calls.length
    await vi.advanceTimersByTimeAsync(10000)
    expect(cloud).toHaveBeenCalledTimes(calls)
  })

  it.each([429, 503])('backs off after HTTP %s and stops without a pending cloud retry', async status => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const cloud = vi.fn(async () => Response.json({ Code: 'Busy', Message: 'private response detail' }, { status }))
    vi.stubGlobal('fetch', cloud)
    const controller = api()
    await controller.start()
    expect(controller.server.listening).toBe(true)
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain('private response detail')
    await controller.startShutdown('SIGTERM')
    await vi.advanceTimersByTimeAsync(10000)
    expect(cloud).toHaveBeenCalledOnce()
  })

  it.each(['incomplete', 'database', 'forbidden'])('does not listen after %s failure', async mode => {
    const cloud = vi.fn(async () => new Response('denied', { status: 403 }))
    vi.stubGlobal('fetch', cloud)
    if (mode === 'incomplete') vi.stubEnv('ALIYUN_ACCESS_KEY_SECRET', '')
    if (mode === 'database') vi.mocked(jobs.getOptimizeQueueLoad).mockRejectedValueOnce(new Error('queue unavailable'))
    const controller = api()
    await expect(controller.start()).rejects.toThrow(mode === 'incomplete' ? 'required together' : mode === 'database' ? 'queue unavailable' : 'request failed')
    expect(controller.server.listening).toBe(false)
    expect(cloud).toHaveBeenCalledTimes(mode === 'forbidden' ? 1 : 0)
  })
})

function createHooks() {
  return {
    initialize: vi.fn<ApiProcessHooks['initialize']>(async () => undefined),
    drain: vi.fn<ApiProcessHooks['drain']>(async () => undefined),
    forceDrain: vi.fn<ApiProcessHooks['forceDrain']>(() => undefined),
  }
}

function createDependencies() {
  const server = createServer((_request, response) => response.end())
  servers.push(server)
  const stopAccountDeletion = vi.fn()
  const waitForAccountDeletion = vi.fn(async () => undefined)
  const startAccountDeletion = vi.fn(() => ({
    stop: stopAccountDeletion,
    waitForIdle: waitForAccountDeletion,
  }))
  const closeDatabase = vi.fn(async () => undefined)
  const ensureDatabase = vi.fn(async () => undefined)
  return {
    values: {
      createServer: () => server,
      startAccountDeletion,
      closeDatabase,
      ensureDatabase,
      host: '127.0.0.1',
      port: 0,
    },
    startAccountDeletion,
    stopAccountDeletion,
    waitForAccountDeletion,
    closeDatabase,
    ensureDatabase,
  }
}

function closeServer(server: Server): Promise<void> {
  if (!server.listening) return Promise.resolve()
  return new Promise((resolveClose, rejectClose) => {
    server.close((error) => error ? rejectClose(error) : resolveClose())
  })
}

function restoreEnvironment(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name]
  else process.env[name] = value
}
