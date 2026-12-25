// Gitea E2E 全链路自测脚本
// 配置来源（优先级从高到低）：环境变量 > scripts/e2e-env.local.json（gitignored，含敏感值不入库）
// 必填键：giteaToken、sitePassword、llmBaseUrl、llmApiKey；其余有合理默认。
// 用法：node scripts/e2e-gitea.mjs [--keep]
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import http from "node:http"
import os from "node:os"

const localCfgPath = path.join(import.meta.dirname, "e2e-env.local.json")
const localCfg = fs.existsSync(localCfgPath)
  ? JSON.parse(fs.readFileSync(localCfgPath, "utf8"))
  : {}

function cfg(key, envName, fallback) {
  const v = process.env[envName] ?? localCfg[key] ?? fallback
  if (v === undefined) {
    console.error(`缺少配置项: ${key}（环境变量 ${envName}，或 ${path.basename(localCfgPath)}）`)
    process.exit(1)
  }
  return v
}

const GITEA_URL = cfg("giteaUrl", "GITEA_URL", "http://localhost:3033")
const GITEA_TOKEN = cfg("giteaToken", "GITEA_TOKEN")
const GITEA_USER = cfg("giteaUser", "GITEA_USER", "apptest")
const SITE_URL = cfg("siteUrl", "SITE_URL", "http://localhost:37031")
const SITE_ADMIN = cfg("siteAdmin", "SITE_ADMIN", "admin")
const SITE_PASS = cfg("sitePassword", "SITE_PASS")
const LLM_BASE_URL = cfg("llmBaseUrl", "E2E_LLM_URL")
const LLM_API_KEY = cfg("llmApiKey", "E2E_LLM_KEY")
const LLM_MODEL = cfg("llmModel", "E2E_LLM_MODEL", "minimax-cn/MiniMax-M2.7")
const REPO_NAME = process.env.E2E_REPO || "e2e-demo"
const KEEP = process.argv.includes("--keep")
const TIMEOUT_PUSH = 6 * 60 * 1000
const TERMINAL_STATUSES = ["success", "partial", "failed", "skipped"]
const REPORT_USABLE_STATUSES = ["success", "partial"]

const results = []
function check(name, ok, detail = "") {
  results.push({ name, ok, detail })
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`)
}

async function giteaApi(method, p, body) {
  const res = await fetch(`${GITEA_URL}/api/v1${p}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `token ${GITEA_TOKEN}` },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  return { status: res.status, data: text ? JSON.parse(text) : null }
}

function git(cwd, args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  })
}

// ---------- mock 通知服务器 ----------
const notifications = []
const mockServer = http.createServer((req, res) => {
  let body = ""
  req.on("data", (d) => (body += d))
  req.on("end", () => {
    notifications.push({ url: req.url, body })
    res.writeHead(200, { "Content-Type": "application/json" })
    res.end(JSON.stringify({ errcode: 0, code: 0 }))
  })
})
await new Promise((r) => mockServer.listen(9899, "127.0.0.1", r))

// ---------- 登录站点 ----------
const loginRes = await fetch(`${SITE_URL}/api/auth/login`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ username: SITE_ADMIN, password: SITE_PASS }),
})
const setCookie = loginRes.headers.get("set-cookie")
check("站点登录", loginRes.ok && !!setCookie)
if (!setCookie) process.exit(1)
const cookie = setCookie.split(";")[0]

// ---------- 创建 Gitea 仓库 ----------
await giteaApi("DELETE", `/repos/${GITEA_USER}/${REPO_NAME}`)
const created = await giteaApi("POST", "/user/repos", { name: REPO_NAME, private: false, auto_init: true })
check("Gitea API 创建仓库", created.status === 201, REPO_NAME)

// ---------- 确保存在 LLM 配置 ----------
const llmList = await (await fetch(`${SITE_URL}/api/llm-configs`, { headers: { Cookie: cookie } })).json()
let llmId = llmList.llmConfigs?.find((c) => c.enabled)?.id ?? null
if (!llmId) {
  const llmRes = await fetch(`${SITE_URL}/api/llm-configs`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({
      name: "e2e-llm",
      baseUrl: LLM_BASE_URL,
      apiKey: LLM_API_KEY,
      modelName: LLM_MODEL,
      enabled: true,
    }),
  })
  llmId = (await llmRes.json()).id
}
check("LLM 配置就绪", !!llmId, `id=${llmId}`)

// ---------- 站点添加项目（自动 clone + webhook 注册）----------
const addRes = await fetch(`${SITE_URL}/api/projects`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Cookie: cookie },
  body: JSON.stringify({
    name: REPO_NAME,
    gitUrl: `${GITEA_URL}/${GITEA_USER}/${REPO_NAME}.git`,
    authType: "https",
    username: GITEA_USER,
    password: GITEA_TOKEN,
    platform: "gitea",
    apiBaseUrl: GITEA_URL,
    defaultBranch: "main",
    llmConfigId: llmId,
  }),
})
const addData = await addRes.json()
check("站点添加项目（含自动克隆）", addRes.ok, addData.slug ?? JSON.stringify(addData))
check("webhook 自动注册", addRes.ok && !addData.webhookWarning, addData.webhookWarning ?? "registered")
const projectId = addData.id
const hookList = await giteaApi("GET", `/repos/${GITEA_USER}/${REPO_NAME}/hooks`)
const giteaHookId = hookList.data?.[0]?.id ?? null
check("Gitea 侧 hook 存在", !!giteaHookId, `id=${giteaHookId}`)

// 创建通知配置指向 mock 钉钉，并绑定到项目
const ncRes = await fetch(`${SITE_URL}/api/notification-configs`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Cookie: cookie },
  body: JSON.stringify({
    name: "E2E-钉钉",
    platform: "dingtalk",
    webhookUrl: "http://127.0.0.1:9899/dingtalk",
    enabled: true,
  }),
})
const ncData = await ncRes.json()
check("通知配置创建成功", ncRes.ok, ncData.id ? `id=${ncData.id}` : JSON.stringify(ncData))
// 创建失败必须中断：否则会把空数组绑到项目，后续「审核通知已推送」断言失去意义
if (!ncRes.ok || !ncData.id) {
  console.error("通知配置创建失败，终止测试脚本")
  process.exit(1)
}
const notifyConfigId = ncData.id
const bindRes = await fetch(`${SITE_URL}/api/projects/${projectId}`, {
  method: "PATCH",
  headers: { "Content-Type": "application/json", Cookie: cookie },
  body: JSON.stringify({ notifyConfigIds: [notifyConfigId] }),
})
check("项目绑定通知配置", bindRes.ok)

// ---------- 本地推送场景 ----------
const workdir = path.join(os.tmpdir(), `cr4g-e2e-${Date.now()}`)
fs.mkdirSync(workdir, { recursive: true })
const host = GITEA_URL.replace(/^https?:\/\//, "")
const authedUrl = `http://${GITEA_USER}:${GITEA_TOKEN}@${host}/${GITEA_USER}/${REPO_NAME}.git`
git(workdir, ["clone", authedUrl, "."])
git(workdir, ["config", "user.name", "E2E Tester"])
git(workdir, ["config", "user.email", "e2e@test.local"])
function commit(msg) {
  git(workdir, ["add", "-A"])
  git(workdir, ["commit", "--allow-empty", "-m", msg])
}
function push(ref) {
  git(workdir, ["push", "origin", ref])
}

async function fetchRecords(projectId2) {
  const res = await fetch(`${SITE_URL}/api/reviews?projectId=${projectId2}`, {
    headers: { Cookie: cookie },
  })
  const data = await res.json()
  return data.records ?? []
}

async function waitNewRecord(beforeIds, timeoutMs, hookId = null) {
  const start = Date.now()
  let retriggered = false
  for (;;) {
    const records = await fetchRecords(projectId)
    const fresh = records.filter((r) => !beforeIds.includes(r.id))
    if (fresh.length > 0) return fresh
    // 偶发投递超时兜底：20s 后经 Gitea 重发最后一次推送事件
    if (!retriggered && hookId && Date.now() - start > 20000) {
      retriggered = true
      console.log("  （未收到 webhook，触发 Gitea 重投递）")
      await giteaApi("POST", `/repos/${GITEA_USER}/${REPO_NAME}/hooks/${hookId}/tests`)
    }
    if (Date.now() - start > timeoutMs) return []
    await new Promise((r) => setTimeout(r, 3000))
  }
}

async function waitSettled(records, timeoutMs) {
  const ids = records.map((r) => r.id)
  const start = Date.now()
  for (;;) {
    const all = await fetchRecords(projectId)
    const mine = all.filter((r) => ids.includes(r.id))
    const settled = mine.filter((r) => TERMINAL_STATUSES.includes(r.status))
    if (settled.length === ids.length) return mine
    if (Date.now() - start > timeoutMs) return mine
    await new Promise((r) => setTimeout(r, 3000))
  }
}

const before1 = (await fetchRecords(projectId)).map((r) => r.id)

// 场景 1：普通提交（代码中埋入可审出的问题）
fs.writeFileSync(path.join(workdir, "calc.py"), "def divide(a, b):\n    return a / b\n")
commit("feat: add divide without zero check")
fs.writeFileSync(path.join(workdir, "auth.py"), "import os\n\ndef token():\n    return os.environ['PASSWORD']\n")
commit("feat: add env token reader")
push("HEAD:main")
const pushed1 = await waitNewRecord(before1, 60000, giteaHookId)
check("push webhook 触发创建审核记录", pushed1.length > 0, `${pushed1.length} 条`)
const settled1 = await waitSettled(pushed1, TIMEOUT_PUSH)
const realReview = settled1.find((r) => REPORT_USABLE_STATUSES.includes(r.status))
check("区间审核成功", !!realReview, realReview ? `#${realReview.id} comments=${realReview.commentsCount}` : JSON.stringify(settled1.map((r) => `${r.id}:${r.status}`)))
check("审出评论数 > 0", !!realReview && (realReview.commentsCount ?? 0) > 0, `comments=${realReview?.commentsCount}`)

// 场景 2：合并提交推送（.py 文件以便 OCR 实际审出内容）
git(workdir, ["checkout", "-b", "feature-x"])
fs.writeFileSync(path.join(workdir, "feature.py"), "def parse(s):\n    return eval(s)\n")
commit("feat: add parse with eval")
git(workdir, ["checkout", "main"])
fs.writeFileSync(path.join(workdir, "mainfile.py"), "def run(cmd):\n    import os\n    os.system(cmd)\n")
commit("chore: add runner with os.system")
git(workdir, ["merge", "--no-ff", "feature-x", "-m", "merge: feature-x"])
push("HEAD:main")
const before2 = (await fetchRecords(projectId)).map((r) => r.id)
const pushed2 = await waitNewRecord(before2, 60000, giteaHookId)
const settled2 = await waitSettled(pushed2, TIMEOUT_PUSH)
const mergeReview = settled2.find((r) => REPORT_USABLE_STATUSES.includes(r.status))
check("合并提交推送触发审核", mergeReview != null, settled2.map((r) => `${r.id}:${r.status}`).join(","))

// 场景 3：仅子模块 commit 推送（gitlink-only：移除 .gitmodules 使提交只含 gitlink）
const subUrl = `${GITEA_URL}/${GITEA_USER}/clone-test.git`
try {
  git(workdir, ["submodule", "add", subUrl, "sub-clone"])
  git(workdir, ["rm", "-f", ".gitmodules"])
  fs.rmSync(path.join(workdir, ".gitmodules"), { force: true })
  commit("chore: add submodule gitlink only")
  const before3 = (await fetchRecords(projectId)).map((r) => r.id)
  push("HEAD:main")
  const pushed3 = await waitNewRecord(before3, 60000, giteaHookId)
  const settled3 = await waitSettled(pushed3, TIMEOUT_PUSH)
  const skippedSub = settled3.find((r) => r.status === "skipped")
  check(
    "全子模块推送被跳过",
    !!skippedSub && (skippedSub.skipReason?.includes("submodule_only") || skippedSub.skipReason?.includes("empty_range")),
    skippedSub?.skipReason ?? JSON.stringify(settled3.map((r) => `${r.id}:${r.status}`)),
  )
} catch (e) {
  check("全子模块推送被跳过", false, `子模块场景异常: ${String(e && e.message ? e.message : e).slice(0, 120)}`)
}

// 场景 4：手动分支比较审核
git(workdir, ["checkout", "-b", "feature-y"])
fs.writeFileSync(path.join(workdir, "y.py"), "def y():\n    return 'y'\n")
commit("feat: add y")
const beforeFirstPush = (await fetchRecords(projectId)).map((r) => r.id)
push("HEAD:feature-y")
const firstPushRecords = await waitNewRecord(beforeFirstPush, 60000, giteaHookId)
const settledFirstPush = await waitSettled(firstPushRecords, TIMEOUT_PUSH)
check("新分支首推审核完成", settledFirstPush.some((r) => r.branch === "feature-y" && REPORT_USABLE_STATUSES.includes(r.status)),
  settledFirstPush.map((r) => `${r.id}:${r.status}`).join(","))
const branchRes = await fetch(`${SITE_URL}/api/projects/${projectId}/reviews`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Cookie: cookie },
  body: JSON.stringify({ mode: "branch", fromBranch: "main", toBranch: "feature-y" }),
})
const branchData = await branchRes.json()
check("手动分支比较入队", branchRes.status === 202, `record=${branchData.recordId}`)
const manualId = branchData.recordId
let manualRecord = null
{
  const start = Date.now()
  for (;;) {
    const res = await fetch(`${SITE_URL}/api/reviews/${manualId}`, { headers: { Cookie: cookie } })
    const data = await res.json()
    manualRecord = data.record
    if (!manualRecord || TERMINAL_STATUSES.includes(manualRecord.status)) break
    if (Date.now() - start > TIMEOUT_PUSH) break
    await new Promise((r) => setTimeout(r, 3000))
  }
}
check("手动分支比较审核完成", REPORT_USABLE_STATUSES.includes(manualRecord?.status), manualRecord?.status ?? "")

// 场景 5：站内报告详情页可访问
if (realReview) {
  const reportUrl = `${SITE_URL}/reviews/${realReview.id}`
  const reportRes = await fetch(reportUrl, { headers: { Cookie: cookie } })
  check("站内报告详情页可访问", reportRes.ok, `${reportRes.status} ${reportUrl}`)
  const noAuthRes = await fetch(reportUrl, { redirect: "manual" })
  check("未登录访问报告被拦截", noAuthRes.status === 307 || noAuthRes.status === 401, String(noAuthRes.status))
} else {
  check("站内报告详情页可访问", false, "无成功审核记录")
}

// 场景 6：通知消息（mock 钉钉）链接正确
await new Promise((r) => setTimeout(r, 3000))
const dingMsgs = notifications.filter((n) => n.url === "/dingtalk")
check("审核通知已推送", dingMsgs.length > 0, `${dingMsgs.length} 条`)
const expectUrl = dingMsgs.some((n) => n.body.includes("/reviews/"))
check("通知包含本站报告链接", expectUrl)

// 场景 7：代码提交手动推送（临时指向 mock，结束后还原）
const prevSettings = await (await fetch(`${SITE_URL}/api/settings`, { headers: { Cookie: cookie } })).json()
const sysNcRes = await fetch(`${SITE_URL}/api/notification-configs`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Cookie: cookie },
  body: JSON.stringify({
    name: "E2E-系统钉钉",
    platform: "dingtalk",
    webhookUrl: "http://127.0.0.1:9899/system-ding",
    enabled: true,
  }),
})
const sysNcData = await sysNcRes.json()
check("系统通知配置创建成功", sysNcRes.ok && !!sysNcData.id, sysNcData.id ? `id=${sysNcData.id}` : JSON.stringify(sysNcData))
// 同上：创建失败必须中断，否则「代码提交推送到系统级渠道」断言必然失败且无诊断信息
if (!sysNcRes.ok || !sysNcData.id) {
  console.error("系统通知配置创建失败，终止测试脚本")
  process.exit(1)
}
const sysNotifyConfigId = sysNcData.id
const sysSetRes = await fetch(`${SITE_URL}/api/settings`, {
  method: "PUT",
  headers: { "Content-Type": "application/json", Cookie: cookie },
  body: JSON.stringify({
    systemReportNotifyConfigIds: [sysNotifyConfigId],
  }),
})
check("系统周报通知配置已绑定", sysSetRes.ok)
function ymd(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}
const now = new Date()
const weekday = now.getDay() === 0 ? 7 : now.getDay()
const weekMonday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (weekday - 1))
const weekSunday = new Date(weekMonday)
weekSunday.setDate(weekMonday.getDate() + 6)
const notifyRes = await fetch(`${SITE_URL}/api/reports/notify`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Cookie: cookie },
  body: JSON.stringify({ mode: "week", start: ymd(weekMonday), end: ymd(weekSunday) }),
})
check("代码提交手动推送", notifyRes.ok)
const notifyData = await notifyRes.json()
check("代码提交包含成员统计", notifyData.report?.authors?.length >= 0 && !!notifyData.report?.label)
await new Promise((r) => setTimeout(r, 2000))
const sysMsgs = notifications.filter((n) => n.url.startsWith("/system-ding"))
check("代码提交推送到系统级渠道", sysMsgs.length > 0, `${sysMsgs.length} 条`)
// 还原真实系统渠道
await fetch(`${SITE_URL}/api/settings`, {
  method: "PUT",
  headers: { "Content-Type": "application/json", Cookie: cookie },
  body: JSON.stringify({
    systemReportNotifyConfigIds: prevSettings.settings?.systemReportNotifyConfigIds ?? [],
  }),
})
// 清理临时通知配置（先解除项目绑定，否则删除会被 409 拦下）
if (notifyConfigId) {
  await fetch(`${SITE_URL}/api/projects/${projectId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ notifyConfigIds: [] }),
  })
}
for (const cid of [notifyConfigId, sysNotifyConfigId]) {
  if (!cid) continue
  await fetch(`${SITE_URL}/api/notification-configs/${cid}`, {
    method: "DELETE",
    headers: { Cookie: cookie },
  })
}

// 场景 8：删除项目后历史审核记录仍可查（归档式删除）
// 必须放在通知配置清理之后：解绑通知配置要 PATCH 项目，项目已归档会被 409 拦下。
if (realReview) {
  const beforeDelete = (await fetchRecords(projectId)).length
  const delRes = await fetch(`${SITE_URL}/api/projects/${projectId}`, {
    method: "DELETE",
    headers: { Cookie: cookie },
  })
  const delData = await delRes.json().catch(() => ({}))
  check("删除项目成功（归档式）", delRes.ok && delData.ok !== false, delData.error ?? JSON.stringify(delData))

  // 历史审核记录仍在库里
  const afterDelete = await fetchRecords(projectId)
  check("删除项目后审核记录仍在", afterDelete.length === beforeDelete, `${beforeDelete} → ${afterDelete.length}`)

  // 报告详情页仍可访问（报告文件保留）
  const reportRes2 = await fetch(`${SITE_URL}/reviews/${realReview.id}`, { headers: { Cookie: cookie } })
  check("删除项目后报告详情页仍可访问", reportRes2.ok, String(reportRes2.status))

  // 项目已归档 → 手工审核被拦下（409）
  const manualAfterDel = await fetch(`${SITE_URL}/api/projects/${projectId}/reviews`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ mode: "commit", toCommit: "a".repeat(40) }),
  })
  check("已删除项目禁止发起新审核", manualAfterDel.status === 409, String(manualAfterDel.status))

  // 已删除项目带 deletedAt 标记
  const projList = await (await fetch(`${SITE_URL}/api/projects`, { headers: { Cookie: cookie } })).json()
  const archived = (projList.projects ?? []).find((p) => p.id === projectId)
  check("已删除项目标记 deletedAt", !!archived?.deletedAt, JSON.stringify(archived?.deletedAt ?? null))
}

// 清理
mockServer.close()
if (!KEEP) {
  try {
    fs.rmSync(workdir, { recursive: true, force: true })
  } catch {}
  console.log(`（站点项目 #${projectId} 已归档删除，可在「项目管理 → 已删除」里查看与恢复；历史审核记录保留，仓库 ${REPO_NAME} 可手动清理）`)
}

const failed = results.filter((r) => !r.ok)
console.log(`\n===== E2E 结果: ${results.length - failed.length}/${results.length} 通过 =====`)
process.exit(failed.length > 0 ? 1 : 0)
