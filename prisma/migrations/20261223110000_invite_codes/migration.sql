-- 公司注册邀请码（2026-12-23）：平台级表，只存哈希；已使用的必须关联注册时间
-- Company registration invite codes (2026-12-23): platform-level table storing hashes only; used codes carry the time
CREATE TABLE "invite_codes" (
    "id" UUID NOT NULL,
    "code_hash" CHAR(64) NOT NULL,
    "note" VARCHAR(200),
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "used_at" TIMESTAMPTZ(6),
    "organization_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "invite_codes_pkey" PRIMARY KEY ("id"),
    -- 关联了组织就必须有使用时间 / a linked organization implies a use time
    CONSTRAINT "invite_codes_used_check" CHECK ("organization_id" IS NULL OR "used_at" IS NOT NULL)
);
CREATE UNIQUE INDEX "invite_codes_code_hash_key" ON "invite_codes"("code_hash");
ALTER TABLE "invite_codes" ADD CONSTRAINT "invite_codes_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE SET NULL ON UPDATE CASCADE;
