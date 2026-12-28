# Nginx 安全部署

前端与 API 通过同一 HTTPS origin 提供访问，API 只监听 loopback。先按[部署指南](deployment.md)完成工件验证和迁移，再将 Nginx 站点根目录指向发布目录的 `dist/`。

仓库提供配置片段，不包含域名、证书和完整 TLS 站点配置。以下内容需合并到现有配置，不要覆盖其他站点。

## 安装片段

将 [deploy/nginx/](../deploy/nginx/) 中的配置复制到 `/etc/nginx/snippets/`，保留文件名：

```sh
sudo install -d -m 0755 /etc/nginx/snippets
sudo install -m 0644 deploy/nginx/*.conf /etc/nginx/snippets/
```

| 片段 | 引入位置与用途 |
| --- | --- |
| `goofish-rate-limit-zones.conf` | `http` 块中引入一次，定义 API 片段依赖的限流与连接区 |
| `goofish-security-headers.conf` | HTTPS `server` 和需要重新声明响应头的 `location`，含 HSTS |
| `goofish-server-hardening.conf` | HTTPS `server`，设置请求头、超时与服务器信息 |
| `goofish-proxy-common.conf` | API 片段自动引入，含超时、连接限制与关闭响应缓冲 |
| `goofish-api-production.conf` | HTTPS `server`，代理到 `127.0.0.1:3000` |
| `goofish-api-development.conf` | 独立开发站点可替代生产片段，代理到 `127.0.0.1:3001` |
| `goofish-static-files.conf` | HTTPS `server`，静态缓存、缺失资源 404 与 SPA 回退 |

Nginx 的 `http` 块中加入一次：

```nginx
include /etc/nginx/snippets/goofish-rate-limit-zones.conf;

# 仅在生产站点尚未定义该上游时加入，端口与 API 的 PORT 一致。
upstream goofish_backend {
    server 127.0.0.1:3000;
}
```

生产片段中的 `proxy_pass` 使用 `goofish_backend`。已有同名蓝绿上游时沿用原定义，只切换其中的后端端口。切换前先从本机核对候选端口的 `/api/health/live` 和 `/api/health/ready`，通过配置检查后再切流。切换后通过站点复查两条健康路径、工作台深链和不存在的静态资源，异常时切回原端口并重复检查。独立开发站点直接代理至 3001，无需该上游。

在已配置域名、证书与 HTTPS 监听的 `server` 块中加入：

```nginx
root /path/to/release/dist;
index index.html;
include /etc/nginx/snippets/goofish-security-headers.conf;
include /etc/nginx/snippets/goofish-server-hardening.conf;
include /etc/nginx/snippets/goofish-api-production.conf;
include /etc/nginx/snippets/goofish-static-files.conf;
```

只选择一个 API 片段，合并已有同路径 `location`，避免重复定义。API 端口须与后端 `PORT` 一致；这里的独立开发站点 3001 与 Vite 本地代理默认的 3000 是两套配置。

`/api/cultivation-plan` 的应用总预算为 80 秒，包含快照、准备、计算与返回前记录。超时返回 `504 cultivation_timeout`，可稍后重试。该路径在开发和生产片段中继承通用 API 限流与请求体上限，单独使用 85 秒代理读空闲期限，浏览器总期限为 90 秒。额外代理也需允许这段等待。其他 API 保持 60 秒读空闲期限。

公开内容图片上传的 API 片段已有 2 MB 上限，其他 API 按各自配置限制。不要用一个全局大上限替代各路径的限制。AI 流式响应需要保留 `proxy_buffering off`。

## 生效与检查

安全响应头片段仅用于 HTTPS，不能加入 HTTP 跳转块。HSTS 包含 `includeSubDomains`，启用前确认所有子域支持 HTTPS。静态片段在设置缓存头的 `location` 中再次引入安全头，避免 `add_header` 继承规则使其丢失。

```sh
sudo nginx -t
sudo systemctl reload nginx
```

仅在配置检查成功后重载。核对：

- 首页和 API 能访问，`/api/health/ready` 返回预期构建及数据库状态。
- `/v2` 等页面刷新仍能打开；不存在的 `/assets/` 文件返回 404。
- HTML、资源与 API 的响应头符合配置，静态文件缓存没有隐藏新入口更新。
- 代理传递的客户端地址与 `TRUSTED_PROXY_ADDRESSES` 配置一致；API 没有暴露公网监听。

源码中的安全基线检查是 `node scripts/check-http-security-baseline.mjs`；实际证书、配置加载及公网响应仍需在目标主机验收。
