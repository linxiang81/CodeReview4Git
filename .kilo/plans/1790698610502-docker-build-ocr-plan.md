# Docker 构建 + docker-compose + 镜像内置 OCR

## 目标

1. 仓库支持标准 Docker 构建（`docker build`），产物可 `docker run` / `docker compose up` 部署，且**不破坏**现有 Dokploy + Railpack 构建路径。
2. `docker/` 目录集中放 Docker 相关文档（构建、运行、compose、环境变量、卷与备份、OCR 说明、故障排查）。
3. 仓库根新增 `docker-compose.yml`，默认把 `data/`（SQLite 库、克隆仓库、审核输出）挂到**命名卷**。
4. 镜像内置 OCR（`ocr` CLI 开箱即用），容器起来后第一次审核就能成功，不会因缺 `ocr`/缺 `~/.opencodereview/config.json` 而失败。

## 关键事实（已核实，勿再推翻）

- OCR 是 Go 静态二进制，通过 npm 分发：`npm i -g @alibaba-group/open-code-review` → 平台包 `@alibaba-group/ocr-linux-x64/bin/opencodereview`（56 MB，ELF statically linked，amd64/arm64 都有）。npm 装的是 JS 启动器 `bin/ocr.js`，它会 spawn 静态二进制。
- OCR 官方要求 **Git >= 2.41**（Debian 12 bookworm 只有 2.39，Debian 13 trixie 是 2.47）→ 基础镜像选 `node:24-trixie-slim`。
- `ocr` 启动器默认会派生一个 detached 进程做版本检查（写 `~/.opencodereview/last-update-check`）→ 镜像里设 `OCR_NO_UPDATE=1`。
- `src/lib/ocr-config.ts:32` 直接 `fs.readFileSync(~/.opencodereview/config.json)`，**无兜底**；文件不存在 → 首个审核任务报「写入 OCR 全局配置失败: ENOENT」。镜像必须在构建期物化该文件。
- 运行时还会用到：容器内 `git`（fetch/clone/diff）、`openssh-client`（SSH 凭据）、`ca-certificates`（HTTPS 调 LLM 网关）、`tzdata`（cron 时区）。
- `src/db/migrate.ts` 用相对路径 `./drizzle`；`src/lib/data-dir.ts` 用 `DATA_DIR` 且应写绝对路径 → 镜像内 `WORKDIR=/app`、`DATA_DIR=/app/data`。
- `next.config.ts` 未开 `output: standalone` → 运行镜像必须带 `.next` + 完整 `node_modules`（用 `--omit=dev` 的精简依赖）+ `server.js` + `drizzle/`。
- 仓库当前**没有** `.dockerignore`，而 `data/`（含 app.db）就在构建上下文里 → 必须补，否则数据库会被打进镜像层（Dokploy 卷首次挂载还会用镜像内该路径内容初始化）。
- `better-sqlite3` 用 N-API 扁平预编译（`prebuilds/linux-x64.node`），与 Node 版本/ABI 无关，但区分 glibc/musl → 用 glibc 基础镜像即可。
- 容器以 **root** 运行（与现有 Dokploy 部署一致，避免命名卷属主/权限坑）。

## 产出文件

| 文件 | 作用 |
| --- | --- |
| `Dockerfile`（仓库根） | 多阶段构建：deps → builder → prod-deps → runner |
| `.dockerignore`（仓库根） | 排除 `data/`、`node_modules`、`.next`、`.git`、`.env*`、`.test_assets` 等 |
| `docker-compose.yml`（仓库根） | 服务 + 命名卷 `cr4g-data:/app/data` |
| `docker/README.md` | Docker 全部文档（构建/运行/compose/环境变量/卷与备份/OCR/健康检查/Dokploy/排查） |
| `docker/.env.example` | compose 变量模板（`BASE_URL`/`CRED_MASTER_KEY`/`TZ`/`HOST_PORT`/`OCR_VERSION`） |
| `README.md`（改 2~3 行） | 只加一个指向 `docker/README.md` 的「Docker 部署」指针，不在根 README 写 Docker 细节 |

不改任何业务源码（OCR 配置在镜像构建期用 `ocr config` 生成）。

## 实施步骤

### 1. `.dockerignore`（先做，收益最大）

```
node_modules
.next
out
build
coverage
.git
.gitignore
data                      # 关键：绝不能进构建上下文
.test_assets
.playwright-cli
.vscode
.kilo/node_modules
.env
.env.*
!.env.example
docs/test-environments.md
scripts/e2e-env.local.json
*.log
*.tsbuildinfo
.DS_Store
```

不要排除 `src/`、`public/`、`drizzle/`、`docker/`。

### 2. `Dockerfile`

```dockerfile
# syntax=docker/dockerfile:1
ARG NODE_IMAGE=node:24-trixie-slim
ARG OCR_VERSION=1.12.10

FROM ${NODE_IMAGE} AS base
ENV NEXT_TELEMETRY_DISABLED=1 \
    NODE_ENV=production \
    PORT=37031 \
    DATA_DIR=/app/data \
    HOME=/root \
    OCR_NO_UPDATE=1
WORKDIR /app

# 完整依赖（builder 用）
FROM base AS deps
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci

FROM deps AS builder
COPY next.config.ts tsconfig.json server.js ./
COPY src ./src
COPY public ./public
COPY drizzle ./drizzle
RUN npm run build

# 仅运行时依赖（预编译失败时可本地源码编译，故带工具链；工具链不进入 runner）
FROM base AS prod-deps
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM base AS runner
RUN apt-get update && apt-get install -y --no-install-recommends \
      git openssh-client ca-certificates tzdata \
    && rm -rf /var/lib/apt/lists/* \
    && git --version | grep -qE 'git version 2\.(4[1-9]|[5-9][0-9])' \
    && node --version

ARG OCR_VERSION
RUN npm i -g "@alibaba-group/open-code-review@${OCR_VERSION}" \
    && npm cache clean --force \
    && ocr version \
    && mkdir -p /root/.opencodereview/sessions \
    && ocr config set custom_providers._init.url https://example.com/v1 \
    && test -f /root/.opencodereview/config.json

COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=builder  /app/.next ./.next
COPY --from=builder  /app/public ./public
COPY --from=builder  /app/drizzle ./drizzle
COPY package.json next.config.ts tsconfig.json server.js ./

RUN mkdir -p /app/data
VOLUME ["/app/data"]
EXPOSE 37031
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||37031)+'/login').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
```

要点：
- `CMD` 用 `node server.js` 而非 `npm start`（少一层 npm 包装，信号处理更直接）。
- `git --version | grep -qE ...` 是**构建期硬断言**，低于 2.41 直接构建失败。
- OCR 安装与配置物化全在 runner 层完成并当场 `ocr version` / `test -f` 自检；构建失败即暴露，不留到运行时。
- 不 `COPY .`（全部显式路径），从根上杜绝把 `data/` 带进镜像；`.dockerignore` 是第二道保险。

### 3. `docker-compose.yml`

```yaml
services:
  cr4g:
    build:
      context: .
      dockerfile: Dockerfile
      args:
        OCR_VERSION: ${OCR_VERSION:-1.12.10}
    image: codereview4git:local
    container_name: codereview4git
    restart: unless-stopped
    init: true                 # 回收 OCR/git 子进程僵尸
    stop_grace_period: 2m       # 审核最长可到 120 分钟，停机宽限期给足
    ports:
      - "${HOST_PORT:-37031}:37031"
    environment:
      NODE_ENV: production
      PORT: 37031
      DATA_DIR: /app/data
      BASE_URL: ${BASE_URL:-http://localhost:37031}
      CRED_MASTER_KEY: ${CRED_MASTER_KEY:?必须在 .env 或 shell 中设置 CRED_MASTER_KEY}
      TZ: ${TZ:-Asia/Shanghai}
    volumes:
      - cr4g-data:/app/data
    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:37031/login').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
      interval: 30s
      timeout: 5s
      retries: 3
      start_period: 40s

volumes:
  cr4g-data:
```

- 变量插值走 compose 项目根的 `.env`（该文件已 gitignore），因此本机已有 `.env` 直接可用；`CRED_MASTER_KEY` 用 `:?` 必填校验，缺则 `docker compose` 启动前就报错，不会带着空主密钥建库。
- 容器内端口固定 37031（仓库默认），宿主机端口用 `HOST_PORT` 改。

### 4. `docker/README.md` 内容大纲

1. 前置条件：Docker ≥ 20.10 / Compose v2；镜像内已含 Node 24、Git 2.47+、OpenSSH、OCR CLI（版本由 `OCR_VERSION` 构建参数锁定，当前 1.12.10）。
2. 构建：`docker build -t codereview4git:latest .`（可选 `--build-arg OCR_VERSION=1.12.10`）；构建日志中应看到 `ocr version` 输出与 `config set` 成功。
3. 运行（纯 docker）：
   ```bash
   docker volume create cr4g-data
   docker run -d --name cr4g --restart unless-stopped \
     -p 37031:37031 \
     -v cr4g-data:/app/data \
     -e BASE_URL=https://review.example.com \
     -e CRED_MASTER_KEY=<64位hex> \
     -e TZ=Asia/Shanghai \
     codereview4git:latest
   docker logs -f cr4g   # 首次启动打印初始 admin 密码
   ```
   强调：**不挂 `-v` 就会把数据写进容器可写层，容器删除即丢**（镜像里 `VOLUME /app/data` 只是兜底）。
4. Compose：先 `cp docker/.env.example .env` 并填 `CRED_MASTER_KEY`（+ `BASE_URL`），再 `docker compose up -d --build` / `docker compose logs -f` / `docker compose down`（不带 `-v` 才保留数据）。
5. 环境变量表：`BASE_URL`、`CRED_MASTER_KEY`（换主密钥会导致库中已加密的仓库凭据/LLM Key 无法解密，务必与现有部署一致）、`DATA_DIR`（镜像内固定 `/app/data`）、`PORT`（容器内固定 37031）、`TZ`、`HOST_PORT`、`OCR_VERSION`（仅构建期）、`ALLOWED_DEV_ORIGINS`（仅 `npm run dev` 用，容器内无意义）。
6. 卷与备份：`data/` 内含 `app.db`、`app.db-wal`、`app.db-shm`、`repos/`、`reviews/`；**备份必须整目录**（或先 `VACUUM INTO` / `wal_checkpoint(TRUNCATE)`），只拷 `app.db` 会丢数据。恢复：停容器 → 清空卷 → 拷回整目录 → 起容器。
7. OCR 说明：
   - 镜像内 `ocr` 来自 npm 全局包（静态 Go 二进制 + JS 启动器），PATH 内可直接调用；
   - 每次审核前应用把站点 LLM 配置 upsert 成 `site-llm-<id>` provider 写入 `/root/.opencodereview/config.json`，并以 `--provider/--model` 指定（业务侧既有逻辑，不变）；
   - 构建期用 `ocr config set custom_providers._init.url ...` 物化 config.json（占位项，无害），否则 `src/lib/ocr-config.ts` 的无兜底 `readFileSync` 会让首个任务失败；
   - `OCR_NO_UPDATE=1` 关闭 npm 启动器的后台自更新；
   - 会话文件写在 `/root/.opencodereview/sessions`，**不在卷内，重建容器即丢**（只影响 session_uuid 兜底扫描，主路径取 JSON 里的 `session_id`）；需要保留可额外挂 `-v ocr-home:/root/.opencodereview`，但此时必须在挂载后重新执行一次 `ocr config set` 生成 config.json。
8. 健康检查与日志：`docker inspect --format '{{.State.Health.Status}}'`；`docker logs` 里 `初始管理员账号已创建` 只在空库首次启动出现。
9. Dokploy：构建类型选 **Dockerfile**、上下文仓库根、构建参数 `OCR_VERSION`、端口 37031、卷挂 `/app/data`、`DATA_DIR=/app/data`；**若要继续用 Railpack 构建，需显式选择 Build Type = Railpack**，否则根目录出现 Dockerfile 后可能被自动识别为 Dockerfile 构建。
10. 故障排查：审核报 `spawn ocr ENOENT`（镜像不对/换过 OCR_VERSION 重建）；`写入 OCR 全局配置失败`（`/root/.opencodereview/config.json` 缺失或被卷覆盖）；SQLite `attempt to write a readonly database`（卷被外部程序创建成非 root 属主）；git 版本过低（构建期断言即失败）；Git 平台 webhook 拒绝私网地址（见根 README 的 Gitea `ALLOWED_HOST_LIST`）。

### 5. 根 `README.md`

在「快速开始 / 启动」附近加 2~3 行：

```md
### Docker 部署

镜像构建、docker compose、卷与备份、OCR 说明见 [`docker/README.md`](docker/README.md)。
```

不把 Docker 细节搬进根 README。

## 风险与对策

| 风险 | 对策 |
| --- | --- |
| 基础镜像 tag `node:24-trixie-slim` 在某些 registry 不可用 | 构建第一步验证；不可用则退 `node:24-bookworm-slim` + 单独装 git≥2.41（trixie 官方 tag 自 2025 下半年起提供，风险低） |
| `npm ci` 拉不到 better-sqlite3 预编译 | deps/prod-deps 阶段都装 `python3 make g++`，退回源码编译，工具链不进 runner |
| `ocr config set` 在新版本里参数变化 | 构建期 `test -f /root/.opencodereview/config.json` 断言；失败则改用镜像内写文件方式重跑 |
| `next build` 需要 `.env`（`BASE_URL`） | 刻意不复制 `.env`；`BASE_URL` 是运行期 `.env`/环境变量读取，构建期不参与渲染决策 |
| 卷被外部创建成非 root 属主导致 SQLite 只读 | 文档写明排查命令；compose 用 Docker 命名卷（首挂载继承镜像 `/app/data` 属主，root 运行下无碍） |
| 镜像里残留占位 `custom_providers._init` | 文档注明为占位，站点审核始终显式带 `--provider/--model`，不会误用 |
| 影响 Railpack 路径 | 不改 `package.json` scripts/构建产物布局；文档提示 Dokploy 显式选 Build Type |

## 验证（在实现端执行）

1. `docker build -t codereview4git:test .` 成功，日志含 `ocr version` 与 git 版本断言通过。
2. `docker run --rm codereview4git:test ocr version` 有输出（证明镜像内可直接调 ocr）。
3. `docker run --rm codereview4git:test sh -c "ls -A /app/data"` 为空 + `docker history`/镜像内无 `app.db`（证明 `data/` 未进镜像）。
4. 真实起容器：`.env` 现有测试值（AGENTS.md 要求直接用 `./.env`，不另设 mock）：
   ```bash
   docker compose up -d --build
   docker compose logs | grep 初始管理员账号已创建
   docker compose exec cr4g sh -c 'git --version; ocr version; ls -l /root/.opencodereview'
   ```
5. 无头浏览器（AGENTS.md：验证一律 headless）访问 `http://127.0.0.1:37031/login`，用控制台打印的初始 admin 登录；`docker compose logs` 确认无 `sqlite readonly` / 迁移错误。
6. 端到端审核：站点添加一个项目（`docs/test-environments.md` 的 Gitea 实例）→ 推送触发 webhook → 等 worker 跑完 → `/reviews/<id>` 有报告。**这一步是「镜像起来就能用 ocr」的唯一硬证据**，必须跑通。
7. 备份/恢复演练：停容器 → `docker run --rm -v cr4g-data:/data -v $PWD/.test_assets:/out alpine tar czf /out/cr4g-data.tgz -C /data .` → 确认含 `app.db-wal` 之类活动文件 → 清空卷后恢复并能登录。产物放 `.test_assets/`。
8. 回归：`npm run test`（185 个用例）与 `npx eslint` 保持通过（本次不改源码，理论上无影响，跑一遍确认）。
9. 清理：验证用的容器/卷/镜像删干净，`docker compose down -v` 后确认 `data/` 本地目录未被改动。

## 不在本次范围

- 反向代理 / HTTPS / 证书（沿用 Dokploy 现有网关）。
- 备份自动化脚本、定时卷快照。
- 把 Dokploy 部署从 Railpack 切到 Dockerfile（文档给出两条路径，不改线上部署方式）。
- 改动 `src/lib/ocr-config.ts` 做配置缺失兜底（已决定只在镜像构建期物化）。
