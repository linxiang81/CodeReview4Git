import crypto from "node:crypto"
import { eq } from "drizzle-orm"
import { getDb } from "@/db"
import { notifyChannels, projects, reviewRecords, systemSettings } from "@/db/schema"
import { decryptSecret } from "@/lib/crypto"
import { getBaseUrl } from "@/lib/settings"
import { pathToRepoDir } from "@/lib/slug"
import { formatCategoryCounts, formatSeverityCounts, parseCountsJson } from "@/lib/ocr-stats"

type NotifyResult = { ok: boolean; message: string }

function shortSha(sha: string | null): string {
  return sha ? sha.slice(0, 7) : "-"
}

/** 站内相对路径报告链接（随访问来源自适应，适用于 localhost / 局域网 IP / ngrok 等任意域名） */
export function reportUrlPath(record: typeof reviewRecords.$inferSelect, project: typeof projects.$inferSelect): string {
  if (record.status === "success" && record.ocrSessionUuid) {
    return `/ocr-viewer/r/${pathToRepoDir(project.localPath ?? project.slug)}/${record.ocrSessionUuid}`
  }
  return `/reviews/${record.id}`
}

/** 绝对链接：仅用于 IM 推送消息（钉钉/飞书需要完整 URL） */
export function buildReportUrl(record: typeof reviewRecords.$inferSelect, project: typeof projects.$inferSelect): string {
  return `${getBaseUrl()}${reportUrlPath(record, project)}`
}

export function buildReviewMessage(
  record: typeof reviewRecords.$inferSelect,
  project: typeof projects.$inferSelect,
): { title: string; markdown: string; text: string } {
  const statusText =
    record.status === "success"
      ? "✅ 完成"
      : record.status === "failed"
        ? "❌ 失败"
        : record.status === "skipped"
          ? "⏭️ 跳过"
          : record.status
  const lines = [
    `**项目**: ${project.name}`,
    `**分支**: ${record.branch ?? "-"}`,
    `**范围**: ${shortSha(record.fromRef)} → ${shortSha(record.toRef)}${record.commitSha ? `（commit ${shortSha(record.commitSha)}）` : ""}`,
    `**作者**: ${record.mainAuthorName ?? "-"}`,
    `**状态**: ${statusText}`,
  ]
  if (record.status === "success") {
    lines.push(`**评论数**: ${record.commentsCount ?? 0}`)
    const severityLine = formatSeverityCounts(parseCountsJson(record.severityCounts))
    if (severityLine) lines.push(`**严重度**: ${severityLine}`)
    const categoryLine = formatCategoryCounts(parseCountsJson(record.categoryCounts))
    if (categoryLine) lines.push(`**类别**: ${categoryLine}`)
  }
  if (record.status === "failed" && record.errorMessage) {
    lines.push(`**失败原因**: ${record.errorMessage}`)
  }
  if (record.status === "skipped" && record.skipReason) {
    lines.push(`**跳过原因**: ${record.skipReason}`)
  }
  lines.push(`**报告**: ${buildReportUrl(record, project)}`)
  return {
    title: `代码审核结果 - ${project.name}`,
    markdown: lines.join("\n\n"),
    text: lines.map((l) => l.replace(/\*\*/g, "")).join("\n"),
  }
}

// 钉钉加签：sign = urlencode(base64(hmac_sha256(key=secret, msg=`${timestamp}\n${secret}`)))
function hmacBase64Url(secret: string, timestamp: string): string {
  return crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}\n${secret}`)
    .digest("base64")
}

async function postJson(url: string, body: unknown, timeoutMs = 15000): Promise<{ ok: boolean; status: number; text: string }> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
    return { ok: res.ok, status: res.status, text: (await res.text()).slice(0, 300) }
  } catch (e) {
    return { ok: false, status: 0, text: (e as Error).message }
  }
}

function maskTarget(url: string): string {
  try {
    const u = new URL(url)
    const tokenParam = u.searchParams.get("access_token")
    const tail = tokenParam ? tokenParam.slice(-6) : u.pathname.slice(-12)
    return `${u.host}${u.pathname}…${tail}`
  } catch {
    return "(unparsable)"
  }
}

export async function sendDingtalk(
  webhookUrl: string,
  secret: string | null,
  title: string,
  markdown: string,
): Promise<NotifyResult> {
  let url = webhookUrl
  if (secret) {
    const ts = Date.now().toString()
    const sign = encodeURIComponent(hmacBase64Url(secret, ts))
    const sep = url.includes("?") ? "&" : "?"
    url += `${sep}timestamp=${ts}&sign=${sign}`
  }
  const r = await postJson(url, {
    msgtype: "markdown",
    markdown: { title, text: `${title}\n\n${markdown}` },
  })
  console.log(`[notify:dingtalk] → ${maskTarget(webhookUrl)}: HTTP ${r.status}`)
  if (!r.ok) return { ok: false, message: `钉钉推送失败 HTTP ${r.status}: ${r.text}` }
  const data = JSON.parse(r.text || "{}") as { errcode?: number; errmsg?: string }
  if (data.errcode !== 0) return { ok: false, message: `钉钉推送失败: ${data.errmsg ?? r.text}` }
  return { ok: true, message: "钉钉推送成功" }
}

export async function sendFeishu(
  webhookUrl: string,
  secret: string | null,
  title: string,
  text: string,
): Promise<NotifyResult> {
  let body: Record<string, unknown> = {
    msg_type: "text",
    content: { text: `${title}\n${text}` },
  }
  if (secret) {
    const ts = Math.floor(Date.now() / 1000).toString()
    const sign = cryptoHmacSha256Feishu(ts, secret)
    body = {
      timestamp: ts,
      sign,
      ...body,
    }
  }
  const r = await postJson(webhookUrl, body)
  console.log(`[notify:feishu] → ${maskTarget(webhookUrl)}: HTTP ${r.status}`)
  if (!r.ok) return { ok: false, message: `飞书推送失败 HTTP ${r.status}: ${r.text}` }
  const data = JSON.parse(r.text || "{}") as { code?: number; msg?: string }
  if (data.code !== 0) return { ok: false, message: `飞书推送失败: ${data.msg ?? r.text}` }
  return { ok: true, message: "飞书推送成功" }
}

function safeDecrypt(enc: string): string | null {
  try {
    return decryptSecret(enc)
  } catch {
    return null
  }
}

function cryptoHmacSha256Feishu(timestamp: string, secret: string): string {
  return crypto.createHmac("sha256", `${timestamp}\n${secret}`).update("").digest("base64")
}

export async function sendReviewNotification(recordId: number): Promise<NotifyResult[]> {
  const db = getDb()
  const record = db.select().from(reviewRecords).where(eq(reviewRecords.id, recordId)).get()
  if (!record) return []
  const project = db.select().from(projects).where(eq(projects.id, record.projectId)).get()
  if (!project) return []
  const channel = db.select().from(notifyChannels).where(eq(notifyChannels.projectId, project.id)).get()
  const results: NotifyResult[] = []
  if (channel) {
    const msg = buildReviewMessage(record, project)
    if (channel.dingtalkWebhookUrl) {
      const dingSecret = channel.dingtalkSecretEnc ? safeDecrypt(channel.dingtalkSecretEnc) : null
      results.push(await sendDingtalk(channel.dingtalkWebhookUrl, dingSecret, msg.title, msg.markdown))
    }
    if (channel.feishuWebhookUrl) {
      const feishuSecret = channel.feishuSecretEnc ? safeDecrypt(channel.feishuSecretEnc) : null
      results.push(await sendFeishu(channel.feishuWebhookUrl, feishuSecret, msg.title, msg.text))
    }
  }
  return results
}

export async function sendSystemNotification(title: string, markdown: string, text: string): Promise<NotifyResult[]> {
  const db = getDb()
  const rows = db.select().from(systemSettings).all()
  const map = new Map(rows.map((r) => [r.key, r.value]))
  const results: NotifyResult[] = []
  const dingUrl = map.get("system_dingtalk_webhook_url") ?? null
  const dingSecret = map.get("system_dingtalk_secret") ?? null
  const feishuUrl = map.get("system_feishu_webhook_url") ?? null
  const feishuSecret = map.get("system_feishu_secret") ?? null
  if (dingUrl) {
    results.push(await sendDingtalk(dingUrl, dingSecret, title, markdown))
  }
  if (feishuUrl) {
    results.push(await sendFeishu(feishuUrl, feishuSecret, title, text))
  }
  for (const r of results) {
    console.log(`[notify:system] ${title}: ${r.ok ? "✓" : "✗"} ${r.message}`)
  }
  return results
}
