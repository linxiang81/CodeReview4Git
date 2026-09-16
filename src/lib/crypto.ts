import crypto from "node:crypto"

const ALGO = "aes-256-gcm"

function getMasterKey(): Buffer {
  const raw = process.env.CRED_MASTER_KEY
  if (!raw) throw new Error("缺少 CRED_MASTER_KEY 环境变量（用于凭据加密）")
  const hex = /^[0-9a-fA-F]{64}$/.test(raw)
  if (hex) return Buffer.from(raw, "hex")
  return crypto.createHash("sha256").update(raw).digest()
}

export function encryptSecret(plaintext: string): string {
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv(ALGO, getMasterKey(), iv)
  const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([iv, tag, enc]).toString("base64")
}

export function decryptSecret(payload: string): string {
  const data = Buffer.from(payload, "base64")
  const iv = data.subarray(0, 12)
  const tag = data.subarray(12, 28)
  const enc = data.subarray(28)
  const decipher = crypto.createDecipheriv(ALGO, getMasterKey(), iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8")
}
