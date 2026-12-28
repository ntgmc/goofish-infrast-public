import assert from 'node:assert/strict'
import test from 'node:test'
import { checksumKeys, checksumRows, createStoreDigest, validateMigrationExport } from './migration-verifier-lib.mjs'

test('streaming checksums preserve canonical JSON and distinguish byte ordering from legacy locale ordering', () => {
  for (const keys of [[], ['a', 'b'], ['Z', 'a', '中', '😀']]) {
    const rows = keys.map(primaryKey => ({ primaryKey, value: { z: [null, '中文'], a: 1 } }))
    const digest = createStoreDigest()
    for (const row of rows) digest.add(row)
    const result = digest.finish()
    assert.equal(result.keys, checksumKeys(keys))
    assert.equal(result.count, rows.length)
    if (keys.length < 3) assert.equal(result.content, checksumRows(rows))
    else assert.notEqual(result.content, checksumRows(rows))
  }
})

test('validates migration export keys and normalizes admin usernames', () => {
  const normalized = validateMigrationExport({
    stores: {
      cdk_records: [{ key: 'cdk/1', value: { status: 'unused' } }],
      announcements: [],
      usage_events: [],
      admin_users: [{ key: 'users/admin.json', value: { password_hash: 'hash' } }],
    },
  })
  assert.equal(normalized.cdk_records[0].primaryKey, 'cdk/1')
  assert.deepEqual(normalized.admin_users[0], {
    primaryKey: 'admin',
    value: { password_hash: 'hash', username: 'admin' },
  })
})

test('normalizes only migrated CDK permission and status while preserving business content', () => {
  const record = { permission: 'premium', status: 'obsolete', profile_expires_at: '2020-01-31', order_note: 'keep', extension: { x: 1 } }
  const normalized = validateMigrationExport({ stores: { cdk_records: [{ key: 'cdk/1', value: record }] } }).cdk_records
  assert.deepEqual(normalized[0].value, { ...record, permission: 'advanced', status: 'revoked' })
  const lostExpiry = { ...normalized[0].value }
  delete lostExpiry.profile_expires_at
  assert.notEqual(checksumRows(normalized), checksumRows([{ primaryKey: 'cdk/1', value: lostExpiry }]))
  assert.equal(record.permission, 'premium')
})

test('rejects duplicate migration primary keys and computes order-independent checksums', () => {
  assert.throws(() => validateMigrationExport({
    stores: {
      cdk_records: [{ key: 'same', value: {} }, { key: 'same', value: {} }],
    },
  }), /duplicate primary key/)
  assert.equal(
    checksumRows([{ primaryKey: 'b', value: { y: 2 } }, { primaryKey: 'a', value: { x: 1 } }]),
    checksumRows([{ primaryKey: 'a', value: { x: 1 } }, { primaryKey: 'b', value: { y: 2 } }]),
  )
})
