import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { cloneDefaultPublicContentSettings, DEFAULT_PUBLIC_CONTENT_DRAFT } from '../../src/lib/public-content'
import { closePool, query } from '../storage/postgres'
import { migrateDatabaseSchema } from '../storage/schema'
import admin from './admin-public-content'
import site from './site-public-content'

vi.mock('./admin-auth', () => ({ authenticateAdminRequest: async () => ({ ok: true, username: 'publisher' }) }))
let container: StartedPostgreSqlContainer
beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start()
  process.env.DATABASE_URL = container.getConnectionUri()
  await migrateDatabaseSchema()
})
afterAll(async () => { await closePool(); await container.stop() })

const read = () => admin(new Request('http://localhost/api/admin/public-content'))
const publish = (expected_revision: number, draft = DEFAULT_PUBLIC_CONTENT_DRAFT) => admin(new Request('http://localhost/api/admin/public-content', {
  method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...draft, expected_revision }),
}))

it.each(['new-version', 'invalid-field', 'future-defaults', 'new-section'])('keeps an incompatible stored document inaccessible and unchanged (%s)', async kind => {
  const document = cloneDefaultPublicContentSettings()
  if (kind === 'new-version') Object.assign(document, { version: 2 })
  else if (kind === 'future-defaults') Object.assign(document, { defaults_revision: document.defaults_revision + 1 })
  else if (kind === 'new-section') Object.assign(document, { extra: true })
  else Object.assign(document.pricing.plans.single_account_monthly, { extra: true })
  await query(`insert into public_content_settings (key, record_json, revision, updated_at) values ('global', $1, 3, now())`, [document])
  try {
    for (const response of [await site(new Request('http://localhost/api/site/public-content')), await read(), await publish(3)]) {
      expect(response.status).toBe(503)
      expect(response.headers.get('Cache-Control')).toBe('no-store')
      expect(await response.text()).not.toContain('xianyu_url')
    }
    expect((await query('select record_json, revision from public_content_settings')).rows).toEqual([{ record_json: document, revision: 3 }])
    expect((await query('select id from admin_operation_audit')).rowCount).toBe(0)
  } finally { await query('delete from public_content_settings') }
})

it('publishes once per revision and restores an audited document as a new revision', async () => {
  expect((await (await read()).json()).settings.revision).toBe(0)
  const draft = structuredClone(DEFAULT_PUBLIC_CONTENT_DRAFT)
  draft.cdk_purchase.xianyu_url = 'https://example.com/saved'
  expect((await publish(0, draft)).status).toBe(200)
  expect((await Promise.all([publish(1), publish(1)])).map(result => result.status).sort()).toEqual([200, 409])
  const previous = (await query(`select before_json from admin_operation_audit where action = 'public_content.publish'
    and actor_username = 'publisher' and after_json->>'revision' = '2'`)).rows[0].before_json
  const { cdk_purchase, faq, qq_group, pricing, thanks } = previous.record_json
  expect((await publish(2, { cdk_purchase, faq, qq_group, pricing, thanks })).status).toBe(200)
  expect((await (await read()).json()).settings).toMatchObject({ revision: 3, cdk_purchase: draft.cdk_purchase })
  expect((await query('select id from admin_operation_audit')).rowCount).toBe(3)
})
