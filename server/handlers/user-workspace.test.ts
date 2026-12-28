import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LicenseConfig, WorkspaceSavedConfig } from '../../src/lib/types'
import type { UserWorkspaceRecord } from '../storage/user-store'
import workspaceHandler from './user-workspace'

const mocks = vi.hoisted(() => ({
  buildAuthPayload: vi.fn(),
  getEffectiveProfilePermission: vi.fn(),
  getProfileCapacityLimits: vi.fn(),
  getProfileForUser: vi.fn(),
  getValidatedJson: vi.fn(),
  isFreePreviewTrialActive: vi.fn(),
  requireUserSession: vi.fn(),
  resolveConfigForPermission: vi.fn(),
  resolveFreePreviewConfig: vi.fn(),
  updateProfileWorkspaceAtomically: vi.fn(),
  validateConfig: vi.fn(),
  validateOperators: vi.fn(),
}))

vi.mock('../storage/user-store', () => ({
  emptyWorkspace: vi.fn(),
  getProfileForUser: mocks.getProfileForUser,
  isDepotValueProfile: () => false,
  isFreePreviewProfile: () => false,
  updateProfileWorkspaceAtomically: mocks.updateProfileWorkspaceAtomically,
}))

vi.mock('../free-preview-trial', () => ({
  getEffectiveProfilePermission: mocks.getEffectiveProfilePermission,
  isFreePreviewTrialActive: mocks.isFreePreviewTrialActive,
}))

vi.mock('../storage/inventory-store', () => ({
  getProfileCapacityLimits: mocks.getProfileCapacityLimits,
}))

vi.mock('../storage/postgres', () => ({
  hasDatabaseUrl: () => true,
  withTransaction: vi.fn(),
}))

vi.mock('./license-utils', () => ({
  resolveConfigForPermission: mocks.resolveConfigForPermission,
  resolveFreePreviewConfig: mocks.resolveFreePreviewConfig,
  validateConfig: mocks.validateConfig,
  validateOperators: mocks.validateOperators,
}))

vi.mock('./user-auth', () => ({
  buildAuthPayload: mocks.buildAuthPayload,
  jsonResponse: (body: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: status === 204 ? undefined : { 'Content-Type': 'application/json' },
  }),
  requireUserSession: mocks.requireUserSession,
}))
vi.mock('./profile-authorization', () => ({
  resolveProfileAuthorization: vi.fn(async (profile: { kind?: string; permission: string }) => ({
    ok: true,
    permission: profile.permission,
    cdkRecord: null,
    subject: profile,
  })),
}))

vi.mock('../security/request-policy', () => ({ requestSchemas: { userWorkspace: {} } }))
vi.mock('../security/request-validation', () => ({ getValidatedJson: mocks.getValidatedJson }))

const config = { layout: '2-4-3', desc: '测试配置' } as LicenseConfig
let workspace = createWorkspace([savedConfig(1), savedConfig(2), savedConfig(3)])

beforeEach(() => {
  workspace = createWorkspace([savedConfig(1), savedConfig(2), savedConfig(3)])
  vi.clearAllMocks()
  mocks.requireUserSession.mockResolvedValue({ user: { id: 'user-1', email: 'user@example.test' } })
  mocks.getProfileForUser.mockResolvedValue({
    id: 'profile-1',
    kind: 'cdk',
    permission: 'growth',
    status: 'active',
    skland_binding: null,
  })
  mocks.getEffectiveProfilePermission.mockReturnValue('growth')
  mocks.getProfileCapacityLimits.mockResolvedValue({ plan: 3, history: 5, archive: 0 })
  mocks.isFreePreviewTrialActive.mockReturnValue(false)
  mocks.validateConfig.mockImplementation((candidate: LicenseConfig) => ({ ok: true, config: candidate }))
  mocks.resolveConfigForPermission.mockImplementation((_permission: string, candidate: LicenseConfig) => ({ ok: true, config: candidate }))
  mocks.resolveFreePreviewConfig.mockImplementation((candidate: LicenseConfig) => ({ ok: true, config: candidate }))
  mocks.buildAuthPayload.mockResolvedValue({ ok: true })
  mocks.updateProfileWorkspaceAtomically.mockImplementation(async (_profileId: string, updater: (current: typeof workspace) => typeof workspace) => {
    workspace = updater(workspace)
    return workspace
  })
})

describe('workspace reads', () => {
  const read = () => workspaceHandler(new Request('http://localhost/api/user/workspace?profile_id=profile-1'))

  it('returns the projected session snapshot without reloading capacity or overwriting the workspace', async () => {
    const payload = { active_profile: { id: 'profile-1' }, workspace: { config: null, result_history: [] } }
    mocks.buildAuthPayload.mockResolvedValue(payload)
    expect(await (await read()).json()).toEqual(payload)
    expect(mocks.buildAuthPayload).toHaveBeenCalledOnce()
    expect(mocks.getProfileCapacityLimits).not.toHaveBeenCalled()
  })

  it('rejects unknown profiles before loading a workspace', async () => {
    mocks.getProfileForUser.mockResolvedValue(null)
    expect((await read()).status).toBe(404)
    expect(mocks.buildAuthPayload).not.toHaveBeenCalled()
  })

  it('accepts a merge during the read only when the source resolves to the new active profile', async () => {
    const payload = { active_profile: { id: 'target' }, workspace: { profile_id: 'target' } }
    mocks.buildAuthPayload.mockResolvedValue(payload)
    expect((await read()).status).toBe(404)
    mocks.getProfileForUser.mockResolvedValueOnce({ id: 'profile-1' }).mockResolvedValueOnce({ id: 'target' })
    expect(await (await read()).json()).toEqual(payload)
  })
})

describe('saved workspace configuration limit', () => {
  it('rejects a fourth saved configuration without changing the existing three', async () => {
    mocks.getValidatedJson.mockResolvedValue(savePayload('配置 4'))

    const response = await workspaceHandler(patchRequest())

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({ error: '最多保存 3 套配置，请先删除不再需要的方案。' })
    expect(workspace.saved_configs.map((item) => item.id)).toEqual(['config-1', 'config-2', 'config-3'])
  })

  it('allows another saved configuration after one is deleted', async () => {
    mocks.getValidatedJson.mockResolvedValue({
      profile_id: 'profile-1',
      saved_config_action: { type: 'delete', id: 'config-2' },
    })

    const deleteResponse = await workspaceHandler(patchRequest())

    expect(deleteResponse.status).toBe(200)
    expect(workspace.saved_configs.map((item) => item.id)).toEqual(['config-1', 'config-3'])

    mocks.getValidatedJson.mockResolvedValue(savePayload('配置 4'))
    const saveResponse = await workspaceHandler(patchRequest())

    expect(saveResponse.status).toBe(200)
    expect(workspace.saved_configs).toHaveLength(3)
    expect(workspace.saved_configs[0]?.name).toBe('配置 4')
  })

  it('allows an expired trial configuration to be deleted while it remains read-only', async () => {
    workspace = createWorkspace([{ ...savedConfig(1), read_only: true }])
    mocks.getValidatedJson.mockResolvedValue({
      profile_id: 'profile-1',
      saved_config_action: { type: 'delete', id: 'config-1' },
    })

    const response = await workspaceHandler(patchRequest())

    expect(response.status).toBe(200)
    expect(workspace.saved_configs).toEqual([])
  })

  it('checks the edit base under the lock, merges disjoint edits and refuses stale overwrites', async () => {
    const apply = async (next: LicenseConfig, expected_config?: LicenseConfig) => {
      mocks.getValidatedJson.mockResolvedValue({ profile_id: 'profile-1', config: next, expected_config })
      return workspaceHandler(patchRequest())
    }
    const first = { ...config, desc: 'first' }
    const second = { ...config, desc: 'second' }
    expect((await apply(config)).status).toBe(200)
    expect((await apply(first, config)).status).toBe(200)
    expect((await apply(first, config)).status).toBe(200)
    expect((await apply(second)).status).toBe(409)
    const conflict = await apply(second, config)
    expect(conflict.status).toBe(409)
    expect(await conflict.json()).toMatchObject({ code: 'config_conflict' })
    expect(workspace.config).toEqual(first)
    expect((await apply({ ...config, recycling_station_level: 2 }, config)).status).toBe(200)
    expect(workspace.config).toEqual({ ...first, recycling_station_level: 2 })
  })

  it('uses expanded profile capacity when saving through PATCH', async () => {
    mocks.getProfileCapacityLimits.mockResolvedValue({ plan: 4, history: 6, archive: 1 })
    mocks.getValidatedJson.mockResolvedValue(savePayload('配置 4'))

    const response = await workspaceHandler(patchRequest())

    expect(response.status).toBe(200)
    expect(mocks.getProfileCapacityLimits).toHaveBeenCalledWith('profile-1')
    expect(workspace.saved_configs).toHaveLength(4)
    expect(workspace.saved_configs[0]?.name).toBe('配置 4')
    expect(mocks.buildAuthPayload).toHaveBeenCalledWith(expect.objectContaining({ id: 'user-1' }), 'profile-1')
  })

  it.each(['delete', 'touch'] as const)('returns 404 when %s targets a missing configuration', async (type) => {
    mocks.getValidatedJson.mockResolvedValue({
      profile_id: 'profile-1',
      saved_config_action: { type, id: 'missing-config' },
    })

    const response = await workspaceHandler(patchRequest())

    expect(response.status).toBe(404)
    await expect(response.json()).resolves.toEqual({ error: '方案不存在。' })
  })
})

describe('workspace elite overrides', () => {
  it('rejects a stale file import under the workspace lock and rechecks a confirmed retry', async () => {
    const current = { id: 'char_001', name: '测试干员', own: true, elite: 1, rarity: 5 }
    workspace.operators = [current]
    workspace.elite_overrides = { char_001: 2 }
    const imported = [{ ...current, elite: 2 }]
    mocks.validateOperators.mockReturnValue({ ok: true, operators: imported })
    const save = async (expected_operator_digest: string) => {
      mocks.getValidatedJson.mockResolvedValue({ profile_id: 'profile-1', operators: imported, elite_overrides: {}, expected_operator_digest })
      return workspaceHandler(patchRequest())
    }
    const conflict = await save('a'.repeat(64))
    expect(conflict.status).toBe(409)
    expect(workspace.operators).toEqual([current])
    expect(workspace.elite_overrides).toEqual({ char_001: 2 })
    const first = await conflict.json()
    expect(first).toMatchObject({ code: 'operator_conflict', updated_at: workspace.updated_at })
    workspace.elite_overrides = {}
    const second = await save(first.current_digest)
    expect(second.status).toBe(409)
    workspace.updated_at = new Date().toISOString()
    expect((await save((await second.json()).current_digest)).status).toBe(200)
    expect(workspace.operators).toEqual(imported)
  })

  it('rejects overrides for operators outside the current workspace', async () => {
    workspace.operators = [{ id: 'char_001', name: '测试干员', own: true, elite: 1, rarity: 5 }]
    mocks.getValidatedJson.mockResolvedValue({
      profile_id: 'profile-1',
      elite_overrides: { char_unknown: 2 },
    })

    const response = await workspaceHandler(patchRequest())

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({ error: '精英覆盖中的干员 char_unknown 不属于当前工作区。' })
    expect(workspace.elite_overrides).toEqual({})
  })
})

function patchRequest(): Request {
  return new Request('http://localhost/api/user/workspace', { method: 'PATCH' })
}

function savePayload(name: string) {
  return {
    profile_id: 'profile-1',
    saved_config_action: { type: 'save', name, config },
  }
}

function createWorkspace(savedConfigs: WorkspaceSavedConfig[]): UserWorkspaceRecord {
  return {
    version: 1 as const,
    profile_id: 'profile-1',
    operators: null,
    config: null,
    elite_overrides: {},
    saved_configs: savedConfigs,
    free_schedule_entitlement: null,
    free_preview_normalized_activity_id: null,
    updated_at: '2026-07-23T00:00:00.000Z',
  }
}

function savedConfig(index: number): WorkspaceSavedConfig {
  return {
    id: `config-${index}`,
    name: `配置 ${index}`,
    config,
    created_at: '2026-07-23T00:00:00.000Z',
    updated_at: '2026-07-23T00:00:00.000Z',
    last_used_at: null,
  }
}
