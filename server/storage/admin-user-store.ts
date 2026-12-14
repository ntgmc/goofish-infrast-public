import { query, withTransaction } from './postgres'
import { ensureDatabaseSchema as ensureSchema } from './schema'
import type { PasswordAlgorithm, PasswordHashRecord } from '../security/password'
import {
  recordAdminOperationAuditInTransaction,
  type AdminOperationAuditInput,
} from './admin-operation-audit-store'

export type AdminRole = 'risk_viewer' | 'risk_reviewer' | 'security_admin'

export interface AdminUserRecord {
  version: 1 | 2
  username: string
  role?: AdminRole
  disabled?: boolean
  password_hash: string
  salt: string
  iterations: number
  password_algorithm?: PasswordAlgorithm
  created_at: string
  updated_at: string
}

export interface AdminUserStore {
  get: (username: string) => Promise<AdminUserRecord | null>
  set: (username: string, user: AdminUserRecord, audit?: AdminOperationAuditInput) => Promise<void>
  create: (username: string, user: AdminUserRecord, audit?: AdminOperationAuditInput) => Promise<boolean>
  upgradePasswordHash: (
    username: string,
    expectedPasswordHash: string,
    replacement: PasswordHashRecord,
  ) => Promise<AdminUserRecord | null>
  delete: (username: string, audit?: AdminOperationAuditInput) => Promise<void>
  list: () => Promise<AdminUserRecord[]>
}


export function createPostgresAdminUserStore(): AdminUserStore {
  return {
    get: async (username) => {
      await ensureSchema()
      const result = await query<{ record_json: AdminUserRecord }>(
        `select record_json || jsonb_build_object('disabled', disabled) as record_json
         from admin_users where username = $1`,
        [username],
      )
      return result.rows[0]?.record_json ?? null
    },
    set: async (username, user, audit) => {
      await ensureSchema()
      await withTransaction(async (client) => {
        await client.query(
          `insert into admin_users
          (username, password_hash, salt, iterations, disabled, record_json, created_at, updated_at)
           values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)
           on conflict (username) do update set
          password_hash = excluded.password_hash,
          salt = excluded.salt,
          iterations = excluded.iterations,
          disabled = excluded.disabled,
          record_json = excluded.record_json,
          updated_at = excluded.updated_at`,
          [
            username,
            user.password_hash,
            user.salt,
            user.iterations,
            user.disabled ?? false,
            JSON.stringify(user),
            user.created_at,
            user.updated_at,
          ],
        )
        await client.query('delete from admin_sessions where username = $1', [username])
        if (audit) await recordAdminOperationAuditInTransaction(client, audit)
      })
    },
    create: async (username, user, audit) => {
      await ensureSchema()
      return withTransaction(async (client) => {
        const result = await client.query(
          `insert into admin_users
            (username, password_hash, salt, iterations, disabled, record_json, created_at, updated_at)
           values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)
           on conflict (username) do nothing
           returning username`,
          [
            username,
            user.password_hash,
            user.salt,
            user.iterations,
            user.disabled ?? false,
            JSON.stringify(user),
            user.created_at,
            user.updated_at,
          ],
        )
        const created = result.rowCount === 1
        if (created && audit) await recordAdminOperationAuditInTransaction(client, audit)
        return created
      })
    },
    upgradePasswordHash: async (username, expectedPasswordHash, replacement) => {
      await ensureSchema()
      const updatedAt = new Date().toISOString()
      const passwordPatch = {
        password_hash: replacement.password_hash,
        salt: replacement.salt,
        iterations: replacement.iterations,
        password_algorithm: replacement.password_algorithm,
        updated_at: updatedAt,
      }
      const result = await query<{ record_json: AdminUserRecord }>(
        `update admin_users
         set password_hash = $3,
             salt = $4,
             iterations = $5,
             record_json = record_json || $6::jsonb,
             updated_at = $7
         where username = $1 and password_hash = $2
         returning record_json`,
        [
          username,
          expectedPasswordHash,
          replacement.password_hash,
          replacement.salt,
          replacement.iterations,
          JSON.stringify(passwordPatch),
          updatedAt,
        ],
      )
      return result.rows[0]?.record_json ?? null
    },
    delete: async (username, audit) => {
      await ensureSchema()
      await withTransaction(async (client) => {
        await client.query('delete from admin_users where username = $1', [username])
        if (audit) await recordAdminOperationAuditInTransaction(client, audit)
      })
    },
    list: async () => {
      await ensureSchema()
      const result = await query<{ record_json: AdminUserRecord }>(
        `select record_json || jsonb_build_object('disabled', disabled) as record_json
         from admin_users order by username asc`,
      )
      return result.rows.map((row) => row.record_json)
    },
  }
}
