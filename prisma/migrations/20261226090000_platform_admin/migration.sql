-- 平台管理后台（2026-12-26）：平台运营组织标记、公司停用时间与原因；平台运营组织不能被停用
-- Platform admin (2026-12-26): the platform operations flag, company disable time and reason; the platform
-- organization can never be disabled
ALTER TABLE "organizations" ADD COLUMN "is_platform" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "organizations" ADD COLUMN "disabled_at" TIMESTAMPTZ(6);
ALTER TABLE "organizations" ADD COLUMN "disabled_reason" VARCHAR(200);
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_platform_never_disabled" CHECK (NOT ("is_platform" AND "disabled_at" IS NOT NULL));
