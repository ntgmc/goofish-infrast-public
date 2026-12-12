import { spawnSync } from 'node:child_process'
import { access, cp, mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseSync } from 'vite'
import { isPrivateOptimizerSource } from './private-optimizer-sources.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const temporaryRoot = await mkdtemp(join(root, '.public-export-check-'))
const includedTopLevel = new Set([
  '.gitignore',
  'src',
  'shared',
  'server',
  'scripts',
  'public',
  'product',
  'tools',
  'index.html',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'biome.json',
  'optimizer-port-contract.json',
  'tsconfig.json',
  'tsconfig.server.json',
  'vite.config.ts',
  'vitest.config.ts',
  'tokens.css',
])

try {
  await copyPublicWorkspace(root, temporaryRoot)
  const nodeModulesTarget = join(root, 'node_modules')
  await symlink(nodeModulesTarget, join(temporaryRoot, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')

  runPnpm(['run', 'check:lint'], temporaryRoot)
  runPnpm(['run', 'build'], temporaryRoot)
  const assetsRoot = join(temporaryRoot, 'dist/assets')
  for (const file of await readdir(assetsRoot)) {
    if (!file.endsWith('.js')) continue
    const { program } = parseSync(file, await readFile(join(assetsRoot, file), 'utf8'))
    for (const statement of program.body) {
      if (!['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration'].includes(statement.type)) continue
      const dependency = statement.source?.value
      if (!dependency?.startsWith('.')) continue
      try {
        await access(resolve(assetsRoot, dependency))
      } catch (error) {
        throw new Error(`frontend chunk ${file} references missing module ${dependency}`, { cause: error })
      }
    }
  }
  runPnpm(['run', 'check:architecture:public'], temporaryRoot)
  runPnpm(['test'], temporaryRoot)

  const serverOutputs = (await readdir(join(temporaryRoot, 'server/dist'))).sort()
  const expectedOutputs = ['cultivation-worker.js', 'cultivation-worker.js.map', 'import-prts-planning.js', 'import-prts-planning.js.map', 'index.js', 'index.js.map', 'migrate.js', 'migrate.js.map', 'routes.js', 'routes.js.map', 'skland-connector.js', 'skland-connector.js.map', 'sync-prts-planning.js', 'sync-prts-planning.js.map']
  if (JSON.stringify(serverOutputs) !== JSON.stringify(expectedOutputs)) {
    throw new Error(`public server output mismatch: ${serverOutputs.join(', ')}`)
  }
  runNode([
    'scripts/stage-release-artifact.mjs',
    '--kind',
    'public',
    '--output',
    '.release-staging/public',
  ], temporaryRoot)
  process.stdout.write('Public export builds, tests, and stages without private optimizer sources\n')
} finally {
  await rm(temporaryRoot, { recursive: true, force: true })
}

async function copyPublicWorkspace(sourceRoot, targetRoot) {
  for (const entry of await readdir(sourceRoot, { withFileTypes: true })) {
    if (!includedTopLevel.has(entry.name)) continue
    await cp(join(sourceRoot, entry.name), join(targetRoot, entry.name), {
      recursive: true,
      dereference: false,
      filter: (source) => {
        const path = relative(sourceRoot, source).replaceAll('\\', '/')
        if (path === 'server/dist' || path.startsWith('server/dist/')) return false
        return !isPrivateOptimizerSource(path)
      },
    })
  }

  // fs.cp preserves ordinary symlinks; reject any unexpected workspace link that
  // would escape the temporary public tree before commands are executed there.
  await assertNoEscapingSymlinks(targetRoot, targetRoot)
}

async function assertNoEscapingSymlinks(directory, publicRoot) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      await assertNoEscapingSymlinks(path, publicRoot)
    } else if (entry.isSymbolicLink()) {
      const target = resolve(dirname(path), await readlink(path))
      if (target !== publicRoot && !target.startsWith(`${publicRoot}\\`) && !target.startsWith(`${publicRoot}/`)) {
        throw new Error(`public export contains an escaping symlink: ${relative(publicRoot, path)}`)
      }
    }
  }
}

function runPnpm(argumentsList, cwd) {
  const command = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
  runCommand(command, argumentsList, cwd, process.platform === 'win32')
}

function runNode(argumentsList, cwd) {
  runCommand(process.execPath, argumentsList, cwd, false)
}

function runCommand(command, argumentsList, cwd, shell) {
  const result = spawnSync(command, argumentsList, {
    cwd,
    env: {
      ...process.env,
      BUILD_CONTEXT: 'public-export-check',
      GENERATE_CHANGELOG_CANDIDATE: 'false',
    },
    encoding: 'utf8',
    stdio: 'pipe',
    shell,
  })
  if (result.status !== 0) {
    throw new Error(`${command} ${argumentsList.join(' ')} failed\n${result.error?.message || ''}\n${result.stderr || ''}\n${result.stdout || ''}`)
  }
}
