# Docker 构建与部署

CodeReview4Git 的标准 Docker 镜像：`docker build` → `docker run` / `docker compose up`。

镜像内已包含全部运行期依赖，**开箱即用**：Node 24、Git 2.47+、OpenSSH client、CA 证书、tzdata，以及 OCR CLI（`ocr`）与其全局配置文件。容器起来后第一次审核就能直接跑通，不需要在容器里再手工装 `ocr` 或跑 `ocr config provider`。

镜像布局（`Dockerfile`）：`deps`（完整依赖）→ `builder`（`next build`）→ `prod-deps`（`--omit=dev` 依赖）→ `runner`（运行镜像）。

---

## 1. 前置条件

- Docker ≥ 20.10
- Docker Compose v2（`docker compose`，即 compose-plugin；老式 `docker-compose` 亦可但未经本仓库验证）
- 镜像内已含：Node 24、Git 2.47+（OCR 硬性要求 ≥ 2.41）、OpenSSH client、OCR CLI
- OCR 版本由构建参数 `OCR_VERSION` 锁定，当前默认 `1.12.10`

宿主机只需 Docker，本机不需要 Node / Git / `ocr`。

---

## 2. 构建

```bash
docker build -t codereview4git:latest .
# 可选：指定 OCR 版本
docker build -t codereview4git:latest --build-arg OCR_VERSION=1.12.10 .
```

镜像约 1.3 GB（`node_modules` 生产依赖 ~465 MB、`.next` ~99 MB、OCR 全局包 ~76 MB、基础镜像与 apt 包若干），首次构建需完整下载依赖，耗时以网络状况为准。

构建日志里应能看到三段「硬断言」，任何一段失败都会让构建直接失败（不留到运行时才暴露）：

1. `node --version` —— 基础镜像是 Node 24
2. `git --version` 通过 `grep -qE 'git version 2\.(4[1-9]|[5-9][0-9])'` —— Git 低于 2.41 直接失败
3. `ocr version` + `test -f /root/.opencodereview/config.json` —— OCR 安装成功且全局配置已物化

> 构建上下文**不含** `data/`（见 `.dockerignore`），所以本地正在使用的 SQLite 库绝不会被打进镜像层。

---

## 3. 运行（纯 `docker`）

```bash
docker volume create cr4g-data

docker run -d --name cr4g --restart unless-stopped \
  -p 37031:37031 \
  -v cr4g-data:/app/data \
  -e BASE_URL=https://review.example.com \
  -e CRED_MASTER_KEY=<64位hex> \
  -e TZ=Asia/Shanghai \
  codereview4git:latest

docker logs -f cr4g   # 首次启动会打印初始 admin 账号与随机密码
```

**必须挂 `-v cr4g-data:/app/data`。** 镜像里声明了 `VOLUME /app/data`，但不挂卷时 Docker 会自动创建一个**匿名卷**保存数据，它不会出现在 `docker volume ls` 里，`docker rm -v` 或 `docker run --rm` 会连它一起删除，事后只能靠卷 ID 找回 —— 等同于数据易失。显式挂命名卷是唯一可靠的用法。

`CRED_MASTER_KEY` 必须与现有部署一致（见「环境变量」）。

---

## 4. Compose

```bash
cp .env.example .env
# 编辑 .env：至少填 CRED_MASTER_KEY（有反代则填 BASE_URL）

docker compose up -d --build
docker compose logs -f
```

常用命令：

```bash
docker compose ps                       # 看状态与健康检查
docker compose exec cr4g sh -c 'ocr version; git --version'
docker compose down                    # 停止并删除容器，保留数据卷
docker compose down -v                 # 连数据卷一起删（不可恢复，慎用）
```

要点：

- compose 变量插值只读**项目根** `.env`（该文件已 gitignore）。本机若已有 `.env`，可直接复用；`.env.example`（项目根）只是模板。
- `CRED_MASTER_KEY` 用 `${CRED_MASTER_KEY:?...}` 做必填校验，缺值时 `docker compose` 在启动前就报错退出，不会带着空主密钥建库。
- 容器内端口固定 37031，宿主机端口用 `HOST_PORT` 改；反代在宿主机上做时指向 `127.0.0.1:<HOST_PORT>`。
- `init: true` 回收 OCR / git 子进程僵尸；`stop_grace_period: 2m` 给长审核留出干净退出时间（单次审核最长可到 120 分钟）。
- 数据卷在 compose 里用 `name: cr4g-data` 固定了名字（默认会带项目前缀变成 `codereview4git_cr4g-data`），与下文「纯 docker」路径的 `docker volume create cr4g-data` 以及备份命令共用同一个卷名。同机跑多实例时改这个 `name` 即可。

---

## 5. 环境变量

| 变量 | 作用域 | 说明 |
| --- | --- | --- |
| `BASE_URL` | 运行期 | 站点对外地址：浏览器访问、消息链接、webhook 回调基址。公网部署必须填公网地址 |
| `CRED_MASTER_KEY` | 运行期 | AES-256-GCM 凭据主密钥，64 位十六进制（`openssl rand -hex 32` 生成）。**必填** |
| `DATA_DIR` | 运行期 | 数据目录。镜像内固定 `/app/data`，改它会让数据落进未挂载的路径，**不要改** |
| `PORT` | 运行期 | 监听端口。镜像内固定 37031（对外网关按此端口反代），**不要改** |
| `TZ` | 运行期 | 时区，影响 node-cron 定时推送与日志时间，如 `Asia/Shanghai` |
| `HOST_PORT` | compose | 宿主机映射端口，容器内仍是 37031 |
| `OCR_VERSION` | **仅构建期** | OCR CLI 版本，默认 `1.12.10`；改后需 `--build` 重建镜像 |
| `ALLOWED_DEV_ORIGINS` | 仅开发 | `next.config.ts` 的 `allowedDevOrigins`，只在 `npm run dev` 下有意义，容器内无效 |
| `OCR_NO_UPDATE` | 镜像内置 | 已固定为 `1`，关闭 OCR npm 启动器的后台自更新（见「OCR 说明」） |

> `CRED_MASTER_KEY` 只用于加密项目凭据 / LLM Key / 通知加签密钥，**不参与登录校验**。更换它不会让 admin 密码失效，但库中已加密的凭据将无法解密（表现为 LLM 调用失败、SSH/HTTPS 克隆认证失败、钉钉加签校验失败）。

---

## 6. 卷与备份

`/app/data` 内含：

```
app.db        SQLite 主库
app.db-wal    WAL 日志（journal_mode=WAL，实时数据常在这里）
app.db-shm    共享内存索引
repos/        克隆的仓库
reviews/      审核原始输出
```

**备份必须整目录。** 只拷 `app.db` 会丢掉仍在 WAL 里的数据（`app.db` 大小/mtime 不变不代表数据没变）。实测：一份有 2 条审核记录的库，`app.db` 仅 4 KB，全部数据在 251 KB 的 `app.db-wal` 里 —— 只拷 `app.db` 等于拷了个空库。

```bash
# 推荐：停容器后整目录打包
BACKUP_DIR="$HOME/cr4g-backups"   # 备份放宿主机，别放数据卷里；记得同步到异地
mkdir -p "$BACKUP_DIR"
docker compose down
docker run --rm -v cr4g-data:/data -v "$BACKUP_DIR":/out alpine \
  tar czf /out/cr4g-data-$(date +%F-%H%M).tgz -C /data .
docker compose up -d
```

不停机备份时，先在应用侧做 checkpoint（`PRAGMA wal_checkpoint(TRUNCATE)`）或用 `VACUUM INTO 'backup.db'`，再只取 `app.db`；否则一致性无保证。

恢复：

```bash
docker compose down
docker run --rm -v cr4g-data:/data alpine sh -c 'rm -rf /data/* /data/..?* /data/.[!.]*'
docker run --rm -v cr4g-data:/data -v "$BACKUP_DIR":/out alpine \
  tar xzf /out/cr4g-data-YYYY-MM-DD-HHMM.tgz -C /data
docker compose up -d
```

恢复后必须使用**与备份时相同的 `CRED_MASTER_KEY`**，否则库里的加密凭据无法解密。

---

## 7. OCR 说明

- 镜像里的 `ocr` 来自 npm 全局包 `@alibaba-group/open-code-review@<OCR_VERSION>`：平台包内是静态链接的 Go 二进制（amd64/arm64 都有），npm 装的是 JS 启动器，启动器负责 spawn 该二进制。PATH 内可直接调用（`docker exec cr4g ocr version`）。
- **配置物化**：`src/lib/ocr-config.ts` 里 `fs.readFileSync(~/.opencodereview/config.json)` 没有兜底，文件不存在时首个审核任务就会报「写入 OCR 全局配置失败: ENOENT」。因此构建期执行 `ocr config set custom_providers._init.url https://example.com/v1` 物化该文件，并用 `test -f` 断言。`_init` 只是占位 provider，无害：每次审核前应用会把站点 LLM 配置 upsert 成 `site-llm-<id>` provider 写入同一个文件，并以 `--provider/--model` 显式选用（业务侧既有逻辑，未改动）。
- `OCR_NO_UPDATE=1`：OCR 的 npm 启动器默认会派生一个 detached 进程做版本检查并写 `~/.opencodereview/last-update-check`，镜像内关掉以免每次审核多出后台进程。
- **会话文件**写在 `/root/.opencodereview/sessions`，**不在数据卷内**，重建容器即丢。这只影响 session_uuid 兜底扫描，主路径取报告 JSON 里的 `session_id`，不影响审核正确性。如需保留可额外挂 `-v ocr-home:/root/.opencodereview`；但这样挂载会**遮蔽**镜像内置的 `config.json`，必须在挂载后重新执行一次 `ocr config set custom_providers._init.url https://example.com/v1` 生成它，否则首个审核会 ENOENT。
- 审核对 git 的要求：OCR 需要 Git ≥ 2.41。镜像基础层为 Debian 13（git 2.47），并在构建期断言；若该 tag 不可用，退回 `node:24-bookworm-slim` 会因 git 2.39 在断言处直接构建失败（这是预期行为，不是缺陷）。

---

## 8. 健康检查与日志

镜像内置 `HEALTHCHECK`（探 `/login`，`start_period=40s` 覆盖首次迁移与建号时间）：

```bash
docker inspect --format '{{.State.Health.Status}}' cr4g
docker compose ps
```

日志要点：

- `初始管理员账号已创建` —— **只在空库首次启动出现一次**。后续启动看不到属正常；若本该有数据的库里又出现，说明读到了空库（卷挂错或 `DATA_DIR` 被改）。
- 审核执行日志在同一条输出里（`docker logs -f cr4g`），`spawn ocr ENOENT` 即镜像内 OCR 不可用。
- 启动首两行的 `MODULE_TYPELESS_PACKAGE_JSON` / `Reparsing as ES module` 是 Node 对无 `"type": "module"` 包的常规提示，与业务代码无关，容器内外都会出现。

---

## 9. Dokploy 部署

本仓库原有 Dokploy + Railpack 构建路径**不受影响**（`package.json` scripts 与构建产物布局未改动）。根目录新增 `Dockerfile` 后，两种方式并存：

**方式 A：改用 Dockerfile 构建**

- Build Type：**Dockerfile**
- Dockerfile 路径：`./Dockerfile`，上下文：仓库根
- Build Args：`OCR_VERSION=1.12.10`（可选）
- 端口：37031
- 卷挂载：`/app/data`（命名卷或绑定挂载皆可，**必须挂**）
- 环境变量：`DATA_DIR=/app/data`、生产环境变量（`BASE_URL`、`CRED_MASTER_KEY`、`TZ`）
- 网络：需要能访问 Git 平台（clone/fetch）与 LLM 网关

**方式 B：继续用 Railpack**

- Build Type 必须**显式**选 **Railpack**。根目录出现 `Dockerfile` 后，Dokploy 可能自动按 Dockerfile 构建；沿用旧路径时务必确认 Build Type 未被自动切换。
- Railpack 路径拿不到镜像内置的 OCR 与 config.json，需要在运行镜像/启动命令里自行 `npm i -g @alibaba-group/open-code-review` 并物化 `~/.opencodereview/config.json`，否则首个审核会因 ENOENT 失败。

---

## 10. 故障排查

| 现象 | 原因与处理 |
| --- | --- |
| 构建时 `failed to resolve reference "docker.io/library/node:24-trixie-slim"` / 拉取基础镜像超时 | 所在网络无法访问 Docker Hub。配置 registry mirror（`/etc/docker/daemon.json` 的 `registry-mirrors`）或先手动 `docker pull` 再重试 |
| 构建时 `failed to solve: failed to resolve source metadata for docker.io/docker/dockerfile:1` | 旧版 Dockerfile 带 `# syntax=` 指令会强制拉取 BuildKit frontend 镜像。本仓库已刻意不写该行，若你在派生副本里加回来，在受限网络下会失败 |
| 审核报 `spawn ocr ENOENT` | 镜像内没有 OCR：用了非本仓库 Dockerfile 构建的镜像，或换过 `OCR_VERSION` 未重建。`docker exec cr4g ocr version` 自检；`docker compose up -d --build` 重建 |
| 审核报 `写入 OCR 全局配置失败: ENOENT` | `/root/.opencodereview/config.json` 缺失。多为挂了 `-v ocr-home:/root/.opencodereview` 遮蔽了镜像内置文件，需在挂载后重新 `ocr config set custom_providers._init.url https://example.com/v1` |
| 启动即 `attempt to write a readonly database` | 卷被外部程序创建成非 root 属主。检查 `docker run --rm -v cr4g-data:/data alpine ls -lan /data`，必要时 `docker run --rm -v cr4g-data:/data alpine chown -R 0:0 /data`（容器以 root 运行） |
| 卷里突然是空库、`初始管理员账号已创建` 再次出现 | 挂错卷或 `DATA_DIR` 被改；确认 `docker inspect <容器> \| grep -A3 Mounts` 指向预期的卷 |
| 构建期 git 版本断言失败 | 基础镜像 git < 2.41。换 `node:24-trixie-slim`（当前默认）或更新该 tag |
| Gitea 投递 webhook 失败 | 自托管 Gitea 默认拒绝私网地址，需配 `ALLOWED_HOST_LIST`，见根 README「Gitea/GitLab Webhook 注意事项」 |
| 停止容器时审核被中断 | 正常：`docker compose down` 触发优雅退出，未完成的审核记录会标记失败，可在站内重试。`stop_grace_period: 2m` 已给出退出缓冲 |

---

## 相关文件

| 文件 | 作用 |
| --- | --- |
| `Dockerfile` | 多阶段镜像定义 |
| `.dockerignore` | 构建上下文排除（关键：`data/`） |
| `docker-compose.yml` | 服务定义 + 命名卷 `cr4g-data` |
| `.env.example`（项目根） | `.env` 模板：应用变量 + compose 变量（`TZ`/`HOST_PORT`/`OCR_VERSION`） |
