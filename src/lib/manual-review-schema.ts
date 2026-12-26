import { z } from "zod"

/**
 * 提交号格式：6-64 位十六进制。
 *
 * 用户常从终端/网页复制 commit 号，会带上首尾空白字符（空格、换行、制表符）。
 * 这里统一先 trim 再校验，避免用户因为一个不可见字符被拒。
 *
 * 上限取 64 位：SHA-256 仓库的完整提交号是 64 位，与仓库其余处的处理一致
 * （isFullCommitSha / commit-links / resolveFirstPushRange 都接受 40 或 64 位）。
 */
export const commitShaSchema = z
  .string()
  .trim()
  .regex(/^[0-9a-fA-F]{6,64}$/, "提交号格式不正确（应为 6-64 位十六进制）")
  // 全零是「新分支首推」哨兵（isZeroSha）：落库后会被 formatReviewBase 显示成
  // 「新分支首推」，重试时还会命中 worker 的 isFirstPush 分支另算范围，
  // 与用户输入的端点无关。故直接拒绝。
  .refine((v) => !/^0+$/.test(v), "提交号不能为全零")

/**
 * 起始 commit 可选。trim 后为空串视为「未填」——
 * 否则空串会被当成填了空白字符，后续校验报出难以理解的错。
 *
 * 用 transform 而非 z.preprocess（zod v4 已不推荐后者）：
 * 效果等价，但 null / 非字符串会明确报「expected string」。
 */
const optionalCommitShaSchema = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v === undefined || v === "" ? undefined : v))
  .pipe(z.union([commitShaSchema, z.undefined()]))

/**
 * 分支名校验：按 git ref 的基本规则拒绝危险输入。
 *
 * worker 在 Windows 下 spawn OCR 时用 shell:true，参数以 --from <value> 传入，
 * 以连字符开头的值会被 CLI 当成选项（参数混淆）。空白/控制字符、`..`、
 * `~^:?*[` 也不是合法 ref 的一部分。
 */
export const branchNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .refine((v) => !/\s/.test(v), "分支名不能包含空白字符")
  .refine((v) => !/[~^:?*[\\]/.test(v), "分支名不能包含 ~ ^ : ? * [ \\ 等字符")
  .refine((v) => !v.includes(".."), "分支名不能包含 ..")
  .refine((v) => !v.startsWith("-"), "分支名不能以 - 开头")
  .refine((v) => !v.startsWith("/") && !v.endsWith("/"), "分支名不能以 / 开头或结尾")
  .refine((v) => !v.endsWith(".") && !v.endsWith(".lock"), "分支名不能以 . 或 .lock 结尾")

export type ParsedOptionalBranch =
  | { ok: true; value: string | null }
  | { ok: false; message: string }

/**
 * 校验可选的分支名字段（如默认分支）：null / 空串 / 纯空白视为未配置，
 * 非空须通过 branchNameSchema 并 trim。
 */
export function parseOptionalBranchName(
  value: string | null | undefined,
  label = "分支名",
): ParsedOptionalBranch {
  const trimmed = value?.trim()
  if (!trimmed) return { ok: true, value: null }
  const parsed = branchNameSchema.safeParse(trimmed)
  if (!parsed.success) {
    return {
      ok: false,
      message: `${label}无效: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
    }
  }
  return { ok: true, value: parsed.data }
}

/** 手动审核入参：分支比较 / Commit 对比两种模式 */
export const manualReviewSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("branch"),
    fromBranch: branchNameSchema,
    toBranch: branchNameSchema,
  }),
  z.object({
    mode: z.literal("commit"),
    fromCommit: optionalCommitShaSchema,
    toCommit: commitShaSchema,
    // 起止相同 = 空区间，直接拒绝（否则要等 worker 入队后才被判空范围跳过）
    // SHA 比较不区分大小写
  }).refine(
    (v) => !v.fromCommit || v.fromCommit.toLowerCase() !== v.toCommit.toLowerCase(),
    { message: "起始 commit 与目标 commit 不能相同", path: ["fromCommit"] },
  ),
])

export type ManualReviewInput = z.infer<typeof manualReviewSchema>
