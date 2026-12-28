export function validateCatalog(value) {
  if (value.schema_version !== 1) throw new Error('catalog schema_version 必须为 1。')
  const permissions = Object.keys(value.runtime_permissions ?? {})
  for (const required of ['recommended', 'growth', 'advanced', 'metered_advanced', 'ultimate', 'admin']) {
    if (!permissions.includes(required)) throw new Error(`缺少运行时权限 ${required}。`)
  }
  const capabilitySet = new Set(Object.keys(value.capabilities ?? {}))
  if (capabilitySet.size === 0) throw new Error('capabilities 不能为空。')
  for (const [permission, profile] of Object.entries(value.runtime_permissions)) {
    for (const capability of profile.capabilities ?? []) {
      if (!capabilitySet.has(capability)) throw new Error(`${permission} 引用了未知 capability ${capability}。`)
    }
  }
  const publicSkus = Object.entries(value.skus ?? {}).filter(([, sku]) => sku.public)
  if (publicSkus.length !== 5) throw new Error('公开 SKU 必须包含免费预览和四种单账号卡。')
  for (const [id, sku] of publicSkus) {
    if (!sku.label || !sku.price || !sku.original_display_price || !Number.isInteger(sku.default_discount_fold)
      || sku.default_discount_fold < 1 || sku.default_discount_fold > 10
      || !sku.account_scope || !sku.summary || !sku.audience) {
      throw new Error(`公开 SKU ${id} 缺少公开字段或默认折扣无效。`)
    }
    if (sku.display_price !== formatDiscountedPrice(sku.original_display_price, sku.default_discount_fold)) {
      throw new Error(`公开 SKU ${id} 的折后价格与原价/默认折扣不一致。`)
    }
  }
  if (value.skus.free_preview?.price?.amount !== 0) throw new Error('免费预览价格必须为 0。')
  const termSkus = [
    ['single_account_monthly', 12.9, 30, 10, '12.9 元 / 30 天', '12.9 元 / 30 天'],
    ['single_account_half_year', 24.9, 90, 10, '24.9 元 / 90 天', '24.9 元 / 90 天'],
    ['single_account_annual', 44.9, 365, 10, '44.9 元 / 365 天', '44.9 元 / 365 天'],
    ['single_account_lifetime', 59, null, 10, '59 元 / 长期', '59 元 / 长期'],
  ]
  for (const [id, amount, durationDays, discountFold, originalDisplayPrice, displayPrice] of termSkus) {
    const sku = value.skus[id]
    if (!sku?.public || sku.runtime_permission !== 'advanced' || sku.price?.amount !== amount || sku.duration_days !== durationDays
      || sku.archive_slots !== (durationDays === null ? 3 : 1)
      || sku.default_discount_fold !== discountFold || sku.original_display_price !== originalDisplayPrice || sku.display_price !== displayPrice) {
      throw new Error(`${id} 价格、有效期或权限映射无效。`)
    }
  }
  if (value.runtime_permissions.ultimate.public || value.runtime_permissions.admin.public) throw new Error('ultimate/admin 不得公开。')
  if (value.runtime_permissions.metered_advanced.admin_issuable || value.runtime_permissions.metered_advanced.public) {
    throw new Error('metered_advanced 不得作为 CDK 权限签发或公开 SKU。')
  }
  const metered = value.policies.metered_billing
  if (metered?.pricing_version !== '2026-08-09-v4' || metered.personal?.label !== '积分单次排班' || metered.personal?.main_schedule_points !== '1000.00'
    || metered.personal?.incremental_recompute_points !== '700.00'
    || metered.personal?.scenario_comparison_points !== '300.00'
    || JSON.stringify(metered.schedule_quotas) !== JSON.stringify({ month: null, half_year: null, year: null, lifetime: null })
    || JSON.stringify(metered.scenario_quotas) !== JSON.stringify({ month: 1, half_year: 3, year: 8, lifetime: null })
    || metered.commercial?.label !== '商用版积分单次'
    || metered.commercial?.list_price_points !== '1500.00') {
    throw new Error('积分按次计价策略无效。')
  }
  const freePreview = value.policies.free_preview
  if (value.policies.paid_submission?.submission_window_hours !== 1 || value.policies.paid_submission.max_submissions_per_window !== 12) throw new Error('维护卡每个档案每滚动小时最多受理 12 个新任务。')
  if (freePreview?.submission_window_hours !== 6 || freePreview?.max_submissions_per_window !== 2) {
    throw new Error('免费预览权益必须为每 6 小时最多 2 次完整排班。')
  }
  const tierSignature = (metered.commercial.tiers ?? [])
    .map((tier) => `${tier.level}:${tier.threshold_points}:${tier.discount_bps}:${tier.charge_points}`).join('|')
  if (tierSignature !== '1:10000.00:1000:1350.00|2:30000.00:1667:1250.00|3:50000.00:2333:1150.00|4:100000.00:2667:1100.00') {
    throw new Error('商用等级必须为 1万/3万/5万/10万与 1350/1250/1150/1100 积分。')
  }
  if (!Number.isInteger(value.policies.support.first_response_business_days) || value.policies.support.first_response_business_days <= 0) {
    throw new Error('客服 SLA 必须为正整数。')
  }
}

export function renderPrice(value) {
  const publicSkus = Object.entries(value.skus).filter(([, sku]) => sku.public)
  const freePolicy = value.policies.free_preview
  const support = value.policies.support
  const metered = value.policies.metered_billing
  const personalPoints = metered.personal.main_schedule_points
  const incrementalPoints = metered.personal.incremental_recompute_points
  const scenarioPoints = metered.personal.scenario_comparison_points
  const scenarioQuotas = metered.scenario_quotas
  const commercialCharges = metered.commercial.tiers.map((tier) => tier.charge_points)
  const monthly = value.skus.single_account_monthly
  const version = value.skus.single_account_half_year
  const annual = value.skus.single_account_annual
  const lifetime = value.skus.single_account_lifetime
  return `<!-- 此文件由 product/catalog.json 生成，请勿手工编辑。运行 pnpm run generate:catalog 更新。 -->
# 价格与权益说明

## 版本

| 版本 | 价格 | 功能与限制 | 适合用户 |
| --- | ---: | --- | --- |
${publicSkus.map(([, sku]) => `| ${tableCell(sku.label)} | ${tableCell(formatPublicPrice(sku))} | ${tableCell(sku.summary)} | ${tableCell(sku.audience)} |`).join('\n')}

## 维护方案选购建议

- 30 天尝鲜维护包：${monthly.display_price}，适合近期练度变化较多、想集中验证方案的用户。
- 90 天版本维护卡：${version.display_price}，适合覆盖一个版本周期并持续调整方案的用户。
- 365 天年度维护卡：${annual.display_price}，适合全年维护同一 UID 的用户。
- 终身卡：${lifetime.display_price}，适合长期使用、经常重新排班的用户。所有个人维护方案都只绑定一个游戏 UID。

## 排班与重算

- 完整个人排班：根据当前干员和配置生成一份可直接使用的新轮换方案。
- 基于已有排班重算：选择同一档案已有的成功结果，重新计算并生成完整的新排班。有效维护卡已包含这项功能。
- 场景对比至少交付两个可比较的有效方案才消耗一次额度或一张适用的券。

## 已退役的按次排班

个人和商用按次排班、按次重算及积分场景对比包已停止报价和受理。AI 积分服务独立开放，具体费用以提交前的提示为准。

核对历史账单时，请以原订单和流水为准。历史计价版本 ${metered.pricing_version} 的个人主排班、重算和场景对比包分别为 ${personalPoints}、${incrementalPoints}、${scenarioPoints} 积分，商用 Lv1 到 Lv4 分别为 ${commercialCharges.join(' / ')} 积分。

## 免费预览规则

- ${value.skus.free_preview.account_scope}。
- 每 ${freePolicy.submission_window_hours} 小时最多提交 ${freePolicy.max_submissions_per_window} 次完整个人排班；同一档案同时最多有 ${freePolicy.max_active_jobs_per_profile} 个排班正在等待或计算。
- 系统有空闲资源时会自动开始免费排班；繁忙时会先处理付费排班，你的排班会继续等待。
- 如果计算途中系统变得繁忙，你的排班会自动重新排队并重新计算，无需再次提交；完成时间可能会延后。

## 单账号卡账号规则

- 完整个人排班：30 天、90 天和 365 天卡均可在有效期内不限次数生成，终身卡可长期不限次数生成。
- 同一维护档案在任意 ${value.policies.paid_submission.submission_window_hours} 小时内最多受理 ${value.policies.paid_submission.max_submissions_per_window} 个新任务。排班、重算、手动排班和方案对比共享次数，受理后取消或失败也计入。重复查询同一任务不计次。
- 基于已有排班重算：所有有效付费 CDK 均已包含，绑定同一档案的已有成功结果后即可不限次数使用。
- 场景对比额度：30 天卡 ${scenarioQuotas.month} 次、90 天卡 ${scenarioQuotas.half_year} 次、365 天卡 ${scenarioQuotas.year} 次，终身卡无限；每次最多提交 3 个额外基建配置。同一档案提前续期时，未消耗次数和新卡次数合并，统一在续期后的到期日失效。过期后续期只获得新卡次数。额度用完后可使用适用的场景券。

${value.policies.public_disclosures.map((line) => `- ${line}`).join('\n')}
- 人工核验材料齐全后，客服将在 ${support.first_response_business_days} 个工作日内首次响应；工作日按${support.business_day_definition}计算，最终核验与解冻时间视复杂度而定。

## 功能对比

| 功能 | ${publicSkus.map(([, sku]) => tableCell(sku.label)).join(' | ')} |
| --- | ${publicSkus.map(() => '---').join(' | ')} |
${value.policies.public_feature_comparison.map((row) => `| ${tableCell(row.feature)} | ${publicSkus.map(([id]) => tableCell(row[id] ?? '—')).join(' | ')} |`).join('\n')}

## 售后与申诉

- 通过${support.channel}提交：${support.required_information.join('、')}。
- 请勿发送：${support.forbidden_information.join('、')}。
- 材料齐全后 ${support.first_response_business_days} 个工作日内首次响应；核验和解冻完成时间视复杂度而定，不承诺固定完成时限。
`
}

export function tableCell(value) {
  return String(value)
    .replaceAll('\\', '\\\\')
    .replaceAll('|', '\\|')
    .replace(/\r\n|\r|\n/g, '<br>')
}

function formatPublicPrice(sku) {
  if (sku.default_discount_fold >= 10) return sku.display_price
  return `${sku.display_price}<br>原价 ${sku.original_display_price} · ${sku.default_discount_fold} 折`
}

function formatDiscountedPrice(originalPrice, discountFold) {
  const match = /^(\d+(?:\.\d{1,2})?)(\s*元(?:\s*\/\s*\S.*)?)$/.exec(String(originalPrice).trim())
  if (!match) return originalPrice
  const amount = Math.round((Number(match[1]) * discountFold / 10) * 100) / 100
  const amountText = Number.isInteger(amount) ? String(amount) : amount.toFixed(2).replace(/0+$/, '')
  return `${amountText}${match[2]}`
}
