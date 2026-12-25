# P0 平台结论（实测产品知识，不含实例信息）

> 实例地址、账号、密钥等测试环境信息统一见 `docs/test-environments.md`（不入库）。
> 以下结论均经真实命令验证，实现阶段直接遵循。

## 1. Gitea 部署要点

- **Gitea 默认 `ALLOWED_HOST_LIST = external`，拒绝向私网地址投递 webhook**；需在 app.ini 增加 `[webhook] ALLOWED_HOST_LIST`（放行私网段）与 `DELIVER_TIMEOUT`（默认 5s 过短，建议 30）。
- API：`/api/v1`，token 认证可用 Header `Authorization: token <t>` 或查询参数 `?token=<t>`（后者用于不便设 Header 的场景）。
- Clone：`http://<user>:<token>@<host>/<owner>/<repo>.git` 实测可用（GCM 有 >2000ms provider 探测警告，无害）。

## 2. OCR viewer（v1.12.4，⚠️ 历史 — viewer 依赖已移除）

> 站点已改为原生报告页（`/reviews/<id>`），不再拉起或反代 OCR viewer。以下结论保留作历史参考。

- 启动：`ocr viewer --addr :5483 --open=never`。**`--addr` 必须带冒号形式 `:5483` 绑定 0.0.0.0**（默认 `localhost:5483` 仅回环）。
- **viewer 自带 Host 校验**：请求 Host 头非 `localhost:<port>`（如经 LAN IP 访问）→ 403 Forbidden。网络可达但被应用层拒绝。
- 推论：若做站点反代 `/ocr-viewer/*` → `http://localhost:<port>/*` 时**必须重写 Host 头为 `localhost:<port>`**，否则浏览器经站点访问全部 403。
- 平台容器直连 viewer 无意义（403 + 架构上不需要）。

## 3. LLM（OpenAI 兼容网关）

- `OCR_LLM_URL` 用 base 形式（`https://<host>/v1`，不带 `/chat/completions`）即可，无需 `OCR_USE_ANTHROPIC`。
- MiniMax-M2.7 等思考模型：`content` 可能以 `<think>...</think>` 开头，解析 LLM 失效特征时注意区分正常思考与报错。

## 4. OCR review 实测（关键结论）

命令：
```
ocr review --audience agent --repo <path> --from <sha> --to <sha>
  --format json --output <file> --timeout <min> --concurrency <n>
env: OCR_LLM_URL / OCR_LLM_TOKEN / OCR_LLM_MODEL
```

- **JSON 输出含 `session_id`**（顶层字段，与 `manifest.run_id` 相同）。worker 捕获 sessionUUID 以解析 JSON 为主即可；sessions 目录扫描仅作兜底。
- JSON 顶层结构：`status`("complete"/"skipped")、`llm.{provider,model}`、`summary.{files_reviewed,comments,total_tokens,elapsed}`、`comments[]`、`groups[]`、`session_id`、`manifest.{operation,input.{mode,requested_from,resolved_base,resolved_head,exact_range,source_artifact_sha256},execution.{ocr_version,provider,model},coverage{selected,completed,reused,failed,waived}}`。
- README.md 等非代码文件默认不被审（规则排除）。
- `--from/--to` 接受短 SHA，manifest 回填 resolved 全 SHA。
- 实测 OCR v1.14.6 的 `--from/--to` 使用共同祖先。全 0 SHA 会返回 `is not a valid commit ref`，两个无共同祖先的有效提交会返回 `cannot find merge-base between ...`。空树提交与以它为父提交的目标快照可用于预览首推的全部文件。
- 空范围（before==after）输出 `status: skipped, message: "Review skipped: no items were selected."`，`source_artifact_sha256` 为空串 SHA。
- 已知 OCR 内部特性：当 base 提交本身是纯 gitlink（无 .gitmodules 的悬空子模块）提交时，区间产物可能为空导致跳过（人工构造场景，真实仓库罕见）。

### 4.1 超时与退出码（v1.12.10 → v1.14.6 有破坏性变更）

- `--timeout` 是**每个并发子任务（file group）的预算**（分钟），`0 = 不限`；实际值还要乘以 effort 的 review rounds（low/medium/high = 1/2/3，默认 medium=2）。所以站点传的 120 实际是**每组 240 分钟**。
- 单请求超时另算：`OCR_LLM_TIMEOUT` 或 provider 的 `timeout_sec`（秒），**OCR 默认 300s**；本项目在 `src/lib/ocr-config.ts` 固定写 `timeout_sec: 600`。
- **退出码契约在 v1.14.6 变了**（`reviewManifestRequiresNonZeroExit`）：
  - v1.12.10：只有"全部选中项失败"才非 0 退出；partial（部分文件超时/供应商失败）退 0。
  - v1.14.6：**任何 operational 失败（timeout / provider / configuration / panic / unknown）都非 0 退出**，partial 也一样；只有纯 budget 类失败仍退 0。
  - 实测（v1.14.6，provider 失败）：进程 exit 1，但 JSON 已完整落盘（`status: "failed"`、`manifest.terminal_state: "failed"`）。
  - ⇒ **不能拿退出码判成功**。站点改为按 `manifest.terminal_state` 判定（`src/lib/worker.ts` 的 `isUsableOcrReport`）：非 `failed` 即报告可用，partial 记 `partial` 状态并把失败详情写进 `errorMessage`。
- app 层还有一道硬杀：`worker.ts` 的 `setTimeout((timeoutMin + 5) 分钟)` → Windows `taskkill /T /F`。硬杀时 OCR 的原子写（同目录 `.ocr-out-*` 临时文件 + Close 时 rename）不提交，`data/reviews/<id>.json` 不存在，**且会残留临时文件**。

## 5. repoDir 映射规则（实测确认，⚠️ 曾纠偏一次）

```
C:\Temp\example\clone-test  →  C_Temp-example-clone-test
E:\workspace\project\data\repos\codereview4git
  →  E_workspace-project-data-repos-codereview4git
```

规则：**盘符 `:\` 整体 → `_`**，其余路径分隔符 → `-`。⚠️ 首版实现按「`:` → `_`、分隔符各自替换」处理会多出一个 `-`（`E_-workspace-…`），导致报告 404——以此条为准，单测见 `src/lib/slug.test.ts`。

## 6. 本机工具链

- git / OpenSSH for Windows / node v24+ / npm 11 均可用。
- npm 11.19 启用 allowScripts 策略：本地新增含 install script 的依赖需 `npm install-scripts approve <pkg>` 或在 package.json `allowScripts` 声明；部分工具（shadcn CLI）以 env 注入 `--allow-scripts` 会被拒，改为预装依赖或手工落文件。
- PowerShell 7 为默认 shell；`-N '""'` 这类引号转义易出错（曾导致 ssh 密钥带字面量口令），验证脚本一律写成文件执行。

## 7. GitLab / GitHub 平台差异结论

- **GitLab**：webhook 验签用 `X-Gitlab-Token`（明文比对 secret）；payload 用 `total_commits_count`/`user_name`；API v4 hooks 路径支持 URL-encoded `owner%2Frepo`；SSH 地址为 scp 形式 `git@host:path`。
- **GitHub**：fine-grained PAT 三权分立——**Contents RW 是 git 克隆/推送的前提（与 Administration 无关）**；webhook 增删需 Administration RW；github.com 的 REST API 为 `https://api.github.com`（无 `/api/v3` 前缀，GHE 才是 `<host>/api/v3`）；push payload 用 `commits` 数组长度、`pusher.name`。
- **钉钉加签**：sign = urlencode(base64(hmac_sha256(key=secret, msg=`${ts}\n${secret}`)))。
- **飞书加签**：sign = base64(hmac_sha256(key=`${ts}\n${secret}`, msg=""))——与钉钉刻意相反，曾写反。
