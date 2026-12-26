export class UnreadablePublicContentError extends Error {
  constructor() {
    super('已保存的公共内容与当前版本不兼容，请使用兼容版本核对原配置。')
    this.name = 'UnreadablePublicContentError'
  }
}

export class SettingsConflictError extends Error {
  constructor() {
    super('Settings were updated by another administrator.')
    this.name = 'SettingsConflictError'
  }
}
