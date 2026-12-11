import { describe, expect, it } from "vitest"
import {
  buildExtraHeadersEnv,
  buildSessionHeaderValue,
  OCR_SESSION_HEADER,
} from "./ocr-session-header"

describe("buildSessionHeaderValue", () => {
  it("用审核记录 id 作为一次审核的聚合标识（带站点前缀避免与其它客户端撞号）", () => {
    expect(buildSessionHeaderValue(1)).toBe("cr4g-1")
    expect(buildSessionHeaderValue(42)).toBe("cr4g-42")
  })
})

describe("OCR_SESSION_HEADER", () => {
  it("是网关侧约定的聚合头名", () => {
    expect(OCR_SESSION_HEADER).toBe("x-session-id")
  })
})

describe("buildExtraHeadersEnv", () => {
  it("输出逗号分隔的 key=value", () => {
    expect(buildExtraHeadersEnv({ "x-session-id": "7" })).toBe("x-session-id=7")
    expect(buildExtraHeadersEnv({ a: "1", b: "2" })).toBe("a=1,b=2")
  })

  it("值可含 = 与空格（OCR 只用第一个 = 切分）", () => {
    expect(buildExtraHeadersEnv({ "x-session-id": "a=b" })).toBe("x-session-id=a=b")
    expect(buildExtraHeadersEnv({ "x-session-id": "a b" })).toBe("x-session-id=a b")
  })

  it("值含逗号时抛错——逗号是 OCR 的分隔符，会被静默截断成错误的请求头", () => {
    expect(() => buildExtraHeadersEnv({ "x-session-id": "a,b" })).toThrow(/逗号/)
  })
})
