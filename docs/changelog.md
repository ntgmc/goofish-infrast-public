# 更新日志数据与展示

更新日志页与版本更新弹窗使用同一条目协议。用户可以查看分类、条目标签和适用场景内的操作建议；建议依据该次发布内容统一展示。网站不追踪某份旧排班是否过时，也不会自动生成排班。

## 条目协议

保留 `feature`（功能更新）、`fix`（问题修复）、`performance`（性能优化）、`security`（安全更新）分类。`ChangelogSection.items` 同时接受历史纯文本和以下结构化条目：

```json
{
  "text": "修正宿舍排班约束。",
  "tags": ["optimizer", "data"],
  "actions": [
    { "type": "regenerate_schedule", "scope": "宿舍床位不足的排班" }
  ]
}
```

`optimizer` 对应“优化器更新”，`data` 对应“数据更新”，一条可同时具有两个标签。`actions` 独立于标签；`regenerate_schedule` 显示“建议重新生成排班”，`scope` 必填，说明适用场景。纯提速可以带优化器标签，同时没有操作建议。查询资料或图片更新可以带数据标签，同时没有操作建议。标签与建议均不通过匹配条目文字产生。

没有新字段的历史记录按原文展示，不补猜标签。PR 机器数据版本为 3，兼容版本 1 和 2；发布 envelope 版本为 2，兼容版本 1。schema 校验拒绝未知标签、未知操作和缺少范围的建议。相同条目文字合并时取标签和操作范围的并集。

## 生成与公开边界

受信任的 PR 机器记录经过 `collectPrChangelogChanges`、发布 JSON、生成模块，再到 `GET /api/changelog` 与前端。发布记录的 `repositorySections` 可保留内部变更，公开生成模块和 API 只输出公开字段；PR 判定依据、源码证据、维护者纠正和待核对信息不进入页面数据。

CI 识别与维护者核对流程由私有仓库维护。公共协议仅负责保存已确认的字段，不根据提交标题、历史文案或文件路径补充操作建议。未记录 PR 的现有提交回退继续产生无标签纯文本。

## 页面与验收

版本列表汇总该版本公开条目的标签，详情在对应条目显示标签。分类显示在分组标题，建议与适用范围在条目下方，避免每行重复所有徽标。徽标保留文字，颜色使用现有浅色与深色主题 token；键盘仍使用版本选择按钮和原生更新对话框。

运行 `pnpm run test:generate-changelog`，以及 `src/lib/changelog.test.ts`、`server/handlers/changelog.test.ts`、`src/pages/v2/pages/Releases.test.tsx`、`src/components/DeploymentUpdatePrompt.test.tsx`。验证历史记录、结构化建议、仅提速、合并去重与内部字段隔离。浏览器检查更新日志页和弹窗在手机、桌面、浅深主题下的布局、键盘选择、焦点及可访问树。完整必需检查见[验证规范](agent-validation.md)。
