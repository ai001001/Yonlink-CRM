-- 工单满意度评价（#101）/ ticket satisfaction ratings (#101)
-- CreateEnum
CREATE TYPE "TicketRatingSource" AS ENUM ('PORTAL', 'STAFF');

-- CreateTable
CREATE TABLE "ticket_ratings" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "ticket_id" UUID NOT NULL,
    "score" SMALLINT NOT NULL,
    "comment" VARCHAR(1000),
    "source" "TicketRatingSource" NOT NULL,
    "portal_user_id" UUID,
    "recorded_by_id" UUID,
    "owner_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "ticket_ratings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ticket_ratings_organization_id_created_at_idx" ON "ticket_ratings"("organization_id", "created_at");

-- CreateIndex
CREATE INDEX "ticket_ratings_organization_id_owner_id_idx" ON "ticket_ratings"("organization_id", "owner_id");

-- CreateIndex
CREATE UNIQUE INDEX "ticket_ratings_organization_id_ticket_id_key" ON "ticket_ratings"("organization_id", "ticket_id");

-- AddForeignKey
ALTER TABLE "ticket_ratings" ADD CONSTRAINT "ticket_ratings_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ticket_ratings" ADD CONSTRAINT "ticket_ratings_organization_id_ticket_id_fkey" FOREIGN KEY ("organization_id", "ticket_id") REFERENCES "tickets"("organization_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ticket_ratings" ADD CONSTRAINT "ticket_ratings_organization_id_portal_user_id_fkey" FOREIGN KEY ("organization_id", "portal_user_id") REFERENCES "portal_users"("organization_id", "id") ON DELETE SET NULL ("portal_user_id") ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ticket_ratings" ADD CONSTRAINT "ticket_ratings_organization_id_recorded_by_id_fkey" FOREIGN KEY ("organization_id", "recorded_by_id") REFERENCES "users"("organization_id", "id") ON DELETE SET NULL ("recorded_by_id") ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ticket_ratings" ADD CONSTRAINT "ticket_ratings_organization_id_owner_id_fkey" FOREIGN KEY ("organization_id", "owner_id") REFERENCES "users"("organization_id", "id") ON DELETE SET NULL ("owner_id") ON UPDATE NO ACTION;
