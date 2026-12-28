# 生产备份与灾难恢复

运维目标是最多丢失 24 小时数据（RPO），并在四小时内恢复服务（RTO）。必须通过目标环境的恢复演练核实是否达标。恢复依据是独立 S3 兼容存储中的加密备份，本机 PostgreSQL 磁盘不能代替备份。

正常发布见[部署指南](deployment.md)，数据库操作见[迁移安全](database-migration.md)。本文保留生产备份、密钥与私有 worker 的运维约束；真实主机、隧道和托管单元需由部署环境确认。

<a id="backup-setup"></a>

## 配置备份

安装 `age`、`rclone`、与源库和演练目标同主版本的 PostgreSQL 客户端工具、GNU tar、OpenSSH 签名工具、Node.js 及脚本所需的常规 Linux 工具。使用同版本的 [backup-postgres.sh](../scripts/backup-postgres.sh)、[restore-postgres.sh](../scripts/restore-postgres.sh)、[配置归档检查](../scripts/check-config-archive.sh)及配套 Node 工具。公开运行工件不包含这些 shell 脚本，须另外部署；仓库也没有 `goofish-backup.*` 单元或 `backup.env.example`，由运维创建服务、每日定时任务和权限为 `0600` 的 `/etc/goofish-infrast-v1/backup.env`。

在独立账号或项目建立 S3 兼容备份存储，启用版本保留，目标为 35 份每日备份和 12 份月备份。上传身份只追加写入，校验身份只读同一前缀的密文与清单，恢复身份独立管理。上传和校验均不执行删除。上线前确认两个 rclone 目标使用不同身份和权限且指向同一套对象，脚本只能检查目标名称不同。存储端应拒绝覆盖。

配置文件通过服务管理器注入环境，脚本不自动读取它。主要变量为：

| 变量 | 要求 |
| --- | --- |
| `BACKUP_DATABASE_URL` 或 `DATABASE_URL` | 数据库连接，放在受保护配置中 |
| `APP_DIR`、`BACKUP_GIT_SHA` | 对应部署目录及完整发布 SHA；非 Git 发布目录必须提供 SHA |
| `BACKUP_ENVIRONMENT` | 环境名称，与 manifest 签名身份一致 |
| `BACKUP_S3_REMOTE` | 已配置的 rclone 目标，例如 `s3-encrypted:goofish-production-backup` |
| `BACKUP_VERIFY_REMOTE` | 独立只读 rclone 目标，使用不同的配置名。校验会读回密文，需预估流量、耗时和费用。 |
| `BACKUP_MANIFEST_ALLOWED_SIGNERS` | 校验端从受控渠道取得的 OpenSSH allowed-signers 文件 |
| `BACKUP_AGE_RECIPIENT` | age 公钥，匹配私钥不得放在生产机或桶中 |
| `BACKUP_MANIFEST_SIGNING_KEY` | 独立 Ed25519 manifest 签名私钥文件 |
| `BACKUP_EXPECTED_DATABASE_FINGERPRINT` | 经复核的数据库指纹，生成方式见下文 |
| `BACKUP_CONFIG_PATHS` | 冒号分隔的绝对路径。逐项核准实际普通文件或目录，例如 Nginx 的 `sites-available/maatool.conf`。路径及目录内均不能含软链接、硬链接或特殊文件，不要同时指定目录及其子文件。 |
| `BACKUP_TMPDIR` | tmpfs 临时目录，默认 `/run/goofish-backup` |
| `BACKUP_HEALTHCHECK_URL` | 成功后发送的心跳地址，同样按敏感配置保护 |

创建独立的 Ed25519 签名密钥，将私钥路径配置为 `BACKUP_MANIFEST_SIGNING_KEY`，公钥以 `goofish-backup:<环境名>` 身份写入 OpenSSH allowed-signers 文件。恢复机通过单独受控渠道获取该文件。运行 `scripts/write-pg-service.mjs` 生成不含密码的主机／端口／数据库／用户指纹，人工复核后固定为 `BACKUP_EXPECTED_DATABASE_FINGERPRINT`；参数见该[工具源码](../scripts/write-pg-service.mjs)。签名私钥和数据库密码仅放在 `0600` 文件中，连接串不作为进程参数传递。

切换脚本前先在隔离目录试跑，核对实际启用的 Nginx 配置与清单一致。备份和恢复使用同一归档检查，拒绝重复条目、不安全路径、链接及特殊文件。预检失败时修正清单，保留既有备份，禁止自动跟随链接扩大备份范围。恢复旧库后按[行为复核保留规则](admin-operations.md#behavior-review-retention)隔离来源不明的旧记录、核对到期数据，再开放访问。

备份开始前会检查数据库指纹，以及本次发布对应的迁移账本是否已完成并带 SHA-256 checksum。非 Git 发布目录必须设置 `BACKUP_GIT_SHA`。

离线生成 age 私钥并记录公钥指纹，用 2-of-2 Shamir 方案拆成两份，由两名指定保管人分别加密离线保存。恢复需要两份材料，重建过程记入事故记录；仓库不提供私钥拆分工具，运维需提前准备并演练。

备份服务设置实际工作目录、受保护的 EnvironmentFile 和 `bash /实际路径/scripts/backup-postgres.sh`，服务账号需能读取待备份配置并写入 tmpfs。定时任务每日执行；先手动运行并核对四个远端对象，再启用定时任务。

每套备份包含加密数据库 dump、加密运行配置、签名 JSON manifest 和签名文件。manifest 绑定环境、Git SHA、数据库指纹、schema 版本、对象路径、大小和 SHA-256。[校验脚本](../scripts/verify-backup-set.sh)通过只读身份读回四个对象，核对上传的清单和签名字节、签名身份、路径与源库指纹，流式验证密文长度和 SHA-256，无需后端提供摘要。缺件或读回失败时保留原集并报错，不能发送成功心跳。按 `verified daily/` 日志中的 UTC 备份时间监测最近验证集年龄，接近 24 小时提前告警，另设 26 小时无心跳告警。服务失败、签名无效、心跳缺失或备份超过 24 小时均按 P0 处理，直到产生新的已验证备份。

### 月备份与独立保留检查

每日集校验通过后，脚本列举备份根目录并检查当月是否已有完整、可验证的月集。UTC 一号漏跑会在当月下一次成功运行时补齐，同月重跑复用已核验的月集。整月停机无法补造当时的数据。列举失败时保留已上传的日集、报错且不发成功心跳。只读身份需能列举该备份前缀。

单独定时运行 `bash scripts/backup-retention.sh --plan`，使用相同的只读校验配置、源库指纹和临时目录。它重新读取四个对象并验签、校验摘要，按 UTC 日期和月份分别保留最新 35 个不同日期、12 个不同月份的完整集。同一周期的多套备份只占一个名额，优先保留最新一套。未达到对应保留量时该类全部保留。核查读回流量和执行窗口，独立监控列举、校验与清理结果。

默认只输出计划。存储端有等效保留策略时无需启用脚本删除。确需清理时先复核计划与桶版本保护，由独立任务设置专用 `BACKUP_CLEANUP_REMOTE`，确认与校验目标指向同一前缀，使用 `--apply` 重新核验后执行。`BACKUP_S3_REMOTE` 仅用于检查配置名，清理任务不需要上传凭据。禁止并行运行多个清理任务。列举失败、缺件或校验不通过时暂停所有删除。旧版清单需用匹配的恢复版本隔离验证，确认前保留并告警。删除失败时停止，核对部分删除的对象及历史版本，恢复完整集后再重试。回退时停用清理任务并保留全部备份。

<a id="restore-drill"></a>

## 恢复演练

为每个保留集在独立只读归档中按完整 SHA 建立恢复索引。记录签名清单路径和摘要、数据库版本、可部署工件与独立来源证明、同版源码及验证器、数据库客户端主版本、Node.js 与依赖缓存位置。日备和月备共用工件时，最后一个相关备份到期前都要保留。定期抽取超过 31 天及最旧的月备，把取回和核实时间计入恢复时限。公开流水线保留期不能替代该归档。

先用只读核验身份执行 `bash scripts/verify-backup-set.sh monthly/2026-08-03T120000Z --identify`，核对签名、环境、路径和源库指纹后取得 SHA 与契约版本。识别步骤允许旧版本，仅用于选取工具。按[工件来源核验](release-artifacts.md)独立核实证明和归档摘要，再在同版源码中执行 `RELEASE_ROOT=/path/to/extracted-release node scripts/release-artifact.mjs verify-recovery --kind public --sha "$SOURCE_SHA" --schema "$SOURCE_SCHEMA"`。新工件包含备份和恢复脚本。旧工件用原版本验证器并从已核实的同版源码补齐工具，单独核对 `deployable` 和数据库契约。缺件、证明不匹配或只有 `public_fallback` 时停止演练并告警。用该版本的 `verify-backup-set.sh` 不带识别参数完整验回两个对象，恢复时仍严格检查契约。

每季度以及退役密钥前，在隔离环境完整演练一次。准备全新空 PostgreSQL 库与临时应用主机，仅在恢复机重建 age 私钥，临时目录使用 tmpfs。通过受保护配置注入 `RESTORE_DATABASE_URL`，再执行：

```sh
BACKUP_S3_REMOTE=s3-encrypted:goofish-production-backup \
RESTORE_TMPDIR=/run/goofish-restore \
RESTORE_AGE_IDENTITY=/run/recovery/age-identity.txt \
RESTORE_MANIFEST_ALLOWED_SIGNERS=/run/recovery/backup-allowed-signers \
bash scripts/restore-postgres.sh \
  --manifest-object daily/2026-07-14T021700Z.manifest.json \
  --environment production \
  --expected-target-fingerprint <已复核的目标指纹> \
  --change-id INCIDENT-2026-001 \
  --confirm-empty-target
```

替换对象名、环境、文件路径、目标 SHA-256 指纹及变更编号。恢复脚本先验证 manifest 签名，再下载配对对象并验证密文摘要；持有主机维护锁，拒绝有活动连接或已有用户表的目标。只能恢复到新库，不使用 `pg_restore --clean` 或原地覆盖，也不能削弱检查来让现有生产库成为合格目标。

配置归档只解压供审阅。将审核过的 EnvironmentFile、systemd 单元和 Nginx 配置放到新主机，验证工件 attestation，部署签名 manifest 中记录的 Git 版本，再运行[迁移数据验证器](database-migration.md#执行迁移)。公开运行归档缺少 `check:migration` 所需的源码构建工具，组合检查只在对应源码工作区执行。

确认 `/api/health/ready` 的构建信息和 PostgreSQL 身份；验证历史 CDK、历史签名许可、当前免费体验领取、仓库样本撤回及已保存森空岛凭据。不要输出解密凭据或恢复出的密钥。记录耗时并与四小时 RTO 对照，验证通过后再按受控变更切换流量。

<a id="key-rotation"></a>

## 密钥轮换

所有用途使用独立密钥，API 与 worker 的共享配置保持一致。下表中的旧值只能在对应验证完成后退役。

| 用途 | 轮换与退役条件 |
| --- | --- |
| CDK 与基础签名 | `CDK_HASH_SECRET_PREVIOUS`、`MAA_ADMIN_SECRET_PREVIOUS` 各保留一个旧值槽。新 CDK／签名使用当前值，读取接受当前与旧值。CDK 摘要无法在没有明文时重算，旧密钥须保留到旧 CDK 全部过期、兑换或替换 |
| 森空岛凭据 | 轮换 `SKLAND_CREDENTIAL_SECRET` 前设置 `SKLAND_CREDENTIAL_KEY_ID`，旧密钥与 ID 放入各自 `_PREVIOUS` 变量。先执行 `node scripts/rekey-skland-credentials.mjs` 审计，再在受控窗口执行同命令加 `--apply`。V1 与旧密钥记录在窗口内仍可读，新记录及迁移记录使用 `SKLAND-V2:<key-id>`；处理完所有无效记录再移除旧值 |
| 免费体验 UID 与仓库样本 | `FREE_PREVIEW_UID_HASH_SECRET`、`DEPOT_SAMPLE_HASH_SECRET` 是生产独立配置，不回退到 `CDK_HASH_SECRET`。仓库样本轮换见下文；免费体验标识的退役需另行核实已有领取记录的兼容性 |
| 行为风险证据 | 独立的 `BEHAVIOR_RISK_HMAC_SECRET` 和 `BEHAVIOR_RISK_HMAC_KEY_VERSION` 在 API／worker 保持一致。轮换可配置 `BEHAVIOR_RISK_HMAC_PREVIOUS_SECRET` 及不同的 `BEHAVIOR_RISK_HMAC_PREVIOUS_KEY_VERSION`，新事件保留当前和旧值的关联摘要；移除旧值前核对过渡期关联与 90 天保留规则。缺少有效配置时停止采集，不回退到原始标识或其他密钥；实现见 [service.ts](../server/behavior-risk/service.ts) |

森空岛重加密脚本不自动读取 `.env`，须先注入数据库及密钥配置；它不在公开运行归档中，使用对应源码工作区执行。

### 仓库样本密钥

部署前将旧的 `DEPOT_SAMPLE_HASH_SECRET`、`DEPOT_SAMPLE_HASH_KEY_VERSION` 移到 `DEPOT_SAMPLE_HASH_SECRET_PREVIOUS`、`DEPOT_SAMPLE_HASH_PREVIOUS_KEY_VERSION`，配置新的当前密钥及不同的版本号。同一维护窗口内对所有 API 进程使用一致的四个值。

新样本使用当前密钥，成功保存时原子删除匹配旧密钥的行。过渡期分布查询按贡献档案去重；账号注销先删档案关联样本，再检查两把密钥。部署后，用授权账号验证估值、撤回与含旧密钥样本的注销流程，再检查计数，不查询摘要或档案 ID：

```sql
SELECT uid_hash_key_version, count(*)
  FROM depot_value_samples
 GROUP BY uid_hash_key_version
 ORDER BY uid_hash_key_version;

SELECT count(*) AS duplicate_contributors
  FROM (
    SELECT contributor_profile_id
      FROM depot_value_samples
     WHERE contributor_profile_id IS NOT NULL AND complete = true
     GROUP BY contributor_profile_id, valuation_version
    HAVING count(*) > 1
  ) duplicates;
```

旧版本仍有行时保留旧值，除非经过审核的保留／删除迁移已处理这些行。只有摘要的旧记录在丢失密钥后无法重算，也无法在注销时定位。记录前后计数，确认重复贡献者为零并完成上述注销验证，再在后续部署移除两项旧值。回滚时恢复原密钥及原版本号，不能让同一版本号指向不同密钥。

<a id="hangzhou-worker-or-wireguard-outage"></a>

## 计算节点或隧道故障

对于首尔 API、杭州计算节点的部署，远端 worker 或 WireGuard 不可用时，API 继续负责 PostgreSQL 队列的接收、查询、取消、过期和恢复。`APP_ROLE=api` 不领取计算任务；故障持续时降低全局／分析队列容量或暂停提交，避免超出可承受积压。

仅持有私有组合构建且完成容量评估的环境，可使用 `APP_ROLE=all`、`ALLOW_PRODUCTION_COMBINED_PROCESS=true` 与阿里云 worker 弹性伸缩。该拓扑在远端 ECS 停止时保留一个本机优化线程：排队数严格超过升配阈值时启动指定实例；队列不高于降配阈值持续整个空闲窗口，且全局运行数为零后，才请求非强制 `StopCharging` 停机。主机需先完成一个 CPU 密集任务与正常 API 并行的负载验证；公开 API 入口不接受此角色。

不要为恢复计算而把 PostgreSQL 暴露公网。使用 WireGuard 的环境须恢复实际隧道单元，确认近期握手、数据库可达及 worker 就绪后再恢复常规提交。公开仓库没有 `scripts/check-worker-link.mjs`、私有 worker 入口或备用服务单元，使用同版本私有运维手册。过期租约会返回队列，所有权校验防止旧 worker 在恢复后写入过期结果。

继续使用 `APP_ROLE=api` 的部署，紧急本机计算需要独立备用 worker 流程；单元默认关闭，并发为一，远端就绪后立即停用。API 与 worker 回滚使用同一已验证 main SHA，保留当前及上一版工件，记录两端版本不一致的时段。

当前[公开任务载荷校验](../server/optimization/jobs/shared.ts)只接受版本 3。回滚前核对旧应用、worker 与已入队任务的兼容性，保证队列内任务仍可执行。
