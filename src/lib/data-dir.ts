import path from "node:path"
import fs from "node:fs"

const projectRoot = process.cwd()

export function getDataDir(): string {
  const configured = process.env.DATA_DIR
  const dataDir = configured
    ? path.resolve(configured)
    : path.join(projectRoot, "data")
  fs.mkdirSync(dataDir, { recursive: true })
  return dataDir
}

export function getDbPath(): string {
  return path.join(getDataDir(), "app.db")
}

export function getReposDir(): string {
  const dir = path.join(getDataDir(), "repos")
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

export function getReviewsDir(): string {
  const dir = path.join(getDataDir(), "reviews")
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

/**
 * 单次审核专属的 OCR_HOME。
 *
 * 为什么需要它：OCR 把 config.json 与 sessions 都放在 `$OCR_HOME`（默认
 * `~/.opencodereview`）。站点每次审核都要给 OCR 指定 provider/模型/语言，
 * 若共用全局目录，就是「读-改-写一份共享配置」——将来并行跑多个审核时，
 * 两个任务会互相覆盖对方的 provider（OCR 启动时才读 config.json，覆盖窗口
 * 正好落在启动瞬间）。改成每次审核一个独立目录后，各自读写自己的副本，
 * 天然隔离，并行时不需要再改这一层。
 *
 * 放在 DATA_DIR 下（而不是系统临时目录）：与其它运行数据同一卷，便于排查；
 * 审核结束由调用方删除（见 cleanupOcrHome）。
 */
export function getOcrHomeDir(recordId: number): string {
  const dir = path.join(getDataDir(), "ocr-home", String(recordId))
  fs.mkdirSync(path.join(dir, "sessions"), { recursive: true })
  return dir
}

/**
 * 清掉上次进程异常退出（崩溃/被 kill）留下的 OCR_HOME 目录。
 *
 * 正常路径每次审核结束都会在 finally 里删自己的目录，只有进程被强杀时才可能残留。
 * 在 worker 启动时扫一遍——此时本实例还没开始审核，目录必然都是过期的。
 *
 * 注意：不要在多实例共享同一 DATA_DIR 时调用（本项目的 SQLite 单实例前提已经
 * 排除了这种部署；真要多实例，每个实例应有自己的 DATA_DIR）。
 */
export function cleanupStaleOcrHomes(): void {
  const root = path.join(getDataDir(), "ocr-home")
  try {
    if (fs.existsSync(root)) fs.rmSync(root, { recursive: true, force: true })
  } catch {
    // 清理失败不影响启动；残留目录会在下次启动重试
  }
}
