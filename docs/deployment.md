# 部署与运维

本文给出公开仓库的部署顺序和检查入口。先确认要运行的是公开 API，还是另外持有私有求解器的完整服务：公开 API 负责鉴权、档案、任务入队、查询和取消；实际计算由兼容 worker 完成。生产拓扑与私有实现边界见[开源范围](../OPEN_SOURCE_BOUNDARY.md)。

仓库提供 Nginx 片段、森空岛 connector 单元和备份脚本，没有完整的 API／计算 worker systemd 部署模板。主机、服务账号、目录、密钥及进程托管需由部署环境提供；下列步骤不能代替这些配置。

## 首次部署与升级顺序

| 步骤 | 操作与通过条件 |
| --- | --- |
| 1. 确认发布范围 | 确定前端、API、worker 的目标版本及兼容性；公开数据回退构建不能用于生产 |
| 2. 验证工件 | 按[发布工件](release-artifacts.md)核验工作流、attestation、checksum、manifest 和运行依赖 |
| 3. 准备配置与备份 | 检查下方生产配置；升级前确认[加密备份与恢复材料](disaster-recovery.md)可用 |
| 4. 应用数据库迁移 | 使用目标工件，按[迁移安全](database-migration.md)受控执行；新契约必须为 `completed` |
| 5. 启动服务 | 从发布目录启动 API；完整服务另外启动兼容 worker。环境变量由受保护文件或服务管理器注入 |
| 6. 配置同源入口 | Nginx 的站点根目录指向前端 `dist/`，API 仅监听 loopback；见[Nginx 部署](nginx-deployment.md) |
| 7. 验证并切换流量 | 检查存活、就绪、构建信息和真实业务流程，再切换流量；失败时保留旧版本与日志 |
| 8. 确认生产发布 | 流量切换、更新记录和生产就绪均通过后，按发布指南创建一次幂等发布确认事件 |

本地学习和 API 开发从[开发指南](development.md)开始，不需要生产密钥或真实游戏账号。

## 生产配置边界

运行版本以工件内 `package.json` 和锁文件为准。环境变量由进程读取；修改后需要重启对应进程。后台的功能开关、AI 配置、公开内容和注册策略保存在数据库中，按各自保存／发布流程生效。

| 配置 | 要求与来源 |
| --- | --- |
| `NODE_ENV=production`、`APP_ROLE=api` | 公开 API 入口仅支持生产 API 角色；`APP_ROLE=all` 的私有组合构建不由本仓库提供 |
| `HOST`、`PORT` | 默认 `127.0.0.1:3000`；生产强制 loopback，通过 HTTPS 代理提供访问 |
| `DATABASE_URL` | 指向正确环境的 PostgreSQL；数据库不暴露到公网，迁移账号要有执行 DDL 的权限 |
| `PUBLIC_APP_URL` | 必填 HTTPS origin，无路径、查询参数或片段，例如 `https://maatool.com` |
| `TRUSTED_PROXY_ADDRESSES` | 显式填写逗号分隔的受信代理 IP；同机 Nginx 通过 IPv4 连接 API 时可设为 `127.0.0.1`。不支持 CIDR；判定见 [client-ip.ts](../server/security/client-ip.ts) |
| `MAA_ADMIN_SECRET`、`CDK_HASH_SECRET`、`MAA_ADMIN_PASSWORD` | 分别用于基础签名／加密、CDK 摘要和 Root 操作；管理员创建见[开发指南](development.md#4-初始化管理员与注册) |
| `DEPOT_SAMPLE_HASH_SECRET`、`FREE_PREVIEW_UID_HASH_SECRET`、`SKLAND_CREDENTIAL_SECRET` | 独立用途密钥；生产启动校验仓库样本与森空岛配置，不能因暂不使用功能而省略 |
| `BEHAVIOR_RISK_HMAC_SECRET` 及其版本 | 行为风险证据使用独立密钥，多进程保持一致；轮换约束见[灾难恢复](disaster-recovery.md#key-rotation) |
| 森空岛出口 | 无 connector 配置时使用 API 本机出口；有配置时按所选地区固定出口，故障不自动改地区。见[连接服务](skland-connector.md) |

密钥存放在服务账号可读的受保护文件或密钥管理服务，不能放在命令参数、工件或日志中。各密钥的旧值退役条件统一见[密钥轮换](disaster-recovery.md#key-rotation)。本文不维护第二份完整环境变量清单，按功能继续阅读对应主题。

常驻 API（含组合进程）负责邀请结算、群体发放和注册验证邮件补偿，独立计算进程无需承担这些任务。每个 API 实例在启动约两秒后开始处理，首批失败记录错误并退避重试。排空时停止领取新批次，等待已领取的发放和正在处理的邮件、奖励结束。既有暂停与失败重放规则保持不变。

升级时先启动新 API，确认邀请、发放和邮件队列持续推进，再逐步退出旧计算进程。重叠期间共用数据库锁、租约与发放记录。外部邮件在发送成功但回执未落库时仍可能重发。回滚时先恢复兼容的常驻计算进程，再切回旧 API。监控 `inventory_campaign`、`invitation_settlement` 的失败日志，并核对 `invitations`、`inventory_distribution_campaigns`、`admin_invitation_verification_outbox` 中最早到期待处理时间与失败状态。

API 的入口是 `server/dist/index.js`。仓库中的 `pnpm run start:api` 固定加载当前目录 `.env`；使用 systemd EnvironmentFile 等外部注入方式时，在发布目录直接运行 `node server/dist/index.js`，并设置正确的 WorkingDirectory。不要在运行工件目录执行需要开发依赖的重建命令。

养成公共快照及其缓存需要持久可写目录，见[数据部署与维护](cultivation-planning.md#数据部署与维护)。数据库、运行配置、密钥与这些持久数据不能随发布目录清理。

## 排班机器身份与停用

为每个独立管理的排班部署配置固定的 `OPTIMIZE_WORKER_MACHINE_ID`，可用 1 至 110 个英文字母、数字、点、下划线或短横线。未设置时使用主机名。容器主机名可能随重建变化，应显式设置。相同编号的进程共用启停设置，每次启动分别登记心跳和在途任务。首次升级前先排空旧进程，按部署核对旧停用清单，旧进程编号无法自动对应新机器。旧记录只读。

后台停用提交后，新领取和抢占停止，在途任务仍可续租和完成。相同编号重启仍保持停用，恢复领取需重新启用。停用只控制排班领取，其他后台职责独立运行。回滚到旧版前应先停止需保持停用的进程，旧版无法执行这一开关。

## 可选弹性扩容

`OPTIMIZE_WORKER_AUTOSCALING_ENABLED` 默认关闭。启用后，启动时仍校验实例配置、数据库版本和必要的队列维护。首次 ECS 访问超时、网络中断、被限流或遇到服务端临时故障时，API 可继续提供查询和取消等服务。云端状态查询按原间隔退避重试，先查状态再决定是否启停。缺少必要参数、权限拒绝或数据库错误仍会阻止启动。

同一实例的所有 API 通过维护锁串行执行，在 `optimize_autoscaler_state` 共享低队列起点和最近启停意图。发送指令前先落库，重启或切换实例后仍等待观察。首次观察窗口两分钟，未收敛时逐次加倍，最长三十分钟。窗口结束会输出 `operation overdue`，两次读取均确认稳定反向状态且仍有需要才重试。过渡或未知状态只观察。关机前再次检查队列和运行任务。出现 `running without registered capacity` 时检查计算进程注册与心跳。旧版本不读取共享意图，切换期间应只保留一代弹性控制器。

监控 `optimize_worker_autoscaler` 的失败日志、上次成功时间和下次尝试时间，确认出现 `recovered` 后再核实实际容量。未取得维护锁的实例跳过该轮。持续故障时先保障常驻计算容量，再关闭弹性开关并重启 API。API 就绪并不保证可以扩容。

## 部署后检查与故障入口

先在 API 本机检查，再从公网入口检查：

```sh
curl --fail http://127.0.0.1:3000/api/health/live
curl --fail http://127.0.0.1:3000/api/health/ready
```

将端口替换为实际监听值。`/api/health` 是就绪检查别名。确认就绪响应中的构建信息和数据库身份符合目标版本；API 就绪不等于计算 worker、森空岛个人授权或邮件投递已经验证。

| 现象或任务 | 下一步 |
| --- | --- |
| API 启动失败、迁移版本不符 | [迁移安全](database-migration.md)，保留账本与原始错误 |
| 页面刷新 404、资源失效或代理错误 | [Nginx 部署](nginx-deployment.md)，检查静态资源、SPA 回退、API 代理与端口 |
| 任务等待过久或执行慢 | 先确认 worker 就绪，再按[性能观测](performance-observation.md)区分排队、执行、SQL 和结果呈现 |
| 森空岛无法登录或导入 | [连接服务的状态含义](skland-connector.md#验证与状态含义)及[授权恢复](skland-data-cache.md#授权恢复) |
| 数据库、密钥或计算节点故障 | [灾难恢复](disaster-recovery.md) |
| 需要查看经营指标或处理用户反馈 | [运营统计](operations-overview.md)、[反馈跟进](feedback-follow-up.md) |

回滚前先核对旧应用与当前数据库、已入队任务的兼容性。保留当前及上一版已验证工件，API 和 worker 按同一目标版本管理，记录暂时不一致的时段。数据库恢复只能进入全新空库并验证后切换，不能清除历史迁移记录或在原库上强行覆盖。

## 环境验收与待核实事项

源码可证明检查机制和默认值，不能证明目标主机已经正确配置。部署负责人需在自己的环境记录以下结果：

- **运行与恢复**：目标版本、API／worker 拓扑、代理信任、TLS、数据库迁移、备份可用性与实际恢复耗时。灾备中的 RPO／RTO 是运维目标，完成演练后才能判断是否达标。
- **外部服务**：真实森空岛出口显示、扫码与导入、邮件模板及投递、QQ Bot 适配和送达、AI 真实用量与费用；各主题中的验收要求继续有效。
- **签到开放**：官服、B 服、终末地和真实跨日需使用明确授权的角色分别验证，再开放渠道和总开关，见[签到上线条件](skland-attendance.md#验证与上线条件)。
- **结果口径**：公开横评只说明冻结版本与样本；技能评级暂定项、回收站额外池等未知机制仍以对应功能文档为准。

其余历史复核范围见[评审待核查事项](review-fixes.md)。没有对应环境证据的项目保持待核实，不用旧测试数量或本地模拟结果代替。
