# P0 平台结论（实测产品知识，不含实例信息）

> 实例地址、账号、密钥等测试环境信息统一见 `docs/test-environments.md`（不入库）。
> 以下结论均经真实命令验证，实现阶段直接遵循。

## 1. Gitea 部署要点（WSL Docker）

- WSL 空闲自动关机会杀掉容器：需保持 WSL 存活（常驻 `wsl sleep infinity`），重启命令 `wsl -d Ubuntu -- docker start <容器名>`。
- **Gitea 默认 `ALLOWED_HOST_LIST = external`，拒绝向私网地址投递 webhook**；需在 app.ini 增加 `[webhook] ALLOWED_HOST_LIST`（放行私网段）与 `DELIVER_TIMEOUT`（默认 5s 过短，建议 30）。
- API：`/api/v1`，token 认证可用 Header `Authorization: token <t>` 或查询参数 `?token=<t>`（后者用于不便设 Header 的场景）。
- Clone：`http://<user>:<token>@<host>/<owner>/<repo>.git` 实测可用（GCM 有 >2000ms provider 探测警告，无害）。

## 2. 网络方向（WSL2 mirrored 模式）

`wslinfo --networking-mode` = mirrored 时 WSL 与 Windows 共享 LAN IP（DHCP 分配，勿写死）：

| 方向 | 结论 |
|------|------|
| WSL → localhost:<Windows 端口> | ✅ mirrored localhost 直通 |
| Gitea 容器 → 共享 LAN IP:<Windows 端口> | ✅ webhook 回调路径 |
| Gitea 容器 → docker bridge 网关 / LAN 网关 | ❌ 不可用作回调 |
| 容器内默认无 `host.docker.internal` | ExtraHosts 未配置 |

**Webhook 回调地址必须用「容器可达的宿主 IP」**（不能是容器内 localhost，也不能是容器网关）；IP 为 DHCP 分配，E2E 脚本应动态获取而非写死。

## 3. OCR viewer（v1.12.4，⚠️ 历史 — viewer 依赖已移除）

> 站点已改为原生报告页（`/reviews/<id>`），不再拉起或反代 OCR viewer。以下结论保留作历史参考。

- 启动：`ocr viewer --addr :5483 --open=never`。**`--addr` 必须带冒号形式 `:5483` 绑定 0.0.0.0**（默认 `localhost:5483` 仅回环）。
- **viewer 自带 Host 校验**：请求 Host 头非 `localhost:<port>`（如经 LAN IP 访问）→ 403 Forbidden。网络可达但被应用层拒绝。
- 推论：若做站点反代 `/ocr-viewer/*` → `http://localhost:<port>/*` 时**必须重写 Host 头为 `localhost:<port>`**，否则浏览器经站点访问全部 403。
- 平台容器直连 viewer 无意义（403 + 架构上不需要）。

## 4. LLM（OpenAI 兼容网关）

- `OCR_LLM_URL` 用 base 形式（`https://<host>/v1`，不带 `/chat/completions`）即可，无需 `OCR_USE_ANTHROPIC`。
- MiniMax-M2.7 等思考模型：`content` 可能以 `<think>...</think>` 开头，解析 LLM 失效特征时注意区分正常思考与报错。

## 5. OCR review 实测（关键结论）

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
- 空范围（before==after）输出 `status: skipped, message: "Review skipped: no items were selected."`，`source_artifact_sha256` 为空串 SHA。
- 已知 OCR 内部特性：当 base 提交本身是纯 gitlink（无 .gitmodules 的悬空子模块）提交时，区间产物可能为空导致跳过（人工构造场景，真实仓库罕见）。

## 6. repoDir 映射规则（实测确认，⚠️ 曾纠偏一次）

```
C:\Temp\example\clone-test  →  C_Temp-example-clone-test
E:\workspace\project\data\repos\codereview4git
  →  E_workspace-project-data-repos-codereview4git
```

规则：**盘符 `:\` 整体 → `_`**，其余路径分隔符 → `-`。⚠️ 首版实现按「`:` → `_`、分隔符各自替换」处理会多出一个 `-`（`E_-workspace-…`），导致报告 404——以此条为准，单测见 `src/lib/slug.test.ts`。

## 7. 本机工具链

- git / OpenSSH for Windows / node v24+ / npm 11 均可用。
- npm 11.19 启用 allowScripts 策略：本地新增含 install script 的依赖需 `npm install-scripts approve <pkg>` 或在 package.json `allowScripts` 声明；部分工具（shadcn CLI）以 env 注入 `--allow-scripts` 会被拒，改为预装依赖或手工落文件。
- PowerShell 7 为默认 shell；`-N '""'` 这类引号转义易出错（曾导致 ssh 密钥带字面量口令），验证脚本一律写成文件执行。

## 8. GitLab / GitHub 平台差异结论

- **GitLab**：webhook 验签用 `X-Gitlab-Token`（明文比对 secret）；payload 用 `total_commits_count`/`user_name`；API v4 hooks 路径支持 URL-encoded `owner%2Frepo`；SSH 地址为 scp 形式 `git@host:path`。
- **GitHub**：fine-grained PAT 三权分立——**Contents RW 是 git 克隆/推送的前提（与 Administration 无关）**；webhook 增删需 Administration RW；github.com 的 REST API 为 `https://api.github.com`（无 `/api/v3` 前缀，GHE 才是 `<host>/api/v3`）；push payload 用 `commits` 数组长度、`pusher.name`。
- **钉钉加签**：sign = urlencode(base64(hmac_sha256(key=secret, msg=`${ts}\n${secret}`)))。
- **飞书加签**：sign = base64(hmac_sha256(key=`${ts}\n${secret}`, msg=""))——与钉钉刻意相反，曾写反。
