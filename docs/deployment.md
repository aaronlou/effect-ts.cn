# 部署指南（effect-ts.cn）

> 目标：把静态站点公开发布出去；后端（社区功能）可选、可后置。
> 本仓库当前状态：**站点可独立公开发布**（内容 + 搜索 + RSS + llms.txt 均为构建期产物，不依赖后端）。

## 1. 架构

| 部分 | 形态 | 是否必需 |
| --- | --- | --- |
| `apps/site` | Astro 静态站点（构建产物 `apps/site/dist`） | 必需 |
| `apps/api` | Effect HTTP 服务（问答/身份等社区功能） | 可选（社区功能上线时再部署） |
| PostgreSQL | `apps/api` 的持久化 | 随 API |

站点在构建期生成全部页面（含未翻译占位页）、`/search-index.json`、`/rss.xml`、`/llms.txt`、`sitemap-index.xml`，
因此**静态托管即可获得完整体验**。

> **AI 能力也是降级而不是消失**：没有部署 API 时，⌘K 搜索与 `/ask`、`/debug` 会在浏览器里
> 直接用构建期索引 `/search-index.json` 做中文检索（明确标注"未连接问答服务"，
> 只给页面级候选与摘录，不给引用与拒答判定）。CI 里有静态检索门禁
> （`packages/knowledge/scripts/check-static-search.ts`）保证这份产物本身答得对、不硬凑。

## 2. 部署站点

### 构建

```bash
# 环境要求：Node ≥ 22、pnpm 11（packageManager 字段已固定版本）
pnpm install --frozen-lockfile
pnpm build            # contracts 编译 + api typecheck + astro 构建
# 产物目录：apps/site/dist
```

### 托管建议（任选其一）

| 平台 | 关键配置 |
| --- | --- |
| Cloudflare Pages | Build: `pnpm build`；Output: `apps/site/dist`；Node 22 |
| Vercel | 同上；Root 设为仓库根，Output Directory 覆盖为 `apps/site/dist` |
| Netlify | Build: `pnpm build`；Publish: `apps/site/dist` |
| 自有 Nginx / 对象存储 + CDN | 上传 `apps/site/dist` 静态文件即可 |

站点 URL 在 `apps/site/astro.config.mjs` 的 `site` 字段（当前 `https://effect-ts.cn`）——
换成正式域名后，canonical / sitemap / RSS 会自动使用它。

### 域名

`effect-ts.cn` 按托管商提示配置 DNS（通常 A/CNAME），HTTPS 由托管商自动签发。

## 3. 部署 API（可选）

```bash
# 参考 Dockerfile（本仓库提供：apps/api/Dockerfile）
docker build -f apps/api/Dockerfile -t ecn-api .
docker run -p 8787:8787 \
  -e API_PORT=8787 \
  -e DATABASE_URL='postgresql://user:pass@host:5432/effect_ts_cn' \
  ecn-api
```

| 环境变量 | 说明 |
| --- | --- |
| `API_PORT` | 监听端口（默认 8787，容器内固定监听 0.0.0.0） |
| `DATABASE_URL` | Postgres 连接串；**未设置（含留空/空白）时**使用进程内 InMemory 仓储（仅适合本地开发，重启即清空）。设置后启动时自动应用 `apps/api/migrations/` 下的迁移 |
| `ASK_RATE_LIMIT_PER_MINUTE` | 问答接口每分钟配额（默认 20）；**提问接口同样受此配额限制**（同一个值，独立计数桶） |
| `TRUST_PROXY_HEADERS` | 是否信任反代写入的 `X-Real-IP` / `X-Forwarded-For`（默认 `true`）。**限流 key 取自该头**：生产由同编排的 nginx 反代并覆盖 `X-Real-IP`，保持 `true`；若把 API 直接暴露到公网，必须设为 `false`，否则客户端可伪造地址绕过限流 |
| `DEEPSEEK_API_KEY` | 可选：**一条配置启用 DeepSeek**（默认 `https://api.deepseek.com` + `deepseek-chat`）。见 §3.5 |
| `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` / `LLM_TIMEOUT_MS` | 可选：任意 OpenAI 兼容服务（OpenAI / Ollama / vLLM / 自建网关）。**都不配则使用 extractive 模式**（无模型、零成本、答案完全由检索结果合成） |
| `DEEPSEEK_BASE_URL` / `DEEPSEEK_MODEL` | 可选：覆盖 DeepSeek 默认地址/模型（走代理时用） |
| `GLOSSARY_PATH` | 可选：术语黑名单路径（默认自动查找仓库内 `docs/glossary.json`） |

- 健康检查：`GET /api/health`；OpenAPI：`GET /openapi.json`
- 数据库表由**启动时自动应用迁移**创建：SQL 在 `apps/api/migrations/`（如 `qna/0001_init.sql`），
  记账表 `_migrations`，先迁移再监听 —— 迁移失败进程直接启动失败（见 `apps/api/migrations/README.md`）。
  改结构请新增迁移文件，**不要**手改已提交的编号。
- 站点与 API 同域时反向代理 `/api/*` 到该服务即可（本地开发已由 Astro dev proxy 处理）。
  **部署时请务必代理 `/api`**：站点的「问这一页 / 问文档 / 报错诊断」与首页后端状态徽章都依赖它；
  未代理时站点内容浏览完全正常，问答面板会**降级**为浏览器内检索（明确标注"未连接问答服务"），
  右下角常驻 Agent 胶囊也会显示"本地检索"。
- 问答侧还会用到：`/api/knowledge/stats`（模式、模型名与语料规模，面板据此显示"检索合成 / 模型润色（deepseek-chat）"）。

### 3.5 接入 DeepSeek（可选，10 秒）

```bash
cp .env.example .env      # API 启动时按固定顺序加载（见下方"查找顺序"）
# 编辑 .env：DEEPSEEK_API_KEY=sk-...（https://platform.deepseek.com/api_keys）
pnpm --filter @ecn/api llm:check          # ← 一条命令验证真的接上了
```

**`.env` 查找顺序**（先命中者生效；命令行 / 容器注入的环境变量永远优先）：
`apps/api/.env.local` → `apps/api/.env` → 仓库根 `.env.local` → 仓库根 `.env`。
`pnpm dev` 已把后四个文件加入 watch：改完 Key 会自动重启 API，不用手动重启。

`llm:check` 会打印**配置来源**与**决策结果**（提供方 / 模型 / 地址 / 超时 / Key 长度），并用真实模型跑一次
"问答 + 报错诊断"，同时验证三条不变量仍然成立：

1. **引用只来自检索** —— 模型拿不到 URL 的构造权，提示词里也禁止它输出链接；
2. **拒答不进入模型** —— 站内没有依据时直接说"不知道"，不会得到一段流畅的臆测；
3. **术语门禁仍然生效** —— 模型输出命中黑名单（如把 Layer 译成"图层"）即回退 extractive。

其它可选项：`DEEPSEEK_MODEL=deepseek-reasoner`（推理模型，更慢更贵，超时会自动放大到 120s；
该模型不接受 `temperature`，代码会自动省略）；或 `LLM_BASE_URL`/`LLM_API_KEY` 接任意
OpenAI 兼容服务（含本地 Ollama：`LLM_BASE_URL=http://127.0.0.1:11434/v1`、`LLM_API_KEY=ollama`）。

> 模型只做"润色/诊断"：**证据由检索层给出**。因此换模型、去掉模型（或 Key 失效）
> 都不会让答案失去可溯源性 —— 只会从"模型润色"退回"检索合成"。

> ⚠️ `apps/api/Dockerfile` 为参考实现，**未在本机验证**（当前环境 Docker daemon 未运行）。
> 首次部署时请本地 `docker build` 跑一遍再上生产。

### 3.6 用 Docker 部署（一台服务器全包）

仓库里现在有三个 Docker 相关文件，**全部在 CI 里构建并冒烟**（`ci.yml` 的 `docker` job）：

| 文件 | 作用 |
| --- | --- |
| `apps/api/Dockerfile` | API 镜像（Node 22 + pnpm + tsx 直跑 TS；含 contracts/knowledge/术语表） |
| `apps/site/Dockerfile` | 站点镜像（多阶段：pnpm 构建 → Nginx 托管 `dist`） |
| `apps/site/nginx.conf` | Nginx 配置：静态托管 + `/_astro` 长缓存 + `/api/` 反代到 `api:8787` |
| `infra/docker-compose.prod.yml` | 生产编排：`web` + `api` + `db`（Postgres，仅内网） |

```bash
# 在仓库根目录
cp .env.example .env      # 填 DEEPSEEK_API_KEY（留空 = extractive 模式，零成本可跑）
docker compose -f infra/docker-compose.prod.yml up -d --build
docker compose -f infra/docker-compose.prod.yml ps
curl -s localhost:8080/api/health          # 经站点容器反代 → API
open http://localhost:8080/                # 站点（默认端口可用 WEB_PORT 覆盖）
```

**两种形态，按需选**：

1. **静态站 + API 容器**（推荐，最省）：站点继续用静态托管（Cloudflare Pages / 对象存储 + CDN / Nginx），
   只把 API 跑成容器，并在托管侧把 `/api/*` 反代到它。改动最小、CDN 收益最大。
2. **全 Docker Compose**（上面这条命令）：适合"一台 VPS 全包"，站点容器自带 Nginx 与反代，无需额外配置。

**上线注意**：

- 数据库端口**不对外暴露**（compose 里只有 `expose`，没有 `ports`）；备份用
  `docker compose -f infra/docker-compose.prod.yml exec db pg_dump -U effect effect_ts_cn > backup.sql`。
- 站点容器依赖同名服务 `api`（Nginx 里写的是 `proxy_pass http://api:8787`）；若改成别的主机，改 `apps/site/nginx.conf`。
- HTTPS：单机场景建议在前面再放一层 Caddy/Nginx 或云负载均衡；compose 本身只暴露 HTTP。
- 回滚：镜像带 `:latest` 标签，同时打 `:<commit>` 标签，回滚就是换标签重启。

### 3.6.1 推荐做法：服务器只拉镜像，不 clone 也不构建

**这是 effect-ts.cn 的生产实际用法**，理由是踩过的三个坑：

1. 服务器到 GitHub 的 **git 通道不稳定**（`HTTP/2 stream 1 was not closed cleanly`，仓库只有 3 MB 也会中断）；
2. 服务器上跑 `pnpm install` + `astro build` 要几百 MB 依赖和 2–4 GB 空闲内存；
3. **开发机是 arm64、生产是 x86_64**，本地 `docker save` 过去的镜像架构不对，容器会 `exec format error`
   （`docker images` 里显示的大小也会差好几倍，因为那是构建缓存口径）。

所以：**镜像由 CI 构建**（runner 本身是 amd64，天然同架构），推到 GHCR，服务器只 `pull`。

```bash
# 1) 推一次 main —— ci.yml 的 docker job 会自动构建 amd64 镜像并推送：
#    ghcr.io/<owner>/<repo>/api:latest  + :<commit>
#    ghcr.io/<owner>/<repo>/site:latest + :<commit>
# 2) 服务器上（只需 compose 文件 + .env，无需仓库源码）：
cd /home/siyuanlou/effect-ts.cn
docker compose -f docker-compose.prod.yml pull
docker compose -f docker-compose.prod.yml up -d
```

`.env` 里指过去即可（不设则用本地构建的标签，开发机照常 `--build`）：

```bash
API_IMAGE=ghcr.io/aaronlou/effect-ts.cn/api:latest
WEB_IMAGE=ghcr.io/aaronlou/effect-ts.cn/site:latest
```

首次需要一次 `docker login ghcr.io -u <你的GitHub用户名>`（密码填 **PAT**，勾 `read:packages`）；
若把 package 设为 public 则可跳过登录。本仓库的 package 是 **private**，服务器上已有 `ghcr.io` 凭据。

更新流程就是上面两条命令；回滚把 `:latest` 换成 `:<commit>` 再 `up -d`。
架构确认：`docker image inspect <镜像> --format '{{.Architecture}}'` 应为 `amd64`。

### 3.7 端口冲突与 HTTPS（服务器上已有其它站点）

绝大多数情况是：**服务器上已经有一套 Caddy/Nginx 占着 80/443**，你不能再起一个抢端口的服务。
本仓库的编排就是按这个前提设计的，三条纪律：

| 服务 | 端口策略 |
| --- | --- |
| `db` | 只 `expose 5432`，**不发布到宿主**（外网与其它容器都碰不到） |
| `api` | 只 `expose 8787`，**不发布到宿主** |
| `web` | 只绑 **`127.0.0.1:${WEB_PORT:-18080}`**（回环，不公网可达），把 80/443 留给现有反向代理 |

上线前先做端口体检：

```bash
pnpm docker:ports        # 列出：宿主监听端口+进程、docker 已发布端口、候选端口是否空闲
# 若 18080 也被占用：在 .env 里改 WEB_PORT=18081 再 up
```

#### 用 Caddy 提供 HTTPS

**接法 A（最常见）：Caddy 跑在宿主机**，把域名指到我们的回环端口。在现有 `Caddyfile` 里加：

```caddyfile
effect-ts.cn, www.effect-ts.cn {
    encode zstd gzip
    reverse_proxy 127.0.0.1:18080
}
```

Caddy 会自动申请并续期证书（前提：80/443 由它监听、域名已解析到本机）。
完整片段（含"只验收不接域名"的自签方案）在 **`infra/Caddyfile.effect-ts.cn`**。

**接法 A2：443 被现有 Nginx 占用**（老服务器常见）。同样**不要**新起一个 Nginx 去抢 443，
而是把新域名作为 `server_name` 加进现有 Nginx —— 完整配置见 **`infra/nginx-effect-ts.cn.conf`**：

```nginx
server {
    listen 443 ssl;
    http2 on;
    server_name effect-ts.cn www.effect-ts.cn;   # ← 与现有站点共用 443，靠 server_name 分流
    ssl_certificate     /etc/letsencrypt/live/effect-ts.cn/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/effect-ts.cn/privkey.pem;
    location / { proxy_pass http://127.0.0.1:18080; proxy_set_header Host $host; }
}
```

证书用 certbot：`certbot --nginx -d effect-ts.cn -d www.effect-ts.cn`（或 `certonly --webroot`）。

#### 为什么"443 已被占用"不等于"不能部署"

端口是**进程独占**的，但**域名不是**：反向代理在 TLS 握手时按 SNI、在 HTTP 层按 `Host` 分流，
一个 443 可以服务任意多个站点，每个站点有自己的证书与上游。本机实测（同一端口两个域名）：

```
# 同一个 Caddy 监听一个端口，两个站点块
old.localhost   → 我是服务器上原有的另一个站点（old.localhost）
effect-ts.cn    → HTTP 200  <title>首页 · Effect 中文社区
effect-ts.cn/api/health → HTTP 200
Caddy 日志（按域名分别签发证书）：
  "identifier":"effect-ts.cn"
  "identifier":"old.localhost"
证书 SAN：DNS:effect-ts.cn      ← 证书是"按域名"的，不是"按端口"的
```

**所以：现有站点继续用 443，我们的新站点也走同一个 443，互不影响。**

**同机多站点注意事项**

1. **不要**再起第二个监听 80/443 的进程（会 `address already in use`）；只改现有反向代理的配置。
2. **DNS 先指对**：`A/AAAA effect-ts.cn → 服务器 IP`，否则证书签不下来（HTTP-01/TLS-ALPN 都会失败）。
3. 注意现有配置里的 **default_server / catch-all**：若其它站点是默认服务器，先确认我们的 `server_name` 块已加载，
   且请求确实命中它（`curl -sI https://effect-ts.cn` 看返回的是不是我们的内容）。
4. **HSTS 是按主机生效**的，别的站点开 `includeSubDomains` 不会波及 `effect-ts.cn`；但如果你给本站也开 HSTS，
   务必先确认 HTTPS 正常。
5. 资源与安全隔离：同机多站点共享 CPU/内存。我们这套很轻（Nginx 静态 + Node API + Postgres），
   但 Postgres 与其它项目的数据库要**不同库名/口令**，容器名用 `ecn-` 前缀（已默认），回环端口各自错开。
6. 自测顺序：`curl -s http://127.0.0.1:18080/api/health`（绕过反代，验证容器）→
   `curl -sI https://effect-ts.cn`（验证反代与证书）→ 浏览器打开站点点一次 AI 问答（验证 `/api` 链路）。

**接法 B：Caddy 也跑在 Docker 里**（另一个 compose）——容器间直连，**零宿主端口**：

```bash
docker network create caddy          # 已存在会报错，忽略
# 在 caddy 的 compose 里给 caddy 服务加 networks: [caddy]
pnpm docker:up:caddy                 # = base compose + infra/docker-compose.caddy-network.yml
```

```caddyfile
effect-ts.cn {
    encode zstd gzip
    reverse_proxy ecn-web:80
}
```

**这套链路是实测过的**（本机 Docker，`tls internal` + 非 80/443 端口以避免影响其它站点）：

```
ecn-web  127.0.0.1:18080->80/tcp     ← 只回环
ecn-api  8787/tcp                    ← 无宿主端口
ecn-db   5432/tcp                    ← 无宿主端口
curl -k https://localhost:8443/            → 200（Caddy → ecn-web:80 → 静态页）
curl -k https://localhost:8443/api/health  → 200（→ ecn-web 反代 → api → Postgres）
Caddy 日志：certificate obtained successfully（identifier=localhost）
```

**其它注意事项**

- 若 80/443 被**现有 Nginx** 占用而你想迁到 Caddy：先让 Caddy 用 `tls internal` 或高位端口跑通链路，
  再择机切换监听端口，避免域名中断。
- 同一台机器上多个 compose 项目要设不同 `container_name` 前缀（本项目用 `ecn-`）与不同 `WEB_PORT`。
- 防火墙只需放行 80/443（给 Caddy）；`18080` 是回环，不必放行。

### 3.8 境外服务器（Google Cloud）—— 当前生产环境

**为什么换境外**：`effect-ts.cn` 在境内云上会被**按 Host/SNI 拦截未备案域名**（实测火山引擎返回
`302 → https://webblock.volcengine.com`，`Server: Suzaku`），这是行政前置条件，跟技术实现无关。
换到境外后这个前置条件直接消失，Caddy 的 HTTP-01 挑战一次通过。

**当前实例**：GCP `us-central1-a` / Debian 13 / 2 vCPU / 1.9 GB 内存 / 9.7 GB 磁盘。
技术栈与 §3.6 完全一致（web 绑回环 18080，api/db 不发布端口），**只有反向代理从"接进现有 Caddy"
变成"Caddy 独占 80/443"**。

#### GCP 上踩到的四个坑（按顺序）

1. **默认的 `allow-http` / `allow-https` 规则是靠「目标标签」生效的**。
   规则看着存在，但如果实例的标签是空的（新建实例默认如此），**一条都不匹配** ——
   表现是 `nc -z` 超时（不是拒绝），很容易误判成"服务没起来"。诊断：
   ```bash
   # 实例上取出真实标签与网络
   curl -s -H "Metadata-Flavor: Google" \
     http://metadata.google.internal/computeMetadata/v1/instance/tags
   # 修法：打上 GCP 的标准标签，直接复用已有规则
   gcloud compute instances add-tags <实例名> --zone=<区域> --tags=http-server,https-server
   ```
   > 判据：**超时 = 防火墙丢包；拒绝 = 防火墙放行但没监听**。这个区分能省很多时间。

2. **Caddy 的日志目录权限**。`/var/log/caddy` 若是 root 建的，`caddy` 用户写不进去，
   reload 会报 `open /var/log/caddy/xxx.log: permission denied` 而**整体失败**（旧配置继续跑）。
   装完 Caddy 记得 `chown -R caddy:caddy /var/log/caddy`。

3. **磁盘小 ⇒ 必须配 Docker 日志轮转**。默认 `json-file` 驱动不封顶，长期跑会把磁盘写满：
   ```json
   // /etc/docker/daemon.json
   { "log-driver": "json-file", "log-opts": { "max-size": "10m", "max-file": "3" } }
   ```

4. **GHCR 的包设成 public 后，服务器不需要任何凭据**（连 `docker login` 都不用）。
   验证方式是不带凭据申请匿名 token：
   ```bash
   curl -s "https://ghcr.io/token?scope=repository:<owner>/<repo>/site:pull&service=ghcr.io"
   # 返回 token 且 manifest 200 ⇒ 公开包
   ```
   这是最省事的形态：服务器上没有需要轮换的秘密。

#### 上线顺序（避免白烧 Let's Encrypt 的失败配额）

```bash
# 1) 容器先跑在回环上（此时对外零影响，也完全不涉及证书）
cd ~/effect-ts.cn && docker compose -f docker-compose.prod.yml up -d
curl -s localhost:18080/api/health

# 2) 确认 DNS 已指向本机、且 80 端口从外网可达（两步都要，缺一不可）
dig +short effect-ts.cn A
curl -s -o /dev/null -w '%{http_code}\n' http://<本机公网IP>/

# 3) 最后才启动 Caddy 去签证书
sudo cp Caddyfile /etc/caddy/Caddyfile
sudo caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
sudo systemctl reload caddy && sudo journalctl -u caddy -f | grep -i "certificate obtained"
```

签发成功的日志长这样（`effect-ts.cn` 与 `www` 各一张证书）：

```
"served key authentication","identifier":"effect-ts.cn","challenge":"http-01"
"certificate obtained successfully","identifier":"effect-ts.cn","issuer":"acme-v02.api.letsencrypt.org-directory"
```

#### 改了 `.env` 之后**必须重建容器**（最容易踩的一个）

`docker compose up -d` 只在**配置哈希变化**时才重建容器。改 `.env` 里的值属于配置变化，
所以 `up -d` 会重建；但如果只 `docker compose restart`，容器会**带着旧环境变量**继续跑 ——
现象就是"我明明配了 Key，站点还是 extractive 模式"。

```bash
# 正确做法
docker compose -f docker-compose.prod.yml up -d        # 需要 recreate 才载入新环境变量
# 自查：容器里拿到的值 vs .env 里的值
docker exec ecn-api sh -lc 'printf %s "$DEEPSEEK_API_KEY" | wc -c'   # 应与 .env 里长度一致
curl -s localhost:18080/api/knowledge/stats | grep -o '"llmEnabled":[a-z]*'
```

页面上也有直接判据：问答面板头部会显示 **「检索合成」**（extractive）或
**「模型润色（<模型名>）」**（已接入模型）。

#### 关于模型名

DeepSeek 当前的模型列表是 `deepseek-flash` / `deepseek-v4-pro`；代码里的默认值
`deepseek-chat` 与 `deepseek-reasoner` **实测仍然可用**（是仍在生效的别名），
所以不配 `DEEPSEEK_MODEL` 也不会踩空。想换模型就在 `.env` 里写 `DEEPSEEK_MODEL=<名字>` 再 `up -d`。

#### 已知的当前状态

- **AI 走 extractive 模式**（`DEEPSEEK_API_KEY` 留空）：检索合成 + 引用 + 拒答都正常，
  但**依赖模型的能力没激活** —— 白话提问的改写（"怎么让两件事同时跑？"→ Fiber / 并发）
  与多轮追问的指代消解都需要模型。实测这个问句在 extractive 下会**拒答**，
  这是诚实行为（没有依据就不编），不是故障。填上 Key 后 `docker compose up -d` 即生效。

### 3.9 成本闸门：公开发布后怎么不被打爆

公开站点最大的**财务**风险不是被攻击，而是"被正常地大量使用"：一次提问在开着模型时会触发
最多 4 次调用（追问改写 → 白话扩展 → 候选重排 → 答案润色），而每分钟限流只管突发、不管总量
（20 次/分 = 单来源每天最多 28,800 次）。

#### 实测成本（不是估算）

用线上真实提示词形态对 DeepSeek 实测：

| 调用 | prompt | completion | 合计 |
| --- | --- | --- | --- |
| 答案润色 | 303 | 190 | **493 token** |
| 候选重排 | 264 | 60 | **324 token** |

即**一次带模型的问答约 800~1300 token**（追问改写只在多轮时发生；白话扩展只在首次检索偏弱时发生）。

#### 四道闸门（从外到内）

| 闸门 | 默认值 | 作用 |
| --- | --- | --- |
| **每日 token 预算**（`LLM_DAILY_TOKEN_BUDGET`） | 2,000,000 | **硬止损**：达到即停止调用模型，问答降级为检索合成 |
| 单来源每日提问上限（`ASK_DAILY_LIMIT_PER_IP`） | 80 | 防止一个来源把全局预算吃光 |
| 单来源每分钟限流（`ASK_RATE_LIMIT_PER_MINUTE`） | 20 | 防突发 |
| 答案缓存 | 2000 条 / 24 小时 | 命中即**零 token**（文档问答重复率极高） |

**为什么闸门必须在 API 这一侧**：我们握着唯一通向 Key 的出口。平台侧的额度/告警只能事后
告诉你花了多少，而站点无人看管时被打量，损失是实时的。闸门放在自己的调用路径上，才能在
超预算的**那一刻**停止花钱。

**超预算不等于站点挂掉**：所有模型调用短路返回"不采用模型输出"，问答自动退回
extractive —— 引用、拒答、检索全都照常，只是不再有模型润色。宁可朴素，不可下线。

#### 怎么看花了多少

```bash
curl -s https://effect-ts.cn/api/knowledge/stats | python3 -m json.tool
```

```json
{
  "llmEnabled": true,
  "llmModel": "deepseek-flash",
  "llmBudget": {
    "used": 128493,
    "limit": 2000000,
    "remaining": 1871507,
    "exhausted": false,
    "resetAt": "2026-09-13T00:00:00.000Z"
  }
}
```

- `remaining === -1` 表示**未设上限**；
- `exhausted: true` 时问答面板会显示「检索合成（今日模型额度已用完）」——
  如实告诉用户为什么没有模型润色，而不是让人以为站点坏了；
- 预算按 **UTC 日**重置（重置点必须可预期，运维要知道几点恢复）。

#### 还想更省

- **调小 `LLM_DAILY_TOKEN_BUDGET`**：例如 20 万 ≈ 每天 150~250 次带模型的问答；
  超出部分自动走 extractive，站点仍完全可用（引用与拒答都还在）。
- **只在需要时开模型**：留空 `DEEPSEEK_API_KEY` 就是纯 extractive 模式，零成本。
- **答案缓存 TTL 已经拉到 24 小时**：这是文档问答最省的一刀，不建议调小。

### 3.10 变现与访问统计

#### 广告（Google AdSense）：**默认关闭**，且要先想清楚

开关只有一个地方：`apps/site/src/data/monetization.ts`。
关闭时**不加载任何第三方脚本、不留空白、`ads.txt` 返回 404**。

必须先知道的三个事实：

1. **AdSense 对大陆访客基本无效**。Google 的广告域名在大陆不可达，广告不渲染 ⇒
   没有曝光 ⇒ 没有收益，只在版面上留一块空白。能产生收益的是境外访客，
   而这个站的受众大部分在大陆。
2. **开发者是广告拦截率最高的人群**，而文档站塞广告会同时伤到
   "这是个可信的中文文档站"这件事本身。
3. 未获批准前加载脚本只会拖慢首屏。

所以建议：**先申请，批准后再打开**；打开前先想清楚是否值得。

版面纪律（写在 `AdSlot.astro` 里，改之前请先读那段注释）：

- **绝不插进正文中间**：只在文章**末尾**与列表页底部 —— 读者读完想找下一步时广告才出现；
- **必须预留高度**（`min-height`）：否则广告加载完会把正文顶下去，这是 CLS，最伤体验的一项；
- **明示"广告"**：不标出来、伪装成内容或推荐位，是文档站失去信任最快的方式；
- 工具页（`/ask`、`/debug`）与 404 **不放广告**。

`ads.txt` 由 `src/pages/ads.txt.ts` **按配置生成**，不是静态文件：写错发布商 ID 比没有这个文件
更糟（买方会据此拒绝出价），所以没配置时输出**空文件**（Astro 静态产出会把响应体落成文件，
线上表现为 `200 + 0 字节`；空 `ads.txt` 等价于"未声明任何授权卖方"，合法且诚实）。

非个性化广告：脚本会带上 `npa=1`。但**权威配置在 AdSense 后台的「隐私权和消息」**
（向 EEA/英国访客展示同意征询）；只靠 URL 参数不算完成合规。隐私政策见 `/privacy/`。

#### 访问统计：**不要用 Google Analytics**

本站访客以大陆为主，而 GA 的域名在大陆不可达 —— 用它只会**系统性低估真正的受众**，
得到一份方向错误的报表。所以走两条自建路径：

**① 服务端日志报表（零新增组件，推荐先上这个）**

```bash
pnpm traffic:prod          # ★ 读**生产**日志（自动 ssh 到服务器）—— 平时看这个
pnpm traffic:prod 7d       # 最近 7 天
node scripts/traffic-report.mjs < logs.json    # 从文件读
pnpm traffic --json                            # 机器可读
```

**⚠️ 两个必须知道的坑。**

**其一：容器日志每次部署都会清零。** `docker compose up -d` 会重建站点容器，而 `docker logs`
读的是容器的 json-file 日志 —— **重建即清零**。实测：一次部署之后"最近 24 小时"从 2105 条缩到 12 条，
看起来像没人访问，其实只是日志没了。

所以**访问记录的权威来源是宿主上的 Caddy 日志**（`/var/log/caddy/effect-ts.cn.log`，
Caddy 是宿主服务、不随容器重建、自带轮转）。`pnpm traffic:prod` 读的就是它。
nginx 的 stdout 日志仍然有用，但只用于调试反代链路。

> 顺带一个更隐蔽的坑：**仓库里的 Caddyfile 一度落后于服务器** —— 线上多了访问日志块与安全响应头。
> 照仓库里的版本重新部署会**静默丢掉这两块**。已同步，并在文件头写明"改完要同步到服务器"。

**其二：`docker logs ecn-web` 读到的是「哪台机器上的」那个容器。**

生产站点在 GCP 上，日志在那边容器的 stdout 里；而本机可能也跑着同名的 `ecn-web`
（本地 Docker 复现栈）。于是本地执行 `docker logs ecn-web` 会**安静地**给你本地的日志 ——
数字看起来正常，但完全不是线上的。`pnpm traffic:prod` 就是为了分流这件事而存在的
（它用 `ECN_SSH_HOST` / `ECN_SSH_KEY` / `ECN_SSH_KNOWN_HOSTS` 三个变量，都可覆盖）。

报表里几类流量已经分开计数，看的时候注意区分：

| 类别 | 说明 |
| --- | --- |
| **漏洞扫描尝试** | 找 `/.env`、`/.git/config`、`phpmyadmin` 的。公开站点被扫是常态，**关键是确认这些路径都 404**（已逐条验证过） |
| **健康检查/探针** | `/api/health`，以及**服务器本机的 `Wget` 轮询**（这类请求 `ip` 字段为空 —— 因为它没经过 Caddy，是从 localhost 直接打容器的） |
| **AI 接口调用** | 单独列出，**直接对应 token 成本**；且**先记账再过滤** —— Agent 用 curl 调也是花钱的 |

`ip` 为空是一个有用的信号：**它说明这次请求没经过 Caddy**（Caddy 才会设置 `X-Real-IP`），
所以来源是宿主或容器内网，不是互联网访客。

报表包含：请求总数、人类/爬虫/健康检查拆分、独立来源 IP、页面浏览 Top、状态码、
站外来源、**AI 接口调用次数（直接对应 token 成本）**、慢请求。

日志是**结构化 JSON**（`apps/site/nginx.conf` 的 `ecn_json`）。为什么必须自定义格式：
默认 combined 格式里，生产链路是 `Caddy(宿主) → 127.0.0.1:18080(容器)`，
nginx 看到的对端永远是回环地址 —— **日志里所有访客都是 `127.0.0.1`，独立访客数无从谈起**。
现在记的是 Caddy 设置的 `X-Real-IP`。这一点换任何反代方案都要检查。

**② 自建仪表盘（Umami，可选）**

要 UI 而不是命令行报表时再上（多一个容器 + 一个库 + 一条反代路由）：

```bash
# 只需一次：建独立库（initdb 脚本只在全新数据卷时执行，存量部署要手动建）
docker compose -f infra/docker-compose.prod.yml exec db \
  psql -U effect -d effect_ts_cn -c 'CREATE DATABASE umami'
# 启动（profile 门控，默认不跑）
UMAMI_APP_SECRET=$(openssl rand -hex 32) \
  docker compose -f infra/docker-compose.prod.yml --profile analytics up -d
```

然后：去 Umami 后台建站点 → 把 `websiteId` 填进 `apps/site/src/data/monetization.ts` →
把 `analytics.enabled` 改成 `true` → 重新构建部署。
它与站点**同源**挂在 `/stats/`（Caddy 的 `handle_path`），同源是刻意的：
跨域脚本在大陆更容易被拦，而自建的整个意义就是不受封锁影响。

### 3.11 报错百科：为什么它需要一条导出链路

报错百科的条目是**运行时增长**的（存在 Postgres 的 `error_entries` 表里，由 `/debug` 的每次诊断沉淀），
但站点是静态的。如果只靠客户端拉取，条目就**永远进不了静态 HTML** ——
而**人们是拿报错去搜索的**，搜不到等于这个功能的价值少掉一半。

所以有一条和生态榜同构的链路：

```
Postgres（运行时条目）
   │  pnpm errors:export   ← 走 HTTP 接口，不直连数据库（本机也能导出生产数据）
   ▼
apps/site/src/data/errors.json（提交进仓库的快照）
   │  pnpm build
   ▼
/errors/（索引） + /errors/<signature>/（每条一个静态页）
```

**两条纪律写进了脚本本身**：

1. **导出绝不会清空已有快照**：接口挂了、或返回 0 条而现有快照非空时，**拒绝写入并以非 0 退出** ——
   否则一次网络抖动就会把已经积累的百科从站点上抹掉（那是不可恢复的）。
2. **空结果要人来判断**：确实要清空时手动编辑那个文件，别让脚本替你决定。

索引页同时保留一次客户端拉取：接口里若有**快照之后新记录**的条目，会追加进列表并标注
「快照后新增」。这样既有 SEO（静态 HTML 里已有全部条目），新条目也不用等到下次导出才可见。

更新频率建议：**条目积累到有意义的量再导出**（比如每有新条目或每周一次），
因为每次导出都会产生一个提交。导出后照常走 CI 与部署流程。

```bash
pnpm errors:export     # 从 https://effect-ts.cn 导出快照
pnpm errors:check      # 离线校验（CI 每次 push 跑的就是这条）
git add apps/site/src/data/errors.json && git commit -m "content(errors): 更新报错百科快照"
```

### 3.12 搜索引擎收录：IndexNow 与"主机 Caddy 日志"这份体检数据

站点的收录状况**只能从宿主 Caddy 访问日志读**（`bash scripts/traffic-prod.sh` 的同一份数据），
搜索引擎自己的界面既查不全也不可信。2026-09-15 用那份日志做的一次体检：

| 爬虫 | 命中 | 唯一 URL | 状态码分布 | 首访 |
| --- | --- | --- | --- | --- |
| Googlebot | 299 | 245 | 294×200 | 09-13 |
| GoogleOther | 733 | 323 | 593×200 | 09-13 |
| GPTBot | 701 | 307 | 533×200 | 09-12 |
| MJ12bot | 293 | — | — | 09-13 |
| Applebot | 42 | 18 | 40×200 | 09-13 |
| Baiduspider | 21 | 13 | 19×200 | 09-14 |
| DuckDuckBot | 6 | 2 | — | 09-13 |
| OAI-SearchBot | 8 | 1（只读 robots.txt） | 6×200 | 09-12 |
| **Bingbot** | **0** | — | — | **从未** |

两条结论：

1. **Google 与 AI 抓取这条线是通的**：Googlebot 已把整站（245 URL / 共 260 页）抓完且几乎全是 200；
   GPTBot 抓了 307 个唯一 URL。也就是说"内容被机器读到"这件事**不需要再做什么**，剩下的是排名权重与时间。
2. **Bing 一次都没来过** —— 而 DuckDuckGo 与 ChatGPT 的联网检索都在用 Bing 索引。
   原因是**从来没向任何搜索引擎提交过**，也没有外链。这是当时最大的一个空洞。

#### 用 IndexNow 主动告知 Bing

IndexNow 是**唯一不需要注册账号**的提交渠道：在站点根目录放一个 `<key>.txt`（内容就是 key）
即完成归属证明，然后 POST 一批 URL。参与方包括 Bing / Yandex / Seznam / Naver。

```bash
# key 只有一份事实来源：apps/site/public/<key>.txt（文件名 = 内容）
pnpm indexnow --dry      # 只打印待提交的 URL（读 dist/sitemap-0.xml）
pnpm indexnow            # 真正提交
pnpm indexnow -- --url https://effect-ts.cn/errors/   # 只提交一条（用于验证链路）
```

**顺序不能反：先部署，再推送。** 搜索引擎收到通知会去抓 `https://<host>/<key>.txt` 验证归属，
key 文件还没上线就会被判 403。

状态码语义（`scripts/indexnow.mjs` 会翻译给人看）：200/202 成功；403 = key 文件没上线或内容不符；
422 = URL 不属于该 host。**200 只代表"收到了"，不代表"收录了"** —— 前者是通知，后者要等抓取与索引。

> **403 会瞬时出现，不要据此判断配置错了。** 首次提交时（key 文件上线约 10 分钟后）拿到 403，
> 而同一份 payload 几分钟后原样重放就是 200 —— 是对方的 key 校验还没传播，或缓存了一次
> "文件不存在"。脚本因此对 403/429/5xx 做了退避重试（5s → 20s → 60s）。

#### 只有维护者能做的两件事

自动化到此为止，剩下两件事必须由人注册账号完成，且**只做一次**：

1. **Google Search Console** / **Bing Webmaster Tools** 验证站点归属。
   验证用的 meta 标签位置已经留好：`apps/site/src/data/verification.ts` 的 `google` / `bing` 字段。
   有了它才能看到"已收录多少页 / 哪些查询带来了曝光"—— 这是唯一能回答
   "SEO 到底有没有效果"的数据源。
2. 提交 sitemap：`https://effect-ts.cn/sitemap-index.xml`。

### 3.13 后台访问报表（/admin/）

一个站主专用的仪表盘：<https://effect-ts.cn/admin/>

**三道防线，缺一不可：**
1. **不进导航** —— 全站没有任何链接指向它，只能靠记住地址进入；
2. **noindex + 不进 sitemap** —— 搜索引擎不会收录；
3. **接口要口令** —— 页面本身是静态的，数据全在 `/api/admin/traffic` 后面，
   没配 `ADMIN_TOKEN` 时该接口一律 401。

> 所以要清楚：**地址不是秘密，数据才是。** 猜到 `/admin/` 只会得到一个空壳。

口令在服务器的 `.env` 里（`grep ADMIN_TOKEN .env`）。**不配 = 后台关闭**，
这是刻意的默认 —— 一个"忘了配就等于公开"的管理接口是最典型的翻车方式。
报表只输出 IP 的**哈希前缀**，不含原始 IP（与 `/privacy` 的说法一致）。

#### 数据从哪来

**宿主 Caddy 日志**（compose 把 `/var/log/caddy` 只读挂进 api 容器）。
站点容器的 stdout 日志走 docker json-file 驱动，**容器一重建就清零**（每次部署都会），
只有宿主那份是持久的。api 容器以 root 运行，所以能读 `-rw------- caddy:caddy`。

**不落库**：日志本身就是数据库，按需读取 + 60 秒缓存。这样避开了采集服务、
offset 游标、轮转检测、去重一整套复杂度。

#### 口径（看数字前先看这段）

访客分**四类且互斥**：人类 / 收录型爬虫 / 漏洞扫描 / 探针，加起来等于总请求数。
混成笼统的"机器人"会让"站点变好了"和"被扫了"看起来一模一样。

★ **看「真实读者」而不是「独立访客」**：UA 分不出扫描器 —— 日志里大量请求伪装成
`Chrome/131`，只请求一条路径就走。真浏览器打开页面后**必然会拉 `/_astro/*.css|js`**，
所以「加载过静态资源的访客」才接近"有多少人在读"。
实测某 24 小时：独立访客 42，真实读者 **12**。

#### 踩过的坑：不要只看 referer 的域名就下结论

上线当天核对数据时发现，那 22 次 `www.google.com` 来源**全部来自同一个扫描器**：
UA 是 `Mozlila/5.0`（**Mozilla 的经典拼错**），请求 `//images/cache.php` 这类 PHP 漏洞路径，
referer 是伪造的。另一批 `www.baidu.com` 来源的 UA 是 `redroid12_arm64`
（Android 跑在容器里的自动化环境）。

**教训：referer 是客户端可控的，不能当作证据。** 判断一个来源是否真实，
必须同时看**请求路径**与 **UA** —— 真人会落在内容页、会拉静态资源；
扫描器只会打一条奇怪的路径。

## 4. 内容同步（自动化）

- `.github/workflows/ci.yml`：PR/push 跑内容门禁 + typecheck + test + build。
- `.github/workflows/upstream-sync.yml`：每日 03:00 UTC（也可 `workflow_dispatch` 手动触发）
  克隆官方内容仓库 → 生成上游快照 → 比对译文是否落后 → 检查侧边栏导航是否漂移
  → 有落后/漂移时自动开/更新 `upstream-sync` 标签的 Issue，产物上传为 artifact。
- 译文落后时的处理：更新对应页面的 `upstreamCommit`（以及内容），提交 PR。

## 5. 上线检查清单

- [ ] `pnpm typecheck && pnpm test && pnpm build` 全绿
- [ ] `pnpm content:check` 通过（译文 frontmatter / 路径镜像 / 术语 / 元数据残留）
- [ ] `pnpm cite:check` 通过（引用可解引用：摘要 / 内容指纹 / `/cite/*` 与语料一致）
- [ ] `pnpm proposals:check` 通过（`.proposals/` 里没有未通过的 Agent 提案）
- [ ] `astro.config.mjs` 的 `site` 为正式域名
- [ ] 抽查：首页、`/docs/`、任一译文页、任一未翻译占位页、`/glossary/`、`/rss.xml`、`/llms.txt`、404
- [ ] `robots.txt` 的 sitemap 地址为正式域名
- [ ] 页脚「非官方」声明 + 译文页的原文/基线标注可见
- [ ] （如部署 API）`/api/health` 返回 200、数据库连接正常
- [ ] （如部署 API）`/api/knowledge/stats` 的 `usage` 段有值，且 `docker logs <api 容器> | grep ecn.usage` 能出账目行（见 [metrics.md](./metrics.md)）
- [ ] 反向代理能签发证书：`curl -sI https://<域名>/` 返回 200，且证书 `notAfter` 在有效期内
- [ ] （境外实例）**云厂商防火墙已放行 80/443** —— 判据是"从外部连是超时还是拒绝"，
      超时说明规则没落到实例上（GCP 常见：规则按目标标签生效，而实例没有标签）
- [ ] 在 GitHub 仓库开启 Issues，并确认 `translation` 标签（认领入口使用）
- [ ] 把微信群二维码放到 `apps/site/public/community/wechat-group.png` —— 社区页会自动显示它；
      未放时页面给"二维码待发布"的**诚实提示**，不会放假链接（中文社区的群聊入口以微信群为准，不用海外 SNS）

## 6. 回滚

站点为纯静态：重新部署上一个成功构建即可（各托管平台都有"回滚到上次部署"）。
API 回滚 = 重新部署上一个镜像 tag；数据库变更需确认迁移可逆（当前无正式迁移）。

## 6.5 内容改动后的必做步骤

语料是**构建期产物**（`packages/knowledge/data/corpus.json`），新增/修改译文后必须重新生成，
否则问答与 MCP 会用到旧内容（CI 有"语料新鲜度"门禁会拦住）。

存在一个**往返依赖**，值得记住：

- `corpus` 的锚点**从站点构建产物提取**（`apps/site/dist`）→ 先要 `build`；
- 而引用记录端点 `/cite/<digest>.json` 由语料驱动 → `build` 之前要 `corpus` 是最新的。

因此标准动作是**两趟**（第二趟约 8 秒）：

```bash
pnpm build            # 1) 构建页面：新页面/新标题的锚点来源
pnpm corpus:build     # 2) 依据当前内容生成语料（引用摘要 + 内容指纹）
pnpm build            # 3) 再构建一次，让 /cite/* 反映新语料

git add packages/knowledge/data/corpus.json
```

只改了正文、没有增删标题时，`pnpm corpus:build && pnpm build` 一趟即可。

自检（本地就能发现"产物与语料不一致"）：

```bash
pnpm content:check    # 译文规则
pnpm cite:check       # 引用摘要 / 指纹 / /cite/* 与语料一致
```

> CI 里不存在顺序问题：CI 的 `build` 与 `cite:check` 都以**已提交的 corpus** 为准，
> 而 `dist/` 从不提交（`.gitignore` 已忽略）。上面这套顺序是为了**本地开发**不踩坑。

## 7. 已知限制（公开后待办）

- `<Tabs>` 目前按标签分块展示，无交互式切换（内容完整可见）。
- 站内搜索为构建期索引：浏览器内对去掉 Markdown 后的纯文本做中文分词与相关性排序；围栏代码不进入索引。
- 官方 API 参考（`/docs/v4/api/...`）尚未翻译，相关链接会自动指向 effect.website。
- 社区功能（问答/身份/评论）尚未上线：后端骨架已完成，见 PLAN.md Phase 2。
- AI 能力（见 [docs/ai-native.md](./ai-native.md)）：报错诊断 v0（定位）已上线，
  但「报错百科」（可检索的历史案例）、可运行练习、AI 起草+人审 FAQ 尚未实现；
  MCP Server 目前只在仓库内运行（`pnpm mcp`），发布到 npm 是后续工作。
