import { aiConfigurationIssues, type AiSettings } from '../../src/lib/ai-settings'

export class AiSettingsValidationError extends Error {
  constructor(readonly issues: ReturnType<typeof aiConfigurationIssues>) {
    super('请先在 AI 服务中完成连接、密钥和供应商计价配置。')
  }
}

export function requireAiConfiguration(settings: AiSettings, hasKey: boolean) {
  const issues = aiConfigurationIssues(settings, hasKey)
  if (issues.length) throw new AiSettingsValidationError(issues)
}
