<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## 测试环境

开发与验证测试时，以 `docs/test-environments.md`（该文件已在 `.gitignore` 排除，不入库）为指引：按其记录的环境地址、默认端口与调试流程（`npm run dev`，启用热加载）进行测试。

若发现测试环境本身有问题（服务无法访问、凭据失效、端口/网关异常等），**通知团队**处理，但**不要阻碍其他测试**：继续执行不依赖该问题的其余测试项，并在结果中明确标注受阻项与原因。

## 测试生成物

**测试生成物**（截图、临时脚本、验证产物、导出文件等）一律放在 `.test_assets/` 目录下（已在 `.gitignore` 排除，不入库），**不得放在仓库根目录或其他入库路径**，以免污染 git 工作树、被误提交。例如使用 Playwright/截图工具时，输出文件名须带 `.test_assets/` 前缀（如 `.test_assets/<name>.png`）。

## 文档分工

写文档前先分清读者，避免把实现细节塞进使用者文档：

| 文件 | 读者 | 内容 |
| --- | --- | --- |
| `README.md` | 使用者 / 部署者 | 功能、前置要求、`.env`、启动、LLM 配置、Docker 入口、安全说明 |
| `docker/README.md` | 部署者 | 镜像构建与运行、compose、卷与备份、镜像内置 OCR、故障排查 |
| `docs/p0-findings.md` | 开发者 | 环境实测结论（repoDir 映射规则、网络方向、OCR 参数等） |
| `AGENTS.md`（本文件） | 开发者 / agent | 仓库结构、实现要点与踩坑、E2E 自测脚本、测试约定 |

## 仓库结构

```
src/
  app/
    (app)/            # 登录后页面：仪表盘 / 项目 / 审核 / 代码提交 / LLM 配置 / 通知配置 / 设置 / 用户
    api/              # REST API（auth、projects、reviews、webhook、settings、reports…）
    login|change-password/
  components/         # UI 组件
  db/                 # Drizzle schema 与迁移
  lib/                # 业务库（worker、crypto、git、platforms、notify、notification-configs、reports、settings…）
  proxy.ts            # 会话门禁（原 middleware，Next 16 更名 proxy）
  instrumentation.ts  # 启动钩子：迁移、admin 初始化、worker、cron
server.js             # 本机（npm run dev / npm start）用的自定义 Node server，Keep-Alive 调优
standalone-entry.js   # 容器启动包装：包住 Next 生成的 standalone server.js，补回同样的 Keep-Alive 约定
drizzle/              # 生成的 SQL 迁移
tests/                # 跨模块 / 端到端测试（db/ 下是迁移相关；**不放 src/ 里**，见下）
scripts/              # e2e-gitea.mjs（自测）+ assert-migrations.mjs（构建期迁移断言）
docs/p0-findings.md   # 环境实测结论
```

启动入口有两套，别混：`server.js` 走 `next({ dev })` 完整构建（本机开发与 `npm start`）；镜像里走 `standalone-entry.js`，它包装 Next 生成的 `.next/standalone/server.js`（那份产物里没有本项目 `server.js` 的两条 HTTP 约定）。

## 实现要点（踩坑记录）

- **shiki 服务端高亮与双主题**：报告代码块用 shiki 在服务端预渲染（模块级单例 highlighter，常用语言集，未映射扩展名回退 `text`）；`defaultColor: false` 输出 `--shiki-light/--shiki-dark` CSS 变量，`globals.css` 按 `.dark` class 切换配色，行号用 `.line` 伪元素 counter 实现。shiki 默认 oniguruma 引擎运行期才从 `node_modules/shiki/dist/onig.wasm` 加载，`@vercel/nft` 追不到，靠 `next.config.ts` 的 `outputFileTracingIncludes` 显式纳入
- **shiki 内联底色要靠 `rootStyle: false` 去掉**：`defaultColor: false` 只管 token span 的颜色，`<pre class="shiki">` 仍会输出内联 `style="background-color:#fff;--shiki-light-bg:#fff;..."`，CSS 无法覆盖内联样式，任何外层语义底色都会被它盖掉（表现为"原页有色、这里没色"）。`highlight()` 因此必须传 `rootStyle: false`，底色改由 `.report-code` 容器控制；`--shiki-*-bg` 变量随之无引用，可一并从 CSS 删除
- **项目定时审核（`src/lib/scheduled-review.ts`）**：
  - `projects.schedule_enabled/schedule_cron/schedule_branch/review_prompt`；每个项目最多 1 个 node-cron task，`globalThis` Map 防重；启动（`instrumentation`）/项目 PATCH/克隆成功/归档/删除/恢复时同步 task。
  - **开关语义**：`code_review_enabled` 是自动审核总开关（push + schedule），关闭时定时 task 不注册、worker 跳过、queued 自动审核记录标 skipped；`status`（接收 Webhook 推送）只管 webhook，不影响定时审核；`schedule_enabled` 只控制定时审核。
  - tick 在项目锁内 fetch，严格解析 `refs/remotes/origin/<branch>` tip；命中 `findLatestEffectiveReviewForCommit` + `isEffectivelyReviewed` 直接跳过（不建 skipped 标记记录）；增量基准只取同项目同分支「自动审核来源（push/schedule 及 retry 链）完整成功且 errorMessage 为空」且是 tip 祖先的提交；无基准时默认分支/无默认分支走单提交模式（`--commit tip`），特性分支取与 `origin/<defaultBranch>` 的 merge-base（等于 tip 则跳过）。插入 `triggerType="schedule"`、`commitSha=tip` 的 queued 记录并复用现有 worker 队列；不写 `push_events`。
  - 自定义提示词 `projects.review_prompt` 在 worker 写入本次审核专属 `OCR_HOME/review-prompt.md`，通过 OCR `--background-file <绝对路径>` 传入（版本以 Docker 的 `OCR_VERSION=1.14.16` 为准，该参数 1.14.16 已确认支持）；随 OCR_HOME 在 finally 清理。
- **OCR_LLM_URL**：OpenAI 兼容模式使用 base 形式（`https://host/v1`），无需 `/chat/completions` 后缀。使用者侧的说法已写进 `README.md`「LLM 配置」
- **每次审核一个独立 OCR_HOME（为将来并行预留）**：OCR 的 `config.json` 与 `sessions` 都在 `$OCR_HOME`（默认 `~/.opencodereview`）。站点每次审核前用 `getOcrHomeDir(recordId)` 在 `DATA_DIR/ocr-home/<recordId>` 建独立目录，把配置写进去（`writeOcrHomeConfig`），spawn 时传 `OCR_HOME`，结束在 `finally` 里整目录删除。
  - **为什么不写全局配置**：全局 config.json 是「读-改-写」共享文件，并行审核会互相覆盖 provider（OCR 在进程启动时才读 config.json，覆盖窗口正好落在启动瞬间）。改成每次一个目录后天然隔离，将来并行不需要再改这一层
  - **以全局配置为底复制**：`writeOcrHomeConfig` 先读 `~/.opencodereview/config.json` 作底（文件缺失/损坏退回 `{}`），保留用户的 `language`、`mcp_servers` 等设置，再叠加 `custom_providers.site-llm-<id>` 与可选 language 覆盖。全局文件从此只读
  - **清理必须覆盖所有出口**：超时是 `taskkill /T /F` 硬杀，成功/失败/超时/抛异常都要删目录，所以放在 `try/finally` 里。`fs.rmSync` 带 `maxRetries`（Windows 上 OCR 刚退出时 `.lock` 可能还占着句柄）
  - **session uuid 必须在清理前取**：`captureSessionUuid` 首选报告 JSON 里的 `output.session_id`（每份报告都有，实测），兜底才扫 `<OCR_HOME>/sessions`。目录删掉后兜底失效，但网页显示的 `ocrSessionUuid` 走首选路径，不受影响
  - **报告页不受影响**：报告走 `--output DATA_DIR/reviews/<id>.json`，与 OCR_HOME 无关
  - **OCR 会自己创建 OCR_HOME**：目录不存在也能跑（实测），但仍主动建好 `sessions` 子目录，避免依赖其内部实现
  - **改 language 的语义**：`null`（从未配置）与空串（已清空）都表示「不覆盖」，沿用全局值；非空才覆盖。旧版写进全局配置的 `codeReview4GitLanguage` 标记会在复制时按 `previous` 还原一次并从副本移除
- **LLM 请求聚合头（`x-session-id`）**：每次审核的每一次 LLM 调用都带 `x-session-id: cr4g-<审核记录 id>`，让网关侧按「一次完整审核」聚合（计费/配额/观测）。机制与踩坑（OCR v1.14.6 实测）：
  - **走 `OCR_LLM_EXTRA_HEADERS` 环境变量，不写 provider 配置**：provider 级的 `extra_headers` 会随 OCR_HOME 的 config.json 每次重写，而环境变量按 spawn 传递（`spawnOcr` 的 `extraEnv` 参数），天然隔离、不串味
  - **与 OCR_HOME 配合**：`OCR_HOME` 与 `OCR_LLM_EXTRA_HEADERS` 都在同一个 `extraEnv` 里传给子进程，两者都是按 spawn 隔离的
  - **全局 `llm.extra_headers` 在本站路径上完全不生效**：站点走 `ocr review --provider site-llm-<id>`（custom provider），只有「环境变量」和「provider 级 `extra_headers`」两条路可用
  - **同名 key 环境变量优先**（provider 与 env 不同名时两者合并）
  - **保留字会硬失败**：`authorization` / `content-type` / `user-agent` / `x-api-key` 撞上会报 `conflicts with a reserved header`；`host` / `content-length` / `accept` 允许写入但被 HTTP 库忽略
  - **值里不能含逗号**（逗号是 `key=value` 的分隔符，含逗号会被截成错误的请求头 → `invalid extra header ...: expected key=value`）。故 `buildExtraHeadersEnv` 对含逗号的值直接抛错
  - **key 大小写不敏感**（`X-Session-ID` 与 `x-session-id` 视为同一 key，后写覆盖先写）
  - **聚合键用审核记录 id，不用 OCR 的 session uuid**：OCR 的 `session_id` 是 UUID 且在 LLM 请求发出**之后**才生成，无法事前注入。重试会插入新记录（`retry_of_id`），故重试属新聚合桶
- **新分支首推**：Webhook 保留全 0 `before` 用于识别首推并按分支去重。Worker fetch 后解析共同祖先，优先项目默认分支。没有共同祖先时，OCR 使用空树提交与目标树快照组成的区间，提交统计和日志读取真实目标 SHA。
- **repoDir 映射**：OCR sessions 目录名规则为绝对路径 `:` → `_`、路径分隔符 → `-`（如 `C:\a\b` → `C_a-b`），详见 `src/lib/slug.ts`
- **自定义 server 与 Keep-Alive**：Node 默认 `keepAliveTimeout=5s`，平台 webhook 客户端（Go）复用空闲连接会产生竞态导致投递丢失；本站强制 `Connection: close` 并调大超时（容器路径靠 `KEEP_ALIVE_TIMEOUT` 与 `standalone-entry.js`，见 `docker/README.md`）
- **drizzle 迁移与 cwd**：`migrationsFolder: "./drizzle"` 是 cwd 相对路径，standalone 产物里 tracing 只跟到 `drizzle/meta/*.json`，`.sql` 必须由 Dockerfile 整份 `COPY`。**现为双保险**：`next.config.ts` 的 `outputFileTracingIncludes` 也显式纳入 `./drizzle/**/*.sql` 与 `drizzle/meta/_journal.json`（两条独立通路，tracing 与 COPY 任一失效都不会让迁移目录消失）；Dockerfile 另有构建期断言，journal 里缺 `.sql` 直接构建失败
- **迁移在启动时自动执行**：`src/instrumentation.ts` 的 `register()` → `runMigrations()`。Next 语义是 register 必须在 server ready 前完成，所以迁移失败 = 进程起不来，这是**期望行为**（带着半套 schema 跑才会出现"功能不正常"）。`src/db/migrate.ts` 在 migrate 之后另做两道校验：(1) journal 里存在但库里没生效的迁移 → 抛错；(2) `schema.ts` 期望的表/列在库里缺失 → 抛错
- **迁移「已生效」判定：身份用 when，内容用 hash**：`__drizzle_migrations` 里 `created_at` 存的是 journal 的 `when`（= drizzle 的 `folderMillis`，迁移的身份），`hash` 存的是迁移文件内容的 sha256。`src/db/migrate.ts` 的 `classifyMigrations` 先按 `when` 认定身份，再按 `hash` 校验内容有没有被改动过。**只看 hash 会漏**——journal 里两条不同 tag 的 .sql 内容完全相同（sha256 相同）时，先应用的那条会让后一条被误判为已应用（实测：已应用 when=3000 的 0000_a，再引入内容相同、when=500 的 0001_b，drizzle 静默跳过 0001_b，按 hash 判定会认为它已应用 → 假阴性）；**只看 when 会漏**「已应用的迁移文件事后被改动」
- **迁移目录探测的 standalone 判据不依赖 Next 私有变量**：`__NEXT_PRIVATE_STANDALONE_CONFIG` 是私有 API（下划线前缀 = 无稳定性承诺），Next 大版本升级后可能改名或移除，届时向上探测会静默失效。故保留第二判据：standalone 的 server.js 会 `process.chdir(__dirname)`，cwd 末段是 `standalone`、上级是 `.next`，用形状判断即可，不依赖任何私有变量
- **`__drizzle_migrations` 表结构要先校验**：极旧版本 / 手工建表的场景下可能没有 `hash` 列，drizzle 自己的 migrator 会先 SELECT hash → 抛 `no such column: hash`（与真实根因无关的错）。故 `assertMigrationsTableSchema()` 在 `migrate()` **之前**查列并给出可读提示
- **迁移未生效分三种，按严重程度分级处理**（顺序即 `src/db/migrate.ts` 里的处理顺序）：
  1. **missing**（when 回退，迁移被 drizzle 静默跳过）→ **硬拦截**，最先报。
     drizzle 判重只看 `when`，`when` 没变就不会重跑 → 库结构永远缺这部分，
     新代码访问新列直接 `no such column`。修复：改 `when`（SQL 已生效时）
     或手工执行 SQL + 补记记录。**先报它**，因为报错最具体；先报 drift 的话
     运维只看到「缺表 users」这种表象，得自己反推是哪条迁移没跑。
  2. **drift**（库结构与 schema.ts 不一致，缺列）→ **硬拦截**，运行时会 500。
     放在 drifted 告警**之前**：若先打「不影响运行」的告警再撞硬失败，
     运维容易按告警文案误判为「告警无所谓」，忽略真正的失败原因。
  3. **drifted**（已应用的迁移文件事后被改动，hash 对不上）→ **只告警，不阻断**。
     drizzle 按 `when` 判重、`when` 未变就不会重跑 → 库结构仍由当初执行的 SQL
     决定，**不影响运行时功能**。实测：文件被改后 drizzle 不报错也不重跑。
     阻断它会造成不必要的运维中断（给已应用的迁移加一行注释就会 hash 变）。
     告警里的 UPDATE 必须用 `WHERE created_at IN (...)`（多条时）——用
     `= 123 或 456` 不是合法 SQL，运维照抄会报语法错误。
  ⚠️ 无论哪种根因都**不要改 journal 里的 when**（对 drifted 尤其致命：改大会让
  drizzle 重跑已生效的 SQL，撞 "table already exists"，库停在中间状态）。
- **构建期迁移断言在 `scripts/assert-migrations.mjs`**（不内联 `node -e`）：
  内联脚本经 `/bin/sh -c` 执行，双引号包裹时 tag 里的 `"` / 反引号 / `$(...)`
  会被 shell 展开或截断；独立文件没这层转义，还能被本地与 CI 复用
  （`tests/assert-migrations.test.ts` 有 12 个用例）。脚本内部自己
  `process.exit(1)`，不依赖 shell 的 `&&` / `||` 语义——真正能绕过
  `test -f X || { ...; exit 1; } && Y` 的路径是**删掉块里的 exit 1**
  （块内最后命令返回 0 → `&& Y` 继续执行 → 整条 RUN 返回 0）；
  把 `exit 1` 换成 `false` 反而**不会**绕过（false 退出码非 0，RUN 仍失败）。
  脚本对畸形 journal 全部走可读报错（不抛原始 TypeError）：journal 不是对象
  （含 JSON.parse 返回 null）、entries 不是数组、entries 为空、entry 缺 tag /
  是 null / tag 类型不对、**tag 含路径分隔符或父目录引用**（tag 会被拼成
  `${tag}.sql` 再 path.join(dir, …) 探测，tag 含 `../` 会**逃出迁移目录**——
  实测 `../outside` 会命中目录外的同名文件并被误判为「存在」，断言失效）。
  校验逻辑抽成导出的 `checkMigrationsDir(dir)`（返回 `{ok, count}` 或
  `{ok:false, error}`），测试直接调用，不必每个用例起一个 node 进程
  （Windows 上单次约 1.5s，10 个用例就是 15s，会拖垮并行测试的整体超时）。
  「是否直接运行」的判定必须 **try/catch**（`realpathSync(argv[1])` 在
  argv[1] 不存在时抛 ENOENT，而判定在模块顶层执行 → 会把**导入方整个带崩**）；
  且**两侧都要 realpath 归一化**（只归一化一侧时，通过符号链接调用会不命中
  → 断言被静默跳过、脚本退出 0）。
- **`__drizzle_migrations` 表结构要校验两列**：drizzle 建的是
  `(id, hash, created_at)`——`created_at` 存迁移的 when（身份），`hash` 存文件
  内容的 sha256。**两列都要查**：只查 hash 会让「有 hash 但缺 created_at」的表
  漏过去，下一步 `SELECT created_at, hash` 就抛 `no such column: created_at`。
  校验必须在 `migrate()` **之前**（drizzle 自己的 migrator 会先 SELECT，抢先抛那句错）
- **不能用「归一化后的哈希」对比库里的 hash**：drizzle 写入库的是**原始字节**的
  sha256，原始文件的归一化哈希无法从库里反推。所以纯注释/空白改动必然被判为
  hash 不符——只能靠「drifted 只告警」来降低误伤成本，不能靠归一化消除
- **drizzle migrator 会静默跳过 `when` 回退的迁移**：判重逻辑是 `Number(lastDbMigration.created_at) < migration.folderMillis`（`node_modules/drizzle-orm/sqlite-core/dialect.js` 的 `migrate()`，drizzle-orm@0.45.x；实测该字面量存在），**不报错、不回滚**。触发条件在真实升级里不罕见：机器时钟回调、cherry-pick 合并两个分支的 journal、手工编辑 `meta/_journal.json`。命中后新代码访问新列直接 `no such column`，日志里一句错误都没有。`src/db/migrate.ts` 的校验就是专门堵这个洞的；`tests/db/migrate.test.ts` 有对应回归用例
- **测试文件不放 `src/` 下**：Next/Turbopack 生成 standalone 产物时，会把 **instrumentation 依赖链所在目录的整个内容**原样 COPY 进去（实测 `src/db/` 下的 `.ts`、甚至 `.txt` 都会进 `.next/standalone/src/db/`）。`src/instrumentation.ts` → `@/db/migrate` → `@/db` 这条链让 `src/db/` 整目录进产物。后果：① 测试代码进生产镜像；② vitest 默认 exclude 不含 `.next/`，`npm test` 会把产物里的测试副本也当测试跑一遍，在错误 cwd 下失败（报一堆与代码无关的失败）。故数据库相关测试放 `tests/db/`；`tests/build-hygiene.test.ts` 有守卫。`src/lib/` 不受影响（不在依赖链上）。Next 的 `outputFileTracingExcludes` 在 Windows 上无效（内部 `path.join` 拼绝对路径得到反斜杠，picomatch 的 `**` 跨不过去，实测所有 pattern 都 match=false）
- **vitest 的 exclude 要含 `.next/`**：vitest 默认 exclude 只有 `**/node_modules/**` 与 `**/.git/**`，`.next/` 不在其中，见 `vitest.config.mts`
- **journal 结构必须在 migrate 之前校验**：drizzle 自己的 `readMigrationFiles()` 读同一份 journal 且**不校验结构**，结构坏掉时它先抛 `journal.entries is not iterable`（与真实原因无关的错）。`src/db/migrate.ts` 因此先自己 `readJournal()` 校验（entries 是数组、每条有 when/tag），再交给 drizzle
- **迁移目录探测只在 standalone 下向上找**：cwd 下的 `./drizzle` 优先；向上探测（最多 3 层）**只在** standalone 运行时启用（判据见上）——镜像布局是 `/app/drizzle` + `/app/.next/standalone/server.js`，从 standalone 目录启动需要往上找。无条件向上探测会在开发机上误命中仓库外的同名目录并执行错误的迁移集
- **单实例前提**：多副本共享同一个 SQLite 文件并发启动是**不支持**的用法。drizzle 的 `migrate()` 把「跑 SQL + 记 __drizzle_migrations」包在一个事务里，并发时不会读到半提交状态（实测 6 进程并发无假阳性），但后到的实例会撞 SQLITE_BUSY（better-sqlite3 默认 busy_timeout=5000ms）。扩容到多副本共享数据卷前需重新评估
- **改 `schema.ts` 必须跑 `npx drizzle-kit generate`**：否则迁移"成功"了但新列不存在，代码运行期才 500（漂移校验会拦下，但别依赖它兜底）。drizzle-kit 在"同批既有新增表又有删除表"时会弹交互式改名确认（无 TTY 直接失败），拆成两次 generate 即可
- **MiniMax-M2.7 等思考模型**：LLM 输出可能以 `<think>...</think>` 开头
- **OCR 退出码不能当成功依据**：OCR v1.14.6 起，partial（部分文件因超时/供应商错误失败）也以**非 0** 退出（v1.12.10 只在"全部失败"时非 0），但报告已完整落盘。worker 按 `manifest.terminal_state` 判可用性（`isUsableOcrReport`），partial 记 `partial` 状态并把失败详情写进 `errorMessage`；**不要改回 `result.code === 0`**，否则部分超时会丢掉已生成的评论（报告页对 `status === "success"` / `"partial"` 均渲染）
- **失败原因从报告 JSON 取，不从 stderr 猜**：`src/lib/ocr-diagnose.ts` 的 `diagnoseFromReport()` 读 `retry_report.requests[].attempts[]`（`error_class` + `status_code`）与 `manifest.coverage.failed[].classification`；报告 JSON 缺失（OCR 启动期失败）才退回 `diagnoseFromOutputText()`。
  - **别再用"取 stderr 第一行"**：OCR 把成功提示 `[ocr] Results written to ...` 打在 stderr **第一行**，真因（`Error: ...`）在最后一行或根本不在 stderr 里。旧实现取第一行 → 用户看到「审核失败（退出码 1）: [ocr] Results written to .../105.json」（线上 #105/#66 的真实故障）。`diagnoseFromOutputText` 取 `Error:` 行 / 最后一行。
  - **别对整段文本做裸数字匹配**：旧 `classifyFailure` 把报告 JSON 的 sha256 十六进制也纳入匹配 → 哈希里偶然出现 `429` 就误报「限流」。现在只在选中的那一行上匹配，且 401/429 要求带 `http` 上下文。
  - **各失败形态的报告 JSON**（实测，OCR v1.14.6）：provider HTTP 4xx/5xx → `attempts[].status_code`；连接失败 → `attempts[].error_class="network"` + `failure_phase="transport"`；工具轮次耗尽 → `coverage.failed[].classification="budget"`（**无** `retry_report`）；provider 未配置 / 无效 commit ref → **无报告 JSON**（stderr 是启动期错误，信息完整）。
  - **LLM 失效告警判据用结构化字段**（`OcrDiagnosis.llmFailure`），不要再用 `failure.startsWith("LLM")`：#105 网关 404 持续 11 秒、7/7 文件全失败，却因文案不以 "LLM" 开头而没发系统告警。`budget` 类（LLM 正常响应、工具轮次用尽）**不算** LLM 失效。
- **`--timeout` 是每个子任务组的预算**，实际值 = 传入值 × effort 的 review rounds（medium=2），所以站点传 120 = 每组 240 分钟；app 层另有一道 `timeoutMin + 5` 分钟的硬杀（`taskkill /T /F`），硬杀后 OCR 的原子写不提交，报告会缺失并残留 `.ocr-out-*` 临时文件
- **通知配置（notification_configs）**：可复用的钉钉/飞书机器人，一条 = 一个平台；`webhook_url_enc` 与 `secret_enc` 都加密存储且**不回显**（编辑时留空 = 保持不变，列表只给 host + 尾 6 位脱敏预览）。使用处是多选：`project_notify_configs`（项目 ↔ 配置）与 `system_notify_configs`（scope=`report`/`alert` ↔ 配置），**全不选 = 不通知**。停用（`enabled=0`）的配置仍要显示在选择列表里（标注「已停用」），只是发送时跳过——**不静默清空绑定**
- **删除项目是「归档式删除」，不是物理删**（`src/lib/project-deletion.ts`）：
  - **为什么不能物理删**：`review_records.project_id` / `push_events.project_id` → `projects(id)` 的外键是 `ON DELETE NO ACTION`（实测：库里有审核记录时 `DELETE FROM projects` 直接报 `FOREIGN KEY constraint failed`）。要保留历史审核结果就必须保留一行项目记录撑住外键
  - **归档 = 清凭据 + 注销平台 webhook + 解绑通知配置 + 标 `deleted_at` + 删本地克隆目录**；保留审核记录、报告文件（`data/reviews/<id>.json`）、推送事件、项目名称与 gitUrl（历史列表要显示项目名、SHA 要能跳平台 commit 页）
  - **顺序不可调换**：先用现有凭据注销 webhook，再清凭据。反了就再也注销不掉平台侧的 hook
  - **无历史直接物理删行**（`review_records` 与 `push_events` 都没有）→ 不留归档痕迹，slug 立即可复用。这条同时覆盖了「取消创建」的回滚路径；**两条路径都会先注销平台 webhook、再删本地克隆目录**——项目行一旦删掉就再也注销不掉平台侧的 hook
  - **`purge=1` 是彻底物理删除**（连历史与报告文件一起删），**只给「取消创建」回滚用**，UI 的「删除」按钮不暴露这个入口
  - **恢复需要重新提供凭据**（归档时已清空）；恢复后必须补一次 `fetchProject`——`cloneProject` 在目录已存在时直接返回「已存在」而不更新远端，否则本地仓库停留在删除前的旧状态
  - 已归档项目一律 409：PATCH / POST（clone·fetch·sync）/ branches / webhook / 手工审核；`/api/webhook/<id>` 收 push 返回 403；重试接口拦下（否则会造一条注定失败的记录）
  - `worker.ts` 见 `project.deletedAt` 直接标失败（覆盖删除瞬间正在跑的记录）；归档时把 `queued` 记录标 `skipped`（否则 worker 拿 `localPath=null` 标失败，日志全是噪音）

- **`/reviews/commit/{sha}` 是 Route Handler，不是页面**：`src/app/reviews/commit/[commitId]/route.ts` 返回 JSON（`{record, project, output, message}`），供 agent / curl 直接读。关键约定：
  - **为什么必须是 route.ts**：Next 不允许同一路由段同时有 `page.tsx` 与 `route.ts`（`node_modules/next/dist/docs/01-app/01-getting-started/15-route-handlers.md`）。要「同址、彻底不渲染、只出 JSON」只有删掉 page.tsx 换 route.ts 这一条路
  - **鉴权沿用 `requireReviewViewAccess()`，一行不改**：它内部 `redirect("/login")` 抛的 `NEXT_REDIRECT` 会被 Route Handler 的 `handleHandlerError`（`node_modules/next/dist/server/route-modules/app-route/module.js`）转成 **307 + Location**。实测：无会话且未开匿名查看 → 307 `/login`；`mustChangePassword` → 307 `/change-password`。**不要**为了「返回 401 JSON」去改这个函数——那是全站共用的
  - **必须显式写 `Cache-Control`**：Route Handler 默认**不带** Cache-Control，而旧的 SSR 页面带的是 `private, no-cache, no-store, max-age=0, must-revalidate`。不补的话，反代可能把「未登记」的 404 缓存住——而 README 文档化的轮询语义恰恰依赖同一地址从 404 变成 200。三条返回路径（200 / invalid / not_found）都要带
  - **`record` 剔除 `reportPath`（服务器本地绝对路径）、`llmConfigId`（内部 id）与作者姓名/邮箱类字段 `mainAuthorName` / `mainAuthorEmail` / `authorsJson` / `latestCommitterName`**，其余原样保留（含 `errorMessage` / `skipReason`）。本地址可匿名查看，作者信息不外泄；字段名实际为 `authorsJson`（复数），代码里同时删 `authorJson` 防命名漂移。报告里的 provider 名 `site-llm-<llmConfigId>` 会从 `output.llm.provider`、`output.manifest.execution.provider` 把删掉的 id 带回来，故 `sanitizeReportOutput` 在掩码（对 output 全文与 `errorMessage`/`skipReason` 的 `site-llm-<id>` 统一掩为 `site-llm`，登录后的 `/api/reviews/[id]` 返回原文、不掩码）基础上再删顶层诊断字段 `llm`/`summary`/`tool_calls`/`groups`/`session_id`/`retry_report`（provider 与模型、token/耗时、工具统计，与 `record` 重复；`session_id` 与 `record.ocrSessionUuid` 重复（worker 即从该字段写入），`retry_report` 是逐请求重试诊断明细、无 `record` 之外的 code review 信息），`manifest` 整体删除（含 coverage 文件级覆盖统计：已选/完成/失败/被排除文件明细——该接口的 code review 消费场景不用它，站内详情页与失败诊断仍读原始报告文件，不受影响）。报告读取走共享 `src/lib/report-output.ts` 的 `readReportOutput`（异步、16MiB 上限、路径须在报告目录下、解析结果须为对象、失败留 `[report]` 日志返 null），与上述 API 共用。查库异常在本 handler 内转 JSON 500（`internal_error`）+ `Retry-After` + `NO_CACHE`；`requireReviewViewAccess` 在 try 外，307 行为不变。`project` 只给 `{id, name}`
  - **用 delete 剔除字段而不是解构**：解构出的未使用变量会被 eslint 的 `no-unused-vars` 报出来（该规则默认 `ignoreRestSiblings=false`）
  - **`RouteContext<"/reviews/commit/[commitId]">` 的类型由 Next 生成**：新加路由后 `npx tsc --noEmit` 会报 `Cannot find name 'RouteContext'`（连同其它路由一起报），需先跑一次 `next build` 让 `.next/types/routes.d.ts` 收录该路径
  - `ReviewDetailView` 的 `commitPage` prop 现在没有调用方传 `true`（唯一使用者是已删的 commit 页面）——**刻意不清理**，如需清理单独提一次死代码整理；其 `commitHref` 指向本 JSON 地址，必须用原生 `<a target="_blank" rel="noopener noreferrer">`（参考 `RefCell`），不能用 `next/link` 做 SPA 导航（会按 RSC 载荷请求该路径）

- **Git 连接（git_connections）**：Git 平台的登录信息统一存在 `git_connections` 表，`projects` 只留 `git_connection_id` 外键。关键约定：
  - **凭据只有一处**：`projects` 上不再有 `username_enc` / `password_enc` / `ssh_key_enc` 三列（迁移 0012 已删）。任何代码若从项目行取凭据都是错的，一律走 `resolveProjectCreds()`
  - **平台与 API 地址是「冗余副本」**：`projects.platform` / `projects.api_base_url` 是建项目时从连接复制的一份，**不回写**。原因：连接被删 / 被改都不应让历史审核记录的 commit 链接与 webhook 验签错位（入站验签读的是项目自己的副本）
  - **API 地址的运行时来源是项目副本**：`platforms.ts` 的 `normalizeApiBase(project, connection)` **优先取项目副本**——项目副本 = 该项目 webhook 实际注册在哪个地址，注销必须打到当初注册的地址（打到别的地址会 DELETE 不存在的 hook，平台侧残留持续投递的孤儿 hook）。连接的地址是次选，只在项目副本为空时兜底
  - **改连接的 API 地址不回写已有项目**：PATCH 返回 `apiBaseUrlChanged` + `affectedProjects`，前端必须提示「地址修改仅对新项目生效，已有 N 个项目仍用原地址」。静默改地址会让用户以为改了就生效
  - **host 匹配**：`hostOf()` 用 `new URL().host`，**端口参与比较**、userinfo 被 `URL` 自动剥离。匹配到**唯一**连接才自动切换；0 个或多个都不自动切（用户手动选过则本次弹窗内不再自动切）
  - **删连接**：有 active 项目引用 → 409 拦下（凭据是运行期刚需，静默让一批项目集体失败是最糟体验）；只被归档项目引用 → 允许删，`ON DELETE SET NULL` 自动置空
  - **停用连接** = 拒跑新审核任务（worker 标失败「Git 连接已停用」），项目自身 `status` 不变，列表加「连接已停用」标
  - `resolveProjectCreds()` **必须区分三种状态**：`ok` / `unbound`（未绑定或连接已删 → 配置问题）/ `decrypt_failed`（`CRED_MASTER_KEY` 换过 → 环境问题）。合并成一个 null 会让排查走错方向
  - **凭据验证必须双验**：平台 API「当前用户」端点验凭据 + `ls-remote` 验仓库可达。只靠 ls-remote 会被公开仓库骗过（实测 Gitea 公开仓库用错误 token 甚至无凭据都能 ls-remote 成功，exit 0）
  - **API 验据 401/403 不阻断**（`verifyApiCredentials` 的 `fatal=false`）：账号密码型凭据对平台 API 一律 401（各平台认证头都只认 token），但能正常 clone。当成拒绝会让本来能用的凭据建不了连接。结果记进 `git_connections.api_verified` 字段，列表页显示「平台 API：可用/不可用」
  - **连接停用要在 webhook 入口就拦**：`/api/webhook/[projectId]` 检查连接的 `enabled`，返回 403。否则每个 push 都会建一条审核记录、再被 worker 标成失败，记录列表里全是无意义的失败条目
- **迁移 0011/0012 的守卫**：0011 里有一条「条件插入 + NOT NULL 冲突」的哨兵——条件是「存在未归档且（`password_enc` 为空 或 `ssh_key_enc` 非空）的项目」。这类项目的凭据无法进连接表（连接表只接受 HTTPS 凭据），`ssh_key_enc` 会在 0012 被删掉，属**不可逆丢失**，故强制中止整次迁移并回滚（drizzle 把所有迁移放在同一事务里）。守卫条件必须覆盖 0012 的删列范围，只查 `password_enc IS NULL` 会漏掉「HTTPS 与 SSH 凭据同时存在」的混合行。原始报错 `NOT NULL constraint failed: git_connections.password_enc` 由 `src/db/migrate.ts` 的 `translateMigrationError()` 翻译成可读提示。**别把这条守卫删掉**——它挡的是「删列前没确认数据前提」这个不可逆操作
- **0011 的 origin 推导表达式**：从 `git_url` 推 `api_base_url`（剥 userinfo、不含子路径）。userinfo 的处理要特别注意位置换算——`instr(substr(...), '@')` 返回的是 **authority 内的相对位置**，不能直接当原串的绝对位置传给外层 `substr`（实测会把 `https://user:pw@host/o/r.git` 推成 `https://t`）。`tests/db/git-connections-migration.test.ts` 覆盖了 7 种 URL 形态，改这个表达式前先跑那个测试
- **SSH 支持已完全移除**：`git.ts` 无 ssh 分支、`commit-links.ts` 无 ssh 回退分支（`resolveCommitLinkTarget` 只从 http(s) gitUrl 推导）、项目弹窗无 SSH 选项。生产库确认无 SSH 项目
- **已知限制**（不是缺陷，是刻意留下的边界）：
  - `syncWebhookForProject` 是「先注销、后注册」。若平台瞬时不可达导致注销失败而随后注册成功，平台侧会留下 2 个 hook——重复投递会被去重逻辑吸收，不产生数据错误。这是改造前就有的行为
  - 恢复弹窗的「该连接已删除」判定按**连接名**匹配（归档时快照的是名字）。连接改名后仍在，会被误报为「已删除」——用户仍能在下拉里看到并选中它，只是提示文案不准
  - `api_verified` 只在创建 / 改密码时更新。凭据在平台侧被吊销后列表仍显示「可用」，直到下次改密码或建项目时才会被发现

## E2E 自测脚本

```bash
node scripts/e2e-gitea.mjs
# 可用环境变量覆盖：GITEA_URL / GITEA_TOKEN / GITEA_USER / SITE_URL / SITE_ADMIN / SITE_PASS / E2E_REPO
```

脚本覆盖：创建 Gitea 仓库 → 站点添加项目（自动克隆 + webhook 注册）→ 多场景推送（普通 / 合并 / 纯 gitlink）→ 队列审核 → 站内报告页 → 通知内容 → 手动分支比较 → 代码提交手动推送 → **删除项目后历史审核记录仍可查**（归档式删除）。测试实例地址与凭据见 `docs/test-environments.md`；它会真的在 Gitea 上建仓并推送，只对测试实例使用。
