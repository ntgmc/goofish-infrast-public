import { glob, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { ts } from 'ts-morph'

export async function checkServerImportBoundary(root = process.cwd()) {
  const failures = new Set()
  const sources = []
  for await (const file of glob('server/**/*.ts', { cwd: root })) {
    if (file.endsWith('.test.ts') || file.endsWith('.d.ts')) continue
    sources.push(file.replaceAll('\\', '/'))
    // Type-only page dependencies disappear from the bundle but still couple the contracts.
    const source = await readFile(resolve(root, file), 'utf8')
    for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
      if (/(^|\/)src\/(pages|components)\//.test(fileName)) failures.add(`${file}: move the shared contract out of ${fileName}`)
    }
  }
  // Include worker-only paths and lazy imports even when a public entry point omits them.
  const { metafile } = await build({
    absWorkingDir: root,
    stdin: { contents: sources.map(file => `import ${JSON.stringify(`./${file}`)}`).join('\n'), resolveDir: root },
    bundle: true, platform: 'node', format: 'esm', packages: 'external', write: false, metafile: true,
  })
  for (const [file, { imports }] of Object.entries(metafile.inputs)) {
    for (const { path } of imports) {
      if (/^src\/(pages\/|components\/|copy\/(zh-CN\/)?index\.ts$)/.test(path)) {
        failures.add(`${file}: server runtime must not depend on ${path}`)
      }
    }
  }
  return [...failures]
}
