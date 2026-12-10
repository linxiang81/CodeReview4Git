import { spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { decryptSecret } from "@/lib/crypto"

const GIT_TIMEOUT_MS = 10 * 60 * 1000

/**
 * git 操作所需的凭据。
 *
 * 只有 HTTPS 一套（SSH 支持已移除）：username 可空（部分平台 token 直传即可），
 * password 必填（密码 / Access Token）。
 */
export type GitCreds = {
  usernameEnc: string | null
  passwordEnc: string
}

export type GitSpawnResult = {
  code: number
  stdout: string
  stderr: string
}

export function runGit(args: string[], env: Record<string, string> = {}): Promise<GitSpawnResult> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, {
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        GCM_INTERACTIVE: "never",
        ...env,
      },
      windowsHide: true,
    })
    let stdout = ""
    let stderr = ""
    const timer = setTimeout(() => {
      child.kill("SIGKILL")
      reject(new Error(`git 命令超时: git ${args.join(" ")}`))
    }, GIT_TIMEOUT_MS)
    child.stdout.on("data", (d) => (stdout += String(d)))
    child.stderr.on("data", (d) => (stderr += String(d)))
    child.on("error", (e) => {
      clearTimeout(timer)
      reject(e)
    })
    child.on("close", (code) => {
      clearTimeout(timer)
      resolve({ code: code ?? -1, stdout, stderr })
    })
  })
}

export function buildAuthedUrl(gitUrl: string, creds: GitCreds): { url: string } {
  const password = creds.passwordEnc ? decryptSecret(creds.passwordEnc) : ""
  const username = creds.usernameEnc ? decryptSecret(creds.usernameEnc) : ""
  return { url: authedUrl(gitUrl, username, password) }
}

function authedUrl(gitUrl: string, username: string, password: string): string {
  const m = /^(https?):\/\/([^/@]+@)?(.+)$/.exec(gitUrl)
  if (!m) return gitUrl
  const userinfo = username
    ? `${encodeURIComponent(username)}:${encodeURIComponent(password)}`
    : encodeURIComponent(password)
  return `${m[1]}://${userinfo}@${m[3]}`
}

export type PlainCreds = {
  username?: string | null
  password?: string | null
}

/** 用明文凭据测试连接（创建/编辑弹窗第 1 步验证用，不落库） */
export async function testConnectionPlain(
  gitUrl: string,
  creds: PlainCreds,
): Promise<{ ok: boolean; message: string }> {
  try {
    if (!/^https?:\/\/.+/.test(gitUrl)) {
      return { ok: false, message: "HTTPS 认证的仓库地址必须以 http(s):// 开头" }
    }
    if (!creds.password) {
      return { ok: false, message: "HTTPS 认证需要填写密码或 token" }
    }
    const url = authedUrl(gitUrl, creds.username ?? "", creds.password)
    const r = await runGit(["ls-remote", url, "HEAD"])
    if (r.code === 0) return { ok: true, message: "连接成功" }
    return { ok: false, message: r.stderr.trim().split("\n").slice(-3).join("\n") || "ls-remote 失败" }
  } catch (e) {
    return { ok: false, message: (e as Error).message }
  }
}

export async function testConnection(
  gitUrl: string,
  creds: GitCreds,
): Promise<{ ok: boolean; message: string }> {
  try {
    if (!/^https?:\/\/.+/.test(gitUrl)) {
      return { ok: false, message: "HTTPS 认证的仓库地址必须以 http(s):// 开头" }
    }
    const { url } = buildAuthedUrl(gitUrl, creds)
    const r = await runGit(["ls-remote", url, "HEAD"])
    if (r.code === 0) return { ok: true, message: "连接成功" }
    return { ok: false, message: r.stderr.trim().split("\n").slice(-3).join("\n") || "ls-remote 失败" }
  } catch (e) {
    return { ok: false, message: (e as Error).message }
  }
}

export async function cloneProject(
  gitUrl: string,
  creds: GitCreds,
  destPath: string,
): Promise<{ ok: boolean; message: string }> {
  try {
    if (fs.existsSync(path.join(destPath, ".git"))) {
      return { ok: true, message: "已存在" }
    }
    fs.mkdirSync(path.dirname(destPath), { recursive: true })
    const { url } = buildAuthedUrl(gitUrl, creds)
    const result = await runGit(["clone", url, destPath])
    if (result.code !== 0) {
      fs.rmSync(destPath, { recursive: true, force: true })
      return {
        ok: false,
        message: result.stderr.trim().split("\n").slice(-3).join("\n") || "clone 失败",
      }
    }
    return { ok: true, message: "克隆成功" }
  } catch (e) {
    fs.rmSync(destPath, { recursive: true, force: true })
    return { ok: false, message: (e as Error).message }
  }
}

export async function fetchProject(
  gitUrl: string,
  creds: GitCreds,
  localPath: string,
): Promise<{ ok: boolean; message: string }> {
  try {
    const { url } = buildAuthedUrl(gitUrl, creds)
    await runGit(["-C", localPath, "remote", "set-url", "origin", url])
    const result = await runGit(["-C", localPath, "fetch", "--prune", "origin"])
    if (result.code !== 0) {
      return { ok: false, message: result.stderr.trim().split("\n").slice(-3).join("\n") }
    }
    return { ok: true, message: "fetch 成功" }
  } catch (e) {
    return { ok: false, message: (e as Error).message }
  }
}

export function makeWebhookSecret(): string {
  return crypto.randomBytes(24).toString("hex")
}
