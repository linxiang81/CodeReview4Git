# CodeReview4Git

自托管代码审核平台：统一管理 Git 仓库，接收 GitHub / GitLab / Gitea 的 push webhook，自动调用本机 [Open Code Review CLI](https://github.com/alibaba/open-code-review)（`ocr`）执行 AI 代码审核，审核报告经本站反代展示，并推送钉钉/飞书通知。

## 功能

- **仓库管理**：项目增删改查，自动克隆到本地 `data/repos/<slug>/`，删除时同步清理本地目录并注销平台 webhook
- **Webhook 自动注册**：添加项目时自动调用平台 API 注册 push webhook，失败时展示手动配置指引；支持重注册
- **自动审核**：push 事件整段区间一次审核（`ocr review --from <before> --to <after>`）；新分支首推、全子模块（gitlink-only）提交自动跳过；同区间去重
- **串行队列**：SQLite 表驱动 FIFO 单 worker；单次审核超时可配（默认 120 分钟）超时终止；服务重启时中断记录标记失败可重试
- **手工审核**：分支比较（merge-base 语义：基准 from / 目标 to）与 commit 对比
- **报告展示**：`/ocr-viewer/*` 反代 OCR Viewer（localhost:5483），强制登录校验，浏览器无感访问
- **通知**：项目级钉钉/飞书机器人（支持加签）收审核结果；系统级渠道收代码提交统计与 LLM 失效告警
- **代码提交**：`/reports` 实时聚合 push 事件，支持周 / 月 / 自定义起止日期查询，按「姓名+邮箱」统计提交/推送次数；node-cron（默认每周日 23:00）按设置项「推送内容周期」（本周 / 上一周，仅影响定时推送）推送系统级通知，页面亦可手动推送当前查看周期
- **多用户**：admin / user 双角色；admin 首启自动生成随机密码打印到控制台，首登强制改密；禁用用户即时吊销会话

## 技术栈

Next.js 16（App Router，自定义 Node server）· TypeScript · Tailwind v4 + shadcn/ui · SQLite（better-sqlite3）+ Drizzle ORM · node-cron

## 快速开始

### 前置要求

- Node.js ≥ 20.9
- Git + OpenSSH（凭据选择 SSH 时使用）
- 全局安装 `@alibaba-group/open-code-review`（站点会自动拉起 `ocr viewer`，也需预先完成 `ocr config provider` 的 LLM 配置或使用站点内 LLM 配置）
- 可选：pm2 / NSSM 用于进程守护

### 环境变量（项目根 `.env`）

```ini
# 站点对外地址（浏览器访问 + 消息链接 + webhook 回调基址）。
# 注意：若 Gitea/GitLab 部署在 WSL2，容器回调需能直达本地址（见下文「WSL 部署的 Gitea 回调地址」）
BASE_URL=http://localhost:3000

# AES-256-GCM 凭据主密钥（64 位十六进制 = 32 字节）。生成示例（PowerShell）：
#   $b=New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); ($b|%{$_.ToString('x2')}) -join ''
CRED_MASTER_KEY=<64 位十六进制>

# 数据目录（默认 <项目根>/data/，包含克隆仓库 data/repos/、审核输出 data/reviews/、数据库 app.db）
# DATA_DIR=D:\data\cr4g
```

> `data/` 整个目录已被 `.gitignore` 排除，克隆仓库、原始审核输出与数据库绝不入库。

### 启动

```bash
npm install
npm run build
npm start          # 通过自定义 Node server 启动（默认端口 3000，PORT 可覆盖）
```

首次启动自动完成：数据库迁移、创建初始 admin（随机密码打印到控制台，首登强制改密）、探测并拉起 OCR Viewer（端口 5483，即 `--addr :5483`）、启动审核 worker 与代码提交统计 cron。

### Gitea/GitLab Webhook 注意事项

- 自托管 Gitea 默认 `ALLOWED_HOST_LIST = external`，**拒绝向私网地址投递 webhook**。需在 `app.ini` 增加：

  ```ini
  [webhook]
  ALLOWED_HOST_LIST = 172.16.0.0/12,192.168.0.0/16,10.0.0.0/8
  DELIVER_TIMEOUT = 30
  ```

- **WSL2 部署的 Gitea 回调地址**：WSL2 mirrored 网络模式下 WSL 与 Windows 共享 LAN IP。Gitea 容器内 `localhost` 指向容器自身，webhook 回调的 `BASE_URL` 必须使用宿主的 LAN IP（如 `http://172.24.x.x:3000`），不能是 localhost；用 `wsl ip -4 addr show eth0` 查看实际地址。浏览器访问地址可以与回调地址不同。

## 部署验证（E2E 自测脚本）

```bash
node scripts/e2e-gitea.mjs
# 可用环境变量覆盖：GITEA_URL / GITEA_TOKEN / GITEA_USER / SITE_URL / SITE_ADMIN / SITE_PASS / E2E_REPO
```

脚本覆盖：创建 Gitea 仓库 → 站点添加项目（自动克隆 + webhook 注册）→ 多场景推送（普通 / 合并 / 纯 gitlink）→ 队列审核 → 反代报告页 → 通知内容 → 手动分支比较 → 代码提交手动推送。

## 项目结构

```
src/
  app/
    (app)/            # 登录后页面：仪表盘 / 项目 / 审核 / 代码提交 / LLM 配置 / 设置 / 用户
    api/              # REST API（auth、projects、reviews、webhook、settings、reports…）
    ocr-viewer/       # OCR Viewer 反代（含 /r/* 与 /static/* 同路径反代）
    login|change-password/
  components/         # UI 组件
  db/                 # Drizzle schema 与迁移
  lib/                # 业务库（worker、crypto、git、platforms、notify、reports、settings…）
  proxy.ts            # 会话门禁（原 middleware，Next 16 更名 proxy）
  instrumentation.ts  # 启动钩子：迁移、admin 初始化、worker、viewer、cron
server.js             # 自定义 Node server（Keep-Alive 调优，见下）
drizzle/              # 生成的 SQL 迁移
scripts/e2e-gitea.mjs # Gitea 全链路自测
docs/p0-findings.md   # 环境实测结论（repoDir 映射规则、网络方向、OCR 参数等）
```

## 实现要点（踩坑记录）

- **OCR Viewer Host 校验**：viewer 仅接受 `Host: localhost:<port>` 的请求，反代转发时必须重写 Host 头
- **`ocr viewer --addr :5483`**：必须使用冒号形式才能绑定 0.0.0.0
- **OCR_LLM_URL**：OpenAI 兼容模式使用 base 形式（`https://host/v1`），无需 `/chat/completions` 后缀
- **repoDir 映射**：OCR sessions 目录名规则为绝对路径 `:` → `_`、路径分隔符 → `-`（如 `C:\a\b` → `C_a-b`），详见 `src/lib/slug.ts`
- **自定义 server 与 Keep-Alive**：Node 默认 `keepAliveTimeout=5s`，平台 webhook 客户端（Go）复用空闲连接会产生竞态导致投递丢失；本站强制 `Connection: close` 并调大超时
- **MiniMax-M2.7 等思考模型**：LLM 输出可能以 `<think>...</think>` 开头

## 安全说明

- 项目凭据（HTTPS 密码/token、SSH 私钥、LLM API Key、加签密钥）使用 AES-256-GCM 加密存储，主密钥在服务端 `.env`
- 站点会话 Cookie 为 HttpOnly + SameSite=Lax，不设 Secure 标志（支持纯 HTTP 局域网部署），生产环境建议置于 HTTPS 反代之后
- SSH 私钥运行时写入临时文件（`GIT_SSH_COMMAND` 指定），用后即删
