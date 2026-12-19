# 文档导航

第一次接触项目，先读[项目 README](../README.md)，再按自己的任务选择下面的路径。本文是全部主题的入口；功能是否开放以当前站点状态和档案权益为准。

## 使用网站

先读[产品流程与术语](../PRODUCT.md#用户与流程)，再打开[工作台页面入口](v2-workspace.md#页面入口)。生成排班的顺序是：登录 → 选择游戏账号档案 → 导入干员与库存 → 确认基建配置 → 主动生成 → 查看结果与导出。

| 我要做什么 | 说明 |
| --- | --- |
| 导入或刷新森空岛数据、恢复授权 | [共享数据与授权](skland-data-cache.md)；登录出口及连接故障见[连接服务](skland-connector.md) |
| 查看签到、手动签到或开启自动签到 | [森空岛签到](skland-attendance.md)，含资格、暂停与恢复规则 |
| 查干员技能、用途和组合 | [基建技能评级](building-skill-ratings.md) |
| 推荐练度、安排养成目标或平衡钱书 | [养成规划](cultivation-planning.md) |
| 理解预计收益、库存消耗和回收站估值 | [产出与等效理智](production-income.md)、[回收站](recycling.md) |
| 阅读 AI 解读或使用工作台助手 | [AI 排班解读](ai-schedule-explanation.md)，含积分与数据传输范围 |
| 查看消息、反馈进度或 QQ 通知 | [站内信](inbox.md)、[反馈跟进](feedback-follow-up.md)、[QQ Bot 接入](qqbot-handoff.md#网站用户接口) |
| 比较权益、购买或兑换 | [工作台购买入口](v2-workspace.md#购买与公开图片)、[价格与权益](../PRICE.md) |
| 查看公开的三站排班对比 | [排班效果对比](site-benchmark.md)；复测条件见[横评方法](site-benchmark.md#测试方法与复测要求) |

## 开发与维护

先按[本地开发指南](development.md)运行前端和 API，再读[贡献指南](../CONTRIBUTING.md)及[开源边界](../OPEN_SOURCE_BOUNDARY.md)。提交前按[验证规范](agent-validation.md)选择检查。

| 我要改什么 | 权威说明 |
| --- | --- |
| 页面、导航、主题与交互 | [V2 工作台](v2-workspace.md)、[设计规范](../design.md) |
| 浏览器回归与合成接口夹具 | [浏览器回归](browser-regression.md) |
| 文案、免费／付费能力与预览 | [文案目录](../src/copy/README.md)、[产品文案](product-copy.md)；商品源为 [catalog.json](../product/catalog.json) |
| 更新日志协议、发布记录与版本提示 | [更新日志](changelog.md) |
| 前端请求、缓存和列表性能 | [查询缓存](frontend-queries.md)、[列表交互性能](frontend-performance.md) |
| 技能数据与图标 | [基建技能资源](building-skill-assets.md)、[评级维护](building-skill-ratings.md#数据与维护) |
| 档案名称和旧默认值修正 | [档案信息](profile-metadata.md) |
| 管理员操作、权限及版本冲突 | [管理操作约定](admin-operations.md) |
| 数据库结构或迁移 | [迁移安全](database-migration.md) |
| 文档内容归属与检查 | [文档维护规范](readme-guidelines.md) |

功能的数据、API 和测试约定随上方对应主题维护；避免另写一份同名规则。

## 部署与运营

先读[部署与运维](deployment.md)，按“确认发布范围 → 验证工件 → 配置服务 → 迁移 → 启动 → 检查”的顺序操作。公开仓库的 API 可以独立运行，排班计算还需要兼容的外部 worker。

| 我要做什么 | 说明 |
| --- | --- |
| 验证发布工件、依赖与生产发布确认 | [发布工件](release-artifacts.md) |
| 配置 HTTPS、反向代理和静态文件 | [Nginx 部署](nginx-deployment.md) |
| 升级数据库或处理迁移失败 | [迁移安全](database-migration.md) |
| 备份、恢复、轮换密钥或处理 worker 故障 | [灾难恢复](disaster-recovery.md) |
| 部署森空岛出口 | [连接服务](skland-connector.md) |
| 导入养成数据、更新公共资料 | [养成数据维护](cultivation-planning.md#数据部署与维护) |
| 配置 AI、QQ Bot、站内信或签到 | [AI](ai-schedule-explanation.md#管理后台配置)、[QQ Bot](qqbot-handoff.md#配置与身份边界)、[站内信](inbox.md#后台工作流)、[签到开放条件](skland-attendance.md#验证与上线条件) |
| 核对运营指标或定位慢请求 | [运营统计](operations-overview.md)、[性能观测](performance-observation.md) |

## 隐藏功能与设计方案

以下文档用于维护现有实现或后续开发，不是当前常规使用入口：

| 主题 | 当前代码状态 |
| --- | --- |
| [价值时钟与共享账本](value-clock-handoff.md) | 已实现，隐藏入口，功能默认关闭 |
| [优化增益时钟](optimization-gain-clock-handoff.md) | 保留实现，页面与相关 API 已关闭 |
| [全站基建工厂](production-factory-handoff.md) | 待实现方案 |
| [围观价值窗口](value-window-handoff.md) | 待实现方案 |

## 待核实事项与信息来源

[用户目标与业务流程审查](user-goal-workflow-review.md)记录 2026-12-08 基于用户目标的流程发现、简化建议、代码依据与覆盖限制，供选择后续修复范围。

[AI 产品与技术评审](ai-product-review.md)记录排班解读、培养顾问和自然语言方案比较的现状、功能取舍、推荐流程与分阶段验收；其中建议尚未实施。

[评审待核查事项](review-fixes.md)记录尚未完成的复核范围，不等于已确认缺陷。实际生产部署版本、备份恢复能力、外部服务和真实签到渠道仍需在对应环境验收，见[部署核对项](deployment.md#环境验收与待核实事项)。

业务流程以[产品说明](../PRODUCT.md)和对应功能文档为入口；商品以 [catalog.json](../product/catalog.json) 为源，[PRICE.md](../PRICE.md) 随之生成。数据库版本以[契约文件](../server/database-schema-contract.json)为准，旧版本号只用于识别历史变更。命令以 [package.json](../package.json) 为准，具体检查要求集中在[验证规范](agent-validation.md)。安全报告见[安全策略](../SECURITY.md)。
