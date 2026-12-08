import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computeEffectiveSiteFeatures, computeFeatureAccess, computeVisiblePauseNotices, DEFAULT_SITE_FEATURE_SETTINGS, normalizeSiteFeatureSettings, ROLLOUT_FEATURE_KEYS, type SiteFeatureKey, type SiteFeatureSettingsV1 } from '../src/lib/site-features'
import type { AuthSuccessResponse, PersonalDataExportV4 } from '../src/lib/types'

const mocks = vi.hoisted(() => ({ getSiteFeatureSettings: vi.fn(), requireUserSession: vi.fn() }))
vi.mock('./storage/feature-settings-store', () => ({ getSiteFeatureSettings: mocks.getSiteFeatureSettings }))
vi.mock('./handlers/user-auth', () => ({ requireUserSession: mocks.requireUserSession, jsonResponse: (body: unknown, status = 200, headers = {}) => Response.json(body, { status, headers }) }))
import { enforceFeatureGate, requireFeatureAccess, requireSiteFeatures } from './feature-gate'
import { withFeatureAccount, withFeatureRequest } from './feature-access'
import siteFeatures from './handlers/site-features'
import { projectFeatureAuthPayload } from '../src/lib/feature-data-projection'
import { projectFeatureDataExport } from './feature-data-projection'

const settings = (members: Partial<Record<SiteFeatureKey, string[]>>): SiteFeatureSettingsV1 => ({ ...DEFAULT_SITE_FEATURE_SETTINGS,
  features: { ...DEFAULT_SITE_FEATURE_SETTINGS.features, ai_schedule_explanation: true, ai_credits: true },
  rollouts: Object.fromEntries(Object.entries(members).map(([feature, user_ids]) => [feature, { mode: 'selected', user_ids }])) })

describe('account feature rollouts', () => {
  beforeEach(() => { mocks.getSiteFeatureSettings.mockReset(); mocks.requireUserSession.mockReset().mockResolvedValue(null) })

  it.each(ROLLOUT_FEATURE_KEYS)('selects existing accounts independently for %s', (feature) => {
    const config = settings({ [feature]: ['alpha'] })
    expect(computeFeatureAccess(config, 'alpha')[feature]).toBe(true)
    expect(computeFeatureAccess(config, 'beta')[feature]).toBe(false)
    expect(computeFeatureAccess(config, null)[feature]).toBe(false)
  })

  it('preserves empty audiences and keeps unsupported accountless switches global', () => {
    const config = normalizeSiteFeatureSettings({ ...settings({ faq: [] }), rollouts: { faq: { mode: 'selected', user_ids: [] }, registration: { mode: 'selected', user_ids: ['alpha'] }, website_events: { mode: 'selected', user_ids: [] } } })
    expect(config.rollouts).toEqual({ faq: { mode: 'selected', user_ids: [] } })
    expect(computeEffectiveSiteFeatures(config, 'alpha').faq).toBe(false)
    expect(computeEffectiveSiteFeatures({ ...config, rollouts: {} }).faq).toBe(true)
  })

  it('requires membership in each parent and keeps pause visibility separate from membership', () => {
    const config = settings({ tools: ['alpha'], cultivation_projects: ['alpha', 'beta'] })
    config.features.cultivation_projects = false
    config.pause_notices = { cultivation_projects: '正在维护' }
    expect(computeFeatureAccess(config, 'beta').cultivation_projects).toBe(false)
    expect(computeVisiblePauseNotices(config, 'beta')).toEqual({})
    expect(computeFeatureAccess(config, 'alpha').cultivation_projects).toBe(true)
    expect(computeVisiblePauseNotices(config, 'alpha')).toEqual(config.pause_notices)
    expect(computeEffectiveSiteFeatures(config, 'alpha').cultivation_projects).toBe(false)
  })

  it('blocks existing explanation and balance reads after revocation, and restores them on reentry', async () => {
    const config = settings({ ai_schedule_explanation: ['alpha'], ai_credits: ['alpha'] })
    mocks.getSiteFeatureSettings.mockResolvedValue(config)
    for (const path of ['/api/user/schedule-explanation', '/api/user/balance']) {
      const request = new Request(`http://localhost${path}?profile_id=p&result_id=r`)
      mocks.requireUserSession.mockResolvedValue({ user: { id: 'alpha' } })
      expect(await enforceFeatureGate(request)).toBeNull()
      mocks.requireUserSession.mockResolvedValue({ user: { id: 'beta' } })
      expect((await enforceFeatureGate(request))?.status).toBe(403)
    }
    mocks.requireUserSession.mockResolvedValue({ user: { id: 'alpha' } })
    expect(await enforceFeatureGate(new Request('http://localhost/api/user/schedule-explanation'))).toBeNull()
  })

  it('keeps login reachable before authenticating an audience and applies it after authentication', async () => {
    mocks.getSiteFeatureSettings.mockResolvedValue(settings({ site: ['alpha'], login: ['alpha'] }))
    expect(await enforceFeatureGate(new Request('http://localhost/api/auth/login', { method: 'POST' }))).toBeNull()
    expect(await withFeatureAccount('alpha', () => requireSiteFeatures(['login']))).toBeNull()
    expect((await withFeatureAccount('beta', () => requireSiteFeatures(['login'])))?.status).toBe(403)
  })

  it('uses target account scopes for background and integration calls without granting administrators an audience', async () => {
    mocks.getSiteFeatureSettings.mockResolvedValue(settings({ skland: ['alpha'] }))
    expect(await withFeatureAccount('alpha', () => requireSiteFeatures(['skland']))).toBeNull()
    expect((await withFeatureAccount('admin', () => requireFeatureAccess(['skland'])))?.status).toBe(403)
  })

  it('returns only the current account decision, never member IDs, and varies by Cookie', async () => {
    mocks.getSiteFeatureSettings.mockResolvedValue(settings({ faq: ['alpha', 'private-other-user'] }))
    mocks.requireUserSession.mockResolvedValue({ user: { id: 'alpha' } })
    const response = await siteFeatures(new Request('http://localhost/api/site/features'))
    const body = await response.json()
    expect(body).toMatchObject({ features: { faq: true }, access: { faq: true }, gray_features: ['faq'], user_id: 'alpha' })
    expect(JSON.stringify(body)).not.toContain('private-other-user')
    expect(body).not.toHaveProperty('rollouts')
    expect(response.headers.get('Vary')).toBe('Cookie')
  })

  it('does not reveal workspace history in authentication payloads or exports for a revoked account', async () => {
    const access = computeFeatureAccess(settings({ schedule_generation: ['alpha'], ai_schedule_explanation: ['alpha'], ai_credits: ['alpha'] }), 'beta')
    const workspace = { result_history: [{ id: 'secret-result', source: 'generated' }], archived_results: [], latest_result: { id: 'secret-result', source: 'generated' } }
    const payload = { profiles: [], active_profile: null, workspace, announcement_unread_count: 0 } as unknown as AuthSuccessResponse
    expect(JSON.stringify(projectFeatureAuthPayload(payload, access))).not.toContain('secret-result')
    const exported = { coverage: {}, workspaces: [workspace], optimization_results: ['secret-result'], ai_schedule_explanations: ['secret-answer'], ai_schedule_usage: [],
      balance: { available: 'secret-balance' }, inventory: { onboarding_tasks: [] } } as unknown as PersonalDataExportV4
    const filtered = projectFeatureDataExport(exported, access)
    expect(JSON.stringify(filtered)).not.toContain('secret-result')
    expect(JSON.stringify(filtered)).not.toContain('secret-answer')
    expect(JSON.stringify(filtered)).not.toContain('secret-balance')
    expect(filtered.restricted_fields).toEqual(expect.arrayContaining(['optimization_results', 'ai_schedule_explanations', 'balance']))
  })

  it('preserves unrelated exports and filters denied job kinds with their accounting references', () => {
    const access = computeFeatureAccess(settings({ manual_schedule: ['alpha'] }), 'beta')
    const jobs = [{ id: 'generated', feature_key: 'schedule_generation' }, { id: 'manual', feature_key: 'manual_schedule' }, { id: 'comparison', feature_key: 'scenario_comparison' }]
    const exported = { coverage: {}, profiles: [], workspaces: [], optimization_results: [], optimize_jobs: jobs,
      optimize_job_attempts: jobs.map(({ id }) => ({ job_id: id })), optimization_job_effects: [], optimization_idempotency: [{ job_id: null }],
      ai_schedule_usage: [], ai_schedule_explanations: [], inventory: { onboarding_tasks: [] } } as unknown as PersonalDataExportV4
    const restricted = projectFeatureDataExport(exported, access)
    expect(restricted.optimize_jobs).toEqual([jobs[0], jobs[2]])
    expect(restricted.optimize_job_attempts).toEqual([{ job_id: 'generated' }, { job_id: 'comparison' }])
    const qualified = projectFeatureDataExport(exported, computeFeatureAccess(settings({}), 'alpha'))
    expect(qualified.optimize_jobs).toEqual(jobs)
    expect(qualified.optimization_idempotency).toEqual([{ job_id: null }])
  })

  it('filters exported trial answers by task eligibility and visible report access', () => {
    const access = computeFeatureAccess(settings({ ai_cultivation_advisor: ['alpha'], manual_schedule: ['alpha'] }), 'beta')
    const exported = { coverage: {}, workspaces: [], profiles: [], inventory: { onboarding_tasks: [] },
      optimization_results: [{ id: 'r1', source: 'generated' }, { id: 'manual', source: 'manual' }],
      ai_workspace_requests: [{ task: 'cultivation', request_json: { question: 'hidden-question' } }, { task: 'comparison', reply_json: { answer: 'visible-draft' } }],
      ai_prompt_trials: [
        { task: 'cultivation', result_id: null, response_json: { text: 'hidden-cultivation' } },
        { task: 'schedule_explanation', result_id: 'manual', response_json: { text: 'hidden-manual' } },
        { task: 'schedule_explanation', result_id: 'r1', response_json: { text: 'visible-answer' } },
      ] } as unknown as PersonalDataExportV4
    const filtered = projectFeatureDataExport(exported, access)
    expect(filtered.ai_prompt_trials).toEqual([exported.ai_prompt_trials![2]])
    expect(filtered.ai_workspace_requests).toEqual([exported.ai_workspace_requests![1]])
    expect(JSON.stringify(filtered)).not.toContain('hidden-')
  })

  it('preserves a saved list while its audience is open to all', () => {
    const config = settings({ faq: ['alpha'] })
    config.rollouts!.faq!.mode = 'all'
    const stored = normalizeSiteFeatureSettings(config)
    expect(stored.rollouts?.faq?.user_ids).toEqual(['alpha'])
    expect(computeFeatureAccess(stored, 'beta').faq).toBe(true)
    stored.rollouts!.faq!.mode = 'selected'
    expect(computeFeatureAccess(stored, 'beta').faq).toBe(false)
    expect(computeFeatureAccess(stored, 'alpha').faq).toBe(true)
  })

  it('keeps account safety and export endpoints reachable during a rollout', async () => {
    mocks.getSiteFeatureSettings.mockResolvedValue(settings({ site: [], profiles: [] }))
    for (const path of ['/api/user/data/export', '/api/user/data/delete-request', '/api/auth/logout', '/api/auth/forgot-password']) {
      expect(await withFeatureRequest(new Request(`http://localhost${path}`), () => enforceFeatureGate(new Request(`http://localhost${path}`)))).toBeNull()
    }
  })
})
