const UPPER = "ABCDEFGHJKLMNPQRSTUVWXYZ"
const LOWER = "abcdefghijkmnpqrstuvwxyz"
const DIGITS = "23456789"
const SYMBOLS = "!@#$%^&*-_=+?"
const AMBIGUOUS = "0O1lI"

/**
 * 生成随机密码：大小写字母 + 数字 + 安全符号；剔除易混字符（0O1lI）。
 * 保证至少含每类字符各一，其余从全集中均匀随机（拒绝采样避免取模偏差）。
 */
export function generateRandomPassword(len = 12): string {
  if (!Number.isInteger(len) || len < 8 || len > 128) {
    throw new Error("password length must be an integer in 8..128")
  }
  const all = UPPER + LOWER + DIGITS + SYMBOLS
  const pools = [UPPER, LOWER, DIGITS, SYMBOLS]
  const chars = pools.map((p) => p[cryptoRandomInt(p.length)])
  while (chars.length < len) {
    chars.push(all[cryptoRandomInt(all.length)])
  }
  for (let i = chars.length - 1; i > 0; i--) {
    const j = cryptoRandomInt(i + 1)
    ;[chars[i], chars[j]] = [chars[j], chars[i]]
  }
  return chars.join("")
}

const randBuf = new Uint32Array(1)

function cryptoRandomInt(maxExclusive: number): number {
  if (maxExclusive <= 0 || maxExclusive > 0x100000000) {
    throw new Error("maxExclusive out of range")
  }
  const limit = Math.floor(0x100000000 / maxExclusive) * maxExclusive
  for (;;) {
    crypto.getRandomValues(randBuf)
    const v = randBuf[0]
    if (v < limit) return v % maxExclusive
  }
}

export { AMBIGUOUS }
