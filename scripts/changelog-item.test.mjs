import assert from 'node:assert/strict'
import test from 'node:test'
import { mergeChangelogItems, normalizeChangelogItem } from './changelog-item.mjs'
import { collectPrChangelogChanges, createPrChangelogPayload, parsePrChangelogPayload, renderPrChangelogBlock } from './pr-changelog-lib.mjs'
import { createChangelogEnvelope, createReleaseRecord, renderGeneratedModule, renderReleaseNotes, validateChangelogEnvelope } from './changelog-lib.mjs'

const headSha = 'a'.repeat(40)
const previousSha = 'b'.repeat(40)
const action = { type: 'regenerate_schedule', scope: '使用低心情干员的宿舍排班' }
const item = { text: '修正宿舍容量约束。', tags: ['optimizer', 'data'], actions: [action] }

test('carries structured metadata from trusted PR data through release JSON and the public generated module', () => {
  const payload = createPrChangelogPayload({ pullRequestNumber: 3, headSha,
    modelResult: { summary: '修正宿舍排班与内部记录。', public_sections: [{ kind: 'fix', items: [item] }],
      internal_sections: [{ kind: 'maintenance', items: ['INTERNAL_ONLY_内部实现'] }] },
    generatedAt: '2026-12-07', model: 'test', assessments: [{ id: 'C-1', audience: 'public', ...item,
      schedule_impact: 'changed', reason: 'PRIVATE_EVIDENCE_私有依据', scope: action.scope, needs_review: false,
      evidence: [{ repository: 'private/repo', path: 'private-secret.ts', quote: 'privateSecret' }] }] })
  assert.equal(payload.schema_version, 3)
  const block = renderPrChangelogBlock(payload)
  assert.match(block, /建议重新生成排班/)
  assert.match(block, /PRIVATE_EVIDENCE/)
  const changes = collectPrChangelogChanges(parsePrChangelogPayload(block))
  const release = createReleaseRecord({ version: '2.0.9999', targetSha: headSha, previousTargetSha: previousSha,
    releasedAt: '2026-12-07', changes: changes.publicChanges, repositoryChanges: changes.repositoryChanges })
  const envelope = JSON.parse(JSON.stringify(createChangelogEnvelope(true, release)))
  assert.equal(envelope.schema_version, 2)
  assert.equal(validateChangelogEnvelope(envelope), envelope)
  assert.deepEqual(envelope.release.sections[0].items, [item])
  const generated = renderGeneratedModule([{ ...release, assessments: payload.assessments,
    sections: [{ ...release.sections[0], items: [{ ...item, reason: 'PRIVATE_EVIDENCE', evidence: ['SECRET'] }] }] }])
  assert.match(generated, /regenerate_schedule/)
  assert.match(generated, /使用低心情干员/)
  assert.doesNotMatch(generated, /INTERNAL_ONLY|PRIVATE_EVIDENCE|private-secret|privateSecret|SECRET|assessments|evidence|repositorySections/)
  assert.match(renderReleaseNotes(envelope), /优化器更新.*数据更新.*建议重新生成排班/)
})

test('unions tags and scoped actions when equal text is deduplicated', () => {
  const secondAction = { type: 'regenerate_schedule', scope: '启用控制中枢加成的排班' }
  assert.deepEqual(mergeChangelogItems([item.text, { text: item.text, tags: ['data'] },
    { text: item.text, tags: ['optimizer'], actions: [action, secondAction, action] }]),
  [{ text: item.text, tags: ['data', 'optimizer'], actions: [action, secondAction] }])
})

test('reads old schemas and plain text without inferring tags or advice from their words', () => {
  const text = '优化器更新：建议重新生成排班。'
  assert.equal(normalizeChangelogItem(text), text)
  const release = createReleaseRecord({ version: '2.0.1', targetSha: headSha, previousTargetSha: previousSha,
    releasedAt: '2026-12-07', changes: [{ kind: 'fix', summary: text }] })
  assert.deepEqual(release.sections[0].items, [text])
  assert.equal(validateChangelogEnvelope({ schema_version: 1, candidate: true, release }).release, release)
  const legacy = { schema_version: 2, pull_request: 3, head_sha: headSha, manual_summary: null,
    deepseek_summary: '兼容历史更新记录。', public_sections: [{ kind: 'fix', items: [text] }], internal_sections: [],
    generated_at: '2026-12-07', model: 'old' }
  const parsed = parsePrChangelogPayload(`<!-- pr-changelog:data:${Buffer.from(JSON.stringify(legacy)).toString('base64url')} -->`)
  assert.deepEqual(parsed.public_sections[0].items, [text])
})

test('rejects malformed metadata instead of silently losing it', () => {
  for (const invalid of [{ ...item, tags: ['unknown'] }, { ...item, tags: 'optimizer' },
    { ...item, actions: [{ type: 'unknown', scope: '场景' }] }, { ...item, actions: [{ type: 'regenerate_schedule', scope: '' }] },
    { ...item, actions: 'regenerate_schedule' }, { text: '' }]) {
    assert.throws(() => normalizeChangelogItem(invalid), /invalid/)
  }
})
