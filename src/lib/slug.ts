export function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
  return base || "project"
}

export function pathToRepoDir(absPath: string): string {
  // OCR sessions 目录命名规则（实测 ~/.opencodereview/sessions）：
  // 盘符 "X:\" 整体 → "X_"，其余路径分隔符 → "-"
  // 例：C:\Temp\example\clone-test → C_Temp-example-clone-test
  //     E:\workspace\project\data\repos\codereview4git
  //       → E_workspace-project-data-repos-codereview4git
  return absPath.replace(/:[\\/]/g, "_").replace(/[\\/]/g, "-")
}
