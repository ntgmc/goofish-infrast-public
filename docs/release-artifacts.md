# 发布工件与生产确认

部署前使用成功完成的 Quality Checks 工作流产物，先验证来源与内容，再迁移、启动和切换流量。完整运维顺序见[部署指南](deployment.md)，数据库操作见[迁移安全](database-migration.md)。

Quality Checks 在 `main` 推送和手动运行时构建并上传 `public.tgz`。工件构建与应用、PostgreSQL 和安全检查并行；某个工件上传成功不代表整次工作流通过。

## 验证来源、内容与依赖

1. 从同一次成功运行中取得 `public.tgz` 和 `public.tgz.sha256`，记录预期的完整 Git SHA。
2. 先验证 GitHub OIDC artifact attestation，再验证本地 checksum。checksum 和归档来自同一通道，不能单独证明来源：

   ```sh
   gh attestation verify public.tgz --repo ntgmc/goofish-infrast-public
   sha256sum --check public.tgz.sha256
   ```

3. 解压到新的发布目录。manifest 验证器不在运行归档中，需要在同版本的源码工作区执行，指向解压目录：

   ```sh
   RELEASE_ROOT=/path/to/extracted-release node scripts/release-artifact.mjs verify --kind public --sha <预期的完整Git-SHA>
   ```

   验证绑定文件清单、每个文件摘要、前后端编译元数据和候选更新记录。随后在解压目录用工件声明的 Node.js／pnpm 版本安装生产依赖，执行归档内的运行检查：

   ```sh
   pnpm install --frozen-lockfile --prod
   node scripts/check-release-runtime.mjs .
   ```

   当前仓库要求 Node.js 24.24.0、pnpm 12.30.1，工件内 `package.json` 和锁文件是该次发布的依据。runtime 检查验证服务端包语法及依赖加载，不代表数据库或外部服务已就绪。
4. 检查 `build-manifest.json` 中的 `deployable`。公开回退效率数据会使它为 `false`；这类工件可用于复现演示或 SDK 构建，不能用于生产，即使 attestation 和所有哈希都有效。

归档包含 `package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml`、`release-sbom.cdx.json`、manifest、候选更新记录及运行文件。SBOM 由 `pnpm sbom` 生成，使用 CycloneDX 1.6 并包含锁文件 SHA-256；验证器拒绝不匹配的锁文件。安装脚本审批和依赖 overrides 随 workspace 文件保存，回滚沿用同一依赖图。

私有发布流程提供完整依赖树和优化器启动入口，使用 hoisted 布局避免依赖指向构建机 pnpm store；生产主机沿用已有的 `npm ls` 进行离线核验。公开 `public.tgz` 不提供计算实现，职责见[开源边界](../OPEN_SOURCE_BOUNDARY.md)。

## 生产发布确认

只有在工件已部署、公开更新记录可访问、流量已切换且生产 readiness 成功后，才在部署任务中执行：

```sh
PUBLIC_APP_URL=https://maatool.com RELEASE_TARGET_SHA="$verified_sha" RELEASE_TARGET_VERSION="$verified_version" pnpm run release:confirm-production
```

将地址换成目标生产站点。部署环境须从密钥管理服务注入独立的 `WEBSITE_RELEASE_CONFIRMATION_TOKEN`，不得与 QQ Bot 或公告事件凭据共用值。

从已核验且可部署的 manifest 取完整提交号和发布版本，分别赋给 `verified_sha`、`verified_version`。先逐节点核对 API、网页根目录和 CDN。命令会检查 `/api/health/ready`、HTTPS 首页实际引用的入口脚本及其 `APP_BUILD_META`，要求提交号、版本和 `full` 数据模式一致。接收确认的进程还会核对 `git_sha` 和版本。混部、缓存未更新、入口被改写或缺少标记时暂停确认，全部核实后再重试。确认通过后创建 QQ Bot 拉取的 `release.published` 事件。首次返回 `created`，部署重试返回 `already confirmed`。工件创建、PR 验证、staging 和 preview 任务不能执行生产确认。

## CI 验证复用

当 Git tree、仓库、runner 平台及镜像版本一致时，Quality Checks 可复用成功的公开构建／测试／边界检查、PostgreSQL 集成和 Semgrep 扫描，因此合并提交 SHA 变化不一定需要重跑相同内容。公开导出检查会在独立导出中构建并运行完整应用测试，工作流不在导出之外重复同一套测试。

只复用同仓库成功 Quality Checks 运行中尚未过期的记录；对应 job 必须在最后一次 attempt 成功，记录也须由该 job 创建。缺失、输入变化或 GitHub API 出错时正常执行检查。手动 Quality Checks、定时或手动 Semgrep 始终完整执行，依赖审计继续查询当前漏洞数据。

记录默认保留三天，可由 `CI_ARTIFACT_RETENTION_DAYS` 调整；Actions 摘要链接被复用的运行。发布归档始终用当前 SHA 和候选更新记录重新构建。Vite／esbuild 把元数据编译进产物，修改生成元数据后必须重建前后端，不能只重生成 manifest。

验证要求集中在[验证规范](agent-validation.md#scripts-generators-and-cibuild-contracts)。
