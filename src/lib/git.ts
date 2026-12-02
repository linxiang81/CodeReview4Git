import { spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { decryptSecret } from "@/lib/crypto"

const GIT_TIMEOUT_MS = 10 * 60 * 1000

export type ProjectCreds = {
  authType: "https" | "ssh"
  usernameEnc: string | null
  passwordEnc: string | null
  sshKeyEnc: string | null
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

export function buildAuthedUrl(gitUrl: string, creds: ProjectCreds): { url: string } {
  if (creds.authType !== "https") return { url: gitUrl }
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
  authType: "https" | "ssh"
  username?: string | null
  password?: string | null
  sshKey?: string | null
}

/** 用明文凭据测试连接（创建/编辑弹窗第 1 步验证用，不落库） */
export async function testConnectionPlain(
  gitUrl: string,
  creds: PlainCreds,
): Promise<{ ok: boolean; message: string }> {
  try {
    if (creds.authType === "ssh") {
      const key = (creds.sshKey ?? "").trim()
      if (!key) return { ok: false, message: "未填写 SSH 私钥" }
      const dir = path.join(process.env.TEMP || process.env.TMP || "/tmp", "cr4g-sshkeys")
      fs.mkdirSync(dir, { recursive: true })
      const keyPath = path.join(dir, `key-${crypto.randomUUID()}.pem`)
      fs.writeFileSync(keyPath, key.endsWith("\n") ? key : key + "\n", { mode: 0o600 })
      try {
        const r = await runGit(["ls-remote", gitUrl, "HEAD"], sshEnv(keyPath))
        if (r.code === 0) return { ok: true, message: "连接成功" }
        return { ok: false, message: r.stderr.trim().split("\n").slice(-3).join("\n") || "ls-remote 失败" }
      } finally {
        fs.rmSync(keyPath, { force: true })
      }
    }
    if (!/^https?:\/\/.+/.test(gitUrl)) {
      return { ok: false, message: "HTTPS 认证的仓库地址必须以 http(s):// 开头" }
    }
    const url = authedUrl(gitUrl, creds.username ?? "", creds.password ?? "")
    const r = await runGit(["ls-remote", url, "HEAD"])
    if (r.code === 0) return { ok: true, message: "连接成功" }
    return { ok: false, message: r.stderr.trim().split("\n").slice(-3).join("\n") || "ls-remote 失败" }
  } catch (e) {
    return { ok: false, message: (e as Error).message }
  }
}

export function writeSshKeyTemp(sshKeyEnc: string): { keyPath: string; cleanup: () => void } {
  const key = decryptSecret(sshKeyEnc)
  const dir = path.join(process.env.TEMP || process.env.TMP || "/tmp", "cr4g-sshkeys")
  fs.mkdirSync(dir, { recursive: true })
  const keyPath = path.join(dir, `key-${crypto.randomUUID()}.pem`)
  fs.writeFileSync(keyPath, key.endsWith("\n") ? key : key + "\n", { mode: 0o600 })
  return { keyPath, cleanup: () => fs.rmSync(keyPath, { force: true }) }
}

export function sshEnv(keyPath: string): Record<string, string> {
  return {
    GIT_SSH_COMMAND: `ssh -i "${keyPath}" -o StrictHostKeyChecking=no -o BatchMode=yes -o IdentitiesOnly=yes`,
  }
}

export async function testConnection(
  gitUrl: string,
  creds: ProjectCreds,
): Promise<{ ok: boolean; message: string }> {
  try {
    if (creds.authType === "ssh") {
      if (!creds.sshKeyEnc) return { ok: false, message: "未配置 SSH 私钥" }
      const { keyPath, cleanup } = writeSshKeyTemp(creds.sshKeyEnc)
      try {
        const r = await runGit(["ls-remote", gitUrl, "HEAD"], sshEnv(keyPath))
        if (r.code === 0) return { ok: true, message: "连接成功" }
        return { ok: false, message: r.stderr.trim().split("\n").slice(-3).join("\n") || "ls-remote 失败" }
      } finally {
        cleanup()
      }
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
  creds: ProjectCreds,
  destPath: string,
): Promise<{ ok: boolean; message: string }> {
  try {
    if (fs.existsSync(path.join(destPath, ".git"))) {
      return { ok: true, message: "已存在" }
    }
    fs.mkdirSync(path.dirname(destPath), { recursive: true })
    let result: GitSpawnResult
    if (creds.authType === "ssh") {
      if (!creds.sshKeyEnc) return { ok: false, message: "未配置 SSH 私钥" }
      const { keyPath, cleanup } = writeSshKeyTemp(creds.sshKeyEnc)
      try {
        result = await runGit(["clone", gitUrl, destPath], sshEnv(keyPath))
      } finally {
        cleanup()
      }
    } else {
      const { url } = buildAuthedUrl(gitUrl, creds)
      result = await runGit(["clone", url, destPath])
    }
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
  creds: ProjectCreds,
  localPath: string,
): Promise<{ ok: boolean; message: string }> {
  try {
    let result: GitSpawnResult
    if (creds.authType === "ssh") {
      if (!creds.sshKeyEnc) return { ok: false, message: "未配置 SSH 私钥" }
      const { keyPath, cleanup } = writeSshKeyTemp(creds.sshKeyEnc)
      try {
        await runGit(["-C", localPath, "remote", "set-url", "origin", gitUrl], sshEnv(keyPath))
        result = await runGit(["-C", localPath, "fetch", "--prune", "origin"], sshEnv(keyPath))
      } finally {
        cleanup()
      }
    } else {
      const { url } = buildAuthedUrl(gitUrl, creds)
      await runGit(["-C", localPath, "remote", "set-url", "origin", url])
      result = await runGit(["-C", localPath, "fetch", "--prune", "origin"])
    }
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
