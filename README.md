# CodeReview4Git

自托管代码审核平台：统一管理 Git 仓库，接收 GitHub / GitLab / Gitea 的 push webhook，自动调用本机 [Open Code Review CLI](https://github.com/alibaba/open-code-review)（`ocr`）执行 AI 代码审核，审核报告在站内原生报告页展示，并推送钉钉/飞书通知。

> 定位轻量自托管，**适合个人开发者与小型团队使用**（单机部署、SQLite 存储），并**为 agent 自动化流程使用做了优化**：`/reviews/commit/{commit-id}` 提供结构化 JSON 查询，内置自动修复 Skill（codereview4git-autofix）。

## 界面截图

### 仪表盘

![仪表盘](assets/screenshot/dashboard.png)

总览项目数、排队中/审核中任务、累计推送与评论数，以及最近审核记录。

### 审核记录

![审核记录](assets/screenshot/reviews.png)

按项目展示每次推送触发的审核：分支与提交区间、状态、评论数（按严重度/类别分布）、耗时，可一键查看报告。

### 审核报告详情

![审核报告详情](assets/screenshot/details.png)

站内原生渲染报告：评论按文件分组，可按严重度/类别筛选，展示问题说明、现有代码与建议修改的代码高亮对比。

## 功能

- **仓库管理**：项目增删改查，自动克隆到本地 `data/repos/<slug>/`，删除时同步清理本地目录与凭据、注销平台 webhook；**历史审核记录与报告保留**（项目进入「已删除」列表，可随时恢复）
- **Git 连接**：统一管理 Gitea / GitLab / GitHub 的登录信息（一条 = 一个平台实例 + 一套凭据），添加项目时直接复用，无需逐个填账号密码
- **Webhook 自动注册**：添加项目时自动调用平台 API 注册 push webhook，失败时展示手动配置指引；支持重注册
- **自动审核**：push 事件按整段区间一次审核。新分支首推优先与项目默认分支的共同祖先比较，无共同祖先时审核分支的完整文件快照。其他分支已包含目标提交、或变更全为子模块指针时，审核自动跳过。同一区间的重复投递会去重
- **审核队列**：不同项目的审核可并行执行（最大并行数在系统设置中配置，默认 2）；同一项目的审核按排队顺序串行，避免本地仓库操作冲突；单次审核超时可配（默认 120 分钟）超时终止；服务重启时中断的记录标记失败可重试
- **定时审核**：在项目编辑弹窗第 3 步「定时审核」按项目配置 cron 表达式与审核分支；定时拉取分支 tip，跳过已有有效审核记录的 commit id，未审核时从上次自动审核成功的基准提交增量审核（首次默认分支审 tip、特性分支审与默认分支分叉以来的提交）。受项目列表「自动审核」开关与项目归档状态约束，关闭后任务停止、已排队未执行的定时审核跳过；项目列表对启用定时审核的项目显示徽标
- **自定义提示词**：项目编辑弹窗第 3 步可为项目附加一段自定义提示词，经 OCR `--background-file` 附加到审核上下文，对该项目所有触发类型的审核生效
- **手工审核**：分支比较（merge-base 语义：基准 from / 目标 to）与 commit 对比
- **报告展示**：审核详情页 `/reviews/<id>` 站内原生渲染 OCR 风格报告，可按严重度/类别筛选，代码块支持明暗双主题高亮，无需任何外部 viewer 进程
- **通知**：独立的「通知配置」页面管理可复用的钉钉/飞书机器人（一条配置 = 一个平台，支持加签，提供测试推送）；Webhook 地址与加签密钥加密存储不回显。项目与系统设置按需多选引用，全不选即不推送：项目级收审核结果，系统级分「代码提交统计」与「LLM 失效告警」两组
- **代码提交**：`/reports` 实时聚合 push 事件，支持周 / 月 / 自定义起止日期查询，按「姓名+邮箱」统计提交/推送次数；按设置项「推送内容周期」（本周 / 上一周，仅影响定时推送）定时（默认每周日 23:00）推送系统级通知，页面亦可手动推送当前查看周期
- **多用户**：admin / user 双角色；admin 首启自动生成随机密码打印到控制台，首登强制改密；禁用用户即时吊销会话

## 技术栈

Next.js 16（App Router，自定义 Node server）· TypeScript · Tailwind v4 + shadcn/ui · SQLite（better-sqlite3）+ Drizzle ORM · node-cron

## 快速开始

### 前置要求

- Node.js ≥ 20.9
- Git（仅 HTTPS 认证，不支持 SSH）
- 全局安装 `@alibaba-group/open-code-review`（审核执行依赖 `ocr review` CLI，需预先完成 `ocr config provider` 的 LLM 配置或使用站点内 LLM 配置）
- 可选：pm2 / NSSM 用于进程守护

### 环境变量（项目根 `.env`）

```ini
# 站点对外地址（浏览器访问 + 消息链接 + webhook 回调基址）。
BASE_URL=http://localhost:37031

# AES-256-GCM 凭据主密钥（64 位十六进制 = 32 字节）。生成示例（PowerShell）：
#   $b=New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); ($b|%{$_.ToString('x2')}) -join ''
CRED_MASTER_KEY=<64 位十六进制>

# 数据目录（默认 <项目根>/data/，包含克隆仓库 data/repos/、审核输出 data/reviews/、数据库 app.db）
# DATA_DIR=D:\data\cr4g
```

> 完整变量清单与说明见根目录 [`.env.example`](.env.example)（`cp .env.example .env` 即得可用模板，含 `PORT`、`DATA_DIR`、`ALLOWED_DEV_ORIGINS` 与 Docker/Compose 专用的 `TZ`、`HOST_PORT`、`OCR_VERSION`）。

> `data/` 整个目录已被 `.gitignore` 排除，克隆仓库、原始审核输出与数据库绝不入库。

### 启动

```bash
npm install
npm run build
npm start          # 通过自定义 Node server 启动（默认端口 37031，PORT 可覆盖）
```

首次启动自动完成：数据库迁移、创建初始 admin（随机密码打印到控制台，首登强制改密）、启动审核 worker 与代码提交统计 cron。

**升级时同样自动迁移**：换新版本后重启即可，schema 变更会在启动阶段应用，旧数据保留。迁移失败时进程会直接退出并在日志里打印原因（不会带着半套 schema 继续运行）——按日志里的提示处理后重启即可。

### Git 连接（添加项目前先配）

站点的 Git 登录信息统一在「Git 连接」页面管理，添加项目时只需选择一条连接并填仓库地址。

- **一条连接 = 一个 Git 平台实例 + 一套登录凭据**，可被多个项目复用。
- 保存前必须通过连通性验证：填一个**验证用仓库地址**（不保存），系统用该凭据对它执行一次 `ls-remote`，不通则不落库。
- **平台 API 地址**：Gitea / GitLab 填站点根（如 `http://localhost:3033`，子路径部署要填到子路径如 `http://host:3033/gitea`）；GitHub 云端填 `https://api.github.com`。
- **仅支持 HTTPS 认证**（密码 / Access Token），不支持 SSH。
- 平台创建后不可修改（它决定 webhook 的格式与签名方式）；API 地址与登录信息可以改。
- 删除连接时，若仍有**未删除**的项目在用它会被拦下（先归档这些项目再删）；只被已删除项目引用的连接可以直接删，引用自动置空。
- 停用连接 = 该连接引用的项目不再执行审核。新推送被 webhook 入口直接拒收（403），不会产生失败记录；项目本身不受影响（列表里标「连接已停用」）。
- 连接列表的「平台 API」列显示凭据能否被平台 API 接受：显示「不可用」说明凭据是账号密码而非 Access Token——克隆不受影响，但 webhook 无法自动注册，需要手工配置。

添加项目时，填入仓库地址会按 host 自动匹配唯一的连接并切换；匹配到多条或不匹配时保持手动选择，连接的登录信息不会在项目里重复填写。

> **升级提示**：
>
> 1. **升级前先备份 `data/app.db`、`data/app.db-wal`、`data/app.db-shm` 三个文件**——只备份 `.db` 会丢掉 WAL 里未合并的数据。
> 2. 升级后每个存量项目会自动生成一条同名连接（「<项目名>（自动迁移） #<id>」）并回填凭据——因为历史项目的凭据各自独立加密、无法自动合并。这些连接可以在「Git 连接」页面手工合并成一条。
> 3. 升级前就已归档的项目，恢复时不显示原来的连接名（当时没有记录），需自行选择同一平台的连接。
> 4. 若库里存在 SSH 项目或「HTTPS 与 SSH 凭据同时存在」的异常数据，迁移会**主动中止并回滚**并给出可读提示（这类凭据无法迁入连接表，删列即丢失）。按提示处理后重启即可。
> 5. GitLab / GitHub 的连接流程在 Gitea 1.27 上实测通过；GitLab 的 `PRIVATE-TOKEN` 与 GitHub 的 `api.github.com` 别名处理未在真实环境验证。

### LLM 配置

站点「LLM 配置」里填的是 **base 形式**的地址：OpenAI 兼容网关写 `https://<host>/v1`，**不要**再带 `/chat/completions` 后缀。审核前应用会把它写进**本次审核专属**的 OCR 配置目录（`data/ocr-home/<记录 id>`，通过 `OCR_HOME` 传给 OCR），并显式指定模型/网关；审核结束即清理，不再改写用户的全局 `~/.opencodereview/config.json`。

每次审核的每一次 LLM 调用都会带上 `x-session-id: cr4g-<审核记录 id>` 请求头，网关侧可据此按「一次完整审核」聚合调用（计费 / 配额 / 观测）。该头通过 OCR 的 `OCR_LLM_EXTRA_HEADERS` 环境变量在 spawn 时注入，无需改动 OCR 本身；重试会插入新记录，因此重试属于新的聚合桶。

### Docker 部署

镜像构建、`docker compose`、卷与备份、镜像内置 OCR 说明见 [`docker/README.md`](docker/README.md)。

### Gitea/GitLab Webhook 注意事项

- 自托管 Gitea 默认 `ALLOWED_HOST_LIST = external`，**拒绝向私网地址投递 webhook**。需在 `app.ini` 增加：

  ```ini
  [webhook]
  ALLOWED_HOST_LIST = 172.16.0.0/12,192.168.0.0/16,10.0.0.0/8
  DELIVER_TIMEOUT = 30
  ```

### 按提交查看审核记录

推送后可在浏览器或自动化客户端访问 `/reviews/commit/{commit-id}`。使用推送目标分支末端的完整提交 SHA，例如：

```bash
curl -i "http://localhost:37031/reviews/commit/$(git rev-parse HEAD)"
```

该地址返回 `application/json`（不再渲染页面），响应结构为 `{record, project, output, message}`：

- `record`：审核记录整行（不含服务器本地的报告路径、内部 LLM 配置 id 与作者姓名/邮箱类字段 `mainAuthorName` / `mainAuthorEmail` / `authorsJson` / `latestCommitterName`），状态看 `record.status`
- `project`：只含 `{id, name}`
- `output`：OCR 报告精简 JSON，只保留 `status` / `message` / `comments`（审核结论本体）；`llm` / `summary` / `tool_calls` / `groups` / `session_id`（与 `record.ocrSessionUuid` 重复）/ `retry_report`（与 `record.errorMessage` 重复的诊断明细）/ `manifest`（含 coverage 文件级覆盖统计）等字段已剔除，残留字符串中的 `site-llm-<id>` provider 名掩码为 `site-llm`
- `message`：英文状态词——`pending`（排队中）/ `running`（审核中）/ `failed` / `skipped` / `report_unavailable`（成功但报告文件不可读）；报告可用时为 `null`

取该 SHA 对应的最新审核记录（按记录 ID），包含排队中、审核中、失败和跳过等状态，同时支持手动提交审核的完整 SHA。

- 记录存在即返回 HTTP 200；`queued` / `running` 时 `message` 为 `pending` / `running`，并带 `Retry-After: 120`
- 未登记该 SHA 时返回 HTTP 404 与 JSON 错误体（`message` 为 `not_found`），带 `Retry-After: 120`——Webhook 尚未登记时可按该间隔限时轮询同一个地址
- SHA 非法（不是 40/64 位十六进制，或全零）时返回 HTTP 404 与 JSON 错误体（`message` 为 `invalid_commit_id`），同样带 `Retry-After: 120`；这种属于客户端参数错误，重试无意义
- 服务端异常（查库失败等）返回 HTTP 500 JSON 错误体（`message` 为 `internal_error`），带 `Retry-After: 120` 与禁止缓存头，可按该间隔重试同一地址
- 失败与跳过的具体原因看 `record.errorMessage` / `record.skipReason`

匿名读取要求站点已开启「允许匿名查看审核信息」，默认需要登录（未登录跳转登录页）。开启后匿名仅可访问审核记录相关页面（`/reviews`、`/reviews/{id}` 与该 JSON 地址），且仅能查看最近 7 天内创建的数据；仪表盘及其他页面不向匿名开放。原审核详情页上的「按提交查看(JSON)」链接指向此地址。

> 该地址早期版本返回的是 HTML 页面，现已改为 JSON。同址访问的自动化客户端需改读 `record.status`（旧版从页面标题读状态），详情展示请改用 `/reviews/{id}` 页面。

### 自动修复 Skill（codereview4git-autofix）

仓库内置 OpenCode Skill [`docs/SKILLS/codereview4git-autofix`](docs/SKILLS/codereview4git-autofix/SKILL.md)，用于让 AI 自动读取评审结果并修复中/高优先级问题（支持单次与循环模式）。新使用者可按需拷贝到自己的环境。使用前必须完成两项配置：

1. **替换主机占位符**：将 `SKILL.md` 中的 `{{HOST_URL}}` 全部替换为实际部署地址（与站点 `BASE_URL` 的主机一致），即 `--noproxy` 与 `http://{{HOST_URL}}:37031` 两处。
2. **开启匿名查看**：在「系统设置」勾选「允许匿名查看审核信息」。该 Skill 直接用 `curl` 读取 `/reviews/commit/{sha}`，未开启时未登录请求会被重定向到登录页，无法取得评审 JSON。

> 如站点启用了反向代理/HTTPS，请相应调整 Skill 中的协议与端口，并保持 `--noproxy` 与主机名一致。

## 安全说明

- Git 连接凭据（HTTPS 密码 / Token）、LLM API Key、加签密钥使用 AES-256-GCM 加密存储，主密钥在服务端 `.env`
- 站点会话 Cookie 为 HttpOnly + SameSite=Lax，不设 Secure 标志（支持纯 HTTP 局域网部署），生产环境建议置于 HTTPS 反代之后
