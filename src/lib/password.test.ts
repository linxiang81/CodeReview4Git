import { describe, it, expect } from "vitest"
import { generateRandomPassword, AMBIGUOUS } from "./password"

const ALL_ALLOWED = /^[A-Za-z!@#$%^&*\-_=+?0-9]+$/

describe("generateRandomPassword", () => {
  it("generates passwords of the requested length", () => {
    for (const len of [8, 12, 20, 64]) {
      expect(generateRandomPassword(len)).toHaveLength(len)
    }
  })

  it("defaults to 12 characters", () => {
    expect(generateRandomPassword()).toHaveLength(12)
  })

  it("only uses allowed charset and excludes ambiguous chars", () => {
    for (let i = 0; i < 200; i++) {
      const pw = generateRandomPassword()
      expect(pw).toMatch(ALL_ALLOWED)
      for (const ch of AMBIGUOUS) {
        expect(pw).not.toContain(ch)
      }
    }
  })

  it("contains at least one char of each class", () => {
    for (let i = 0; i < 100; i++) {
      const pw = generateRandomPassword()
      expect(pw).toMatch(/[A-Z]/)
      expect(pw).toMatch(/[a-z]/)
      expect(pw).toMatch(/[0-9]/)
      expect(pw).toMatch(/[!@#$%^&*\-_=+?]/)
    }
  })

  it("produces different passwords across calls", () => {
    const set = new Set(Array.from({ length: 50 }, () => generateRandomPassword()))
    expect(set.size).toBeGreaterThan(45)
  })

  it("rejects invalid lengths", () => {
    expect(() => generateRandomPassword(4)).toThrow()
    expect(() => generateRandomPassword(200)).toThrow()
    expect(() => generateRandomPassword(12.5)).toThrow()
  })
})
