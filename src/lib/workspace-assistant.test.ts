import { expect, it } from 'vitest'
import { CONFIG_PRESETS } from './config'
import { expandScenarioComparison } from './scenario-comparison'
import { comparisonAssistantFactors, parseWorkspaceAssistantReply, workspaceAssistantContent, workspaceAssistantReplySchema, workspaceAssistantRequestIdentity, workspaceAssistantRequestSchema, type WorkspaceAssistantRequest } from './workspace-assistant'

const request: Extract<WorkspaceAssistantRequest, { task: 'comparison' }> = {
  task: 'comparison', profile_id: 'p1', question: '比较方案', config: CONFIG_PRESETS['243']!, context: { layout: '2-4-3', schedule: 'maa' },
}
const lmd = { layout: 'current', allocation: null, schedule: '8x3', drone: 'lmd' }
const draft = { status: 'ready', preserve: [], answer: '比较两个策略', plans: ['current', lmd], goal: { metrics: ['lmd'], priority: 'lmd' } }

it('matches a saved request after normalization without depending on its confirmed price or request number', () => {
  const input = { ...request, question: ' 比较方案 ', config: { ...request.config, drones: { enable: false } } }
  const normalized = workspaceAssistantRequestSchema.parse({ ...input, accepted_points: '2.00', request_id: '11111111-1111-4111-8111-111111111111' })
  expect(workspaceAssistantRequestIdentity(input)).toBe(workspaceAssistantRequestIdentity(normalized))
  expect(JSON.parse(workspaceAssistantRequestIdentity(normalized))).toHaveLength(4)
  expect(() => workspaceAssistantRequestIdentity({ ...input, question: '' })).not.toThrow()
})

it('binds each layout to its own shift and drone strategy without generating cross combinations', () => {
  const reply = parseWorkspaceAssistantReply(JSON.stringify({ ...draft, plans: [
    { layout: '243', allocation: null, schedule: '8x3', drone: 'lmd' },
    { layout: '333', allocation: null, schedule: 'rotation', drone: 'off' },
  ] }), request)
  expect(reply && 'plans' in reply).toBe(true)
  if (!reply || !('plans' in reply)) throw new Error('missing draft')
  const { scenarios } = expandScenarioComparison(request.config, comparisonAssistantFactors(reply, request.config))
  expect(scenarios.map(({ layout, scheduleStrategy, droneStrategy }) => [layout, scheduleStrategy, droneStrategy]))
    .toEqual([['243', '8x3', 'lmd'], ['333', 'rotation', 'off']])
})

it('keeps the baseline configuration, room levels, custom hours and drone order unchanged', () => {
  const config = { ...CONFIG_PRESETS['252']!, shift_hours: [12, 6, 6], drones: { enable: true, auto: false, order: 'post', targets: ['LMD', 'Pure Gold'] } }
  const reply = parseWorkspaceAssistantReply(JSON.stringify(draft), { ...request, config })
  if (!reply || !('plans' in reply)) throw new Error('missing draft')
  const { scenarios } = expandScenarioComparison(config, comparisonAssistantFactors(reply, config))
  expect(scenarios).toHaveLength(2)
  expect(scenarios[0].config).toEqual(config)
  expect(scenarios[0].config).not.toBe(config)
  expect(scenarios[0].shiftHours).toEqual([12, 6, 6])
  expect(scenarios[0].scheduleStrategy).toBe('current')
  expect(scenarios[1].config.shift_hours).toEqual([8, 8, 8])
  expect(scenarios[1].config.drones?.targets).toEqual(['LMD'])
})

it('changes only the requested drone policy while inheriting custom hours and production rules', () => {
  const config = { ...request.config, shift_hours: [12, 6, 6], allow_product_rebalance: true, auto_balance_source: 'intermediate_inventory', drones: { enable: false, auto: false, order: 'post', targets: [] } }
  const reply = parseWorkspaceAssistantReply(JSON.stringify({ ...draft, plans: ['current', { ...lmd, schedule: 'current' }] }), { ...request, config })
  if (!reply || !('plans' in reply)) throw new Error('missing draft')
  const expansion = expandScenarioComparison(config, comparisonAssistantFactors(reply, config))
  const alternative = expansion.scenarios[1].config
  expect(alternative.shift_hours).toEqual([12, 6, 6])
  const { desc: _baseDescription, drones: _baseDrones, ...baseSettings } = config
  const { desc: _description, drones: _drones, ...settings } = alternative
  expect(settings).toEqual(baseSettings)
  expect(alternative.drones?.targets).toEqual(['LMD'])
})

it.each([
  ['one plan', ['current']],
  ['duplicates', ['current', 'current']],
  ['missing target', ['current', { ...lmd, drone: 'orundum' }]],
  ['invalid production total', ['current', { ...lmd, layout: '243', allocation: { lmd: 0, orundum: 0, pureGold: 0, battleRecord: 0, originiumShard: 0 } }]],
  ['rotation with drones', ['current', { ...lmd, schedule: 'rotation' }]],
])('rejects an unusable comparison before charging: %s', (_name, plans) => {
  expect(parseWorkspaceAssistantReply(JSON.stringify({ ...draft, plans }), request)).toBeNull()
})

it('can read old saved drafts while rejecting newly generated drafts with global combinations', () => {
  const old = { ...draft, plans: ['current'], schedules: ['8x3'], drones: ['off', 'lmd'] }
  expect(workspaceAssistantReplySchema.safeParse(old).success).toBe(true)
  expect(parseWorkspaceAssistantReply(JSON.stringify(old), request)).toBeNull()
})

it.each([
  ['layout', { ...lmd, layout: '243' }],
  ['production', { ...lmd, allocation: { lmd: 2, orundum: 0, pureGold: 2, battleRecord: 2, originiumShard: 0 } }],
  ['schedule', lmd],
  ['drones', lmd],
])('rejects a draft that changes its explicitly preserved %s condition', (condition, alternative) => {
  expect(parseWorkspaceAssistantReply(JSON.stringify({ ...draft, preserve: [condition], plans: ['current', alternative] }), request)).toBeNull()
})

it('accepts drone comparisons only when the declared layout, production and schedule stay current', () => {
  expect(parseWorkspaceAssistantReply(JSON.stringify({ ...draft, preserve: ['layout', 'production', 'schedule'], plans: ['current', { ...lmd, schedule: 'current' }] }), request)).toMatchObject({ preserve: ['layout', 'production', 'schedule'] })
  const { preserve: _preserve, ...old } = draft
  expect(workspaceAssistantReplySchema.safeParse(old).success).toBe(true)
  expect(parseWorkspaceAssistantReply(JSON.stringify(old), request)).toBeNull()
})

it('keeps the original question and the selected clarification in the input identity and model content', () => {
  const clarified = { ...request, clarification: '252满右' }
  expect(workspaceAssistantRequestIdentity(clarified)).not.toEqual(workspaceAssistantRequestIdentity(request))
  expect(JSON.parse(workspaceAssistantContent(clarified))).toMatchObject({ question: request.question, clarification: '252满右' })
})

it('sends the model production and shift summaries without inventory or search parameters', () => {
  const content = JSON.parse(workspaceAssistantContent({ ...request, config: { ...request.config, shift_hours: [12, 6, 6], optimizer_search: { beam: true } } }))
  expect(content.context.production.trading.lmd).toBe(2)
  expect(content.context.shiftHours).toEqual([12, 6, 6])
  expect(content.config).toBeUndefined()
  expect(JSON.stringify(content)).not.toMatch(/intermediate_inventory|optimizer_search/)
})
