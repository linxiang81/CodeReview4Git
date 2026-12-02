# CodeReview4Git 生产镜像：Node 24 + Git 2.4x + 内置 OCR CLI，开箱即用。
# 详见 docker/README.md。
# 刻意不写 `# syntax=docker/dockerfile:1`：该指令会强制 BuildKit 去 registry 拉取
# frontend 镜像，纯净/受限网络（拉不到 Docker Hub）下构建直接失败。本文件只用内置
# frontend 支持的语法，legacy builder 与 BuildKit 均可构建。

# trixie（Debian 13）自带 git 2.47，满足 OCR 要求的 git >= 2.41；
# bookworm（Debian 12）只有 2.39，会在 runner 层的版本断言处直接构建失败。
ARG NODE_IMAGE=node:24-trixie-slim
# OCR CLI 版本，构建期锁定；升级改这里并重建镜像。
ARG OCR_VERSION=1.14.6

FROM ${NODE_IMAGE} AS base
# HOSTNAME 必须钉成 0.0.0.0：Next 生成的 standalone server.js 用 process.env.HOSTNAME 决定监听
# 地址，而 Docker 默认把 HOSTNAME 设成容器 ID，于是只绑容器主机名 —— 端口发布（走容器 IP）照常
# 正常，容器内 127.0.0.1:37031 却 ECONNREFUSED，HEALTHCHECK 因此永远 unhealthy。
# KEEP_ALIVE_TIMEOUT：同一份 server.js 用它覆盖 keepAliveTimeout（默认 10ms 太短），
# 1000ms 与根目录 server.js 保持一致。
ENV NEXT_TELEMETRY_DISABLED=1 \
    NODE_ENV=production \
    PORT=37031 \
    HOSTNAME=0.0.0.0 \
    KEEP_ALIVE_TIMEOUT=1000 \
    DATA_DIR=/app/data \
    HOME=/root \
    OCR_NO_UPDATE=1
WORKDIR /app

# 完整依赖（含 devDependencies），仅 builder 使用。
# 必须显式 --include=dev：base 层的 NODE_ENV=production 会让 npm 省略 devDependencies，
# 那样 next build 缺 @tailwindcss/postcss / typescript 直接失败。
FROM base AS deps
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --include=dev

FROM deps AS builder
# 刻意不复制 .env：BASE_URL 等是运行期读取，构建期不参与渲染决策
COPY next.config.ts tsconfig.json postcss.config.mjs ./
COPY src ./src
COPY public ./public
COPY drizzle ./drizzle
# .next/cache 是 turbopack/webpack 的构建缓存（~87MB），只对下一次 build 有用，运行期一行都
# 读不到。必须在 builder 阶段删：留到 runner 里 rm 只会加一层 whiteout，层体积一分不减。
RUN npm run build && rm -rf .next/cache

FROM base AS runner
# git：clone/fetch/diff；openssh-client：SSH 凭据；ca-certificates：HTTPS 调 LLM 网关；
# tzdata：cron 时区。
RUN apt-get update && apt-get install -y --no-install-recommends \
      git openssh-client ca-certificates tzdata \
    && rm -rf /var/lib/apt/lists/* \
    && git --version | grep -qE 'git version 2\.(4[1-9]|[5-9][0-9])' \
    && node --version

# 内置 OCR：npm 全局包（静态 Go 二进制 + JS 启动器），PATH 内可直接调用。
# ocr config set 物化 /root/.opencodereview/config.json —— src/lib/ocr-config.ts 的
# readFileSync 无兜底，文件缺失会让首个审核任务报 ENOENT，故必须构建期生成并当场断言。
# 装完顺手删 npm + corepack：运行期只有 node server.js 与 ocr/git 子进程，既不装包也不自更新
# （OCR_NO_UPDATE=1），镜像里不留包管理器少一条被利用后落地载荷的路。
# 但别指望它省体积：这些字节在基础镜像那一层，删除只在本层留 whiteout，实际占用一分不减。
# 断言用 test ! -e 而不是 `! command -v npm`：同一条 RUN 里刚跑过 npm，shell 的命令哈希表
# 里还留着旧路径，command -v 会照报不误（删除其实已生效）。
ARG OCR_VERSION
RUN npm i -g "@alibaba-group/open-code-review@${OCR_VERSION}" \
    && npm cache clean --force \
    && ocr version \
    && mkdir -p /root/.opencodereview/sessions \
    && ocr config set custom_providers._init.url https://example.com/v1 \
    && test -f /root/.opencodereview/config.json \
    && rm -rf /usr/local/lib/node_modules/npm \
              /usr/local/lib/node_modules/corepack \
              /usr/local/bin/npm /usr/local/bin/npm.cmd /usr/local/bin/npx \
              /usr/local/bin/corepack \
    && test ! -e /usr/local/bin/npm \
    && test ! -e /usr/local/lib/node_modules/npm

# next.config.ts 开了 output: 'standalone'：只带 tracing 出的运行时文件（~64MB，含按需
# 收窄的 node_modules），取代整份 node_modules（465MB）+ 完整 .next（99MB）。
# 三条注意：
# 1) standalone 不含 public 与 .next/static（设计上交给 CDN），必须手工 COPY；
# 2) standalone 生成的 server.js 覆盖了本项目 server.js 的两条 HTTP 约定（Connection: close
#    与 headersTimeout），改用 standalone-entry.js 包装它把行为补回来；
# 3) 迁移目录 ./drizzle 是 cwd 相对路径（src/db/migrate.ts），必须整份 COPY：tracing 只带上了
#    drizzle/meta/*.json，migrator 运行期 readdirSync + readFileSync 出来的 .sql 一个都没跟到，
#    漏 COPY 的症状是启动即 "No file ./drizzle/0000_*.sql found in ./drizzle folder"。
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/public ./public
COPY --from=builder /app/drizzle ./drizzle
COPY standalone-entry.js ./

# 断言迁移目录完整：journal 里每条迁移都必须有对应 .sql。
# 少一条，容器启动时 migrator 抛 "No file ./drizzle/000X_*.sql found"，进程直接退出。
# 与其等到部署后才发现起不来，不如在构建期就失败。
#
# 用单段 node 脚本而不是 `test -f ... && node -e ...`：
#   ① 裸 test 在文件不存在时只以退出码 1 失败、**不输出任何信息**；
#   ② `test -f X || { ...; exit 1; } && Y` 依赖 POSIX shell 的左结合与
#      exit 语义——维护者若把 exit 1 换成 false，`&& Y` 会短路返回 0，
#      断言被静默绕过。脚本内部自己 process.exit(1)，不依赖 shell 语义。
RUN node -e "\
const fs=require('fs');\
const journalPath='/app/drizzle/meta/_journal.json';\
if(!fs.existsSync(journalPath)){console.error('错误：缺少 '+journalPath+'（迁移目录没 COPY 进来？）');process.exit(1)}\
let j;\
try{j=JSON.parse(fs.readFileSync(journalPath,'utf8'))}catch(e){console.error('错误：'+journalPath+' 不是合法 JSON：'+e.message);process.exit(1)}\
if(!Array.isArray(j.entries)){console.error('错误：迁移 journal 缺少 entries 数组');process.exit(1)}\
if(j.entries.length===0){console.error('错误：迁移 journal 的 entries 为空，一条迁移都没有');process.exit(1)}\
const missing=j.entries.filter(e=>!fs.existsSync('/app/drizzle/'+e.tag+'.sql')).map(e=>e.tag);\
if(missing.length){console.error('错误：缺失迁移 SQL: '+missing.join(', '));process.exit(1)}\
console.log('迁移 SQL 完整: '+j.entries.length+' 条');"

# 断言本地机密与数据没进镜像：.dockerignore 只挡构建上下文，NFT 静态分析是另一条独立通路，
# 两者任一失效都可能把 .env（CRED_MASTER_KEY）或 data/app.db 打进层里 —— 后者还会被命名卷
# 首次挂载拿去初始化，等于把开发库带进生产。
RUN test ! -e /app/.env && test ! -e /app/data/app.db && test ! -d /app/.git

RUN mkdir -p /app/data
VOLUME ["/app/data"]
EXPOSE 37031
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||37031)+'/login').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# 直接 node standalone-entry.js，不套 npm 包装：信号处理更直接，停机时能干净退出
CMD ["node", "standalone-entry.js"]
