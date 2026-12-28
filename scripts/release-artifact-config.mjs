export const ARTIFACT_KINDS = Object.freeze({
  public: Object.freeze({
    required: Object.freeze([
      'dist/index.html',
      'server/dist/index.js',
      'server/dist/index.js.map',
      'server/dist/migrate.js',
      'server/dist/migrate.js.map',
      'server/dist/routes.js',
      'server/dist/routes.js.map',
      'server/dist/cultivation-worker.js',
      'server/dist/cultivation-worker.js.map',
      'server/dist/skland-connector.js',
      'server/dist/skland-connector.js.map',
      'server/dist/import-prts-planning.js',
      'server/dist/import-prts-planning.js.map',
      'server/dist/sync-prts-planning.js',
      'server/dist/sync-prts-planning.js.map',
      'server/database-schema-contract.json',
      'server/result-read-contract.mjs',
      'scripts/check-public-http-smoke.mjs',
      'scripts/check-release-runtime.mjs',
      'scripts/confirm-production-release.mjs',
      'scripts/atomic-write.mjs',
      'scripts/backup-manifest.mjs',
      'scripts/backup-postgres.sh',
      'scripts/backup-retention.sh',
      'scripts/check-config-archive.sh',
      'scripts/restore-postgres.sh',
      'scripts/verify-backup-set.sh',
      'scripts/migration-verifier-lib.mjs',
      'scripts/verify-migrated-data.mjs',
      'scripts/write-pg-service.mjs',
      'package.json',
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
      'release-sbom.cdx.json',
      'changelog-release.json',
      'changelog-release.md',
    ]),
    recursiveRoots: Object.freeze(['dist']),
  }),
})

export function requireArtifactKind(value) {
  const kind = String(value || '').trim()
  if (!Object.hasOwn(ARTIFACT_KINDS, kind)) {
    throw new Error('artifact kind must be public')
  }
  return kind
}

export function isAllowedArtifactPath(kind, path) {
  const definition = ARTIFACT_KINDS[kind]
  if (definition.required.includes(path)) return true
  return definition.recursiveRoots.some((root) => path.startsWith(`${root}/`))
}
