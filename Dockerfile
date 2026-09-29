# CodeReview4Git 生产镜像：Node 24 + Git 2.4x + 内置 OCR CLI，开箱即用。
# 详见 docker/README.md。
# 刻意不写 `# syntax=docker/dockerfile:1`：该指令会强制 BuildKit 去 registry 拉取
# frontend 镜像，纯净/受限网络（拉不到 Docker Hub）下构建直接失败。本文件只用内置
# frontend 支持的语法，legacy builder 与 BuildKit 均可构建。

# trixie（Debian 13）自带 git 2.47，满足 OCR 要求的 git >= 2.41；
# bookworm（Debian 12）只有 2.39，会在 runner 层的版本断言处直接构建失败。
ARG NODE_IMAGE=node:24-trixie-slim
# OCR CLI 版本，构建期锁定；升级改这里并重建镜像。
ARG OCR_VERSION=1.12.10

FROM ${NODE_IMAGE} AS base
ENV NEXT_TELEMETRY_DISABLED=1 \
    NODE_ENV=production \
    PORT=37031 \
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
COPY next.config.ts tsconfig.json postcss.config.mjs server.js ./
COPY src ./src
COPY public ./public
COPY drizzle ./drizzle
RUN npm run build

# 运行期依赖（--omit=dev）；带编译工具链以便 better-sqlite3 拉不到预编译时源码兜底，
# 工具链只存在于本层，不会进入 runner。
FROM base AS prod-deps
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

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
ARG OCR_VERSION
RUN npm i -g "@alibaba-group/open-code-review@${OCR_VERSION}" \
    && npm cache clean --force \
    && ocr version \
    && mkdir -p /root/.opencodereview/sessions \
    && ocr config set custom_providers._init.url https://example.com/v1 \
    && test -f /root/.opencodereview/config.json

# next.config.ts 未开 output: standalone，必须带 .next + 完整 node_modules + server.js
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=builder /app/.next ./.next
COPY --from=builder /app/public ./public
COPY --from=builder /app/drizzle ./drizzle
COPY package.json next.config.ts tsconfig.json server.js ./

RUN mkdir -p /app/data
VOLUME ["/app/data"]
EXPOSE 37031
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||37031)+'/login').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# 直接 node server.js，不套 npm 包装：信号处理更直接，停机时能干净退出
CMD ["node", "server.js"]
