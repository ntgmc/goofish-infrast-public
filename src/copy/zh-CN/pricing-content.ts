import { publicCopy as text } from './public'
import { attendanceCopy } from './attendance'

const { free_features: _freeFeatures, full_comparison: _fullComparison, ...choice } = text.pricing_choice
const { archive_comparison: _archiveComparison, ...cards } = text.pricing_cards
const { flow: _flow, action: _action, ...redemption } = text.pricing_redemption
const { account_scope: _scope, ...purchase } = text.purchase

export const legacyAttendancePricingCopy = {
  comparison: '授权后每日自动签到',
  entitlement: '有效维护卡包含每日自动签到，开启后为绑定 UID 执行。',
} as const

// Templates keep runtime dates, prices and quotas separate from editable wording.
export const pricingContentCopy = {
  choice: {
    ...choice,
    until: '有效期至 {date}',
    expired: '已于 {date} 到期',
  },
  cards: {
    ...cards,
    comparisons: '含 {count} 次方案对比',
    comparisons_unlimited: text.pricing_cards.comparisons(null),
    comparison_unavailable: '场景对比当前暂停开放，可先了解方案权益，恢复后再使用。',
    archive_gift: '可同时封存 {count} 份排班结果',
    discount: '原价 {price} · {discount} 折',
    purchase_unavailable: text.pricing_purchase_unavailable,
    plan_choice: '选择使用期限',
  },
  attendance_gift: {
    enabled: true,
    label: '赠送权益',
    name: attendanceCopy.comparisonName,
    card_description: '需有效维护卡、可用渠道和森空岛授权，主动开启后可在服务开放时使用。',
    notice: '赠送服务，开放状态可能变化，具体以当前服务状态为准。',
    unavailable_notice: '当前暂未开放，开放状态可能变化。',
    purchase_notice: '本方案附赠森空岛自动签到，服务状态以实际开放情况为准。',
    rules: '森空岛自动签到为赠送权益，不单独计价，不保证持续可用或每日成功，可随时暂停或下线。服务暂停、下线或取消不影响其他已购买权益，不产生单独退款、补偿或维护期限延长。',
  },
  purchase_labels: text.pricing_purchase_labels,
  redemption,
  upgrade: {
    title: text.pricing_upgrade_title,
    description: '30 天、90 天和 365 天维护卡均可升级为同一游戏账号的终身卡。补款按终身卡当前售价减原订单实付金额计算，另收 {fee}手续费。',
    process: text.pricing_upgrade_process,
    contact: text.pricing_upgrade_contact,
    purchase: text.pricing_upgrade_purchase,
    unavailable: text.pricing_upgrade_unavailable,
  },
  evidence: text.pricing_evidence,
  story: {
    ...text.pricing_story,
    training: { ...text.pricing_story.training, upgrade: '{name} · 精{current} → 精{target}' },
    comparison: {
      ...text.pricing_story.comparison,
      source: '{date} 实测 · A01 · MaaTool',
      chart: '同名单布局实测：243 每日净理智 {first}，右满252 每日净理智 {second}',
      quotas: '30 天含 {month} 次；90 天含 {half_year} 次；365 天含 {year} 次；终身卡不限次数。',
    },
  },
  purchase: {
    ...purchase,
    upgrade_redeem_description: '为「{name}」兑换维护权益，保留原档案的数据与配置。',
    renew_redeem_description: '为「{name}」续期，继续使用原档案的数据与配置。',
  },
  account: {
    fallback_name: '账号与档案',
    renewal: '续期后可继续查看培养建议和使用付费导出功能。',
    attendance_entitlement: attendanceCopy.entitlement,
    attendance_manual: attendanceCopy.manualOnly,
    attendance_unavailable: attendanceCopy.unavailable,
    attendance_loading: attendanceCopy.signing,
    attendance_error: attendanceCopy.loadError,
    attendance_open: attendanceCopy.open,
    feedback: text.pages_PricingPage_010,
    feature_column: text.pages_PricingPage_008,
    close: '关闭',
  },
} as const

export const pricingEditorCopy = {
  title: '价格页文案',
  description: '按区域编辑价格页和购买弹窗。列表可新增、删除或调整顺序；修改说明不会改变实际权益。',
  template_help: (tokens: string[]) => `可用占位符：${tokens.join('、')}。显示时会填入当前数值。`,
  invalid_template: '包含未知占位符，请使用该项列出的占位符。',
  attendance_gift_help: '控制价格页和购买弹窗中的赠送权益展示。实际服务请在“功能开关 → 森空岛签到”管理；用户仍需满足维护卡、档案和授权条件。',
  item: (index: number) => `第 ${index + 1} 项`,
  add: '新增一项',
  remove: '删除此项',
  groups: {
    choice: '页面引导与期限选择', cards: '方案卡片与权益说明', purchase_labels: '方案购买按钮',
    redemption: '兑换说明', upgrade: '升级终身卡', evidence: '实测介绍', story: '能力介绍与示例',
    attendance_gift: '森空岛自动签到赠送权益',
    purchase: '购买弹窗', account: '当前档案与页面操作',
  },
  fields: {
    enabled: '显示森空岛自动签到赠送权益', label: '赠送标签', name: '权益名称',
    card_description: '卡片短说明', notice: '可用性小字说明', unavailable_notice: '暂未开放小字说明',
    purchase_notice: '购买弹窗短提示',
    intro: '引导标题', description: '说明', title: '标题', body: '正文', source: '来源说明',
    caption: '图示说明', alt: '图片替代文字', options: '配置选项',
    free_comparison: '免费能力说明', paid_comparison: '维护卡能力说明', current_profile: '当前档案标题',
    manage_action: '查看权益按钮', renew_action: '续期按钮', until: '有效期说明', expired: '到期说明',
    lifetime_card: '终身卡状态', profile_states: '档案状态', frozen: '冻结状态', revoked: '撤销状态', archived: '归档状态',
    choose_plan: '选择方案按钮', after_story: '能力介绍后说明', free_title: '免费方案名称', free_action: '免费入口',
    free_unavailable: '免费入口关闭提示', free_features: '免费权益', export_note: '导出条件', export_unavailable: '导出关闭提示',
    full_comparison: '展开权益对比', shared_benefits: '共同权益标题', choose_term: '期限选择标题', total_price: '总价标签',
    term_labels: '期限名称', single_account_monthly: '30 天方案', single_account_half_year: '90 天方案',
    single_account_annual: '365 天方案', single_account_lifetime: '终身方案',
    features: '共同权益列表', comparisons: '方案对比次数', comparisons_unlimited: '不限次方案对比',
    comparison_unavailable: '方案对比关闭提示', comparisons_help: '方案对比说明', archive_gift: '封存数量',
    archive_comparison: '封存权益名称', archive_title: '封存说明标题', archive_description: '封存说明',
    recommendations: '推荐标签', purchase_flow: '购买流程', purchase_terms: '购买条件', plan_details: '方案说明入口',
    rules: '使用规则', discount: '折扣说明', purchase_unavailable: '购买关闭提示',
    plan_choice: '方案区域名称', flow: '流程说明', instructions: '购买说明', activation: '权益生效说明', action: '操作按钮',
    unavailable: '不可用提示', process: '办理步骤', contact: '联系按钮', purchase: '购买按钮',
    execution_label: '执行检查标签', execution_value: '执行检查结果', yield_label: '产出对比标签', yield_value: '产出对比结果',
    enlarge: '放大截图按钮', close: '关闭按钮', pan: '截图查看提示', config: '配置介绍', exports: '导出介绍',
    training: '培养介绍', comparison: '布局比较介绍', unlimited: '不限次数说明', scope: '适用条件', download: '下载文字',
    selected: '文件选择状态', upgrade: '培养目标', daily: '每日提升标签', payback: '回本标签', total: '总成本标签',
    missing_cost: '补齐成本标签', missing: '材料缺口标签', sanity: '理智单位', per_day: '每日理智单位', days: '天数单位',
    metric: '图表指标', lmd: '龙门币标签', exp: '经验标签', passed: '检查结果', evidence: '查看实测入口',
    chart: '图表替代文字', quotas: '各期限方案对比额度说明', general: '通用商品名称', general_action: '通用商品按钮',
    back: '返回按钮', open: '前往闲鱼按钮', order_help: '下单说明', account_scope: '账号适用范围',
    delivery_title: '发货标题', delivery_help: '发货说明', support_action: '售后按钮', scan: '商品图片入口',
    redeem_action: '兑换按钮', upgrade_redeem: '升级档案按钮', link: '商品链接标签', show_link: '展开链接按钮',
    copy: '复制按钮', copied: '复制成功提示', copy_failed: '复制失败提示', load_failed: '加载失败提示', retry: '重试按钮',
    flow_title: '购买步骤标题', steps: '购买步骤', upgrade_steps: '升级购买步骤', upgrade_description: '升级购买说明',
    upgrade_result: '升级结果标题', check_profiles: '查看档案按钮', redeem_title: '兑换区域标题',
    redeem_description: '兑换区域说明', upgrade_redeem_description: '当前档案兑换说明', renew_redeem_description: '当前档案续期说明', profiles: '已有档案升级入口',
    share_image: '商品分享图标题', share_preview: '完整商品图入口', qr_code: '二维码标题', share_help: '分享图说明',
    qr_help: '扫码说明', qr_download: '保存二维码按钮', qr_loading: '二维码加载状态', qr_failed: '二维码失败提示',
    qr_retry: '二维码重试按钮', image_failed: '图片失败提示', image_retry: '图片重试按钮', original: '打开原图按钮',
    fallback_name: '未命名档案', renewal: '续期权益说明', attendance_entitlement: '签到权益说明',
    attendance_manual: '手动签到说明', attendance_unavailable: '签到不可用提示', attendance_loading: '签到加载提示',
    attendance_error: '签到加载失败提示', attendance_open: '签到入口', feedback: '反馈按钮', feature_column: '权益列标题',
  },
} as const
