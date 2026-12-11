export const optimizeCopy = {
  quickUpgradeNotice: '快速计算会复核部分培养建议，可能遗漏其他有收益的选择。收益和回本数值供参考。',
  quickUpgradeEmpty: '本次快速复核未确认有收益的升级建议。可切换完整计算继续查找。',
  generation: {
    save_failed: '配置保存失败，排班尚未开始，当前输入已保留。请重试保存，成功后再生成排班。',
    retry_save: '重试保存',
    saving: '正在保存配置…',
  },
  maa_export: {
    free: 'MAA 导出需要高级版权益。',
    direct: '可直接导出 MAA 执行文件。',
    coupon: '本次 MAA 导出需使用 1 张体验券。',
    rotation: '游戏内轮换模式不生成 MAA 执行文件。',
    disabled: 'MAA 导出服务暂不可用。',
    checking: '正在确认 MAA 导出权益。',
    failed: '暂时无法确认 MAA 导出权益，请刷新背包后重试。',
  },
  paid_preview: {
    title: '自定义排班、分析收益并导出到 MAA',
    description: '免费版可生成排班并保存图片，不支持 MAA 导出。需要自定义配置、收益分析或 MAA 执行文件时，可查看高级版权益。',
    advanced: '高级版能力',
    conclusion: '需要自定义配置、重新优化或分析收益时，可以比较高级版方案。',
    recompute_preview: '更新干员或库存后，在「排班总览」重新排班。维护卡有效期内不限次数，优先处理；免费版也可按规则重新生成。',
    import_preview: '高级版可在「干员管理」上传 MAA 干员识别文件。免费版通过森空岛导入。',
    lab_unavailable: '场景对比当前暂停开放，可先了解方案权益，恢复后再使用。',
    readonly_action: '高级版可用',
    config_views: '配置查看方式',
    current_config: '当前免费配置',
    custom_config: '自定义基建 · 只读预览',
    config_title: '让排班适配你的基建布局',
    config_description: '高级版可调整房间、产物、班次、宿舍和无人机。可先查看配置选项；预览保留已保存的方案，切回免费配置后可继续排班。',
    readonly: '高级配置只读预览',
    manual_title: '手动调整干员与无人机安排',
    manual_description: '高级版可调整各班次的进驻干员与无人机加速目标，保存本地草稿、导入导出草稿备份，并导出排班图片。',
    compare: '比较价格与权益',
    config: '自定义基建与班次',
    config_detail: '按实际房间、产物和轮班规则调整排班，适合更换基建布局或自定义轮班时间时使用。',
    recompute: '更新数据后重新优化排班',
    recompute_detail: '干员或库存变化后，重新优化排班。维护卡有效期内不限次数生成，任务会优先处理，繁忙时仍需等待。',
    exports: 'MAA JSON 与完整计算数据',
    exports_benefit: '导出 MAA 排班文件用于自动换班，或下载完整计算数据用于分析和排查问题。',
    exports_detail: '高级版可导出 MAA 排班文件，也可下载完整计算 JSON。免费版可保存排班图片，不支持这两项文件导出。',
    analysis: '培养建议与回本分析',
    analysis_detail: '比较培养成本、预计每日收益提升和回本时间，再决定先培养谁。',
    lab: '比较基建配置',
    lab_detail: '比较当前方案和最多 3 个额外配置的预计收益，选择布局和策略。可用次数随购买方案而定。',
    open: '查看功能',
    lab_title: '比较不同配置的收益',
    lab_description: '高级版可用同一份干员数据比较多个方案。先查看对比设置，运行后可查看测算收益。',
    baseline: '当前方案',
    alternative: '额外配置',
    add: '添加对比配置',
    run: '运行场景对比',
    quotas: (month: number | null, quarter: number | null, year: number | null) => `30 天含 ${month} 次；90 天含 ${quarter} 次；365 天含 ${year} 次；终身卡不限次数。`,
    pending: '运行后可比较收益和换班次数',
    export_action: '下载完整计算 JSON',
    roi: '培养成本 / 每日产出提升 / 回本周期',
    result_pending: '生成并完成分析后可查看测算数值',
    recompute_action: '重新优化排班',
    import: 'MAA 干员识别文件导入',
    import_detail: '上传 MAA 干员识别文件，用于生成排班。免费版通过森空岛导入。',
  },
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_001: "最快回本",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_002: "最大收益",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_003: "材料已够",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_004: "练度优化建议",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_005: "刷新森空岛数据后，材料缺口和回本时间会随库存更新。培养完成后，请更新干员数据并重新排班。",
  upgradeCompleted: '已完成',
  upgradeCompletedHelp: '已达到目标练度。更新干员数据并重新排班，查看新的培养建议。',
  upgradeInventoryLoading: '正在读取养成库存…',
  upgradeInventoryFailed: '养成库存读取失败，请刷新后重试。',
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_006: "建议排序",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_007: "只看单人提升",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_013: "没有符合当前筛选条件的建议。",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_017: "升级建议",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_020: "影响 ",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_021: "收起解释",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_022: "查看解释",
  // src/components/UpgradeSuggestions.tsx
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_024: "每日合成玉",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_025: "每日理智收益",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_026: "机会成本",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_027: " 理智/日",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_028: "预计回本",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_029: "总需求理智",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_030: "缺口理智",
  // src/components/UpgradeSuggestions.tsx
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_032: "材料成本暂不可用",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_033: "所需材料",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_034: "无额外需求",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_035: "已有库存",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_036: "暂无可覆盖库存",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_037: "缺口材料",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_038: "材料已够",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_039: "龙门币 ",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_040: "经验 ",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_041: "材料 ",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_042: " 种",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_043: "影响房间/组合",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_044: "另有 ",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_045: " 条影响已计入收益估算。",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_046: "影响 ",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_047: "暂无具体影响说明",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_048: "组合拆分收益",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_049: "单人提升不需要拆分模拟。",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_050: "组合拆分模拟尚未全部完成。",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_051: "该组合暂无拆分模拟结果。",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_052: "全局",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_053: "目标组合",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_054: "组合 ",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_055: "；缺口 ",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_056: "缺 ",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_057: "仍有收益",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_058: "无明显收益",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_059: "\r\n        剩余 ",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_060: "影响 ",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_061: "无法读取库存",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_062: "材料已够",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_063: "仍有缺口",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_064: "缺任意一个成员时仍有收益，但收益会下降。",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_065: "部分成员缺席时仍有收益，具体见下方拆分。",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_066: "缺少任意成员后都没有明显收益。",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_067: "暂不可算",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_068: "0 天",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_069: "约 ",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_070: " 天",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_071: "暂不可算",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_072: " 理智/日",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_073: "暂不可算",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_074: "暂不可算",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_075: " 理智",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_076: "部分目标或材料成本无法完整计算，以下数值不能用于判断库存充足。",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_077: "未定价材料：",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_078: "价格来源：",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_079: "成本不完整",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_080: "暂无来源信息",
  // src/components/UpgradeSuggestions.tsx
  components_UpgradeSuggestions_081: "材料可合成",
  // src/pages/tool/optimize/ConfigSection.tsx
  // src/pages/tool/optimize/ConfigSection.tsx
  // src/pages/tool/optimize/ConfigSection.tsx
  // src/pages/tool/optimize/ConfigSection.tsx
  // src/pages/tool/optimize/ConfigSection.tsx
  // src/pages/tool/optimize/ConfigSection.tsx
  // src/pages/tool/optimize/ConfigSection.tsx
  // src/pages/tool/optimize/ConfigSection.tsx
  pages_tool_optimize_ConfigSection_012: "上次：",
  // src/pages/tool/optimize/ConfigSection.tsx
  pages_tool_optimize_ConfigSection_013: "当前：",
  // src/pages/tool/optimize/ConfigSection.tsx
  pages_tool_optimize_ConfigSection_014: "当前配置与上次生成配置一致。",
  // src/pages/tool/optimize/ConfigSection.tsx
  // src/pages/tool/optimize/GenerateControlBar.tsx
  pages_tool_optimize_GenerateControlBar_001: "方案已是最新",
  // src/pages/tool/optimize/GenerateControlBar.tsx
  pages_tool_optimize_GenerateControlBar_002: "已有历史结果",
  // src/pages/tool/optimize/GenerateControlBar.tsx
  pages_tool_optimize_GenerateControlBar_003: "待生成",
  // src/pages/tool/optimize/GenerateControlBar.tsx
  pages_tool_optimize_GenerateControlBar_004: "正在同步授权…",
  // src/pages/tool/optimize/GenerateControlBar.tsx
  pages_tool_optimize_GenerateControlBar_005: "正在排队…",
  // src/pages/tool/optimize/GenerateControlBar.tsx
  pages_tool_optimize_GenerateControlBar_006: "正在整理结果…",
  // src/pages/tool/optimize/GenerateControlBar.tsx
  pages_tool_optimize_GenerateControlBar_007: "正在计算…",
  // src/pages/tool/optimize/GenerateControlBar.tsx
  // src/pages/tool/optimize/GenerateControlBar.tsx
  pages_tool_optimize_GenerateControlBar_009: "配置已调整",
  // src/pages/tool/optimize/GenerateControlBar.tsx
  // src/pages/tool/optimize/GenerateControlBar.tsx
  // src/pages/tool/optimize/GenerateControlBar.tsx
  // src/pages/tool/optimize/GenerateControlBar.tsx
  // src/pages/tool/optimize/GenerateControlBar.tsx
  // src/pages/tool/optimize/GenerateControlBar.tsx
  pages_tool_optimize_GenerateControlBar_015: "干员数据",
  // src/pages/tool/optimize/GenerateControlBar.tsx
  pages_tool_optimize_GenerateControlBar_016: " 名",
  // src/pages/tool/optimize/GenerateControlBar.tsx
  pages_tool_optimize_GenerateControlBar_017: "当前配置",
  // src/pages/tool/optimize/GenerateControlBar.tsx
  // src/pages/tool/optimize/GenerateControlBar.tsx
  // src/pages/tool/optimize/GenerateControlBar.tsx
  // src/pages/tool/optimize/GenerateControlBar.tsx
  pages_tool_optimize_GenerateControlBar_021: "使用 1 张优先计算券",
  // src/pages/tool/optimize/GenerateControlBar.tsx
  // src/pages/tool/optimize/GenerateControlBar.tsx
  pages_tool_optimize_GenerateControlBar_023: "本次排班会排在普通付费和免费任务之前处理，繁忙时仍需等待。道具只改变等待顺序，提交失败、计算失败或最终超时时会自动退回。",
  // src/pages/tool/optimize/GenerateControlBar.tsx
  // src/pages/tool/optimize/GenerateControlBar.tsx
  // src/pages/tool/optimize/GenerateControlBar.tsx
  // src/pages/tool/optimize/GenerateControlBar.tsx
  // src/pages/tool/optimize/GenerateControlBar.tsx
  pages_tool_optimize_GenerateControlBar_028: "方案已是最新",
  // src/pages/tool/optimize/GenerateControlBar.tsx
  // src/pages/tool/optimize/GenerateControlBar.tsx
  // src/pages/tool/optimize/GenerateControlBar.tsx
  pages_tool_optimize_GenerateControlBar_031: "修改配置或干员数据后，才需要重新计算。",
  // src/pages/tool/optimize/GenerateControlBar.tsx
  pages_tool_optimize_GenerateControlBar_032: "编辑当前配置",
  // src/pages/tool/optimize/OptimizeShell.tsx
  // src/pages/tool/optimize/OptimizeShell.tsx
  // src/pages/tool/optimize/OptimizeShell.tsx
  // src/pages/tool/optimize/OptimizeShell.tsx
  // src/pages/tool/optimize/OptimizeShell.tsx
  // src/pages/tool/optimize/OptimizeWorkflowPage.tsx
  // src/pages/tool/optimize/OptimizeWorkflowPage.tsx
  pages_tool_optimize_OptimizeWorkflowPage_002: (submittedAt: string) => `排班结果 ${submittedAt}`,
  // src/pages/tool/optimize/OptimizeWorkflowPage.tsx
  // src/pages/tool/optimize/OptimizeWorkflowPage.tsx
  // src/pages/tool/optimize/OptimizeWorkflowPage.tsx
  pages_tool_optimize_OptimizeWorkflowPage_006: "重试库存",
  // src/pages/tool/optimize/OverviewSection.tsx
  // src/pages/tool/optimize/OverviewSection.tsx
  // src/pages/tool/optimize/OverviewSection.tsx
  // src/pages/tool/optimize/OverviewSection.tsx
  // src/pages/tool/optimize/OverviewSection.tsx
  // src/pages/tool/optimize/OverviewSection.tsx
  // src/pages/tool/optimize/OverviewSection.tsx
  // src/pages/tool/optimize/OverviewSection.tsx
  // src/pages/tool/optimize/OverviewSection.tsx
  // src/pages/tool/optimize/OverviewSection.tsx
  // src/pages/tool/optimize/OverviewSection.tsx
  // src/pages/tool/optimize/OverviewSection.tsx
  pages_tool_optimize_OverviewSection_012: "最近一次排班",
  // src/pages/tool/optimize/OverviewSection.tsx
  // src/pages/tool/optimize/OverviewSection.tsx
  // src/pages/tool/optimize/OverviewSection.tsx
  // src/pages/tool/optimize/OverviewSection.tsx
  // src/pages/tool/optimize/OverviewSection.tsx
  // src/pages/tool/optimize/OverviewSection.tsx
  pages_tool_optimize_OverviewSection_018: "查看排班结果",
  // src/pages/tool/optimize/OverviewSection.tsx
  pages_tool_optimize_OverviewSection_019: "下载 MAA JSON",
  // src/pages/tool/optimize/OverviewSection.tsx
  // src/pages/tool/optimize/OverviewSection.tsx
  // src/pages/tool/optimize/OverviewSection.tsx
  // src/pages/tool/optimize/OverviewSection.tsx
  // src/pages/tool/optimize/OverviewSection.tsx
  // src/pages/tool/optimize/OverviewSection.tsx
  // src/pages/tool/optimize/OverviewSection.tsx
  // src/pages/tool/optimize/OverviewSection.tsx
  // src/pages/tool/optimize/OverviewSection.tsx
  // src/pages/tool/optimize/OverviewSection.tsx
  // src/pages/tool/optimize/OverviewSection.tsx
  // src/pages/tool/optimize/OverviewSection.tsx
  // src/pages/tool/optimize/PlansSection.tsx
  // src/pages/tool/optimize/PlansSection.tsx
  pages_tool_optimize_PlansSection_002: "保存并复用配置",
  // src/pages/tool/optimize/PlansSection.tsx
  // src/pages/tool/optimize/PlansSection.tsx
  // src/pages/tool/optimize/PlansSection.tsx
  // src/pages/tool/optimize/PlansSection.tsx
  pages_tool_optimize_PlansSection_006: "保存中...",
  // src/pages/tool/optimize/PlansSection.tsx
  pages_tool_optimize_PlansSection_007: "保存当前配置",
  // src/pages/tool/optimize/PlansSection.tsx
  // src/pages/tool/optimize/PlansSection.tsx
  // src/pages/tool/optimize/PlansSection.tsx
  // src/pages/tool/optimize/PlansSection.tsx
  // src/pages/tool/optimize/PlansSection.tsx
  // src/pages/tool/optimize/PlansSection.tsx
  // src/pages/tool/optimize/PlansSection.tsx
  // src/pages/tool/optimize/PlansSection.tsx
  // src/pages/tool/optimize/PlansSection.tsx
  // src/pages/tool/optimize/PlansSection.tsx
  // src/pages/tool/optimize/PlansSection.tsx
  // src/pages/tool/optimize/PlansSection.tsx
  // src/pages/tool/optimize/PlansSection.tsx
  // src/pages/tool/optimize/PlansSection.tsx
  // src/pages/tool/optimize/PlansSection.tsx
  pages_tool_optimize_PlansSection_023: "还没有保存配置。",
  // src/pages/tool/optimize/PlansSection.tsx
  // src/pages/tool/optimize/PlansSection.tsx
  // src/pages/tool/optimize/PlansSection.tsx
  // src/pages/tool/optimize/PlansSection.tsx
  // src/pages/tool/optimize/PlansSection.tsx
  // src/pages/tool/optimize/PlansSection.tsx
  pages_tool_optimize_PlansSection_029: "暂无历史结果。",
  // src/pages/tool/optimize/PlansSection.tsx
  pages_tool_optimize_PlansSection_030: "查看排班结果",
  // src/pages/tool/optimize/PlansSection.tsx
  pages_tool_optimize_PlansSection_031: "下载 MAA JSON",
  // src/pages/tool/optimize/PlansSection.tsx
  // src/pages/tool/optimize/PlansSection.tsx
  // src/pages/tool/optimize/PlansSection.tsx
  // src/pages/tool/optimize/ResultSection.tsx
  // src/pages/tool/optimize/ResultSection.tsx
  // src/pages/tool/optimize/ResultSection.tsx
  // src/pages/tool/optimize/ResultSection.tsx
  // src/pages/tool/optimize/ResultSection.tsx
  // src/pages/tool/optimize/ResultSection.tsx
  // src/pages/tool/optimize/ResultSection.tsx
  // src/pages/tool/optimize/ResultSection.tsx
  pages_tool_optimize_ResultSection_008: "排班和优化建议均已完成。",
  // src/pages/tool/optimize/ResultSection.tsx
  pages_tool_optimize_ResultSection_009: "排班和优化建议均已完成，本次没有发现可推荐的升级项。",
  // src/pages/tool/optimize/ResultSection.tsx
  pages_tool_optimize_ResultSection_010: "排班已完成，但优化建议计算失败。排班结果已保留，可重新生成后再试。",
  // src/pages/tool/optimize/ResultSection.tsx
  pages_tool_optimize_ResultSection_011: "排班已完成，当前权益不包含优化建议。",
  // src/pages/tool/optimize/ResultSection.tsx
  pages_tool_optimize_ResultSection_012: "排班已完成，本次未请求优化建议。",
  // src/pages/tool/optimize/ResultSection.tsx
  pages_tool_optimize_ResultSection_013: "排班已完成。已完整验证 {evaluated}/{candidate} 项培养建议，其余建议因计算时间不足尚未模拟。",
  // src/pages/tool/optimize/ResultSection.tsx
  pages_tool_optimize_ResultSection_014: "排班已完成。已完整验证 {evaluated}/{candidate} 项培养建议，本次完整模拟次数已用完，其余建议尚未验证。",
  // src/pages/tool/optimize/ResultSection.tsx
  pages_tool_optimize_ResultSection_015: "需要高级版权益",
  // src/pages/tool/optimize/ResultSection.tsx
  pages_tool_optimize_ResultSection_016: "培养建议与回本分析",
  // src/pages/tool/optimize/ResultSection.tsx
  pages_tool_optimize_ResultSection_017: "高级版可结合干员、库存和当前排班，比较培养收益、材料成本与回本时间。",
  // src/pages/tool/optimize/ResultSection.tsx
  pages_tool_optimize_ResultSection_018: "购买高级版 CDK",
  // src/pages/tool/optimize/ResultSection.tsx
  pages_tool_optimize_ResultSection_019: "兑换 CDK",
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  pages_tool_optimize_ScenarioLabSection_033: "自动搜索未发现可靠提升，已回退到 8-8-8。",
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  pages_tool_optimize_ScenarioLabSection_034: "应用后使用当前换班间隔，普通排班生成时会保留这些间隔。",
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  pages_tool_optimize_ScenarioLabSection_035: "合成玉 长期/短期",
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  pages_tool_optimize_ScenarioLabSection_036: "机会成本",
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  pages_tool_optimize_ScenarioLabSection_037: " 理智/日",
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  pages_tool_optimize_ScenarioLabSection_038: "库存耗尽",
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  pages_tool_optimize_ScenarioLabSection_039: " 天",
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  pages_tool_optimize_ScenarioLabSection_040: "经济计算",
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  pages_tool_optimize_ScenarioLabSection_041: " · 预算 ",
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  pages_tool_optimize_ScenarioLabSection_042: " + 月卡",
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  pages_tool_optimize_ScenarioLabSection_044: "产能受限",
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  pages_tool_optimize_ScenarioLabSection_045: "预算受限",
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  pages_tool_optimize_ScenarioLabSection_046: "库存支撑的高产出期",
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  pages_tool_optimize_ScenarioLabSection_047: "固源岩",
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  pages_tool_optimize_ScenarioLabSection_048: "制造",
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  pages_tool_optimize_ScenarioLabSection_049: "贸易",

  pages_tool_optimize_ScenarioLabSection_051: "取消当前情景任务",

  pages_tool_optimize_ScenarioLabSection_052: "确认取消当前情景对比任务？",

  pages_tool_optimize_ScenarioLabSection_053: "正在取消…",
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  pages_tool_optimize_ScenarioLabSection_050: "库存",
  // src/pages/tool/optimize/feedback.tsx
  // src/pages/tool/optimize/feedback.tsx
  // src/pages/tool/optimize/feedback.tsx
  // src/pages/tool/optimize/feedback.tsx
  // src/pages/tool/optimize/feedback.tsx
  // src/pages/tool/optimize/feedback.tsx
  // src/pages/tool/optimize/feedback.tsx
  // src/pages/tool/optimize/feedback.tsx
  // src/pages/tool/optimize/job-progress.ts
  pages_tool_optimize_job_progress_001: "已超过预估，后台仍在计算",
  // src/pages/tool/optimize/job-progress.ts
  pages_tool_optimize_job_progress_002: "后台正在确认任务状态，计算仍在继续",
  // src/pages/tool/optimize/job-progress.ts
  pages_tool_optimize_job_progress_003: "计算已开始，预计用时已更新",
  // src/pages/tool/optimize/job-progress.ts
  pages_tool_optimize_job_progress_004: "等待任务增加，预计时间已延长",
  // src/pages/tool/optimize/job-progress.ts
  pages_tool_optimize_job_progress_005: "等待任务减少，预计时间已缩短",
  // src/pages/tool/optimize/job-progress.ts
  // src/pages/tool/optimize/scenario-lab/ScenarioFactors.tsx
  pages_tool_optimize_scenario_lab_ScenarioFactors_001: "MAA 自动非固定间隔（3 到 4 班）",
  // src/pages/tool/optimize/scenario-lab/ScenarioFactors.tsx
  pages_tool_optimize_scenario_lab_ScenarioFactors_002: "MAA 固定 8/12 小时",
  // src/pages/tool/optimize/scenario-lab/ScenarioFactors.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioFactors.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioFactors.tsx
  pages_tool_optimize_scenario_lab_ScenarioFactors_006: "龙门币",
  // src/pages/tool/optimize/scenario-lab/ScenarioFactors.tsx
  pages_tool_optimize_scenario_lab_ScenarioFactors_007: "合成玉",
  // src/pages/tool/optimize/scenario-lab/ScenarioFactors.tsx
  pages_tool_optimize_scenario_lab_ScenarioFactors_008: "赤金",
  // src/pages/tool/optimize/scenario-lab/ScenarioFactors.tsx
  pages_tool_optimize_scenario_lab_ScenarioFactors_009: "作战记录",
  // src/pages/tool/optimize/scenario-lab/ScenarioFactors.tsx
  pages_tool_optimize_scenario_lab_ScenarioFactors_010: "源石碎片",
  // src/pages/tool/optimize/scenario-lab/ScenarioFactors.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioFactors.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioFactors.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioFactors.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioFactors.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioFactors.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioFactors.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioFactors.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioFactors.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioFactors.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioFactors.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioFactors.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioFactors.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioFactors.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioFactors.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioFactors.tsx
  pages_tool_optimize_scenario_lab_ScenarioFactors_026: "删除 ",
  // src/pages/tool/optimize/scenario-lab/ScenarioFactors.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioFactors.tsx
  pages_tool_optimize_scenario_lab_ScenarioFactors_028: "贸：币",
  // src/pages/tool/optimize/scenario-lab/ScenarioFactors.tsx
  pages_tool_optimize_scenario_lab_ScenarioFactors_029: "/玉",
  // src/pages/tool/optimize/scenario-lab/ScenarioFactors.tsx
  pages_tool_optimize_scenario_lab_ScenarioFactors_030: " · 制：赤",
  // src/pages/tool/optimize/scenario-lab/ScenarioFactors.tsx
  pages_tool_optimize_scenario_lab_ScenarioFactors_031: "/经",
  // src/pages/tool/optimize/scenario-lab/ScenarioFactors.tsx
  pages_tool_optimize_scenario_lab_ScenarioFactors_032: "/碎",
  // src/pages/tool/optimize/scenario-lab/ScenarioParetoChart.tsx
  pages_tool_optimize_scenario_lab_ScenarioParetoChart_001: "已复核的推荐方案共 ",
  // src/pages/tool/optimize/scenario-lab/ScenarioParetoChart.tsx
  pages_tool_optimize_scenario_lab_ScenarioParetoChart_002: " 个，每日换班 ",
  // src/pages/tool/optimize/scenario-lab/ScenarioParetoChart.tsx
  pages_tool_optimize_scenario_lab_ScenarioParetoChart_003: " 次到 ",
  // src/pages/tool/optimize/scenario-lab/ScenarioParetoChart.tsx
  pages_tool_optimize_scenario_lab_ScenarioParetoChart_004: " 次。",
  // src/pages/tool/optimize/scenario-lab/ScenarioParetoChart.tsx
  pages_tool_optimize_scenario_lab_ScenarioParetoChart_005: "暂无已复核的推荐方案。",
  // src/pages/tool/optimize/scenario-lab/ScenarioParetoChart.tsx
  pages_tool_optimize_scenario_lab_ScenarioParetoChart_006: "每日收益与换班次数对比图",
  // src/pages/tool/optimize/scenario-lab/ScenarioParetoChart.tsx
  pages_tool_optimize_scenario_lab_ScenarioParetoChart_007: " 横轴越靠左操作越少，纵轴越靠上等效理智产量越高。",
  // src/pages/tool/optimize/scenario-lab/ScenarioParetoChart.tsx
  pages_tool_optimize_scenario_lab_ScenarioParetoChart_008: " 次",
  // src/pages/tool/optimize/scenario-lab/ScenarioParetoChart.tsx
  pages_tool_optimize_scenario_lab_ScenarioParetoChart_009: "每日换班次数（越少越好）",
  // src/pages/tool/optimize/scenario-lab/ScenarioParetoChart.tsx
  pages_tool_optimize_scenario_lab_ScenarioParetoChart_010: "等效理智/日（越高越好）",
  // src/pages/tool/optimize/scenario-lab/ScenarioParetoChart.tsx
  pages_tool_optimize_scenario_lab_ScenarioParetoChart_011: " 等效理智每日，",
  // src/pages/tool/optimize/scenario-lab/ScenarioParetoChart.tsx
  pages_tool_optimize_scenario_lab_ScenarioParetoChart_012: " 次换班",
  // src/pages/tool/optimize/scenario-lab/ScenarioParetoChart.tsx
  pages_tool_optimize_scenario_lab_ScenarioParetoChart_013: "，已复核的推荐方案",
  // src/pages/tool/optimize/scenario-lab/ScenarioParetoChart.tsx
  pages_tool_optimize_scenario_lab_ScenarioParetoChart_014: "图例",
  // src/pages/tool/optimize/scenario-lab/ScenarioParetoChart.tsx
  pages_tool_optimize_scenario_lab_ScenarioParetoChart_015: "MAA 快速筛选",
  // src/pages/tool/optimize/scenario-lab/ScenarioParetoChart.tsx
  pages_tool_optimize_scenario_lab_ScenarioParetoChart_016: "复核结果",
  // src/pages/tool/optimize/scenario-lab/ScenarioParetoChart.tsx
  pages_tool_optimize_scenario_lab_ScenarioParetoChart_017: "已复核推荐",
  // src/pages/tool/optimize/scenario-lab/ScenarioParetoChart.tsx
  pages_tool_optimize_scenario_lab_ScenarioParetoChart_018: "游戏内轮换",
  // src/pages/tool/optimize/scenario-lab/ScenarioParetoChart.tsx
  pages_tool_optimize_scenario_lab_ScenarioParetoChart_019: "自动非固定",

  pages_tool_optimize_scenario_lab_ScenarioParetoChart_020: "有 {count} 个方案的数据异常，未显示在图中。可重新运行对比。",
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx

  // src/pages/tool/optimize/scenario-lab/useScenarioComparison.ts
  pages_tool_optimize_scenario_lab_useScenarioComparison_001: "同步场景对比任务失败，请稍后重试",
  // src/pages/tool/optimize/scenario-lab/useScenarioComparison.ts
  pages_tool_optimize_scenario_lab_useScenarioComparison_002: "同步场景对比任务失败",
  // src/pages/tool/optimize/scenario-lab/useScenarioComparison.ts
  pages_tool_optimize_scenario_lab_useScenarioComparison_003: "提交场景对比任务失败，请稍后重试",
  // src/pages/tool/optimize/scenario-lab/useScenarioComparison.ts
  pages_tool_optimize_scenario_lab_useScenarioComparison_004: "提交场景对比任务失败",
  // src/pages/tool/optimize/types.ts
  pages_tool_optimize_types_001: "总览",
  // src/pages/tool/optimize/types.ts
  pages_tool_optimize_types_002: "生成状态与快捷操作",
  // src/pages/tool/optimize/types.ts
  pages_tool_optimize_types_003: "方案与历史",
  // src/pages/tool/optimize/types.ts
  pages_tool_optimize_types_004: "配置用于下一次计算；历史可回看、下载和恢复",
  // src/pages/tool/optimize/types.ts
  pages_tool_optimize_types_005: "基建配置",
  // src/pages/tool/optimize/types.ts
  pages_tool_optimize_types_006: "调整当前排班参数",
  // src/pages/tool/optimize/types.ts
  pages_tool_optimize_types_007: "排班结果",
  // src/pages/tool/optimize/types.ts
  pages_tool_optimize_types_008: "查看、导入与下载",
  // src/pages/tool/optimize/types.ts
  pages_tool_optimize_types_009: "实验室",
  // src/pages/tool/optimize/types.ts
  pages_tool_optimize_types_010: "比较不同配置的收益与换班次数",
  // src/pages/tool/optimize/useLicenseSync.ts
  pages_tool_optimize_useLicenseSync_001: "账号授权状态同步失败，请稍后重试",
  // src/pages/tool/optimize/useOptimizationJob.ts
  // src/pages/tool/optimize/useOptimizationJob.ts
  pages_tool_optimize_useOptimizationJob_002: "优化任务缺少结果。",
  // src/pages/tool/optimize/useOptimizationJob.ts
  pages_tool_optimize_useOptimizationJob_003: "优化任务失败，请重试。",
  // src/pages/tool/optimize/useOptimizeWorkflow.tsx
  pages_tool_optimize_useOptimizeWorkflow_010: "已应用实验场景，请确认配置后再生成排班。",
  // src/pages/tool/optimize/useOptimizeWorkflow.tsx
  pages_tool_optimize_useOptimizeWorkflow_011: "优化失败，请稍后重试",
  // src/pages/tool/optimize/useOptimizeWorkflow.tsx
  pages_tool_optimize_useOptimizeWorkflow_012: "优化请求失败，请稍后重试",
  // src/pages/tool/optimize/useOptimizeWorkflow.tsx
  pages_tool_optimize_useOptimizeWorkflow_013: "优化请求失败，请稍后重试",
  // src/pages/tool/optimize/useOptimizeWorkflow.tsx
  // src/pages/tool/optimize/useOptimizeWorkflow.tsx
  // src/pages/tool/optimize/useOptimizeWorkflow.tsx
  pages_tool_optimize_useOptimizeWorkflow_017: ": 精",
  // src/pages/tool/optimize/useOptimizeWorkflow.tsx
  pages_tool_optimize_useOptimizeWorkflow_018: " → 精",
  // src/pages/tool/optimize/useOptimizeWorkflow.tsx
  pages_tool_optimize_useOptimizeWorkflow_019: ": 精",
  // src/pages/tool/optimize/useOptimizeWorkflow.tsx
  pages_tool_optimize_useOptimizeWorkflow_020: "→精",
  // src/pages/tool/optimize/useOptimizeWorkflow.tsx
  pages_tool_optimize_useOptimizeWorkflow_023: "解锁失败，请稍后重试",
  // src/pages/tool/optimize/workflow-utils.ts
  pages_tool_optimize_workflow_utils_001: "搓玉",
  // src/pages/tool/optimize/workflow-utils.ts
  pages_tool_optimize_workflow_utils_002: "均衡",
  // src/pages/tool/optimize/workflow-utils.ts
  pages_tool_optimize_workflow_utils_003: "冻结",
  // src/pages/tool/optimize/workflow-utils.ts
  pages_tool_optimize_workflow_utils_004: "被冻结",
  // src/pages/tool/optimize/workflow-utils.ts
  pages_tool_optimize_workflow_utils_005: "已拦截",
  // src/pages/tool/optimize/workflow-utils.ts
  pages_tool_optimize_workflow_utils_006: "优化失败: ",
  // src/pages/tool/optimize/workflow-utils.ts
  pages_tool_optimize_workflow_utils_007: "右满252（经验多）",
  // src/pages/tool/optimize/workflow-utils.ts
  pages_tool_optimize_workflow_utils_008: "右满252（赤金多）",
  // src/pages/tool/optimize/workflow-utils.ts
  pages_tool_optimize_workflow_utils_009: "满血252",
  // src/pages/tool/optimize/optimization-job-events.ts
  pages_tool_optimize_optimization_job_events_001: "另一个页面正在提交同一账号的优化任务，请稍后重试。",
  pages_tool_optimize_optimization_job_events_002: "排班优化已完成",
  pages_tool_optimize_optimization_job_events_003: "场景分析已完成",
  pages_tool_optimize_optimization_job_events_005: "后台计算未完成",
  pages_tool_optimize_optimization_job_events_006: "点击查看后台计算详情。",
  // src/pages/tool/optimize/OptimizationTaskCenter.tsx
  pages_tool_optimize_OptimizationTaskCenter_001: "后台计算",
  pages_tool_optimize_OptimizationTaskCenter_002: "查看计算进度和最近 7 天的记录，完成后可打开结果。",
  taskCenterDetails: '计算详情',
  pages_tool_optimize_OptimizationTaskCenter_003: "刷新",
  pages_tool_optimize_OptimizationTaskCenter_004: "加载计算记录中…",
  pages_tool_optimize_OptimizationTaskCenter_005: "暂无进行中的计算或最近 7 天的记录。",
  pages_tool_optimize_OptimizationTaskCenter_006: "开启完成通知",
  pages_tool_optimize_OptimizationTaskCenter_007: "关闭完成通知",
  pages_tool_optimize_OptimizationTaskCenter_008: "浏览器未授权通知，可在站点设置中重新开启。",
  pages_tool_optimize_OptimizationTaskCenter_009: "排队中",
  pages_tool_optimize_OptimizationTaskCenter_010: "等待自动重试",
  pages_tool_optimize_OptimizationTaskCenter_011: "执行中",
  pages_tool_optimize_OptimizationTaskCenter_012: "正在取消",
  pages_tool_optimize_OptimizationTaskCenter_013: "已完成",
  pages_tool_optimize_OptimizationTaskCenter_014: "失败",
  pages_tool_optimize_OptimizationTaskCenter_015: "已取消",
  pages_tool_optimize_OptimizationTaskCenter_016: "需要系统检查",
  pages_tool_optimize_OptimizationTaskCenter_017: "排班生成",
  pages_tool_optimize_OptimizationTaskCenter_019: "场景分析",
  pages_tool_optimize_OptimizationTaskCenter_020: "取消计算",
  pages_tool_optimize_OptimizationTaskCenter_021: "取消请求已提交，请等待正在执行的计算停止。",
  pages_tool_optimize_OptimizationTaskCenter_022: "按当前配置重新生成",
  pages_tool_optimize_OptimizationTaskCenter_023: "打开场景实验室",
  pages_tool_optimize_OptimizationTaskCenter_024: "查看更多",
  pages_tool_optimize_OptimizationTaskCenter_025: "次计算",
  pages_tool_optimize_OptimizationTaskCenter_026: "排队位置",
  pages_tool_optimize_OptimizationTaskCenter_027: "支持编号",
  pages_tool_optimize_OptimizationTaskCenter_028: "计算记录更新失败，请稍后重试。",
  pages_tool_optimize_OptimizationTaskCenter_029: "计算取消失败，请稍后重试。",
  pages_tool_optimize_OptimizationTaskCenter_030: "个进行中",
  pages_tool_optimize_OptimizationTaskCenter_031: "确认取消这次后台计算？正在执行的计算需要稍等片刻才能停止。",
  pages_tool_optimize_OptimizationTaskCenter_032: "后台计算",
  pages_tool_optimize_OptimizationTaskCenter_033: "查看后台计算",
  pages_tool_optimize_OptimizationTaskCenter_034: "关闭",
  pages_tool_optimize_OptimizationTaskCenter_035: "个计算未完成",
  pages_tool_optimize_OptimizationTaskCenter_037: "查看结果",
  pages_tool_optimize_OptimizationTaskCenter_039: "进行中",
  pages_tool_optimize_OptimizationTaskCenter_040: "最近 7 天",
  pages_tool_optimize_OptimizationTaskCenter_041: "结果已不可用，可能已被清理或删除。",
  pages_tool_optimize_OptimizationTaskCenter_042: "编号",
  // src/pages/tool/optimize/optimization-api.ts
  pages_tool_optimize_optimization_api_001: "加载优化任务列表失败。",
  pages_tool_optimize_optimization_api_002: "取消优化任务失败。",
  pages_tool_optimize_result_history_load_more: "加载更多",
  pages_tool_optimize_result_history_loading: "正在加载…",
  pages_tool_optimize_result_history_load_failed: "加载更多结果失败，请稍后重试。",
  // src/pages/tool/optimize/OptimizeWorkflowPage.tsx
  // src/pages/tool/optimize/OverviewSection.tsx
  // src/pages/tool/optimize/OverviewSection.tsx
  // src/pages/tool/optimize/OverviewSection.tsx
  // src/pages/tool/optimize/OverviewSection.tsx
  // src/pages/tool/optimize/OverviewSection.tsx
  // src/pages/tool/optimize/OverviewSection.tsx
  // src/pages/tool/optimize/OverviewSection.tsx
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  pages_tool_optimize_ScenarioLabSection_055: "正在获取场景对比报价…",
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  pages_tool_optimize_ScenarioLabSection_056: "积分余额不足。",
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  pages_tool_optimize_ScenarioLabSection_057: "对比结果成功生成后才会扣除积分。",
  // src/pages/tool/optimize/ScenarioLabSection.tsx
  pages_tool_optimize_ScenarioLabSection_058: "重新获取报价",
  // src/pages/tool/optimize/useOptimizeWorkflow.tsx
  pages_tool_optimize_useOptimizeWorkflow_024: "请先生成一份排班，再基于该结果重新优化。",
  // src/pages/tool/optimize/useOptimizeWorkflow.tsx
  pages_tool_optimize_useOptimizeWorkflow_025: "当前干员和配置没有变化，无需重新计算。",
  // src/pages/tool/optimize/scenario-lab/ScenarioFactors.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioFactors.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
  // src/pages/tool/optimize/scenario-lab/ScenarioResultsTable.tsx
} as const
