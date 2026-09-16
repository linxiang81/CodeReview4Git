export function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
  return base || "project"
}

export function pathToRepoDir(absPath: string): string {
  // OCR sessions 目录命名规则（实测确认）：盘符冒号→_，路径分隔符→-
  return absPath.replace(/:/g, "_").replace(/[\\/]/g, "-")
}
