import { z } from "zod"

/**
 * 提交号格式：6-40 位十六进制。
 *
 * 用户常从终端/网页复制 commit 号，会带上首尾空白字符（空格、换行、制表符）。
 * 这里统一先 trim 再校验，避免用户因为一个不可见字符被拒。
 */
export const commitShaSchema = z
  .string()
  .trim()
  .regex(/^[0-9a-fA-F]{6,40}$/, "提交号格式不正确（应为 6-40 位十六进制）")

/**
 * 起始 commit 可选。trim 后为空串视为「未填」——
 * 否则空串会被当成填了空白字符，后续校验报出难以理解的错。
 */
const optionalCommitShaSchema = z.preprocess(
  (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
  commitShaSchema.optional(),
)

/** 手动审核入参：分支比较 / Commit 对比两种模式 */
export const manualReviewSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("branch"),
    fromBranch: z.string().trim().min(1).max(128),
    toBranch: z.string().trim().min(1).max(128),
  }),
  z.object({
    mode: z.literal("commit"),
    fromCommit: optionalCommitShaSchema,
    toCommit: commitShaSchema,
  }),
])

export type ManualReviewInput = z.infer<typeof manualReviewSchema>
