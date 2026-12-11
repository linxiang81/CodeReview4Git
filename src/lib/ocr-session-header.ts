/**
 * OCR LLM 请求的会话聚合头。
 *
 * 用途：让网关侧按「一次完整审核」聚合 LLM 调用（计费 / 配额 / 观测）。
 *
 * 机制（OCR v1.14.6 实测，无需改 OCR 代码）：
 * - OCR 支持环境变量 `OCR_LLM_EXTRA_HEADERS`，格式为逗号分隔的 `key=value`，
 *   会给每一次 LLM 请求加上这些头。
 * - 也支持 provider 级 `extra_headers`（`custom_providers.<name>.extra_headers`，
 *   JSON 对象）。**同名 key 时环境变量优先**，两者不同名时合并。
 * - 站点走 `ocr review --provider site-llm-<id>`（custom provider），
 *   全局 `llm.extra_headers` 在这条路径上**完全不生效**——所以只有
 *   「环境变量」和「provider 级 extra_headers」两条路可用。
 *
 * 为什么走环境变量而不是写进 provider 配置：
 * `ensureSiteProvider`（ocr-config.ts）每次审核前都会重写全局
 * `~/.opencodereview/config.json`，provider 级的 extra_headers 会被覆盖，
 * 且并发审核时无法做到「每次调用一个独立值」。环境变量是按 spawn 传递的，
 * 天然隔离。
 *
 * 保留字（OCR 侧硬失败，不可用于自定义）：
 * `authorization` / `content-type` / `user-agent` / `x-api-key`
 * —— 撞上会报 "conflicts with a reserved header"。
 */

/** 聚合头名称。网关侧按这个 header 聚合同一次审核的所有 LLM 调用。 */
export const OCR_SESSION_HEADER = "x-session-id"

/**
 * 一次审核的聚合标识。
 *
 * 用审核记录 id（review_records.id）而不是 OCR 自己的 session uuid：
 * - OCR 的 session_id 是 UUID，且在 LLM 请求发出**之后**才生成，
 *   无法在请求前注入；
 * - 记录 id 在审核开始前就已知，且天然「一次审核 = 一个 id」，
 *   便于把报告页 / 通知里的记录与网关侧的聚合条目对应起来。
 *
 * 带 `cr4g-` 前缀：网关侧若对所有 x-session-id 统一聚合，裸数字容易和
 * 其他客户端（同一网关上的别的系统）的会话 id 撞号，前缀让本站的桶可识别。
 *
 * 重试会插入一条新记录（retry_of_id 指向原记录），因此重试属于**新的**聚合桶，
 * 与原审核分开——避免把一次失败审核的重跑并进原桶。
 */
export function buildSessionHeaderValue(recordId: number): string {
  return `cr4g-${recordId}`
}

/**
 * 构造 OCR_LLM_EXTRA_HEADERS 的值。
 *
 * 格式限制（实测）：
 * - 逗号分隔的 `key=value`；**值里不能含逗号**（会被当成分隔符，报
 *   "invalid extra header ...: expected key=value"）。
 * - 值可以含 `=`、空格、中文。
 * - 保留字会硬失败，调用前应确保 key 不在保留字表内。
 */
export function buildExtraHeadersEnv(headers: Record<string, string>): string {
  return Object.entries(headers)
    .map(([k, v]) => {
      if (v.includes(",")) {
        throw new Error(
          `OCR 额外请求头的值不能包含逗号（会被当作分隔符）：${k}`,
        )
      }
      return `${k}=${v}`
    })
    .join(",")
}
