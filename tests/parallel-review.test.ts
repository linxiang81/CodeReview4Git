import { describe, it, expect } from "vitest"
import {
  isProjectLocked,
  ProjectBusyError,
  tryLockProject,
  withProjectLock,
} from "@/lib/project-lock"
import { pickNextQueued } from "@/lib/worker"
import { parseReviewMaxParallel } from "@/lib/settings"

describe("parseReviewMaxParallel", () => {
  it("缺失或非法值回退 2，合法范围 1–16", () => {
    expect(parseReviewMaxParallel(null)).toBe(2)
    expect(parseReviewMaxParallel("")).toBe(2)
    expect(parseReviewMaxParallel("abc")).toBe(2)
    expect(parseReviewMaxParallel("0")).toBe(2)
    expect(parseReviewMaxParallel("17")).toBe(2)
    expect(parseReviewMaxParallel("1.5")).toBe(2)
    expect(parseReviewMaxParallel("1")).toBe(1)
    expect(parseReviewMaxParallel("16")).toBe(16)
  })
})

describe("project lock", () => {
  it("占用时拒绝再次加锁，释放后可再获取且重复释放无副作用", async () => {
    const release = tryLockProject(901)
    expect(release).not.toBeNull()
    expect(isProjectLocked(901)).toBe(true)
    expect(tryLockProject(901)).toBeNull()
    release!()
    release!()
    expect(isProjectLocked(901)).toBe(false)
    const again = tryLockProject(901)
    expect(again).not.toBeNull()
    again!()
  })

  it("withProjectLock 在异步执行期间持锁，成功或异常后都会释放", async () => {
    let finish!: () => void
    const running = withProjectLock(902, () => new Promise<void>((resolve) => (finish = resolve)))
    expect(isProjectLocked(902)).toBe(true)
    expect(() => withProjectLock(902, () => "x")).toThrow(ProjectBusyError)
    finish()
    await running
    expect(isProjectLocked(902)).toBe(false)

    await expect(
      withProjectLock(903, async () => {
        expect(isProjectLocked(903)).toBe(true)
        throw new Error("boom")
      }),
    ).rejects.toThrow("boom")
    expect(isProjectLocked(903)).toBe(false)
  })
})

describe("pickNextQueued", () => {
  const rows = [
    { id: 1, projectId: 10 },
    { id: 2, projectId: 20 },
    { id: 3, projectId: 10 },
    { id: 4, projectId: 30 },
    { id: 5, projectId: 20 },
  ]

  it("跳过正在运行或仓库被占用的项目，取最老的可用记录", () => {
    const active = new Set<number>()
    const picked: number[] = []
    // 模拟 3 个并发槽位：同一项目只派发一条
    for (let i = 0; i < 3; i++) {
      const next = pickNextQueued(rows, active, () => false)
      expect(next).not.toBeNull()
      picked.push(next!.id)
      active.add(next!.projectId)
    }
    expect(picked).toEqual([1, 2, 4])

    // 项目 30 被同步/归档占用（锁），跳过它
    expect(pickNextQueued(rows, new Set([10, 20]), (id) => id === 30)).toBeNull()
  })

  it("持续新增更大 id 的任务不会饿死更老的可用任务", () => {
    const active = new Set([10])
    const waiting = [
      { id: 3, projectId: 20 },
      ...Array.from({ length: 20 }, (_, i) => ({ id: 100 + i, projectId: 30 })),
    ]
    expect(pickNextQueued(waiting, active, () => false)?.id).toBe(3)
  })
})
