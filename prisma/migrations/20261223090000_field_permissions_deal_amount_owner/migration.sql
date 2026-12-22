-- 商机金额与负责人可设为只读（2026-12-23）：字段权限约束加入 DEAL 的 amount、ownerId（应用中只允许“只读”，不允许“隐藏”）
-- Deal amount and owner can be made read-only (2026-12-23): the field permission check adds DEAL amount and ownerId
-- (the application allows read-only only, never hidden)
ALTER TABLE "field_permissions" DROP CONSTRAINT "field_permissions_check";
ALTER TABLE "field_permissions" ADD CONSTRAINT "field_permissions_check" CHECK (
  num_nonnulls("role", "custom_role_id") = 1
  AND ("role" IS NULL OR "role" <> 'ADMIN')
  AND (
    "field" ~ '^custom\.cf_[a-z0-9]{8}$'
    OR ("entity" = 'LEAD' AND "field" IN ('title', 'phone', 'mobile', 'email', 'description'))
    OR ("entity" = 'ACCOUNT' AND "field" IN ('phone', 'website', 'address', 'description'))
    OR ("entity" = 'CONTACT' AND "field" IN ('title', 'phone', 'email'))
    OR ("entity" = 'DEAL' AND "field" IN ('description', 'amount', 'ownerId'))
  )
  AND NOT ("entity" = 'DEAL' AND "field" IN ('amount', 'ownerId') AND "access" = 'HIDDEN')
);
