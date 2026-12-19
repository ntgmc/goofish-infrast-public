import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { VALIDATION_JOBS } from './ci-validation-reuse.mjs'

const quality = normalize(await readFile('.github/workflows/quality-checks.yml', 'utf8'))
const security = normalize(await readFile('.github/workflows/security-analysis.yml', 'utf8'))
const prDetails = normalize(await readFile('.github/workflows/pr-details.yml', 'utf8'))

test('keeps generation, relevance, release, and migrated-data checks in the quality workflow', () => {
  for (const command of [
    'pnpm run check:lint',
    'pnpm run test:generate-data',
    'pnpm run test:product-catalog',
    'pnpm run test:migration-verifier',
    'pnpm run test:backup-contracts',
    'pnpm run test:build-relevance',
    'pnpm run check:build-relevance',
    'pnpm run test:release-artifact',
    'node scripts/verify-migrated-data.mjs --require-database',
  ]) {
    assert.match(quality, new RegExp(escapeRegExp(command)))
  }
  assert.match(job('public-release'), /GENERATE_CHANGELOG_CANDIDATE: "true"/)
  assert.match(quality, /pnpm --dir \.release-smoke\/public install --frozen-lockfile --prod/)
})

test('attests the final tarball and calls Semgrep from main pull requests and pushes', () => {
  assert.match(quality, /actions\/attest-build-provenance@[0-9a-f]{40}/)
  assert.match(quality, /subject-path: \.release-packages\/public\/public\.tgz/)
  assert.match(quality, /^ {2}id-token: write$/m)
  assert.match(quality, /^ {2}attestations: write$/m)
  assert.match(quality, /^ {2}pull_request:\n {4}branches: \[main\]$/m)
  assert.match(quality, /^ {2}push:\n {4}branches: \[main\]$/m)
  assert.match(job('security'), /uses: \.\/\.github\/workflows\/security-analysis\.yml/)
  assert.match(security, /^ {2}workflow_call:\n {4}inputs:\n {6}validation_key:/m)
  assert.match(security, /^ {2}schedule:/m)
  assert.match(security, /^ {2}workflow_dispatch:/m)
  assert.doesNotMatch(security, /^ {2}(pull_request|push):/m)
})

test('runs the full application suite once inside the independent public export', async () => {
  const validation = job('public-validation')
  assert.match(validation, /pnpm run check:public-export/)
  assert.match(validation, /pnpm run test:browser[\s\S]*record public/)
  assert.doesNotMatch(validation, /pnpm (test|run build)\b/)
  const exporter = await readFile('scripts/check-public-export.mjs', 'utf8')
  assert.match(exporter, /runPnpm\(\['run', 'build'\], temporaryRoot\)/)
  assert.match(exporter, /runPnpm\(\['test'\], temporaryRoot\)/)
})

test('only skips validation jobs when the matching successful record was found', () => {
  for (const [id, kind] of [['public-validation', 'public'], ['postgres-integration', 'postgres'], ['security', 'security']]) {
    const block = job(id)
    assert.match(block, /needs: validation-reuse/)
    assert.ok(block.includes(`if: needs.validation-reuse.outputs.reuse_${kind} != 'true'`))
    const recorder = kind === 'security' ? security : block
    assert.ok(recorder.includes(`record ${kind} "$VALIDATION_KEY"`))
    assert.ok(recorder.includes(`ci-validation-${kind}-`))
    assert.ok(recorder.includes(`name: ${VALIDATION_JOBS[kind].split(' / ').at(-1)}`))
  }
  assert.match(job('validation-reuse'), /run: node scripts\/ci-validation-reuse\.mjs resolve/)
  assert.match(quality, /^ {2}actions: read$/m)
  assert.doesNotMatch(quality + security, /runs-on: ubuntu-latest/)
})

test('builds fresh SHA-bound release artifacts alongside validation on pushes and manual runs', () => {
  const release = job('public-release')
  assert.match(release, /needs: validation-reuse/)
  assert.doesNotMatch(release, /needs:.*public-validation/)
  assert.match(release, /if: github\.event_name == 'push' \|\| github\.event_name == 'workflow_dispatch'/)
  assert.doesNotMatch(release, /reuse_public/)
  for (const id of ['public-validation', 'postgres-integration', 'security']) {
    assert.doesNotMatch(job(id), /continue-on-error|if:.*always\(/)
  }
  assert.match(release, /VERSION_SOURCE_SHA: \$\{\{ github\.sha \}\}/)
  assert.match(release, /run: pnpm run build/)
  assert.doesNotMatch(release, /pnpm run check:public-export/)
})

test('updates PR details from checked API metadata without checking out contribution code', async () => {
  assert.match(prDetails, /workflow_run:\n {4}workflows: \[Quality Checks\]/)
  assert.match(prDetails, /if: github\.event\.workflow_run\.event == 'pull_request'/)
  assert.doesNotMatch(prDetails, /pull_request_target:|actions\/checkout|download-artifact/)
  const updates = await runPrDetails([{ number: 12, state: 'open', head: { sha: 'checked-head' }, body: 'Maintainer notes.' }])
  assert.equal(updates.length, 1)
  assert.equal(updates[0].pull_number, 12)
  assert.match(updates[0].body, /^Maintainer notes\./)
  assert.ok(updates[0].body.includes('fix: preserve \\| status'))
})

test('leaves closed pull requests and newer unchecked heads unchanged', async () => {
  assert.deepEqual(await runPrDetails([
    { number: 12, state: 'closed', head: { sha: 'checked-head' } },
    { number: 13, state: 'open', head: { sha: 'newer-head' } },
  ]), [])
})

async function runPrDetails(pullRequests) {
  const updates = []
  const listPullRequests = () => {}
  const listCommits = () => {}
  const github = {
    rest: {
      repos: { listPullRequestsAssociatedWithCommit: listPullRequests },
      pulls: { listCommits, update: async (value) => updates.push(value) },
    },
    paginate: async (method, params) => {
      if (method === listPullRequests) {
        assert.equal(params.commit_sha, 'checked-head')
        return pullRequests
      }
      assert.equal(method, listCommits)
      return [{ sha: 'checked-head', commit: { message: 'fix: preserve | status' } }]
    },
  }
  const script = prDetails.split('          script: |\n')[1].replace(/^ {12}/gm, '')
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor
  await new AsyncFunction('github', 'context', 'core', script)(github, {
    repo: { owner: 'owner', repo: 'public' },
    payload: { workflow_run: { head_sha: 'checked-head' } },
  }, { info() {} })
  return updates
}

function job(id) {
  const block = quality.split(`\n  ${id}:\n`)[1]
  assert.ok(block, `Missing job ${id}`)
  return block.split(/\n {2}[a-z][a-z-]+:\n/)[0]
}

function normalize(value) {
  return value.replaceAll('\r\n', '\n')
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
