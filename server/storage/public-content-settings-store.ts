import {
  cloneDefaultPublicContentSettings,
  resolvePublicContentSettings,
  parsePublicContentDraft,
  PUBLIC_CONTENT_DEFAULTS_REVISION,
  PUBLIC_CONTENT_VERSION,
  type AdminPublicContentSettingsV1,
  type PublicContentDraftV1,
  type PublicContentSettingsV1,
} from '../../src/lib/public-content'
import { query, withTransaction } from './postgres'
import { recordAdminOperationAuditInTransaction, type AdminOperationAuditInput } from './admin-operation-audit-store'
import { ensureDatabaseSchema as ensureSchema } from './schema'
import { SettingsConflictError, UnreadablePublicContentError } from './settings-conflict'

const PUBLIC_CONTENT_SETTINGS_KEY = 'global'
type StoredContent = { record_json: unknown; revision: number }

function readStoredContent(row: StoredContent): AdminPublicContentSettingsV1 {
  const { content, isFallback } = resolvePublicContentSettings(row.record_json)
  if (isFallback || !row.record_json || typeof row.record_json !== 'object'
    || Object.keys(row.record_json).some(key => !Object.hasOwn(content, key))) throw new UnreadablePublicContentError()
  if ('defaults_revision' in row.record_json) {
    const revision = row.record_json.defaults_revision
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0 || revision > PUBLIC_CONTENT_DEFAULTS_REVISION) {
      throw new UnreadablePublicContentError()
    }
  }
  return { ...content, revision: row.revision }
}

export async function getPublicContentSettings(): Promise<AdminPublicContentSettingsV1> {
  await ensureSchema()
  const result = await query<StoredContent>(
    'select record_json, revision from public_content_settings where key = $1',
    [PUBLIC_CONTENT_SETTINGS_KEY],
  )
  const row = result.rows[0]
  return row ? readStoredContent(row) : { ...cloneDefaultPublicContentSettings(), revision: 0 }
}

export async function savePublicContentSettings(
  input: PublicContentDraftV1, expectedRevision: number,
  actor: Pick<AdminOperationAuditInput, 'actorUsername' | 'requestId' | 'clientIp'>,
): Promise<AdminPublicContentSettingsV1> {
  await ensureSchema()
  const draft = parsePublicContentDraft(input)
  return withTransaction(async client => {
    const current = (await client.query<StoredContent>(
      'select record_json, revision from public_content_settings where key = $1 for update', [PUBLIC_CONTENT_SETTINGS_KEY],
    )).rows[0]
    if ((current?.revision ?? 0) !== expectedRevision) throw new SettingsConflictError()
    if (current) readStoredContent(current)
    const saved: PublicContentSettingsV1 = {
      version: PUBLIC_CONTENT_VERSION, defaults_revision: PUBLIC_CONTENT_DEFAULTS_REVISION,
      ...draft, updated_at: new Date().toISOString(),
    }
    const result = await client.query<{ revision: number }>(
      current
        ? `update public_content_settings set record_json = $2::jsonb, updated_at = $3, revision = revision + 1
             where key = $1 returning revision`
        : `insert into public_content_settings (key, record_json, updated_at, revision) values ($1, $2::jsonb, $3, 1)
             on conflict (key) do nothing returning revision`,
      [PUBLIC_CONTENT_SETTINGS_KEY, JSON.stringify(saved), saved.updated_at],
    )
    const revision = result.rows[0]?.revision
    if (revision === undefined) throw new SettingsConflictError()
    await recordAdminOperationAuditInTransaction(client, {
      ...actor, action: 'public_content.publish', targetType: 'public_content', targetId: PUBLIC_CONTENT_SETTINGS_KEY,
      reason: '发布公共内容', before: current, after: { revision, record_json: saved },
    })
    return { ...saved, revision }
  })
}
