import { spawn } from "node:child_process"
import { getSettingWithDefault, SETTING_KEYS } from "@/lib/settings"

const globalState = globalThis as typeof globalThis & {
  __cr4g_viewer?: { spawning: boolean; child?: ReturnType<typeof spawn> }
}

export function viewerPort(): string {
  return getSettingWithDefault(SETTING_KEYS.ocrViewerPort, "5483")
}

export async function probeViewer(): Promise<boolean> {
  try {
    const res = await fetch(`http://localhost:${viewerPort()}/`, {
      signal: AbortSignal.timeout(3000),
    })
    return res.ok || res.status === 403 || res.status === 302
  } catch {
    return false
  }
}

export async function startViewerIfPossible(): Promise<boolean> {
  const alive = await probeViewer()
  if (alive) return true
  const state = globalState.__cr4g_viewer ?? { spawning: false }
  globalState.__cr4g_viewer = state
  if (state.spawning) return false
  state.spawning = true
  try {
    const port = viewerPort()
    const isWin = process.platform === "win32"
    const child = spawn("ocr", ["viewer", "--open=never", "--addr", `:${port}`], {
      shell: isWin,
      windowsHide: true,
      stdio: "ignore",
      detached: !isWin,
    })
    state.child = child
    child.on("error", (e) => {
      console.error(`[viewer] OCR viewer 启动失败: ${(e as Error).message}`)
      state.spawning = false
    })
    child.on("close", () => {
      state.spawning = false
    })
    console.log(`[viewer] OCR viewer 已启动（端口 ${port}）`)
    return true
  } finally {
    setTimeout(() => {
      state.spawning = false
    }, 5000)
  }
}
