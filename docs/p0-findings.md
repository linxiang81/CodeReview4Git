# P0 环境与凭据验证结论（实测）

> 完成日期：2026-09-17。以下结论均经真实命令验证，实现阶段直接遵循，无需重测。

## 1. Gitea（WSL Docker，v1.27.3）

- 容器名 `confident_hofstadter`（docker.gitea.com/gitea:1.27.3），端口映射 `0.0.0.0:3033->3000/tcp`。
- WSL 空闲自动关机会杀掉容器：必须保持 WSL 存活（已用常驻 `wsl sleep infinity` 进程），站点/脚本重启 Gitea 用 `wsl -d Ubuntu -- docker start confident_hofstadter`。
- API：`http://localhost:3033/api/v1`，token 认证可用 Header `Authorization: token <t>` 或查询参数 `?token=<t>`（后者用于不便设 Header 的场景）。用户 apptest，is_admin=true。
- Clone：`http://apptest:<token>@localhost:3033/apptest/<repo>.git` 在 Windows 侧实测成功（GCM 有 >2000ms provider 探测警告，无害）。
- Git 全局身份已配置：`Linxiang <user1@example.invalid>`。

## 2. 网络方向（WSL2 mirrored 模式）

`wslinfo --networking-mode` = **mirrored**。WSL eth3 IP = `192.0.2.100`（与 Windows 共享的 LAN IP，DHCP 可能变化）。

| 方向 | 结果 |
|------|------|
| Windows → localhost:3033（Gitea） | ✅（仅 IPv4；`::1` 不通） |
| Windows clone → localhost:3033 | ✅ |
| WSL → localhost:3000（Windows 监听） | ✅ mirrored localhost 直通 |
| Gitea 容器 → 192.0.2.100:3000（Windows 监听） | ✅ webhook 回调路径 |
| Gitea 容器 → 172.17.0.1 / 192.0.2.1 | ❌ bridge 未镜像 / 192.0.2.1 是 LAN 网关 |
| 容器内无 `host.docker.internal` 条目 | ExtraHosts 未配置 |

**Webhook 回调 BASE_URL 必须用 `http://192.0.2.100:<port>`**（不能 localhost——容器内 localhost 是容器自身；不能 172.17.0.1——不通）。IP 为 DHCP 分配，E2E 脚本应动态获取（`wsl ip route`/`ip -4 addr show eth3`）而非写死。

## 3. OCR viewer（v1.12.4）

- 启动：`ocr viewer --addr :5483 --open=never`。**`--addr` 必须带冒号形式 `:5483` 绑定 0.0.0.0**（默认 `localhost:5483` 仅回环）。
- **viewer 自带 Host 校验**：请求 Host 头非 `localhost:5483`（如经 LAN IP 访问）→ 403 Forbidden。网络可达但被应用层拒绝。
- 推论：站点反代 `/ocr-viewer/*` → `http://localhost:5483/*` 时**必须重写 Host 头为 `localhost:5483`**（Node undici/http-proxy 需显式设置），否则浏览器经站点访问全部 403。
- Gitea 容器直连 viewer 无意义（403 + 架构上不需要）；一切报告访问走站点反代。

## 4. LLM（9router，OpenAI 兼容）

- `https://llm.example.com/v1/chat/completions` + Bearer key + model `minimax-cn/MiniMax-M2.7` 实测 200。
- MiniMax-M2.7 是思考模型：`content` 可能以 `<think>...</think>` 开头，解析 LLM 失效特征时注意区分正常思考与报错。

## 5. OCR review 实测（关键结论）

命令：
```
ocr review --audience agent --repo <path> --from <sha> --to <sha>
  --format json --output <file> --timeout 5 --concurrency 4
env: OCR_LLM_URL / OCR_LLM_TOKEN / OCR_LLM_MODEL
```

- **OCR_LLM_URL 用 base 形式 `https://llm.example.com/v1` 即可**（不带 `/chat/completions`），无需 `OCR_USE_ANTHROPIC`。manifest 中 provider 正确识别为 "9router"。
- **JSON 输出含 `session_id`**（顶层字段，与 `manifest.run_id` 相同）。worker 捕获 sessionUUID 以解析 JSON 为主即可；sessions 目录扫描仅作兜底。
- JSON 顶层结构：`status`("complete")、`llm.{provider,model}`、`summary.{files_reviewed,comments,total_tokens,elapsed}`、`comments[]`、`groups[]`、`session_id`、`manifest.{operation,input.{mode,requested_from,resolved_base,resolved_head},execution.{ocr_version,provider,model},coverage{selected,completed,reused,failed,waived}}`。
- README.md 变更未被审（规则默认排除非代码文件），只有 app.py 进了 selected。
- `--from/--to` 接受短 SHA，manifest 回填 resolved 全 SHA。

## 6. repoDir 映射规则（实测确认）

```
C:\Temp\example\clone-test  →  C_Temp-example-clone-test
```

规则：`:` → `_`，路径分隔符 `\` → `-`，大小写保留。与会话存储目录名逐一对照确认。实现 `pathToRepoDir()` 时以此为规范，E2E 用真实运行结果校验而非字符串推算。

## 7. 本机工具链

- git 2.41.0.windows.1 ✅、OpenSSH for Windows 9.5p2 ✅、node v24.11.1、npm 11.19.0。
- Shell 为 PowerShell 7；验证类脚本一律写成 Node/PowerShell 脚本文件执行，避免受限 bash。
