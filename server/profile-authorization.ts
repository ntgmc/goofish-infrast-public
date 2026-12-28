import { isProfileExpired, resolveRuntimePermission, type CapabilitySubject } from '../src/lib/product-catalog'
import { profileDuration } from '../shared/profile-plans'
import type { PermissionMode } from '../src/lib/types'
import { getEffectiveProfilePermission } from './free-preview-trial'
import type { QueryClient } from './storage/postgres'
import type { UserGameAccountRecord } from './storage/user-store'
import {
  formatRiskFreezeMessage,
  getCdkRecordStore,
  getCdkProfileExpiresAt,
  isProfileCdkRecord,
  type CdkRecord,
} from './handlers/license-utils'

type ProfileAuthorizationFailureCode =
  | 'profile_frozen'
  | 'profile_revoked'
  | 'license_frozen'
  | 'license_revoked'
  | 'license_unavailable'
  | 'permission_invalid'

export type ProfileAuthorizationResult =
  | { ok: true; permission: PermissionMode; cdkRecord: CdkRecord | null; subject: CapabilitySubject }
  | { ok: false; status: 403; code: ProfileAuthorizationFailureCode; message: string }

export async function resolveProfileAuthorization(
  profile: UserGameAccountRecord,
  client?: QueryClient,
): Promise<ProfileAuthorizationResult> {
  if (profile.status === 'frozen') {
    return { ok: false, status: 403, code: 'profile_frozen', message: '当前档案暂时不可用，请联系支持人员核验或恢复。' }
  }
  if (profile.status === 'revoked') {
    return { ok: false, status: 403, code: 'profile_revoked', message: '账号授权已撤销，请联系卖家。' }
  }

  if (profile.kind === 'free_preview') {
    return resolvePermission(profile, getEffectiveProfilePermission(profile), null)
  }

  if (!profile.cdk_key) {
    if (profile.authorization_source === 'admin_grant') {
      return resolvePermission(profile, profile.permission, null)
    }
    if (!profile.kind || profile.kind === 'cdk') {
      return { ok: false, status: 403, code: 'license_unavailable', message: '账号授权记录缺失，请联系支持人员。' }
    }
    return resolvePermission(profile, profile.permission, null)
  }

  const cdkRecord = client
    ? (await client.query<{ record_json: CdkRecord }>('select record_json from cdk_records where key=$1 for share', [profile.cdk_key])).rows[0]?.record_json
    : await (await getCdkRecordStore()).get(profile.cdk_key)
  if (!cdkRecord || !isProfileCdkRecord(cdkRecord)) {
    return { ok: false, status: 403, code: 'license_unavailable', message: '账号授权记录缺失或类型无效，请联系支持人员。' }
  }
  if (!profileDuration(cdkRecord.profile_duration)) {
    return { ok: false, status: 403, code: 'license_unavailable', message: '当前版本无法识别这张卡的有效期，请联系支持人员。' }
  }
  if (cdkRecord.status === 'frozen') {
    return {
      ok: false,
      status: 403,
      code: 'license_frozen',
      message: formatRiskFreezeMessage(cdkRecord.freeze_reason || '账号授权已冻结，请联系卖家。'),
    }
  }
  if (cdkRecord.status === 'revoked') {
    return { ok: false, status: 403, code: 'license_revoked', message: '账号授权已撤销，请联系卖家。' }
  }
  if (cdkRecord.status !== 'used') {
    return { ok: false, status: 403, code: 'license_unavailable', message: '账号授权尚未生效，请联系支持人员。' }
  }
  return resolvePermission(profile, cdkRecord.permission, cdkRecord)
}

function resolvePermission(profile: UserGameAccountRecord, permission: string | null | undefined, cdkRecord: CdkRecord | null): ProfileAuthorizationResult {
  const cdkExpiresAt = cdkRecord ? getCdkProfileExpiresAt(cdkRecord) : null
  const expiresAt = isProfileExpired(profile) ? profile.expires_at : cdkExpiresAt ?? profile.expires_at
  const expired = isProfileExpired({ expires_at: expiresAt })
  const resolved = expired ? 'recommended' : resolveRuntimePermission(permission)
  if (!resolved) {
    return { ok: false, status: 403, code: 'permission_invalid', message: '账号权限数据无效，请联系支持人员。' }
  }
  return {
    ok: true,
    permission: resolved,
    cdkRecord: expired ? null : cdkRecord,
    subject: { kind: expired ? 'free_preview' : profile.kind ?? 'cdk', permission: resolved, expires_at: expiresAt },
  }
}
