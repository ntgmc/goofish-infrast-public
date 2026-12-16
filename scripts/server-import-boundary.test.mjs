import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { checkServerImportBoundary } from './server-import-boundary.mjs'

test('rejects page types and indirect copy indexes while allowing focused locale imports', async t => {
  const root = await mkdtemp(join(tmpdir(), 'server-boundary-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const dir of ['server', 'src/lib', 'src/copy/zh-CN']) await mkdir(join(root, dir), { recursive: true })
  await writeFile(join(root, 'server/worker.ts'), "import type { T } from '../src/pages/admin/contracts'; import '../src/lib/helper'")
  await writeFile(join(root, 'src/lib/helper.ts'), "import '../copy'; import '../copy/zh-CN/domain'")
  await writeFile(join(root, 'src/copy/index.ts'), 'export const copy = {}')
  await writeFile(join(root, 'src/copy/zh-CN/domain.ts'), 'export const domainCopy = {}')
  const failures = await checkServerImportBoundary(root)
  assert.equal(failures.length, 2)
  assert.match(failures.join('\n'), /src\/pages\/admin\/contracts/)
  assert.match(failures.join('\n'), /src\/lib\/helper.ts: .*src\/copy\/index.ts/)
})
