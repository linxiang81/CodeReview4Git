import { describe, it, expect } from "vitest"
import { parsePagingParams } from "./paging"

describe("parsePagingParams", () => {
  it("defaults to page 1 / size 20 when missing or invalid", () => {
    expect(parsePagingParams({})).toEqual({ page: 1, pageSize: 20, offset: 0 })
    expect(parsePagingParams({ page: "abc", pageSize: "xyz" })).toEqual({
      page: 1,
      pageSize: 20,
      offset: 0,
    })
    expect(parsePagingParams({ page: "-2", pageSize: "0" })).toEqual({
      page: 1,
      pageSize: 20,
      offset: 0,
    })
  })

  it("accepts allowed page sizes only", () => {
    expect(parsePagingParams({ pageSize: "50" }).pageSize).toBe(50)
    expect(parsePagingParams({ pageSize: "100" }).pageSize).toBe(100)
    expect(parsePagingParams({ pageSize: "33" }).pageSize).toBe(20)
  })

  it("computes offset from page and size", () => {
    expect(parsePagingParams({ page: "3", pageSize: "50" })).toEqual({
      page: 3,
      pageSize: 50,
      offset: 100,
    })
  })

  it("floors non-integer page to 1", () => {
    expect(parsePagingParams({ page: "2.5" }).page).toBe(1)
  })
})
