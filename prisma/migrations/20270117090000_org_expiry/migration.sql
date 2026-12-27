-- 试用期与到期停用（2026-12-27）：公司到期时间（为空表示不到期）；平台运营组织不能设置到期
-- Trial period and expiry (2026-12-27): company expiry time (null = never); the platform organization never expires
ALTER TABLE "organizations" ADD COLUMN "expires_at" TIMESTAMPTZ(6);
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_platform_never_expires" CHECK (NOT ("is_platform" AND "expires_at" IS NOT NULL));
