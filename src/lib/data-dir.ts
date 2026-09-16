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
