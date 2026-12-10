CREATE TABLE `git_connections` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`platform` text NOT NULL,
	`api_base_url` text NOT NULL,
	`username_enc` text,
	`password_enc` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `git_connections_name_unique` ON `git_connections` (`name`);
--> statement-breakpoint
ALTER TABLE `projects` ADD `git_connection_id` integer REFERENCES git_connections(id) ON DELETE SET NULL;
--> statement-breakpoint
-- 补齐历史上未填 api_base_url 的项目：从 git_url 推导 origin（scheme://host[:port]，不含子路径，剥掉 userinfo）。
-- 只处理未归档项目：归档项目的副本不参与运行，覆盖它们没有意义。
UPDATE `projects` SET `api_base_url` = CASE
  WHEN `git_url` LIKE 'http://%' OR `git_url` LIKE 'https://%' THEN
    substr(`git_url`, 1, instr(`git_url`, '://') + 2) ||
    CASE
      WHEN instr(substr(`git_url`, instr(`git_url`, '://') + 3), '@') = 0
        THEN CASE
          WHEN instr(substr(`git_url`, instr(`git_url`, '://') + 3), '/') = 0
            THEN substr(`git_url`, instr(`git_url`, '://') + 3)
            ELSE substr(`git_url`, instr(`git_url`, '://') + 3, instr(substr(`git_url`, instr(`git_url`, '://') + 3), '/') - 1)
         END
      ELSE
        -- 有 userinfo：host = authority 中 '@' 之后的部分。
        -- 位置换算：authority 起点 = instr('://')+3；'@' 在 authority 内的位置 = at；
        --          host 起点 = 起点 + at；host 长度 = authority 长度 - at。
        CASE
          WHEN instr(substr(`git_url`, instr(`git_url`, '://') + 3), '/') = 0
            THEN substr(`git_url`, instr(`git_url`, '://') + 3 + instr(substr(`git_url`, instr(`git_url`, '://') + 3), '@'), length(`git_url`))
          ELSE substr(
                 `git_url`,
                 instr(`git_url`, '://') + 3 + instr(substr(`git_url`, instr(`git_url`, '://') + 3), '@'),
                 instr(substr(`git_url`, instr(`git_url`, '://') + 3), '/') - 1 - instr(substr(`git_url`, instr(`git_url`, '://') + 3), '@')
               )
        END
    END
  ELSE ''
END WHERE (`api_base_url` IS NULL OR `api_base_url` = '') AND `deleted_at` IS NULL;
--> statement-breakpoint
-- 【守卫】若存在「未归档、但 ssh_key_enc 非空」或「未归档但 password_enc 为空」的项目，说明数据里混有 SSH 项目或异常行。
-- 它们的 ssh_key_enc 会在 0012 被删掉且无法回填到连接表（连接表只接受 HTTPS 凭据），属不可逆丢失。
-- 这里用「条件插入 + NOT NULL 冲突」强制中止：
--   · 条件为真（存在坏行）时插入一行 password_enc=NULL 的哨兵 → 触发 NOT NULL 约束失败 → 整个迁移事务回滚；
--   · 条件为假时不插入任何行 → 迁移正常继续。
-- drizzle 的 migrator 把所有迁移放在同一事务里，报错即整体回滚，数据库保持迁移前状态。
-- 报错原文是 'NOT NULL constraint failed: git_connections.password_enc'，
-- src/db/migrate.ts 会把它翻译成可读提示。
INSERT INTO `git_connections` (`name`, `platform`, `api_base_url`, `username_enc`, `password_enc`, `enabled`, `created_at`)
SELECT '__GUARD_NO_HTTPS_CREDS__', 'gitea', '', NULL, NULL, 1, ''
WHERE EXISTS (SELECT 1 FROM `projects` WHERE `deleted_at` IS NULL AND (`password_enc` IS NULL OR `ssh_key_enc` IS NOT NULL));
--> statement-breakpoint
-- 回填：一个项目一条连接，密文原样搬运（同一明文每次加密 IV 不同，故不去重，由人工后续合并）。
-- 名称带项目 id 保证唯一（projects.name 本身可重复，而 connections.name 有 UNIQUE 约束）。
INSERT INTO `git_connections` (`name`, `platform`, `api_base_url`, `username_enc`, `password_enc`, `enabled`, `created_at`)
SELECT p.name || '（自动迁移） #' || p.id, p.platform, p.api_base_url, p.username_enc, p.password_enc, 1, p.created_at
FROM `projects` p
WHERE p.deleted_at IS NULL AND p.password_enc IS NOT NULL;
--> statement-breakpoint
UPDATE `projects` SET `git_connection_id` = (
  SELECT c.id FROM `git_connections` c WHERE c.name = projects.name || '（自动迁移） #' || projects.id)
WHERE `deleted_at` IS NULL AND `password_enc` IS NOT NULL;
