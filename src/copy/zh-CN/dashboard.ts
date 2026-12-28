export const dashboardCopy = {
  settings: {
    description: "管理登录密码、使用偏好、消息通知和个人数据。",
    navigation: "设置分区",
    security: "账号安全",
    password_help: "修改用于登录 MaaTool 的密码。",
    preferences: "使用偏好",
    preferences_help: "调整动画效果和进入工作区的方式。",
    data: "数据与隐私",
    data_help: "管理森空岛授权，了解个人数据的保存与删除。",
    export_data: '下载个人数据',
    export_scope: 'JSON 文件包含账号信息，以及当前有权查看的档案、工作区和使用记录。文件会保存到本机，请妥善保管，避免在共用设备下载。',
    exporting: '正在准备个人数据…',
    export_failed: '个人数据下载失败，请重试。',
    export_started: '已请求下载，请在浏览器的下载记录中查看。',
    credentials: "森空岛授权",
    no_credentials: "尚未绑定森空岛。导入游戏数据后，可在这里管理授权信息。",
    privacy_details: "个人数据的保存与删除",
    deletion_help: "提交后立即退出登录，7 天内重新登录可取消注销；到期后原邮箱无法再次注册。",
    deletion_reason: '注销原因（必选）',
    deletion_reason_placeholder: '请选择注销原因',
    deletion_reasons: {
      no_longer_needed: '暂时不需要使用',
      results_unsatisfactory: '排班结果不符合预期',
      difficult_to_use: '使用不方便',
      price: '价格或付费方式不合适',
      privacy: '担心个人数据和隐私',
      other: '其他原因',
      prefer_not_to_say: '不想说明',
    },
    deletion_detail: '补充说明（选填，最多 500 字）',
    deletion_survey_help: '你的反馈将用于改进服务，请勿填写密码或授权凭据。',
    deletion_survey_invalid: '请选择注销原因，补充说明最多 500 字。',
    deletion_open_v2: '前往账号设置申请注销',
  },
  animation: {
    title: "动画效果",
    settings: "界面设置",
    description: "设置保存在当前浏览器。",
    reduce: "减少动画",
    help: "开启后，页面和面板会立即切换。持续卡顿时会自动开启；手动关闭后，本次访问期间不再自动调整。设置只保存在当前浏览器。",
    system: "已跟随系统的减少动态效果设置。关闭系统设置后，可在这里调整。",
    storageError: "本次使用已生效，浏览器未能保存此设置。刷新后可能需要重新调整。",
  },
  profile_expiry: {
    title: "档案权益提醒",
    before_expiry: (name: string, trial: boolean) => `您的「${name}」${trial ? '高级体验' : '付费权益'}将于 `,
    after_expiry: "（北京时间）到期。到期后自动转为免费预览，已有记录保留。",
    expired: (name: string, trial: boolean) => `您的「${name}」${trial ? '高级体验已结束' : '付费权益已到期'}，已转为免费预览，已有记录保留。`,
    unnamed: "当前档案",
    close: "关闭到期提醒，7 天内不再提示",
    renew: "去续期",
    upgrade: "开启付费权益",
    benefits: "了解权益",
    expired_status: "已到期 · 免费预览中",
    feature_title: (feature: string) => `${feature}需要付费权益`,
    feature_before: (name: string) => `此功能需要「${name}」的付费权益。您的权益已于 `,
    feature_after: "（北京时间）到期，续期后可继续使用。已有记录不受影响。",
    renewal_benefits: "续期后可继续查看培养建议和使用付费导出功能。",
    renew_now: "立即续期",
    later: "暂不",
    close_feature: "关闭续期提示",
  },
  behavior_observation: {
    title: "操作习惯记录",
    description: "当前浏览器会保留最近 30 天、最多 500 条页面访问、操作结果和耗时记录，供后续分析重复操作。记录仅保存在本机，不会自动上传；不包含 UID、昵称、输入内容、配置内容或账号凭据。导出时会替换档案标识。",
    export: "导出操作记录",
    clear: "清空操作记录",
    cleared: "已清空当前账号的操作记录，后续操作会重新记录。",
    clear_failed: "无法清空记录，请允许网站存储后重试。",
    export_failed: "无法导出记录，请稍后重试。",
  },

  // src/pages/tool/dashboard/AnnouncementsSection.tsx
  pages_tool_dashboard_AnnouncementsSection_001: "暂时无法加载公告，请稍后重试。",
  // src/pages/tool/dashboard/AnnouncementsSection.tsx
  pages_tool_dashboard_AnnouncementsSection_002: "暂时无法更新阅读状态，请稍后重试。",
  // src/pages/tool/dashboard/AnnouncementsSection.tsx
  // src/pages/tool/dashboard/AnnouncementsSection.tsx
  pages_tool_dashboard_AnnouncementsSection_004: "正在标记...",
  // src/pages/tool/dashboard/AnnouncementsSection.tsx
  pages_tool_dashboard_AnnouncementsSection_005: "全部设为已读",
  // src/pages/tool/dashboard/AnnouncementsSection.tsx
  // src/pages/tool/dashboard/AnnouncementsSection.tsx
  pages_tool_dashboard_AnnouncementsSection_007: "暂时没有新的公告。",
  // src/pages/tool/dashboard/AnnouncementsSection.tsx
  pages_tool_dashboard_AnnouncementsSection_008: "未读",
  // src/pages/tool/dashboard/AnnouncementsSection.tsx
  // src/pages/tool/dashboard/AnnouncementsSection.tsx
  pages_tool_dashboard_AnnouncementsSection_010: "标记中...",
  // src/pages/tool/dashboard/AnnouncementsSection.tsx
  pages_tool_dashboard_AnnouncementsSection_011: "标为已读",
  // src/pages/tool/dashboard/InvitationsSection.tsx
  // src/pages/tool/dashboard/InvitationsSection.tsx
  // src/pages/tool/dashboard/InvitationsSection.tsx
  // src/pages/tool/dashboard/InvitationsSection.tsx
  // src/pages/tool/dashboard/InvitationsSection.tsx
  // src/pages/tool/dashboard/InvitationsSection.tsx
  // src/pages/tool/dashboard/InvitationsSection.tsx
  // src/pages/tool/dashboard/InvitationsSection.tsx
  // src/pages/tool/dashboard/InvitationsSection.tsx
  // src/pages/tool/dashboard/InvitationsSection.tsx
  // src/pages/tool/dashboard/InvitationsSection.tsx
  // src/pages/tool/dashboard/InvitationsSection.tsx
  // src/pages/tool/dashboard/InvitationsSection.tsx
  // src/pages/tool/dashboard/InvitationsSection.tsx
  // src/pages/tool/dashboard/InvitationsSection.tsx
  // src/pages/tool/dashboard/InvitationsSection.tsx
  // src/pages/tool/dashboard/InvitationsSection.tsx
  // src/pages/tool/dashboard/InvitationsSection.tsx
  // src/pages/tool/dashboard/ProfilesSection.tsx
  pages_tool_dashboard_ProfilesSection_001: "还没有添加游戏账号",
  // src/pages/tool/dashboard/ProfilesSection.tsx
  // src/pages/tool/dashboard/ProfilesSection.tsx
  pages_tool_dashboard_ProfilesSection_003: "账号 ",
  // src/pages/tool/dashboard/ProfilesSection.tsx
  pages_tool_dashboard_ProfilesSection_004: "暂时无法保存档案信息，请稍后重试。",
  // src/pages/tool/dashboard/ProfilesSection.tsx
  pages_tool_dashboard_ProfilesSection_005: "暂时无法保存档案信息，请稍后重试。",
  // src/pages/tool/dashboard/ProfilesSection.tsx
  pages_tool_dashboard_ProfilesSection_006: "免费个人排班可查看完整游戏内轮换；MAA 导出和高级分析需要高级权限。",
  // src/pages/tool/dashboard/ProfilesSection.tsx
  pages_tool_dashboard_ProfilesSection_007: "暂无备注",
  // src/pages/tool/dashboard/ProfilesSection.tsx
  // src/pages/tool/dashboard/ProfilesSection.tsx
  // src/pages/tool/dashboard/ProfilesSection.tsx
  // src/pages/tool/dashboard/ProfilesSection.tsx
  pages_tool_dashboard_ProfilesSection_011: "修改名称和备注",
  // src/pages/tool/dashboard/ProfilesSection.tsx
  pages_tool_dashboard_ProfilesSection_012: "档案名称",
  // src/pages/tool/dashboard/ProfilesSection.tsx
  pages_tool_dashboard_ProfilesSection_013: "档案备注",
  // src/pages/tool/dashboard/ProfilesSection.tsx
  // src/pages/tool/dashboard/ProfilesSection.tsx
  pages_tool_dashboard_ProfilesSection_015: "保存",
  // src/pages/tool/dashboard/ProfilesSection.tsx
  // src/pages/tool/dashboard/ProfilesSection.tsx
  // src/pages/tool/dashboard/RedeemSection.tsx
  redeem_changed: '上次兑换结果尚未确认，输入已更改。请先核对档案和背包，确认按新内容另行兑换吗？',
  pages_tool_dashboard_RedeemSection_001: "暂时无法兑换 CDK，请检查输入或稍后重试。",
  // src/pages/tool/dashboard/RedeemSection.tsx
  pages_tool_dashboard_RedeemSection_002: "添加游戏账号",
  // src/pages/tool/dashboard/RedeemSection.tsx
  // src/pages/tool/dashboard/RedeemSection.tsx
  // src/pages/tool/dashboard/RedeemSection.tsx
  // src/pages/tool/dashboard/RedeemSection.tsx
  // src/pages/tool/dashboard/RedeemSection.tsx
  // src/pages/tool/dashboard/RedeemSection.tsx
  pages_tool_dashboard_RedeemSection_008: "档案名称",
  // src/pages/tool/dashboard/RedeemSection.tsx
  // src/pages/tool/dashboard/RedeemSection.tsx
  // src/pages/tool/dashboard/RedeemSection.tsx
  pages_tool_dashboard_RedeemSection_011: "备注",
  // src/pages/tool/dashboard/RedeemSection.tsx
  pages_tool_dashboard_RedeemSection_012: "可填写账号用途、区服或其他备注",
  // src/pages/tool/dashboard/RedeemSection.tsx
  // src/pages/tool/dashboard/RedeemSection.tsx
  // src/pages/tool/dashboard/RedeemSection.tsx
  pages_tool_dashboard_RedeemSection_015: "兑换 CDK",
  // src/pages/tool/dashboard/SettingsSection.tsx
  pages_tool_dashboard_SettingsSection_001: "请确认新密码",
  // src/pages/tool/dashboard/SettingsSection.tsx
  pages_tool_dashboard_SettingsSection_002: "两次输入的新密码不一致",
  // src/pages/tool/dashboard/SettingsSection.tsx
  pages_tool_dashboard_SettingsSection_003: "两次输入的新密码不一致。",
  // src/pages/tool/dashboard/SettingsSection.tsx
  pages_tool_dashboard_SettingsSection_004: "暂时无法修改密码，请稍后重试。",
  // src/pages/tool/dashboard/SettingsSection.tsx
  pages_tool_dashboard_SettingsSection_005: "密码已更新。",
  // src/pages/tool/dashboard/SettingsSection.tsx
  pages_tool_dashboard_SettingsSection_008: "清除森空岛授权信息",
  // src/pages/tool/dashboard/SettingsSection.tsx
  pages_tool_dashboard_SettingsSection_011: "确定要",
  // src/pages/tool/dashboard/SettingsSection.tsx
  pages_tool_dashboard_SettingsSection_012: "吗？清除后需要重新授权才能继续导入数据。",
  // src/pages/tool/dashboard/SettingsSection.tsx
  pages_tool_dashboard_SettingsSection_013: "失败，请稍后重试。",
  // src/pages/tool/dashboard/SettingsSection.tsx
  pages_tool_dashboard_SettingsSection_014: "提交注销申请后会显示注销时间并立即退出登录。7 天内重新登录会自动取消注销；到期后账号和个人数据将永久删除，原邮箱无法再次注册。确定继续吗？",
  // src/pages/tool/dashboard/SettingsSection.tsx
  pages_tool_dashboard_SettingsSection_015: "暂时无法提交注销申请，请确认邮箱和当前密码后重试。",
  // src/pages/tool/dashboard/SettingsSection.tsx
  pages_tool_dashboard_SettingsSection_017: "当前密码",
  // src/pages/tool/dashboard/SettingsSection.tsx
  pages_tool_dashboard_SettingsSection_018: "新密码",
  // src/pages/tool/dashboard/SettingsSection.tsx
  pages_tool_dashboard_SettingsSection_019: "确认新密码",
  // src/pages/tool/dashboard/SettingsSection.tsx
  pages_tool_dashboard_SettingsSection_020: "保存中...",
  // src/pages/tool/dashboard/SettingsSection.tsx
  pages_tool_dashboard_SettingsSection_021: "修改密码",
  // src/pages/tool/dashboard/SettingsSection.tsx
  pages_tool_dashboard_SettingsSection_023: "网站会保存登录资料、游戏档案、工作区和使用记录。仓库分析中的汇总样本会与网站档案关联，以便随账号一起删除。注销后有 7 天撤销期；到期后删除账号、工作区和关联样本。用于安全风控的去标识记录最长保留 90 天，个人使用声明记录和注销问卷在注销后最长保留一年。邮箱摘要会长期保留，用于限制再次注册。详情见隐私政策。",
  // src/pages/tool/dashboard/SettingsSection.tsx
  pages_tool_dashboard_SettingsSection_026: "清除授权信息",
  // src/pages/tool/dashboard/SettingsSection.tsx
  pages_tool_dashboard_SettingsSection_029: "注销账号",
  // src/pages/tool/dashboard/SettingsSection.tsx
  pages_tool_dashboard_SettingsSection_030: "提交后会显示注销时间并立即退出登录。7 天内重新登录会自动取消注销；到期后将永久删除账号、档案、授权信息、仓库样本、任务和常规使用记录。注销后原邮箱无法再次注册。注销问卷保留一年，邮箱摘要长期保留；其他安全及法律留存记录按隐私政策所列期限删除。",
  // src/pages/tool/dashboard/SettingsSection.tsx
  pages_tool_dashboard_SettingsSection_031: "确认邮箱",
  // src/pages/tool/dashboard/SettingsSection.tsx
  pages_tool_dashboard_SettingsSection_032: "当前密码",
  // src/pages/tool/dashboard/SettingsSection.tsx
  pages_tool_dashboard_SettingsSection_033: "正在提交注销申请...",
  // src/pages/tool/dashboard/SettingsSection.tsx
  pages_tool_dashboard_SettingsSection_034: "申请注销账号",
  // src/pages/tool/dashboard/SettingsSection.tsx
  pages_tool_dashboard_SettingsSection_035: "清除授权信息不会删除游戏账号。再次导入数据时，需要使用相同的森空岛 UID 重新授权。",
  pages_tool_dashboard_SettingsSection_036: "森空岛授权信息已清除，游戏账号仍然保留。",
  pages_tool_dashboard_SettingsSection_037: "授权信息已清除，但页面状态未能刷新；重新加载页面即可查看最新状态。",
  pages_tool_dashboard_SettingsSection_038: "森空岛授权信息已清除。再次导入数据时，请使用相同 UID 重新授权。",
  // src/pages/tool/dashboard/ToolsSection.tsx
  pages_tool_dashboard_ToolsSection_001: "仓库价值分析",
  // src/pages/tool/dashboard/ToolsSection.tsx
  // src/pages/tool/AccountDashboard.tsx
  // src/pages/tool/dashboard/RedeemSection.tsx
} as const
