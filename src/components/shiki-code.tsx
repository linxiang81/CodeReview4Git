import { createHighlighter, type Highlighter } from "shiki"

const LANGS = [
  "python",
  "javascript",
  "typescript",
  "jsx",
  "tsx",
  "json",
  "ini",
  "toml",
  "go",
  "java",
  "rust",
  "sql",
  "yaml",
  "shell",
  "markdown",
  "css",
  "html",
  "xml",
  "dockerfile",
  "powershell",
  "c",
  "cpp",
  "diff",
]

const EXT_LANG: Record<string, string> = {
  py: "python",
  pyi: "python",
  pyw: "python",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "jsx",
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "tsx",
  json: "json",
  jsonc: "json",
  ini: "ini",
  cfg: "ini",
  conf: "ini",
  env: "ini",
  properties: "ini",
  toml: "toml",
  go: "go",
  java: "java",
  rs: "rust",
  sql: "sql",
  yml: "yaml",
  yaml: "yaml",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  md: "markdown",
  mdx: "markdown",
  css: "css",
  html: "html",
  htm: "html",
  xml: "xml",
  svg: "xml",
  dockerfile: "dockerfile",
  ps1: "powershell",
  psm1: "powershell",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hxx: "cpp",
  diff: "diff",
  patch: "diff",
}

let highlighterPromise: Promise<Highlighter> | null = null

function getHighlighter(): Promise<Highlighter> {
  if (!highlighterPromise) {
    highlighterPromise = createHighlighter({
      themes: ["github-light", "github-dark"],
      langs: LANGS,
    })
  }
  return highlighterPromise
}

/** 扩展名 → 已加载语言；未映射的回退 text（shiki 特殊语言，无需加载） */
export function langFromPath(path: string): string {
  const base = (path.split(/[\\/]/).pop() ?? "").toLowerCase()
  if (base === "dockerfile" || base.endsWith(".dockerfile")) return "dockerfile"
  if (base === "makefile") return "shell"
  const ext = base.includes(".") ? (base.split(".").pop() ?? "") : ""
  return EXT_LANG[ext] ?? "text"
}

/** 服务端语法高亮（github-light/github-dark 双主题，CSS 变量切换）
 * `rootStyle: false`：不带默认色，`<pre>` 不输出内联 style（含 background-color），
 * 底色交给外层语义色；token 颜色仍由 defaultColor: false 提供的 CSS 变量承担 */
export async function highlight(code: string, path: string): Promise<string> {
  const highlighter = await getHighlighter()
  return highlighter.codeToHtml(code.replace(/\r\n?/g, "\n"), {
    lang: langFromPath(path),
    themes: { light: "github-light", dark: "github-dark" },
    defaultColor: false,
    rootStyle: false,
  })
}
