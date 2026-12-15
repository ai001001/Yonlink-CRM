-- 商机销售团队与业绩拆分（#102）/ deal teams and revenue splits (#102)
-- CreateEnum
CREATE TYPE "DealTeamRole" AS ENUM ('SALES', 'PRESALES', 'ENGINEER', 'EXECUTIVE', 'OTHER');

-- CreateTable
CREATE TABLE "deal_team_members" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "deal_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" "DealTeamRole" NOT NULL DEFAULT 'SALES',
    "split_percent" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "deal_team_members_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "deal_team_members_organization_id_user_id_idx" ON "deal_team_members"("organization_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "deal_team_members_organization_id_deal_id_user_id_key" ON "deal_team_members"("organization_id", "deal_id", "user_id");

-- AddForeignKey
ALTER TABLE "deal_team_members" ADD CONSTRAINT "deal_team_members_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deal_team_members" ADD CONSTRAINT "deal_team_members_organization_id_deal_id_fkey" FOREIGN KEY ("organization_id", "deal_id") REFERENCES "deals"("organization_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "deal_team_members" ADD CONSTRAINT "deal_team_members_organization_id_user_id_fkey" FOREIGN KEY ("organization_id", "user_id") REFERENCES "users"("organization_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
