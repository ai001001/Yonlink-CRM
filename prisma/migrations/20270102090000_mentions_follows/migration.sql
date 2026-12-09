-- @提及与关注记录（#89）：新通知类型、备注提到的用户、关注表 / mentions and followed records (#89)
-- AlterEnum
ALTER TYPE "notification_type" ADD VALUE 'MENTIONED';
ALTER TYPE "notification_type" ADD VALUE 'FOLLOWED_UPDATE';

-- AlterTable
ALTER TABLE "notes" ADD COLUMN     "mentioned_ids" UUID[] DEFAULT ARRAY[]::UUID[];

-- CreateTable
CREATE TABLE "record_follows" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "entity" "custom_entity" NOT NULL,
    "record_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "record_follows_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "record_follows_organization_id_user_id_created_at_idx" ON "record_follows"("organization_id", "user_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "record_follows_organization_id_entity_record_id_user_id_key" ON "record_follows"("organization_id", "entity", "record_id", "user_id");

-- AddForeignKey
ALTER TABLE "record_follows" ADD CONSTRAINT "record_follows_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "record_follows" ADD CONSTRAINT "record_follows_organization_id_user_id_fkey" FOREIGN KEY ("organization_id", "user_id") REFERENCES "users"("organization_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

