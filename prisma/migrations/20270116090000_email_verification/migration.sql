-- 注册邮箱验证（2026-12-27）：注册人验证邮箱前不能登录；验证令牌只存哈希，24 小时有效，一次性
-- Registration email verification (2026-12-27): the registrant cannot sign in until the email is verified; tokens
-- are stored as hashes, valid for 24 hours, single use
ALTER TABLE "users" ADD COLUMN "email_verification_pending" BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE "email_verifications" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "used_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "email_verifications_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "email_verifications_token_hash_key" ON "email_verifications"("token_hash");
CREATE INDEX "email_verifications_user_id_created_at_idx" ON "email_verifications"("user_id", "created_at");
-- 复合外键：令牌与用户属于同一组织 / composite FK: the token and the user share an organization
ALTER TABLE "email_verifications" ADD CONSTRAINT "email_verifications_organization_id_user_id_fkey" FOREIGN KEY ("organization_id", "user_id") REFERENCES "users"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
