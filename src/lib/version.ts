/**
 * 应用版本号（主版本号.次版本号.修正版本号）。
 * 升级版本只改这里，显示格式为 v主.次.修正。
 */
export const APP_VERSION = {
  major: 1,
  minor: 5,
  patch: 0,
} as const

export const APP_VERSION_LABEL = `v${APP_VERSION.major}.${APP_VERSION.minor}.${APP_VERSION.patch}`

/**
 * 编译时间：`npm run build` 时由 next.config.ts 注入，
 * 格式为东八区时间 `YYYY-MM-DD HH:mm:ss`；开发/调试运行固定为 `0`。
 */
export const BUILD_TIME_FALLBACK = "0"

export function getBuildTime(): string {
  return process.env.NEXT_PUBLIC_BUILD_TIME || BUILD_TIME_FALLBACK
}
