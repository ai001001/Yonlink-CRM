-- 首次登录强制改密码（2026-12-23）：管理员新建用户或重置密码后置为 true，本人修改密码后清除；已有账号不受影响
-- Forced password change on first sign-in (2026-12-23): set when an admin creates a user or resets a password, cleared
-- when the user changes it; existing accounts are not affected
ALTER TABLE "users" ADD COLUMN "must_change_password" BOOLEAN NOT NULL DEFAULT false;
