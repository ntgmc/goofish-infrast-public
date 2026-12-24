# 本地开发

按本文可以运行公开前端和 API，使用本地 PostgreSQL 保存账号、档案和工作区。排班任务需要另外接入真实的 OptimizerPort worker；公开构建不会生成替代结果。接口边界见[开源范围](../OPEN_SOURCE_BOUNDARY.md)。

所有命令均在仓库根目录执行。运行要求以 [package.json](../package.json) 为准：Node.js 24.24.0、pnpm 12.30.1。PostgreSQL 集成测试使用 Docker 中的 `postgres:16-alpine`。

## 1. 安装依赖

```sh
npm install --global pnpm@12.30.1
pnpm install --frozen-lockfile
```

只看前端可直接执行 `pnpm run dev`。需要登录、保存或导入时，继续配置数据库和 API。

## 2. 准备开发数据库与配置

使用独立的开发数据库。已有 PostgreSQL 时创建数据库及有建表权限的开发角色；也可在本机用 Docker 启动：

```sh
docker run --name maatool-dev-postgres \
  -e POSTGRES_USER=maatool \
  -e POSTGRES_PASSWORD=maatool_local_only \
  -e POSTGRES_DB=maatool_dev \
  -p 127.0.0.1:5432:5432 \
  -v maatool-dev-postgres:/var/lib/postgresql/data \
  -d postgres:16-alpine
```

这里的密码仅供本机开发。重开已有容器用 `docker start maatool-dev-postgres`，不重复创建；若本机 5432 已占用，调整映射端口和连接串。

仓库不提供可复制的根目录 `.env.example`。在根目录新建 `.env`，不要覆盖已有配置：

```dotenv
DATABASE_URL=postgresql://maatool:maatool_local_only@127.0.0.1:5432/maatool_dev
APP_ROLE=api
HOST=127.0.0.1
PORT=3000
PUBLIC_APP_URL=http://localhost:5173
MAA_ADMIN_SECRET=<独立随机值>
CDK_HASH_SECRET=<另一独立随机值>
MAA_ADMIN_PASSWORD=<仅用于初始化和敏感管理员操作的密码>
```

用 `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"` 分别生成每个随机值，替换占位符。限制 `.env` 为当前用户可读写（类 Unix 系统可执行 `chmod 600 .env`），不要提交或分享它。

| 配置 | 用途 |
| --- | --- |
| `DATABASE_URL` | API 数据库；开发启动会迁移该库，务必确认不是生产库 |
| `APP_ROLE=api` | 使用公开 API 入口，任务由外部 worker 领取 |
| `HOST` / `PORT` | API 默认监听 `127.0.0.1:3000` |
| `PUBLIC_APP_URL` | 邮箱验证和找回密码链接使用的前端地址；本地可用 HTTP |
| `MAA_ADMIN_SECRET` | 签名及加密用途；公开访问统计也可使用它作为签名密钥 |
| `CDK_HASH_SECRET` | CDK 摘要，不与其他用途共用值 |
| `MAA_ADMIN_PASSWORD` | Root 操作校验，不能当作普通管理员的登录密码 |

森空岛、邮件、AI 和 Bot 是独立配置，见下方；仅填这组配置不代表所有功能已可用。

## 3. 启动并确认结果

终端一先启动前端；`predev` 会生成后端构建也需要的数据和构建信息：

```sh
pnpm run dev
```

终端二：

```sh
pnpm run start:server
```

后者先构建公共服务端，再读取根目录 `.env` 启动 API。非生产 API 首次启动会创建或升级数据库结构；生产启动只验证结构，迁移流程见[数据库迁移](database-migration.md)。

打开 `http://localhost:5173`。Vite 把 `/api` 转发到 `http://127.0.0.1:3000`；修改后端端口后要同步调整本机代理配置。后端没有自动重载，修改服务端源码后停止并重新运行 `pnpm run start:server`。

```sh
curl --fail http://127.0.0.1:3000/api/health/live
curl --fail http://127.0.0.1:3000/api/health/ready
```

`live` 检查进程存活，`ready` 检查 API 生命周期和数据库结构等就绪条件。API 就绪不代表已有可领取排班的 worker；生成任务持续等待时先核对计算服务。

## 4. 初始化管理员与注册

1. 在本地打开 `/admin/setup`，填写 `.env` 中的 Root 密码、要创建的管理员用户名与密码、操作原因；需要管理站点时选择 `security_admin`。
2. 第一名管理员可通过 Root 校验创建。已有管理员后，创建、替换和删除还要求近期登录且拥有 `admin_manage`；同名替换需明确确认。
3. 在 `/admin` 使用新建的管理员账号登录。Root 密码用于敏感操作复核，不是一个可直接登录的 `root` 账号。
4. 普通用户从网站注册。默认要求邮箱验证；需配置可投递邮件，或由管理员在隔离开发环境的注册设置中明确关闭验证。不要将开发注册策略用于生产。

权限和操作冲突处理见[管理操作约定](admin-operations.md)。

## 按需启用外部能力

| 能力 | 必要配置与下一步 |
| --- | --- |
| 森空岛登录与导入 | 配置独立的 `SKLAND_CREDENTIAL_SECRET`（至少 16 字符）、`FREE_PREVIEW_UID_HASH_SECRET`（至少 32 字符）。无连接服务配置时从 API 本机访问上游；地区部署、授权与验证见[连接服务](skland-connector.md) |
| 邮箱验证与找回密码 | 可使用 Brevo：配置 `BREVO_API_KEY`、`BREVO_SENDER_EMAIL`、`BREVO_VERIFY_EMAIL_TEMPLATE_ID`、`BREVO_RESET_TEMPLATE_ID`，并在后台设置供应商优先级。模板参数见 [email.ts](../server/handlers/email.ts)；SES 配置见 [ses-email.ts](../server/ses-email.ts)。注销通知另需对应模板 |
| 养成推荐与项目资料 | 部分功能需先导入公共资料并设置持久目录，见[养成数据维护](cultivation-planning.md#数据部署与维护) |
| AI 解读与助手 | 后台配置服务商、密钥、计价、积分价格及开关，见[AI 服务](ai-schedule-explanation.md#管理后台配置) |
| QQ 通知与群奖励 | 独立 Bot 进程和专用 token，见[QQ Bot 接入](qqbot-handoff.md) |
| 排班生成与模拟 | 接入兼容 [OptimizerPort](../server/optimization/jobs/optimizer-port.ts) 的 worker；本仓库不含生产求解器与其启动入口 |

真实授权、邮件投递、签到和收费调用需要对应账号及操作授权；开发启动本身不会完成这些验收。

## 源码与检查入口

| 目录 | 主要职责 |
| --- | --- |
| `src/pages/v2/`、`src/pages/admin/` | 工作台与管理后台 |
| `shared/` | 浏览器和服务端共用的契约与纯规则。模块可互相引用，不能导入 `src/` 或 `server/` |
| `src/lib/`、`src/copy/` | 客户端逻辑、文案和已有的共享类型入口 |
| `server/routes.ts`、`server/handlers/` | API 路由与请求处理 |
| `server/storage/` | PostgreSQL 存储、事务与 schema |
| `server/optimization/jobs/` | 任务契约、鉴权、分发与结果读取 |
| `scripts/`、`deploy/` | 数据生成、检查、备份与部署片段 |

命令的完整定义见 [package.json](../package.json)。测试选择及完成要求统一由[验证规范](agent-validation.md)维护：普通测试不含 PostgreSQL；`test:postgres` 使用 Testcontainers，需要可用 Docker，不能用一条现有 `DATABASE_URL` 代替容器运行时。

工作台入口由 `public/deployment-refresh.js` 在应用启动前显示 `index.html` 中的 `workspace-startup` 模板，与版本刷新共用已有的启动脚本。模板沿用 `V2LoadingScreen` 的样式和文案，React 首次渲染时接管。`index.html` 在页头直接加载 `src/index.css`，让开发和生产环境在显示模板前都能应用居中布局和进度条动画。修改加载画面时需同步检查两者，尤其是窄屏、深色主题和减少动态效果设置。

工作台样式就绪后，`src/pages/v2/WorkspaceLoading.tsx` 按目标页面选择骨架。整页等待时预留侧栏和顶栏，切换栏目时保留已加载的导航和操作。排班概览在恢复登录、读取最近一次排班时沿用同一套骨架。没有历史排班时，先保留骨架，等任务查询完成后再显示排班进度或示例。读取历史排班期间若有任务正在运行，骨架上方会显示进度和可用操作。`src/pages/v2/components/DataSkeleton.tsx` 复用内容区的网格、列表和响应式样式。首次读取时将骨架放在数据将要出现的位置，刷新时保留可用内容，分页时只在列表末尾追加占位。页面结构尚不确定时保留加载提示。骨架本身不接受焦点，加载状态由 `DataActivity` 提供。

生产构建从 `V2Page` 和 `V2Dashboard` 的静态依赖生成工作台预加载清单。`/` 和 `/v2` 入口会提前下载这些脚本和样式，独立价值时钟和工作台外页面跳过清单。预加载提示只负责下载。进入工作台时，前端并行加载页面模块和检查站点功能，仅在确认工作台可用后读取会话和公共内容。直达总览且功能接口明确返回访客身份时，示例模块与会话请求并行，示例模块就绪后再加载排班详情。实际展示仍以会话结果为准。调整分包后，可在预览服务中禁用浏览器缓存，核对工作台首屏的重复请求和其他入口的资源列表。

`pnpm run build` 生成 `dist/` 和 `server/dist/`。`pnpm run preview` 预览前端构建产物，并沿用 Vite 配置的 `/api` 代理；API 仍需另行启动。生产同源部署按[Nginx 指南](nginx-deployment.md)配置代理。

## 常见问题

| 现象 | 检查与处理 |
| --- | --- |
| 前端可打开，但 `/api` 失败 | 确认 API 终端无启动错误、3000 端口可达，并检查两项健康接口 |
| `.env` 找不到或数据库连接失败 | 从仓库根目录启动；核对根目录 `.env`、数据库端口、角色和权限 |
| 提示 schema 不匹配 | 先确认运行环境和目标库，再走[迁移流程](database-migration.md)；保留历史账本 |
| 注册后无法登录或收不到邮件 | 默认需邮箱验证；检查供应商、模板、后台注册策略和投递记录 |
| 生成任务一直等待 | 检查真实 worker 是否接入且就绪；公开 API 不处理求解 |
| Docker 测试无法启动 | 先运行 `docker info` 确认引擎可达；这是集成测试前提，普通测试可单独运行 |

其他主题与未完成验收见[文档导航](README.md)。
