import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import {
  createChangelogEnvelope,
  createReleaseRecord,
  mergeChangelogReleases,
  parseGitLog,
  renderGeneratedModule,
  renderReleaseNotes,
  selectPublicChanges,
  selectRepositoryChanges,
  validateChangelogEnvelope,
} from './changelog-lib.mjs'
import { readChangelogCommits, resolveChangelogGitRoot } from './changelog-git.mjs'
import {
  buildOpenAIMessages,
  buildPullRequestDiffContext,
  createPrChangelogPayload,
  findTrustedPrChangelogPayload,
  collectPrChangelogChanges,
  normalizeManualSummary,
  parsePrChangelogPayload,
  renderPrChangelogBlock,
  upsertPrChangelogBlock,
  validateManualSummary,
} from './pr-changelog-lib.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const generatorPath = join(root, 'scripts/generate-changelog.mjs')
const buildMetaPath = join(root, 'src/lib/.generated/build-meta.ts')
const generatedModulePath = join(root, 'src/lib/.generated/changelog.ts')
const releaseRecordPath = join(root, 'changelog-release.json')
const releaseNotesPath = join(root, 'changelog-release.md')
const previousSha = '0123456789abcdef0123456789abcdef01234567'
const targetSha = 'abcdef0123456789abcdef0123456789abcdef01'

test('groups conventional commits and explicit release note trailers', () => {
  const commits = parseGitLog([
    `${targetSha}\u001ffeat(optimize): schedule office operators automatically\u001f\u001e`,
    `${previousSha}\u001ffix: smooth schedule progress updates\u001fRelease-Note: 平滑排班进度显示\nRelease-Note-Type: performance\u001e`,
    `${previousSha}\u001fchore: refresh fixtures\u001f\u001e`,
    `${previousSha}\u001ffeat(admin): export failed job payloads\u001f\u001e`,
    `${previousSha}\u001frefactor: move internal worker check\u001fSkip-Changelog: true\u001e`,
  ].join(''))

  assert.deepEqual(selectPublicChanges(commits), [
    { kind: 'feature', summary: 'schedule office operators automatically', sha: targetSha },
    { kind: 'performance', summary: '平滑排班进度显示', sha: previousSha },
  ])
  assert.deepEqual(selectRepositoryChanges(commits), [
    { kind: 'feature', summary: 'schedule office operators automatically', sha: targetSha },
    { kind: 'performance', summary: '平滑排班进度显示', sha: previousSha },
    { kind: 'maintenance', summary: 'refresh fixtures', sha: previousSha },
    { kind: 'admin', summary: 'export failed job payloads', sha: previousSha },
  ])
})

test('creates a baseline before the first published release and orders same-day build labels numerically', () => {
  const baseline = createReleaseRecord({
    version: '2.0.99',
    targetSha: previousSha,
    releasedAt: '2026-07-23T00:00:00.000Z',
  })
  const release = createReleaseRecord({
    version: '2.0.100',
    targetSha,
    previousTargetSha: previousSha,
    releasedAt: '2026-07-23T12:00:00.000Z',
    commits: [{ sha: targetSha, subject: 'fix: improve release pipeline', body: '' }],
  })

  assert.equal(baseline.kind, 'baseline')
  assert.deepEqual(baseline.sections, [])
  assert.deepEqual(baseline.repositorySections, [])
  assert.equal(release.kind, 'release')
  assert.deepEqual(release.sections, [{ id: 'fix', kind: 'fix', items: ['improve release pipeline'] }])
  assert.deepEqual(mergeChangelogReleases([baseline], release).map((item) => item.version), ['2.0.100', '2.0.99'])
})

test('records and parses a Chinese PR changelog block without replacing the rest of the PR body', () => {
  const payload = createPrChangelogPayload({
    pullRequestNumber: 42,
    headSha: targetSha,
    manualSummary: '新增手动录入中文变更说明，并在合并前完成审核。',
    modelResult: {
      summary: '现在可以在合并前生成并确认面向用户的中文更新说明。',
      public_sections: [
        { kind: 'feature', items: ['支持通过手动工作流记录中文变更说明'] },
      ],
      internal_sections: [
        { kind: 'operations', items: ['记录完整的发布与 CI 调整供仓库追溯'] },
      ],
    },
    generatedAt: '2026-07-24T08:00:00.000Z',
    model: 'gpt-5.6-luna',
  })
  const block = renderPrChangelogBlock(payload)
  const body = upsertPrChangelogBlock('原有 PR 描述', block)

  assert.match(body, /^原有 PR 描述/)
  assert.match(body, /### 人工说明/)
  assert.match(body, /<summary>修改公开说明<\/summary>/)
  assert.deepEqual(parsePrChangelogPayload(body), payload)
  assert.deepEqual(collectPrChangelogChanges(payload), {
    publicChanges: [
      { kind: 'feature', summary: '支持通过手动工作流记录中文变更说明', sha: targetSha },
    ],
    repositoryChanges: [
      { kind: 'feature', summary: '支持通过手动工作流记录中文变更说明', sha: targetSha },
      { kind: 'operations', summary: '记录完整的发布与 CI 调整供仓库追溯', sha: targetSha },
    ],
  })
  assert.match(body, /### 网站公开变更/)
  assert.match(body, /<summary>仓库内部变更<\/summary>/)

  const updated = upsertPrChangelogBlock(body, renderPrChangelogBlock({
    ...payload,
    deepseek_summary: '更新后的中文总结。',
  }))
  assert.equal(updated.match(/<!-- pr-changelog:start -->/g)?.length, 1)
  assert.equal(parsePrChangelogPayload(updated).deepseek_summary, '更新后的中文总结。')

  const maliciousPayload = createPrChangelogPayload({
    pullRequestNumber: 42,
    headSha: targetSha,
    manualSummary: '尝试用普通用户评论替换可信说明。',
    modelResult: {
      summary: '这条内容不应被生产构建采纳。',
      public_sections: [{ kind: 'feature', items: ['不可信的伪造更新说明'] }],
      internal_sections: [],
    },
    generatedAt: '2026-07-24T09:00:00.000Z',
    model: 'gpt-5.6-luna',
  })
  const trustedPayload = findTrustedPrChangelogPayload([
    { user: { login: 'github-actions[bot]' }, body },
    { user: { login: 'pull-request-author' }, body: renderPrChangelogBlock(maliciousPayload) },
  ])
  assert.deepEqual(trustedPayload, payload)

  const legacyPayload = {
    schema_version: 1,
    pull_request: 42,
    head_sha: targetSha,
    manual_summary: '旧版工作流记录的中文人工说明。',
    deepseek_summary: '旧版内容原本就只包含用户可见变化。',
    sections: [{ kind: 'fix', items: ['兼容旧版用户端变更记录'] }],
    generated_at: '2026-07-24T07:00:00.000Z',
    model: 'deepseek-chat',
  }
  const legacyBody = `<!-- pr-changelog:data:${Buffer.from(JSON.stringify(legacyPayload), 'utf8').toString('base64url')} -->`
  assert.deepEqual(collectPrChangelogChanges(parsePrChangelogPayload(legacyBody)), {
    publicChanges: [{ kind: 'fix', summary: '兼容旧版用户端变更记录', sha: targetSha }],
    repositoryChanges: [{ kind: 'fix', summary: '兼容旧版用户端变更记录', sha: targetSha }],
  })
})

test('records a PR changelog without requiring a manual Chinese summary', () => {
  assert.equal(normalizeManualSummary(undefined), null)
  assert.equal(normalizeManualSummary('   '), null)

  const payload = createPrChangelogPayload({
    pullRequestNumber: 44,
    headSha: targetSha,
    manualSummary: '',
    modelResult: {
      summary: '根据 PR 修改自动生成中文变更总结。',
      public_sections: [{ kind: 'fix', items: ['修复用户端可感知的问题'] }],
      internal_sections: [],
    },
    generatedAt: '2026-07-24T10:00:00.000Z',
    model: 'gpt-5.6-luna',
  })
  const block = renderPrChangelogBlock(payload)
  const messages = buildOpenAIMessages({
    title: 'fix: resolve a user-facing issue',
    body: '',
    manualSummary: undefined,
    diffContext: '### src/example.ts\n\n+修复用户端问题',
  })

  assert.equal(payload.manual_summary, null)
  assert.deepEqual(parsePrChangelogPayload(block), payload)
  assert.doesNotMatch(block, /### 人工说明/)
  assert.match(messages[1].content, /维护者人工说明：未提供/)
})

test('instructs OpenAI to keep admin autosave changes internal', () => {
  const messages = buildOpenAIMessages({
    title: 'perf(admin): optimize announcement draft autosave frequency',
    body: '',
    manualSummary: undefined,
    diffContext: '### src/pages/admin/AnnouncementEditor.tsx\n\n+优化管理后台公告草稿自动保存频率',
  })
  const systemPrompt = messages[0].content

  assert.match(systemPrompt, /必须先判断受众/)
  assert.match(systemPrompt, /普通用户.*不包括管理员/)
  assert.match(systemPrompt, /公告草稿自动保存/)
  assert.match(systemPrompt, /只能放入 internal_sections 的 admin/)
  assert.match(systemPrompt, /不得归入 public_sections 的 feature、fix 或 performance/)
  assert.match(systemPrompt, /无法确认.*默认归入 internal_sections/)
})

test('validates manual Chinese input and bounds the diff sent to OpenAI', () => {
  assert.throws(() => validateManualSummary('中文'), /长度必须在 5 到 2000/)
  assert.throws(() => validateManualSummary('English only'), /必须包含中文/)
  assert.throws(() => validateManualSummary('中文<!-- pr-changelog:start -->'), /保留标记/)
  assert.throws(() => normalizeManualSummary('English only'), /必须包含中文/)
  assert.throws(() => createPrChangelogPayload({
    pullRequestNumber: 42,
    headSha: targetSha,
    manualSummary: '这是有效的中文人工说明。',
    modelResult: { summary: '这是有效的中文总结。', public_sections: [], internal_sections: [] },
    generatedAt: '2026-07-24T08:00:00.000Z',
    model: 'gpt-5.6-luna',
  }), /至少一个/)
  const payloadWithManyItems = createPrChangelogPayload({
    pullRequestNumber: 42,
    headSha: targetSha,
    manualSummary: '这是有效的中文人工说明。',
    modelResult: {
      summary: '这是有效的中文总结。',
      public_sections: [],
      internal_sections: [{ kind: 'maintenance', items: Array.from({ length: 13 }, (_, index) => `中文条目${index}`) }],
    },
    generatedAt: '2026-07-24T08:00:00.000Z',
    model: 'gpt-5.6-luna',
  })
  assert.equal(payloadWithManyItems.internal_sections[0].items.length, 13)

  const internalOnlyPayload = createPrChangelogPayload({
    pullRequestNumber: 43,
    headSha: targetSha,
    manualSummary: '本次修改只涉及管理后台能力。',
    modelResult: {
      summary: '新增仅供管理员使用的内部操作能力。',
      public_sections: [],
      internal_sections: [{ kind: 'admin', items: ['支持管理员查看内部任务诊断信息'] }],
    },
    generatedAt: '2026-07-24T08:00:00.000Z',
    model: 'gpt-5.6-luna',
  })
  assert.deepEqual(collectPrChangelogChanges(internalOnlyPayload), {
    publicChanges: [],
    repositoryChanges: [{ kind: 'admin', summary: '支持管理员查看内部任务诊断信息', sha: targetSha }],
  })

  const context = buildPullRequestDiffContext([
    { filename: 'src/example.ts', status: 'modified', additions: 2, deletions: 1, patch: '+中文修改\n'.repeat(100) },
    { filename: 'src/omitted.ts', status: 'modified', patch: '+不会完整发送\n'.repeat(100) },
  ], 200)
  assert.match(context, /src\/example\.ts/)
  assert.match(context, /上下文长度限制已省略/)
  assert.ok(context.length < 500)
})

test('creates release sections from recorded PR changes instead of commit subjects', () => {
  const release = createReleaseRecord({
    version: '2.0.101',
    targetSha,
    previousTargetSha: previousSha,
    releasedAt: '2026-07-24T08:00:00.000Z',
    commits: [{ sha: targetSha, subject: 'feat: ignored fallback title', body: '' }],
    changes: [{ kind: 'feature', summary: '使用审核后的中文 PR 更新说明', sha: targetSha }],
    repositoryChanges: [
      { kind: 'feature', summary: '使用审核后的中文 PR 更新说明', sha: targetSha },
      { kind: 'maintenance', summary: '重构内部发布数据流', sha: targetSha },
    ],
  })

  assert.deepEqual(release.sections, [{ id: 'feature', kind: 'feature', items: ['使用审核后的中文 PR 更新说明'] }])
  assert.deepEqual(release.repositorySections, [
    { id: 'feature', kind: 'feature', items: ['使用审核后的中文 PR 更新说明'] },
    { id: 'maintenance', kind: 'maintenance', items: ['重构内部发布数据流'] },
  ])
})

test('rejects a release that uses its target SHA as its previous boundary', () => {
  assert.throws(() => createReleaseRecord({
    version: '2.0.100',
    targetSha,
    previousTargetSha: targetSha,
    releasedAt: '2026-07-23T12:00:00.000Z',
  }), /must differ/)
})

test('renders a typed generated module and matching release note envelope', () => {
  const release = createReleaseRecord({
    version: '2.0.436',
    targetSha,
    previousTargetSha: previousSha,
    releasedAt: '2026-07-24T00:00:00.000Z',
    changes: [{ kind: 'feature', summary: '新增用户端更新记录', sha: targetSha }],
    repositoryChanges: [
      { kind: 'feature', summary: '新增用户端更新记录', sha: targetSha },
      { kind: 'operations', summary: '接入发布工作流自动化', sha: targetSha },
    ],
  })
  const envelope = createChangelogEnvelope(true, release)

  assert.equal(validateChangelogEnvelope(envelope), envelope)
  const generatedModule = renderGeneratedModule([release])
  assert.match(generatedModule, /GENERATED_CHANGELOG_RELEASES/)
  assert.doesNotMatch(generatedModule, /repositorySections|接入发布工作流自动化/)
  assert.match(renderReleaseNotes(envelope), /# v2\.0\.436/)
  assert.match(renderReleaseNotes(envelope), /Features/)
  assert.match(renderReleaseNotes(envelope), /Operations and CI/)
  assert.match(renderReleaseNotes(envelope), /接入发布工作流自动化/)
})

test('reads a changelog range from an explicitly configured Git root', async () => {
  const temporaryDirectory = await mkdtemp(join(tmpdir(), 'goofish-changelog-git-'))

  try {
    runGitAt(temporaryDirectory, ['init'])
    runGitAt(temporaryDirectory, ['config', 'user.name', 'Changelog Test'])
    runGitAt(temporaryDirectory, ['config', 'user.email', 'changelog-test@example.invalid'])
    await writeFile(join(temporaryDirectory, 'fixture.txt'), 'baseline\n', 'utf8')
    runGitAt(temporaryDirectory, ['add', 'fixture.txt'])
    runGitAt(temporaryDirectory, ['commit', '-m', 'chore: establish baseline'])
    const baselineSha = runGitAt(temporaryDirectory, ['rev-parse', 'HEAD'])

    await writeFile(join(temporaryDirectory, 'fixture.txt'), 'release\n', 'utf8')
    runGitAt(temporaryDirectory, ['add', 'fixture.txt'])
    runGitAt(temporaryDirectory, ['commit', '-m', 'fix: read private release history'])
    const targetSha = runGitAt(temporaryDirectory, ['rev-parse', 'HEAD'])

    assert.equal(resolveChangelogGitRoot(root, temporaryDirectory), temporaryDirectory)
    assert.deepEqual(readChangelogCommits(baselineSha, targetSha, temporaryDirectory), [{
      sha: targetSha,
      subject: 'fix: read private release history',
      body: '',
    }])
    assert.throws(
      () => readChangelogCommits(baselineSha, targetSha, root),
      /is not an ancestor/,
    )
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true })
  }
})

test('generates a production baseline candidate without requiring Git history', async () => {
  const currentSha = runGit(['rev-parse', 'HEAD'])
  const temporaryDirectory = await mkdtemp(join(tmpdir(), 'goofish-changelog-'))
  const historyPath = join(temporaryDirectory, 'history.json')
  const snapshots = await Promise.all([
    snapshotFile(buildMetaPath),
    snapshotFile(generatedModulePath),
    snapshotFile(releaseRecordPath),
    snapshotFile(releaseNotesPath),
  ])

  try {
    await mkdir(dirname(buildMetaPath), { recursive: true })
    await writeFile(historyPath, '[]\n', 'utf8')
    await writeFile(buildMetaPath, `export const APP_BUILD_META = ${JSON.stringify({
      frontend_version: '2.0.999',
      backend_version: '2.0.999',
      data_version: 'data.999.fixture',
      generated_at: '2026-07-23T12:00:00.000Z',
      source_summary: 'fixture',
      git_sha: currentSha,
      build_context: 'test',
    }, null, 2)} as const;\n`, 'utf8')

    const result = spawnSync(process.execPath, [generatorPath], {
      cwd: root,
      env: {
        ...process.env,
        GENERATE_CHANGELOG_CANDIDATE: 'true',
        CHANGELOG_HISTORY_FILE: historyPath,
        CHANGELOG_BASE_SHA: '',
      },
      encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr || result.stdout)

    const envelope = JSON.parse(await readFile(releaseRecordPath, 'utf8'))
    assert.equal(envelope.candidate, true)
    assert.equal(envelope.release.id, 'v2.0.999')
    assert.equal(envelope.release.version, '2.0.999')
    assert.equal(envelope.release.displayVersion, 'v2.0.999')
    assert.equal(envelope.release.releasedAt, '2026-07-23')
    assert.equal(envelope.release.targetSha, currentSha)
    assert.equal(envelope.release.previousTargetSha, null)
    assert.equal(envelope.release.kind, 'baseline')
    assert.ok(Array.isArray(envelope.release.sections))
    assert.ok(Array.isArray(envelope.release.repositorySections))
    assert.match(await readFile(releaseNotesPath, 'utf8'), /^# v2\.0\.999/m)
    assert.match(await readFile(releaseNotesPath, 'utf8'), /## Baseline/)
    assert.match(await readFile(generatedModulePath, 'utf8'), /v2\.0\.999/)
  } finally {
    await Promise.all([
      restoreFile(buildMetaPath, snapshots[0]),
      restoreFile(generatedModulePath, snapshots[1]),
      restoreFile(releaseRecordPath, snapshots[2]),
      restoreFile(releaseNotesPath, snapshots[3]),
      rm(temporaryDirectory, { recursive: true, force: true }),
    ])
  }
})

test('retries transient GitHub reads without losing release history or overwriting output on failure', async () => {
  const currentSha = runGit(['rev-parse', 'HEAD'])
  const previousReleaseSha = runGit(['rev-parse', 'HEAD^'])
  const historyEnvelope = createChangelogEnvelope(true, createReleaseRecord({
    version: '2.0.998',
    targetSha: previousReleaseSha,
    releasedAt: '2026-07-23T00:00:00.000Z',
  }))
  const payload = createPrChangelogPayload({
    pullRequestNumber: 42,
    headSha: currentSha,
    manualSummary: null,
    modelResult: {
      summary: '修复用户端更新说明读取。',
      public_sections: [{ kind: 'fix', items: [{ text: '保留审核后的中文更新说明', tags: ['optimizer', 'data'],
        actions: [{ type: 'regenerate_schedule', scope: '宿舍床位不足的排班' }] }] }],
      internal_sections: [],
    },
    generatedAt: '2026-07-23T12:00:00.000Z',
    model: 'test-model',
  })
  const outputPaths = [generatedModulePath, releaseRecordPath, releaseNotesPath]
  const snapshots = await Promise.all([buildMetaPath, ...outputPaths].map(snapshotFile))
  const script = `
    import assert from 'node:assert/strict'
    import { syncBuiltinESMExports } from 'node:module'
    import timers from 'node:timers/promises'
    const scenario = JSON.parse(process.env.TEST_SCENARIO)
    const delays = []
    let failures = 0
    timers.setTimeout = async (ms) => { delays.push(ms) }
    syncBuiltinESMExports()
    const assetUrl = 'https://github.example.test/repos/owner/repo/releases/assets/1'
    globalThis.fetch = async (url, options) => {
      assert.ok(options.signal instanceof AbortSignal)
      assert.equal(options.headers.Authorization, 'Bearer test-token')
      const path = new URL(url).pathname
      const endpoint = path.endsWith('/releases') ? 'releases'
        : path.endsWith('/assets/1') ? 'asset'
        : path.includes('/commits/') ? 'commits'
        : path.endsWith('/comments') ? 'comments' : 'pr'
      if (endpoint === scenario.endpoint && failures < scenario.errors.length) {
        const error = scenario.errors[failures++]
        if (error === 'network') throw new TypeError('test-token must not be logged')
        if (error === 'timeout') throw new DOMException('test-token must not be logged', 'TimeoutError')
        if (error === 'json') return new Response('invalid json')
        return new Response('server failure', {
          status: error,
          headers: scenario.retryAfter ? { 'Retry-After': scenario.retryAfter } : {},
        })
      }
      if (endpoint === 'releases') return Response.json([{
        draft: false, prerelease: false, published_at: '2026-07-23T00:00:00Z',
        assets: [{ name: 'changelog-release.json', url: assetUrl }],
      }])
      if (endpoint === 'asset') {
        assert.equal(options.headers.Accept, 'application/octet-stream')
        return Response.json(JSON.parse(process.env.TEST_HISTORY_ENVELOPE))
      }
      if (endpoint === 'commits') return Response.json([{ number: 42, merged_at: '2026-07-23', base: { ref: 'main' } }])
      if (endpoint === 'pr') return Response.json({ head: { sha: process.env.TEST_CURRENT_SHA } })
      if (endpoint === 'comments') return Response.json([{ user: { login: 'github-actions[bot]' }, body: process.env.TEST_PR_BODY }])
      throw new Error('Unexpected request: ' + path)
    }
    try {
      await import('./scripts/generate-changelog.mjs')
    } catch (error) {
      console.error(error.message)
      process.exitCode = 1
    }
    assert.deepEqual(delays, scenario.delays)
    assert.equal(failures, scenario.errors.length)
  `
  const scenarios = [
    { endpoint: 'asset', errors: [500], delays: [3000], retryAfter: '3' },
    { endpoint: 'releases', errors: [502, 503, 504], delays: [1000, 2000, 4000] },
    ...['commits', 'pr', 'comments'].map((endpoint) => ({ endpoint, errors: [500], delays: [1000] })),
    ...['network', 'timeout'].map((error) => ({ endpoint: 'asset', errors: [error], delays: [1000] })),
    { endpoint: 'asset', errors: [503, 503, 503, 503, 503], delays: [1000, 2000, 4000, 8000], fails: true },
    ...[403, 404, 'json'].map((error) => ({ endpoint: 'asset', errors: [error], delays: [], fails: true })),
    { endpoint: 'asset', errors: [503], delays: [], retryAfter: '120', fails: true },
  ]
  try {
    await mkdir(dirname(buildMetaPath), { recursive: true })
    await writeFile(buildMetaPath, `export const APP_BUILD_META = ${JSON.stringify({
      frontend_version: '2.0.999',
      backend_version: '2.0.999',
      generated_at: '2026-07-23T12:00:00.000Z',
      git_sha: currentSha,
    })} as const;\n`, 'utf8')
    for (const scenario of scenarios) {
      const before = await Promise.all(outputPaths.map(snapshotFile))
      const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
        cwd: root,
        encoding: 'utf8',
        timeout: 10000,
        env: {
          ...process.env,
          GENERATE_CHANGELOG_CANDIDATE: 'true',
          CHANGELOG_HISTORY_FILE: '', CHANGELOG_BASE_SHA: '', CHANGELOG_GIT_ROOT: root,
          GITHUB_REPOSITORY: 'owner/repo', GITHUB_TOKEN: 'test-token',
          GITHUB_API_URL: 'https://github.example.test', CHANGELOG_BOT_LOGIN: 'github-actions[bot]',
          TEST_SCENARIO: JSON.stringify(scenario), TEST_CURRENT_SHA: currentSha,
          TEST_HISTORY_ENVELOPE: JSON.stringify(historyEnvelope), TEST_PR_BODY: renderPrChangelogBlock(payload),
        },
      })
      assert.equal(result.status, scenario.fails ? 1 : 0, result.stderr || String(result.error))
      assert.doesNotMatch(result.stderr, /AssertionError|test-token/)
      if (scenario.fails) {
        assert.deepEqual(await Promise.all(outputPaths.map(snapshotFile)), before)
      } else {
        const envelope = JSON.parse(await readFile(releaseRecordPath, 'utf8'))
        assert.equal(envelope.release.previousTargetSha, previousReleaseSha)
        assert.deepEqual(envelope.release.sections, [{ id: 'fix', kind: 'fix', items: [{ text: '保留审核后的中文更新说明', tags: ['optimizer', 'data'],
          actions: [{ type: 'regenerate_schedule', scope: '宿舍床位不足的排班' }] }] }])
        assert.match(await readFile(generatedModulePath, 'utf8'), /regenerate_schedule/)
        assert.match(await readFile(generatedModulePath, 'utf8'), /v2\.0\.998/)
      }
    }
  } finally {
    await Promise.all([buildMetaPath, ...outputPaths].map((path, index) => restoreFile(path, snapshots[index])))
  }
})

function runGit(argumentsList) {
  const result = spawnSync('git', argumentsList, { cwd: root, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(result.stderr || result.stdout)
  return result.stdout.trim()
}

function runGitAt(cwd, argumentsList) {
  const result = spawnSync('git', argumentsList, { cwd, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(result.stderr || result.stdout)
  return result.stdout.trim()
}

async function snapshotFile(path) {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return null
    throw error
  }
}

async function restoreFile(path, content) {
  if (content === null) {
    await rm(path, { force: true })
    return
  }
  await writeFile(path, content, 'utf8')
}
