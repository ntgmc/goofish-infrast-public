# 排班浏览器回归

按[本地开发指南](development.md)安装项目依赖后，在仓库根目录运行

```sh
pnpm run test:browser
```

首次运行会下载锁定版本的 Chromium headless shell。Linux 需要 Chromium 运行库，缺失时可由系统管理员按 Playwright 的 `pnpm exec playwright install-deps chromium` 提示安装。命令会重新生成公开数据并用 Vite 构建 `dist/`。无需启动 API、数据库或优化器。

[浏览器脚本](../scripts/schedule.browser.spec.cts)在独立的 Chromium 上下文中运行。基础流程使用默认 V2.5，计算方式与培养复核另覆盖 V3 Alpha、V3 Beta。桌面为 1440 × 900，触屏手机模拟为 390 × 844，免费预览的手机计算流程使用 320 × 740。页面和静态资源来自本地构建，接口由 Playwright 拦截，其他来源的请求被阻断。账号、已导入的干员、配置和结果复用[生成页测试夹具](../src/pages/v2/test-fixtures/generation.ts)与[公开 252 样例](../src/pages/v2/test-fixtures/sample-252.ts)。

| 场景 | 验收条件 |
| --- | --- |
| 默认档案 | 在账号抽屉用键盘或触屏设置默认档案，当前档案保持不变。重新进入工作台时优先打开默认档案，指定档案的链接仍然有效。详情页可替换或取消默认，取消后恢复上次使用的档案。 |
| 首次排班 | 从无历史的已登录档案确认配置并提交一次。捕获浏览器下载，解析文件，核对三班名称、办公室干员和完整 MAA JSON。 |
| 匹配回访 | 桌面用 Enter、手机用触屏打开匹配的排班，显示该档案特有的产量。只读一次详情，计算提交为零。 |
| 计算方式 | 用键盘切换快速计算，等待保存，刷新后生成，重新登录核对历史。套用历史配置、切回完整计算、升级档案后主动重排，并验证切换预设保留计算方式。两次主动提交使用不同标识。 |
| 培养复核 | 核对无截断原因的 6/7 和三条建议、数量受限的 0/14、时间受限、无正收益、未请求、无权限、失败和旧记录。模拟成本齐全、不完整和缺失。 |
| 断网刷新 | 仅中断任务轮询，页面和其他接口可用。模拟其他标签页改动已保存配置，在界面修改计算方式并触发保存冲突。刷新后保留冲突草稿，恢复查询同一任务，联网后完成，无重复提交。 |
| 导出切档 | 暂缓导出响应。导出期间档案选择器禁用，通过浏览器后退切换档案。旧响应成功返回后无下载，前进回原档案再导出时只下载一次。 |

森空岛数据页用例模拟已保存杭州且凭据有效的档案，检查地区全部不可用、重新读取后广州恢复、预览、确认换区和数据重新加载。`outage.png`、`region.png` 和 `recovered.png` 使用离线模拟数据和测试二维码。

计算方式用例将 `quick.png`、`review.png`、`cost.png` 和 `requests.json` 写入 `.cache/schedule-browser/` 各用例目录。`recommended`、`growth`、已到期档案、有效高级体验和单次诊断券的快速计算用例保存 `permission.png`，历史复核状态用例保存 `status.png`。截图中的费用和产量是界面测试数据。费用数值由服务端独立测试核对。

失败时，查看 `.cache/schedule-browser/` 对应用例的 `viewport.png` 和 `requests.json`。截图遮罩输入框和档案控件。摘要包含计数、请求方法、已知路由和状态，省略查询参数、请求头、正文和动态标识。下次运行会清理上次输出。公开 CI 验证任务仅在失败时上传这两类文件。

浏览器验证交互、请求与下载内容。它无法确认真实计算质量、玩家导入或使用文件、整站离线加载、普通未保存输入跨刷新保留或实际扣费。结算幂等、失败释放和无效结果回滚由 PostgreSQL 集成测试验证，可在 Docker 可用时单独运行

```sh
pnpm run test:postgres server/storage/optimize-job-store.postgres.test.ts server/storage/cdk-redemption.postgres.test.ts
```
