# MaaTool

MaaTool 是面向《明日方舟》玩家的 MAA 基建排班 Web 应用，用于管理游戏账号档案、生成与比较排班、查看预计产出和养成建议。仓库及包名沿用 `goofish-infrast-v1`，当前产品界面使用 V2。

网站入口：[maatool.com](https://maatool.com)。首次使用先读[产品说明](PRODUCT.md)，需要查找具体操作、开发或运维资料时，打开[文档导航](docs/README.md)。

本仓库公开前端、API、任务队列与 OptimizerPort 契约。排班计算需要另接兼容 worker；未接入时任务会保持排队。完整范围见[开源边界](OPEN_SOURCE_BOUNDARY.md)。

## 快速开始

环境要求：Node.js 24.24.0、pnpm 12.30.1。可用 `npm install --global pnpm@12.30.1` 安装 pnpm。以下命令在仓库根目录执行。

```sh
pnpm install --frozen-lockfile
pnpm run dev
```

打开 `http://localhost:5173` 浏览前端。登录、档案和数据操作还需要 PostgreSQL 及 API；按[本地开发指南](docs/development.md)创建根目录 `.env`、启动数据库，再在另一终端运行：

```sh
pnpm run start:server
```

前端将 `/api` 代理到 `http://127.0.0.1:3000`。开发指南同时说明管理员初始化、可选服务与常见启动问题。

## 常用入口

| 我要做什么 | 从这里开始 |
| --- | --- |
| 使用网站、准备数据并生成第一份排班 | [产品流程](PRODUCT.md#用户与流程)、[工作台入口](docs/v2-workspace.md) |
| 查干员用途与联动组合 | [基建技能评级](docs/building-skill-ratings.md) |
| 开发、测试和提交修改 | [本地开发](docs/development.md)、[贡献指南](CONTRIBUTING.md) |
| 部署、升级或处理故障 | [部署与运维](docs/deployment.md) |
| 查找全部主题与待核实事项 | [文档导航](docs/README.md) |

## 常用命令

| 命令 | 用途 |
| --- | --- |
| `pnpm run build` | 构建前端和公共 API 服务端 |
| `pnpm run preview` | 预览前端构建产物；API 需另行启动 |
| `pnpm test` | 运行普通测试，不含 PostgreSQL 集成测试 |
| `pnpm run test:postgres` | 运行 PostgreSQL 集成测试，需要 Docker |
| `pnpm run check:lint` / `pnpm run check:types` | 检查代码与类型 |
| `pnpm run check:architecture` / `pnpm run check:dead-code` | 代码、测试、规则数据、依赖、构建输入或验证配置变动时执行的仓库检查 |

按改动范围选择检查，见[验证规范](docs/agent-validation.md)。

## 技术栈

| 分类 | 技术 |
| --- | --- |
| 前端 | React 19.3、TypeScript 7、Vite 8、React Router 8、TanStack Query 5 |
| UI | Tailwind CSS 4、shadcn/ui、Radix UI、Motion 14、Lucide |
| 后端 | Node.js 24、TypeScript、Fastify 5 |
| 数据与检查 | PostgreSQL、Drizzle、pg、Biome 2、Knip、Vitest 5、Testing Library、Testcontainers |

具体版本与命令以 [package.json](package.json) 和锁文件为准。

## 贡献与许可证

贡献指南见 [CONTRIBUTING.md](CONTRIBUTING.md)，安全问题报告见 [SECURITY.md](SECURITY.md)。本仓库使用 [Apache License 2.0](LICENSE)。

《明日方舟》及相关商标、角色、素材和游戏数据归其各自权利人所有。本项目与相关权利人无隶属或背书关系。
