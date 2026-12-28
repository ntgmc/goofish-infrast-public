import { authenticateAdminRequest } from './admin-auth'
import {
  getRegistrationSettings,
  RegistrationSettingsValidationError,
  saveRegistrationSettings,
  validateRegistrationSettingsPatch,
} from '../storage/registration-settings-store'
import { jsonResponse } from './user-auth'
import { requestSchemas } from '../security/request-policy'
import { getValidatedJson, RequestInputError } from '../security/request-validation'
import { SettingsConflictError } from '../storage/settings-conflict'
import { getBrevoEmailStats } from '../storage/brevo-email-store'
import { refreshBrevoOfficialQuotaIfStale } from '../brevo-quota'

import { isBrevoEmailConfigured } from './email'
import { isSesEmailConfigured } from '../ses-email'

const configured = { brevo: isBrevoEmailConfigured, ses: isSesEmailConfigured }

async function deliveryStats() {
  const stats = await getBrevoEmailStats()
  return { ...stats, deliveries: stats.deliveries?.map(row => ({ ...row, configured: configured[row.provider](row.purpose) })) }
}

export default async function adminRegistrationSettingsHandler(req: Request): Promise<Response> {
  try {
    const authentication = await authenticateAdminRequest(req, 'admin_manage')
    if (!authentication.ok) return authentication.response
    if (req.method === 'GET') {
      const settings = await getRegistrationSettings()
      await refreshBrevoOfficialQuotaIfStale(new Date(), true)
      const emailStats = await deliveryStats()
      return jsonResponse({ settings, email_stats: emailStats })
    }
    if (req.method !== 'PUT') return jsonResponse({ error: 'Method not allowed' }, 405)
    try {
      const body = await getValidatedJson(req, requestSchemas.adminRegistrationSettings, true)
      const patch = validateRegistrationSettingsPatch(body)
      if (patch.email_verification_required && patch.email_provider_priority.length === 1
        && !configured[patch.email_provider_priority[0]]('email_verification')) {
        return jsonResponse({ error: '保留的邮件服务未配置验证邮件，请先完成配置或恢复另一家。', code: 'verification_unavailable' }, 400)
      }
      const settings = await saveRegistrationSettings(patch, body.expected_updated_at)
      await refreshBrevoOfficialQuotaIfStale()
      return jsonResponse({ settings, email_stats: await deliveryStats() })
    } catch (error) {
      if (error instanceof SettingsConflictError) {
        return jsonResponse({ error: '配置已被其他管理员更新，请重新加载后再保存。', code: 'settings_conflict' }, 409)
      }
      if (error instanceof RequestInputError) {
        return jsonResponse({ error: error.message, code: error.code }, error.status)
      }
      if (error instanceof RegistrationSettingsValidationError) {
        return jsonResponse({
          error: '注册设置无效。',
          code: error.code,
          issues: error.issues,
        }, 400)
      }
      throw error
    }
  } catch (error) {
    console.error('admin registration settings error:', error)
    return jsonResponse({ error: 'Internal server error' }, 500)
  }
}
