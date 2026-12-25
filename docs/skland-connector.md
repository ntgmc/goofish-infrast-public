# 森空岛登录与导入连接服务

API 服务器负责网站鉴权、绑定凭据加密、账号选择、快照、导入和业务写入。独立的
`skland-connector` 负责访问鹰角和森空岛：生成二维码、扫码状态、登录凭据换取、凭据刷新、
角色列表、游戏资料和养成数据全部从所选出口发出。可配置中国·广州、中国·杭州、韩国·首尔和美国。
新授权优先使用健康的广州，其次是健康的杭州。仅有境外地区可用时，用户须先选择地区，才能生成二维码或提交凭据。
仅当目录读取成功、从未接管任何地区且未配置连接服务环境变量时提供「本地」，由网站 API 直接访问上游，适用于本地测试及无 worker 的单机部署。各地区使用相同组件。

森空岛显示的登录地由其根据请求出口判定。切换组件会改变后续请求的出口；历史登录记录不会改变，
具体显示的城市需要真实扫码登录后核对。地区选择只决定访问森空岛的出口，API 的业务处理和数据存储位置保持独立。

## 边界与连接

连接服务没有数据库权限，不配置 `SKLAND_CREDENTIAL_SECRET` 或网站会话密钥，不保存登录凭据和
个人资料。请求中的扫码代码、凭据、签名和返回数据仅在内存中转发；服务不输出请求头和正文。
只允许代码中列出的鹰角与森空岛接口、既有请求方法及签名相关请求头，拒绝跳转和其他地址。

每次调用都用 `SKLAND_CONNECTOR_TOKEN` 鉴权。生成至少 32 字符的随机值，分别通过受保护的配置
文件注入 API 和连接服务；不要将实际值提交到仓库、命令参数或日志。

组件默认只监听 `127.0.0.1:3300`。worker 主动建立独立 SSH 反向隧道，将 API 机的
不同的回环端口转发到对应机器的 `127.0.0.1:3300`。同机组件可直接使用回环地址。反向隧道与排班 PostgreSQL 隧道分别运行，
不依赖 WireGuard 或其他 UDP 连接。也可在目标机部署 HTTPS 入口，保留同样的服务鉴权。

## 动态机器目录与热更新

森空岛连接服务和排班 worker 共用后台的服务机器目录。连接服务机器的地址、地区和令牌保存在数据库中，令牌加密保存，后台不会回显令牌。API 进程每 10 秒刷新一次目录，管理员新增、修改或停用机器后，后续请求会自动使用最新配置，无需修改代码、重启 API 或发布新版本。

同一地区可以登记多台连接服务。API 会定期探测每台机器的 ready 状态，优先使用最近可用的机器。某台机器故障时，其他同地区机器仍可继续提供服务。后台的“服务机器”栏目会显示连接服务和 worker 的名称、类型、地区、版本、心跳及启停状态。

排班 worker 启动后会自动登记并持续发送心跳。停用 worker 后，它不会再领取新任务，当前任务仍按排空流程结束。新增 worker 只需使用现有发布包和数据库配置启动新的 worker 进程，机器 ID 自动生成。

## 部署到 worker

1. 使用项目锁文件安装依赖并执行 `pnpm run build:server:public`。发布包包含
   `server/dist/skland-connector.js`；该文件已打包全部连接服务依赖，运行时只需要 Node.js 24。
   将发布文件放入 worker 的 `/opt/goofish-skland/releases/<version>/server/dist/`，
   用 `/opt/goofish-skland/current` 指向该版本。连接服务单独发布和重启。
2. 创建由 root 管理、`ntgmc` 可读的 `/etc/goofish-skland/connector.env`，权限 `0640`：

   ```dotenv
   SKLAND_CONNECTOR_TOKEN=<random-token>
   SKLAND_CONNECTOR_PORT=3300
   ```

3. 安装 [goofish-skland-connector.service](../deploy/systemd/goofish-skland-connector.service)。
   核对服务账号、路径和 `/usr/bin/node` 版本后执行：

   ```sh
   sudo systemctl daemon-reload
   sudo systemctl enable --now goofish-skland-connector.service
   ```

4. 为反向隧道使用独立的 SSH 密钥和固定主机指纹文件。API 机须允许该密钥进行 remote forwarding，
   每地使用独立密钥，将 `permitlisten` 限制为该地区的本机端口，禁止 shell、代理转发和 X11 转发。
   `GatewayPorts` 保持关闭。不要直接修改排班数据库隧道的密钥权限或服务。
   创建权限 `0640` 的 `/etc/goofish-skland/tunnel.env`：

   ```dotenv
   SKLAND_TUNNEL_SSH_KEY=/etc/goofish-skland/api-tunnel_ed25519
   SKLAND_TUNNEL_KNOWN_HOSTS=/etc/goofish-skland/known_hosts
   SKLAND_TUNNEL_API_PORT=13300
   SKLAND_TUNNEL_REMOTE_USER=<ssh-user>
   SKLAND_TUNNEL_REMOTE_HOST=<api-host>
   ```

   私钥只允许服务账号读取。安装
   [goofish-skland-tunnel.service](../deploy/systemd/goofish-skland-tunnel.service)，执行
   `sudo systemctl daemon-reload` 和 `sudo systemctl enable --now goofish-skland-tunnel.service`。
5. 在需要的地区重复部署，使用独立 token、隧道密钥及 API 端口。同机部署可跳过步骤 4。
   先从组件和 API 两侧验证健康，再将实际启用地区的配置写入 API 的受保护环境文件并安全重载。
   以下示例假设首尔与 API 同机，其他地区使用独立隧道。只保留已核实的地区和端口。

   ```dotenv
   SKLAND_CONNECTOR_HANGZHOU_URL=http://127.0.0.1:13300
   SKLAND_CONNECTOR_HANGZHOU_TOKEN=<hangzhou-random-token>
   SKLAND_CONNECTOR_GUANGZHOU_URL=http://127.0.0.1:13301
   SKLAND_CONNECTOR_GUANGZHOU_TOKEN=<guangzhou-random-token>
   SKLAND_CONNECTOR_SEOUL_URL=http://127.0.0.1:3300
   SKLAND_CONNECTOR_SEOUL_TOKEN=<seoul-random-token>
   SKLAND_CONNECTOR_US_URL=http://127.0.0.1:13302
   SKLAND_CONNECTOR_US_TOKEN=<us-random-token>
   ```

   首次登记连接器即由后台接管该地区。升级时会登记已有机器所属的地区，包括已停用机器。只有从未接管的地区继续读取兼容环境变量。停用、删除最后一台或迁移地区后，原地区仍由后台管理，恢复时在该地区重新启用或添加有效机器。令牌无法解密的机器暂停使用。目录读取失败时暂停所有出口，约 10 秒后可重试，读取恢复后重新按目录选择。

   旧的 `SKLAND_CONNECTOR_URL` / `SKLAND_CONNECTOR_TOKEN` 在未配置杭州专用变量时继续作为杭州配置，
   启用前须确认旧地址确实指向杭州。下线杭州时同时清理旧变量和杭州专用变量，避免后续重载恢复旧线路。
   其他地区必须显式配置。只要任一地区有 URL 或 token，就不提供本地出口。配置不完整、鉴权失败、隧道断开或组件故障的地区不会出现在可选列表。
   普通 HTTP 地址只接受 `127.0.0.1` 或 `::1`。跨机器连接必须使用 HTTPS 或本机加密隧道。

## 本地测试与单机部署

在从未接管地区的新环境中，不设置旧版及任何地区的连接服务 URL/token，即启用本地出口，无须启动 worker、连接服务或 SSH 隧道。
绑定加密的 `SKLAND_CREDENTIAL_SECRET` 和 UID 校验的 `FREE_PREVIEW_UID_HASH_SECRET` 仍须正常配置。
「本地」指运行 API 的机器，森空岛显示的登录地区取决于它的实际网络出口，不一定是浏览器所在地区。

显式保存地区的绑定不会自动改用本地。在本地环境使用它们时，可重新授权并选择本地。

## 用户选择与请求归属

每次打开授权弹窗都会重新请求 `GET /api/skland/regions`，等待本次查询完成。接口只返回健康地区的标识和 `default_region`，不返回地址或密钥。
仅境外可用时 `default_region` 为 `null`。全部不可用时返回 HTTP 503，可重新读取。首次绑定、重新授权、免费档案领取及终身兑换共用此设置。

已有绑定优先沿用原地区。杭州不可用且广州健康时，重新授权和后续数据请求可在开始前改用广州，弹窗会显示变化。
历史绑定无法区分曾经的默认杭州和主动选择的杭州。普通刷新保留原选择，未记录地区的档案仍保持未指定。「森空岛数据」页会提示已保存杭州的用户如何换区。即使凭据有效、数据更新正常，也可点「更换地区并重新授权」，核对同一 UID 并确认后保存新地区。
首次扫码和粘贴凭据预览都在服务端核对健康列表，显式指定的地区不可用时返回可重试的 HTTP 503。省略地区时沿用可用的绑定地区或上述杭州回退规则，未指定过地区的档案使用健康默认出口。不会自动把凭据转往首尔或美国。请求已经发出后不会换地区重试。
更换地区会取消当前前端请求、清除二维码及待确认记录，用户重新发起授权。扫码标识由服务端加密，包含地区、
网站用户、授权入口/档案及有效期；扫码完成以该标识确定出口，不能在后续请求中换地区。发布前已生成的旧二维码需要重新生成。

待选账号和待确认记录保存地区，确认成功后写入绑定记录的 `region`（`guangzhou`、`hangzhou`、`seoul`、`us` 或 `local`）。
后续干员、设施、共享数据和养成资料读取使用当前绑定地区。已有用户/UID 级快照仍按原规则共享，
命中快照无需访问任何出口，公共资料按地区缓存，避免另一地区正在执行的请求替当前地区发出带凭据的公共资料请求。
粘贴凭据和书签方式仅控制网站读取与刷新数据的出口，用户浏览器自行登录时仍使用用户自己的网络。

## 验证与状态含义

`GET /health/live` 和 `GET /health/ready` 均要求服务 token。前者检查进程，后者由连接服务
对两个上游分别发送不含凭据的 HEAD 请求：DNS、TCP、TLS 或请求超时失败、HTTP 429、HTTP 5xx
均视为不可用。3xx/其他 4xx 表示收到上游响应，不代表账号授权或每个业务接口必然成功。
检查不创建二维码，不触碰用户账号。探测超时 3 秒，同一进程合并并缓存结果 10 秒；API 再缓存
组件检查 10 秒，因此状态变化可能延迟约 20 秒。真实业务请求仍按实际结果处理。

`/api/status` 的 `skland_import` 只有在 API 就绪、绑定加密及 UID 校验配置有效、连接服务鉴权成功、
至少一个已配置地区的连接服务报告两个上游可连通时才为 `available`；本地模式则由 API 无凭据探测两个上游，
同样缓存 10 秒，失败时显示不可用。它独立于排班任务容量：排班拥堵不影响此组件。
“可用”表示公共登录与导入链路就绪；个人凭据过期、账号未绑定或上游特定业务错误，仍在操作时提示。
现有历史图表继续记录排班服务历史，森空岛组件反映当前探测结果。

每个地区上线前，在对应机器和 API 机分别通过本机 HTTP 请求验证 ready；从受保护文件加载 token，勿打印
鉴权请求头。确认监听地址均为 loopback，再验证网站状态。发布后可由获授权的测试人员逐地区扫码，核对森空岛显示的登录地点、账号选择、绑定确认及干员和库存刷新。
在测试环境模拟单地区和全部地区故障，验证杭州旧绑定只可自动改用健康广州，其他地区故障时提示重选，已发出的扫码保持原地区，全部失败时组件不可用。检查已有绑定不会被误标为凭据失效；恢复后无需重新扫码即可继续刷新仍有效的授权。

## 后续迁移与回退

新机器部署相同发布文件和独立连接隧道，先通过新本机端口验证 ready，再修改
对应地区的 `SKLAND_CONNECTOR_<REGION>_URL` 并重启 API。密钥可同时更换；不迁移数据库或重新绑定账号。
核对新出口的实际登录地点后，停用旧隧道和旧组件。

回退时恢复上一版本组件或上一条已验证的连接地址及对应 token，再安全重载 API。不要通过清空全部配置启用本地出口。
同步维护受保护环境文件及实际使用的配置模板。每次发布先核对候选实例的地区列表、默认值和组件状态，再切换流量。独立部署的连接服务需纳入版本同步和就绪校验。
