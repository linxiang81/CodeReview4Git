import crypto from "node:crypto"

export type ParsedPush = {
  branch: string
  before: string
  after: string
  commitCount: number
  pusherName: string | null
  pusherEmail: string | null
  authors: { name: string; email: string }[]
  commitIds: string[]
}

export type WebhookVerification =
  | { ok: true }
  | { ok: false; reason: string }

const ZERO_SHA_RE = /^0+$/

export function isZeroSha(sha: string): boolean {
  return ZERO_SHA_RE.test(sha)
}

function collectAuthors(payload: Record<string, unknown>): { name: string; email: string }[] {
  const authors: { name: string; email: string }[] = []
  const commits = (payload.commits as Record<string, unknown>[] | undefined) ?? []
  for (const c of commits) {
    const author = (c.author ?? {}) as Record<string, unknown>
    const name = typeof author.name === "string" ? author.name : ""
    const email = typeof author.email === "string" ? author.email : ""
    authors.push({ name, email })
  }
  return authors
}

function verifyHmacHex(body: string, secret: string, signature: string): boolean {
  const expected = cryptoHmacHex(body, secret)
  const a = Buffer.from(expected)
  const b = Buffer.from(signature)
  return a.length === b.length && cryptoTimingSafeEqual(a, b)
}

function cryptoHmacHex(body: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(body).digest("hex")
}

function cryptoTimingSafeEqual(a: Buffer, b: Buffer): boolean {
  return crypto.timingSafeEqual(a, b)
}

export function verifySignature(
  platform: string,
  body: string,
  secret: string,
  headers: Headers,
): WebhookVerification {
  if (platform === "github") {
    const sig = headers.get("x-hub-signature-256")
    if (!sig) return { ok: false, reason: "缺少 X-Hub-Signature-256" }
    const expected = "sha256=" + cryptoHmacHex(body, secret)
    const a = Buffer.from(expected)
    const b = Buffer.from(sig)
    if (a.length !== b.length || !cryptoTimingSafeEqual(a, b)) {
      return { ok: false, reason: "GitHub 签名校验失败" }
    }
    return { ok: true }
  }
  if (platform === "gitea") {
    const sig = headers.get("x-gitea-signature")
    if (!sig) return { ok: false, reason: "缺少 X-Gitea-Signature" }
    if (!verifyHmacHex(body, secret, sig)) {
      return { ok: false, reason: "Gitea 签名校验失败" }
    }
    return { ok: true }
  }
  if (platform === "gitlab") {
    const token = headers.get("x-gitlab-token")
    if (!token) return { ok: false, reason: "缺少 X-Gitlab-Token" }
    const a = Buffer.from(token)
    const b = Buffer.from(secret)
    if (a.length !== b.length || !cryptoTimingSafeEqual(a, b)) {
      return { ok: false, reason: "GitLab token 校验失败" }
    }
    return { ok: true }
  }
  return { ok: false, reason: `不支持的平台: ${platform}` }
}

export function parsePushPayload(
  platform: string,
  payload: Record<string, unknown>,
): ParsedPush | { error: string } {
  if (typeof payload.ref !== "string") {
    return { error: "payload 缺少 ref" }
  }
  const branchMatch = /^refs\/heads\/(.+)$/.exec(payload.ref)
  if (!branchMatch) {
    return { error: `非分支推送: ${payload.ref}` }
  }
  const before = typeof payload.before === "string" ? payload.before : ""
  const after = typeof payload.after === "string" ? payload.after : ""
  if (!before || !after) {
    return { error: "payload 缺少 before/after" }
  }
  let commitCount = 0
  let pusherName: string | null = null
  let pusherEmail: string | null = null

  if (platform === "gitlab") {
    commitCount = Number(payload.total_commits_count ?? 0)
    pusherName = typeof payload.user_name === "string" ? payload.user_name : null
    pusherEmail = typeof payload.user_email === "string" ? payload.user_email : null
  } else {
    commitCount = Number(payload.total_commits ?? (payload.commits as unknown[] | undefined)?.length ?? 0)
    const pusher = (payload.pusher ?? {}) as Record<string, unknown>
    pusherName =
      typeof pusher.full_name === "string" && pusher.full_name
        ? pusher.full_name
        : typeof pusher.login === "string"
          ? pusher.login
          : typeof pusher.name === "string"
            ? pusher.name
            : null
    pusherEmail = typeof pusher.email === "string" ? pusher.email : null
  }

  return {
    branch: branchMatch[1],
    before,
    after,
    commitCount: Number.isFinite(commitCount) ? commitCount : 0,
    pusherName,
    pusherEmail,
    authors: collectAuthors(payload),
    commitIds: ((payload.commits as Record<string, unknown>[] | undefined) ?? [])
      .map((c) => (typeof c.id === "string" ? c.id : ""))
      .filter(Boolean),
  }
}
