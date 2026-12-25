---
name: codereview4git-autofix
description: 自动修复 CodeReview4Git 评审（http://{{HOST_URL}}:37031/reviews/commit/{sha}）中的中/高优先级问题并提交推送，支持单次与循环模式；用户要求按评审自动修复、循环修评审问题时使用。
---

# CodeReview4Git 自动修复

模式：用户要求循环/直到问题全部解决时用**循环模式**，否则用**单次模式**。

## 约束

- 只处理 `severity` 为 `high` / `medium` 的评论，忽略 `low`。
- 只修经源码复核**证实成立**的问题；不成立、重复、待验证或需产品决策的，记录依据不改代码。同一不成立问题下一轮仍出现，视为已处置，不带偏代码、不重试。
- 开始前工作区必须干净（`git status --porcelain` 为空），且 HEAD 已推送并与 upstream 一致；否则停下询问用户。不 force push。
- 不新建分支：所有修复直接在当前原分支上提交并推送。
- 遵守仓库 AGENTS.md/贡献规范，运行相关测试；如实报告已修、未修、未验证项。
- 请求失败、404、空响应或仅有空评论都不能推断评审完成；可进入处理环节只认 `record.toRef == SHA`、`record.status` 为 `success` 或 `partial`，且 `output.status` 为 `complete` 或 `partial`。`record.status == "partial"`（或报告 `output.status == "partial"`）表示服务器只产出了部分评论，仍需处理已有评论，但报告中须注明评审不完整，不得据此推断未覆盖部分没有问题。

## 1. 读取评审

1. 在当前分支取 `SHA=$(git rev-parse HEAD)` 和当前分支名。
2. 读取 `curl --noproxy {{HOST_URL}} -fsS "http://{{HOST_URL}}:37031/reviews/commit/$SHA"`（返回 JSON，不依赖 HTML 渲染）：
   - 校验 `record.toRef == SHA` 且 `record.branch` 等于当前分支。
   - 可处理态：`record.status` 为 `success` 或 `partial`，且 `output.status` 为 `complete` 或 `partial`（`partial` 时标注评审不完整）。
   - 评论在 `output.comments[]`：`path`、`start_line`、`end_line`、`content`、`existing_code`、`severity`。
3. 非 200/404 或非可处理态：单次模式直接报告状态并停止。
4. 筛出 `high`/`medium` 评论；无此类评论则报告并结束。

## 2. 复核与修复

逐条回查 `path` 对应行/范围、当前源码、调用方与可达条件；评论行号基于被审提交，本地代码已前进时分别核对被审版本与当前代码。归为：成立 / 不成立 / 重复 / 待验证，保留评论定位。只修成立的；同根因合并修复；优先补测试或验证步骤，再运行项目相关检查。

## 3. 提交推送

- 有证实的修复：在当前分支 `git add` 相关改动并提交（遵循仓库提交风格，否则用 `fix(review): ...`），然后 `git push`。
- 没有可修的成立问题：不提交、不推送，报告各条处置并结束（循环模式也结束）。

## 4. 循环模式

每次推送后：

1. 记录新 `SHA=$(git rev-parse HEAD)`；**先等待 3 分钟**（必须）。
2. 查询 `/reviews/commit/$SHA`：若 404 `not_found`，或 `record.status` 不是终态（`success`/`partial`/`failed`/`skipped`），每 **3 分钟**轮询一次，最长 **60 分钟**。
3. `failed`/`skipped`/超时：报告并停止；`record.status` 为 `success` 或 `partial` 且 `output.status` 为 `complete` 或 `partial`（`partial` 时标注评审不完整）：回到第 1 步处理新评审。`partial` 下若本轮无可修问题或已无可修项，按第 4 条结束，不再重复轮询同一 SHA。
4. 新评审没有 high/medium，或剩余项均已判定不成立/重复/待验证：不再推送，报告并停止。

可加安全阀：若连续两轮没有实质修复或同一已判定不成立的问题反复出现，停止并报告，避免死循环。
