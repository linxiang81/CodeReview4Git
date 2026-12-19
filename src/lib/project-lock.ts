const globalState = globalThis as typeof globalThis & {
  __cr4g_projectLocks?: Set<number>
}

function lockedProjects(): Set<number> {
  if (!globalState.__cr4g_projectLocks) globalState.__cr4g_projectLocks = new Set()
  return globalState.__cr4g_projectLocks
}

export const PROJECT_BUSY_MESSAGE = "项目正在审核或执行仓库操作，请稍后再试"

export class ProjectBusyError extends Error {
  constructor() {
    super(PROJECT_BUSY_MESSAGE)
    this.name = "ProjectBusyError"
  }
}

export function isProjectLocked(projectId: number): boolean {
  return lockedProjects().has(projectId)
}

/** 尝试按项目加锁；已被占用返回 null，否则返回幂等的释放函数。 */
export function tryLockProject(projectId: number): (() => void) | null {
  const locks = lockedProjects()
  if (locks.has(projectId)) return null
  locks.add(projectId)
  let released = false
  return () => {
    if (released) return
    released = true
    locks.delete(projectId)
  }
}

/** 加锁执行；项目被占用时抛 ProjectBusyError，不等待。 */
export function withProjectLock<T>(projectId: number, fn: () => T): T {
  const release = tryLockProject(projectId)
  if (!release) throw new ProjectBusyError()
  let result: T
  try {
    result = fn()
  } catch (e) {
    release()
    throw e
  }
  if (result && typeof (result as unknown as { then?: unknown }).then === "function") {
    return (result as unknown as PromiseLike<T>).then(
      (value) => {
        release()
        return value
      },
      (e) => {
        release()
        throw e
      },
    ) as T
  }
  release()
  return result
}
