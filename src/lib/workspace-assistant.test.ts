import { expect, it } from 'vitest'
import { CONFIG_PRESETS } from './config'
import { parseWorkspaceAssistantReply, workspaceAssistantContent, workspaceAssistantRequestIdentity, workspaceAssistantRequestSchema, type WorkspaceAssistantRequest } from './workspace-assistant'

const request: Extract<WorkspaceAssistantRequest, { task: 'comparison' }> = {
  task: 'comparison', profile_id: 'profile', question: '比较无人机方案', config: CONFIG_PRESETS['243']!,
  context: { layout: '2-4-3', schedule: 'maa' },
}
const draft = { status: 'ready', answer: '比较两个无人机策略', plans: ['current'], schedules: ['8x3'], drones: ['off', 'lmd'], goal: { metrics: ['lmd'], priority: 'lmd' } }

it('matches a saved request after boundary normalization without depending on its confirmed price or request number', () => {
  const draft = { ...request, question: ' 比较方案 ', config: { ...request.config, drones: { enable: false } } }
  const normalized = workspaceAssistantRequestSchema.parse({ ...draft, accepted_points: '2.00', request_id: '11111111-1111-4111-8111-111111111111' })
  expect(workspaceAssistantRequestIdentity(draft)).toBe(workspaceAssistantRequestIdentity(normalized))
  expect(() => workspaceAssistantRequestIdentity({ ...draft, question: '' })).not.toThrow()
})

it('accepts a computable draft and refuses a missing product even when other combinations could run', () => {
  expect(parseWorkspaceAssistantReply(JSON.stringify(draft), request)).toEqual(draft)
  expect(parseWorkspaceAssistantReply(JSON.stringify({ ...draft, drones: ['off', 'lmd', 'orundum'] }), request)).toBeNull()
})

it('checks the actual number of unique scenarios instead of the number of proposed labels', () => {
  expect(parseWorkspaceAssistantReply(JSON.stringify({ ...draft, drones: ['off', 'off'] }), request)).toBeNull()
  expect(parseWorkspaceAssistantReply(JSON.stringify({ ...draft, plans: [{ layout: '153', allocation: null }, { layout: '243', allocation: null }, { layout: '333', allocation: null }],
    schedules: ['variable', '8x3'], drones: ['off', 'auto', 'lmd', 'pure_gold', 'battle_record'] }), request)).toBeNull()
})

it('uses authoritative current configuration for model context without exposing raw inventory or search controls', () => {
  const content = workspaceAssistantContent({ ...request, context: { layout: '3-3-3', schedule: 'rotation' },
    config: { ...request.config, shift_hours: [12, 6, 6], intermediate_inventory: { 'Pure Gold': 987654 }, optimizer_search: { candidate_limit: 12345 } } })
  expect(JSON.parse(content)).toMatchObject({ context: { layout: '2-4-3', schedule: 'maa', shiftHours: [12, 6, 6] } })
  expect(content).not.toMatch(/987654|12345|profile/)
})
