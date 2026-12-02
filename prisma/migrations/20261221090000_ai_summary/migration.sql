-- AI 智能摘要（#63，ADR-011）：组织开关与每日上限，调用记录只存用量 / AI summaries (#63, ADR-011): per-org switch and daily cap; calls store usage only
-- CreateEnum
CREATE TYPE "ai_request_status" AS ENUM ('OK', 'FAILED');

-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "ai_daily_limit" INTEGER NOT NULL DEFAULT 20,
ADD COLUMN     "ai_enabled" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "ai_requests" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "feature" VARCHAR(30) NOT NULL,
    "entity_type" VARCHAR(30) NOT NULL,
    "entity_id" UUID NOT NULL,
    "model" VARCHAR(100) NOT NULL,
    "status" "ai_request_status" NOT NULL,
    "prompt_tokens" INTEGER,
    "completion_tokens" INTEGER,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ai_requests_organization_id_user_id_created_at_idx" ON "ai_requests"("organization_id", "user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "ai_requests_organization_id_created_at_idx" ON "ai_requests"("organization_id", "created_at" DESC);

-- AddForeignKey
ALTER TABLE "ai_requests" ADD CONSTRAINT "ai_requests_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_requests" ADD CONSTRAINT "ai_requests_organization_id_user_id_fkey" FOREIGN KEY ("organization_id", "user_id") REFERENCES "users"("organization_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;


-- 手写约束 / hand-written checks
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_ai_daily_limit_check" CHECK ("ai_daily_limit" BETWEEN 1 AND 500);
ALTER TABLE "ai_requests" ADD CONSTRAINT "ai_requests_check" CHECK (
  "feature" IN ('summary')
  AND "entity_type" IN ('lead', 'account', 'contact', 'deal', 'ticket')
  AND btrim("model") <> ''
  AND ("prompt_tokens" IS NULL OR "prompt_tokens" >= 0)
  AND ("completion_tokens" IS NULL OR "completion_tokens" >= 0)
);
