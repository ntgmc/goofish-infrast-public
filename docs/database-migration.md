# 数据库迁移与故障处理

生产 API 和 worker 启动时只验证数据库，先完成目标版本的受控迁移，再启动新应用。当前版本与最低应用版本以 [database-schema-contract.json](../server/database-schema-contract.json) 为准；各功能最初引入时的版本号不能作为本次部署目标。

迁移由 [schema.ts](../server/storage/schema.ts) 和迁移账本 `goofish_schema_migrations` 管理，不使用 Drizzle Kit。开发 API 启动时自动迁移；生产和 worker 不自动执行 DDL。

## 执行迁移

1. 确认工件目标版本、数据库环境及备份可用。使用有 DDL 权限的迁移身份，按部署环境的维护流程安排窗口。
2. 源码工作区先运行 `pnpm run build`；已验证工件直接使用其 `server/dist/migrate.js`，不要重新构建。
3. 以 API 角色运行迁移，必须显式设置 `ALLOW_DATABASE_MIGRATION=true`。根目录已有受保护的 `.env` 时可执行：

   ```sh
   APP_ROLE=api ALLOW_DATABASE_MIGRATION=true pnpm run migrate:database
   ```

   工件环境通过服务管理器注入配置时，在发布目录执行：

   ```sh
   APP_ROLE=api ALLOW_DATABASE_MIGRATION=true node server/dist/migrate.js
   ```

   两种方式都必须提供正确的 `DATABASE_URL`。允许迁移的变量只用于本次命令，不作为普通 API／worker 的常驻配置。
4. 确认命令退出码为 0，目标版本的账本状态为 `completed`。再验证数据；验证器不自动读取 `.env`，本地配置示例为：

   ```sh
   node --env-file=.env scripts/verify-migrated-data.mjs
   ```

   已外部注入 `DATABASE_URL` 时省略 `--env-file=.env`。若有迁移前导出，可增加 `--export /path/to/export.json` 比对键与内容校验和；无导出时只能验证现存库的结构与一致性，不能证明历史数据完整无损。
5. 启动新 API／worker，确认 `/api/health/ready` 中的数据库版本和构建信息符合目标，再检查依赖本次变更的管理页面与业务流程。完整顺序见[部署指南](deployment.md)。

迁移会使用数据库 advisory lock，分阶段执行幂等 DDL，校验后才记录完成。执行失败可能已经完成部分阶段；保留原始错误和账本，在修正原因后用同一已验证版本重试。

验数使用一个只读可重复读事务，每次读取 256 行。报告的 `checksum_version: 2` 按数据库 UTF-8 字节顺序增量计算全表键和内容摘要，保留原 JSON 规范化方式。旧版键按 JavaScript 字符顺序、内容按本机语言排序，跨版本请重新核对原始导出，不直接比较摘要。旧 JSON 导出限 32 MiB，超限会失败，需另行安排分批核对。允许额外行时仍逐个核对全部导出键及对应内容。`internal_only` 仅说明当前库通过内部检查。报告含总耗时和快照时长，长事务需安排维护窗口。序列不受事务快照保护，切流前应在停写期间复查。

检查覆盖目标账本、关键表和约束、预留余额与成功扣费流水、价值时钟分日汇总及关键序列水位。迁移发布时将计算所得的 `DATABASE_SCHEMA_CHECKSUM` 同步至 `scripts/migration-verifier-lib.mjs` 的 `TARGET_SCHEMA_CHECKSUM`，空库集成测试通过后再换版备份工具。该值仅用于核对发布输出，不参与历史迁移计算。

## 修改 schema 的规则

- 修改 schema SQL、自用声明校验输入或最低应用版本时，必须发布新的未使用版本 `YYYY-MM-DD.sequence`；同日继续递增序号。
- 保留所有历史 `goofish_schema_migrations` 行与校验和，不删除旧行，也不覆盖历史 checksum 来使发布通过。
- [基线](../server/storage/schema-baseline.ts) 固定在 `2026-12-09.1`。空库和更早的库先应用基线并回填价值时钟。已完成基线的库只执行后续增量。历史 SQL、引用的子模块、声明及动作集合都属于不可变输入。
- 在 `schema.ts` 的 `migrations` 末尾按发布顺序追加版本、最低应用版本和可重试的 SQL，同步更新契约。新增表和列沿用 `CREATE TABLE IF NOT EXISTS`、`ADD COLUMN IF NOT EXISTS`，并检查 API 和 Worker 的启动校验。更换声明时保留旧版本的声明输入，按迁移版本选择对应文档。
- `DATABASE_SCHEMA_CHECKSUM` 覆盖截至目标版本的全部 SQL、声明和最低应用版本。执行前校验已有版本，缺少前置版本或校验和不符时停止。失败后重试从未完成的版本开始。
- 迁移窗口需预留在 `user_game_accounts` 建立价值时钟身份索引的时间，普通建索引会等待并阻塞该表写入。

### 排班结果存储与回滚

`2026-12-15.1` 起，新写入历史的排班由任务通过 `optimization_job_result` 读取。比较任务和未写入历史的结果仍存于任务表。已有结果不回填。归档保留关联，历史删除、滚动淘汰、移动或替换时，触发器在同一事务内为仍保留的任务恢复独立结果。任务清理不会删除历史。核查 `result_in_history` 为真的任务时，应确认函数可返回结果，不能仅检查任务表的 `result_json`。

空库恢复、升级及回滚前先执行 `node scripts/verify-migrated-data.mjs --require-database`。启动和验数都检查函数签名、执行权限及历史表上的保全触发器。验数另会对实际引用执行读取函数，失联时报告 `history_results`，应停止切流并找回原结果。缺少函数或触发器需从完整备份重新恢复，或通过新迁移修复，禁止改旧账本。

先完成迁移并更新全部读取进程，再启动新版计算进程，避免旧版读取空结果。回滚前暂停写入并排空任务，在事务中确认所有关联可解析，再对 `result_in_history` 为真的行将函数结果写回 `result_json` 并同时将标志置为假。核对任务详情和历史详情后再恢复旧版，保留迁移账本。

### 报价、权益事件和异常任务明细

`2026-12-28.3` 先增加可空标记，再单独设置新写入的默认值。核对 `metered_billing_quotes`、`inbox_profile_events` 和 `optimize_jobs` 的存量标记仍为空，禁止据创建日期、处理时间或结案日期补标。老任务在升级后才转入异常也沿用老任务标记。建索引需要维护窗口。

升级前核对备份和争议清单，暂停旧写入和队列维护，排空在途工作。完成迁移和验数，统一更新 API、计算进程和控制台，再恢复写入。开关默认启用，需观察时先按[管理操作](admin-operations.md#detail-retention-and-disputes)暂停并复读状态。按[只读核量](operations-overview.md#短期报价权益事件和死信的留存核对)核对新旧记录、冻结数及处置结果。恢复时必须一并保留开关、冻结、源记录和审计，重启前与备份时间点之后的争议变更核对。

回退前暂停这三类清理并停止相关进程。旧版本不了解冻结、重放依赖和已清理标记，不能让旧维护或删除流程与新版本并行。保留新增列、外键和迁移账本。回退应用不会恢复已清理的内容，恢复历史明细需单独审批。

## 迁移失败时

| 错误或现象 | 处理 |
| --- | --- |
| `checksum does not match the current application` | 对比目标契约、SQL 与最后完成版本。若修改了校验输入却沿用旧版本，发布新契约和完整工件后重试 |
| 缺少迁移许可、角色错误或无数据库连接 | 检查本次进程的 `ALLOW_DATABASE_MIGRATION`、`APP_ROLE=api` 和 `DATABASE_URL`，不要改变普通应用的安全边界 |
| checksum 未变但 PostgreSQL 报错 | 排查实际权限、约束、锁或连接错误，保留失败阶段，不跳过校验 |
| 迁移成功但应用不就绪 | 核对运行工件、连接的数据库及最低应用版本，避免 API 与 worker 版本不兼容 |

历史上曾因 SQL 变更仍沿用 `2026-08-06.1` 而触发 checksum 拒绝。这个错误表示校验阻止了旧版本含义被改写，不应通过改账本绕过。

## 验证与回滚

schema／存储变更的测试和门禁统一见[验证规范](agent-validation.md#storage-postgresql-schema-and-migrations)，包括 PostgreSQL 集成、构建、路由和已迁移数据校验。`pnpm run check:migration` 组合构建、路由和数据校验，不执行迁移，且需预先向进程提供 `DATABASE_URL`。

回滚应用前先验证旧应用与当前 schema 及已入队任务兼容。需要恢复数据时，按[灾难恢复](disaster-recovery.md)进入全新空库并验证后切换，不在现有库覆盖恢复。
