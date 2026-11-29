-- CreateEnum
CREATE TYPE "sharing_access" AS ENUM ('READ', 'READ_WRITE');

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "reports_to_id" UUID;

-- CreateTable
CREATE TABLE "sharing_rules" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "entity" "custom_entity" NOT NULL,
    "source_user_id" UUID,
    "source_role" "user_role",
    "target_user_id" UUID,
    "target_role" "user_role",
    "access" "sharing_access" NOT NULL DEFAULT 'READ',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "sharing_rules_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sharing_rules_organization_id_target_user_id_idx" ON "sharing_rules"("organization_id", "target_user_id");

-- CreateIndex
CREATE INDEX "sharing_rules_organization_id_target_role_idx" ON "sharing_rules"("organization_id", "target_role");

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_organization_id_reports_to_id_fkey" FOREIGN KEY ("organization_id", "reports_to_id") REFERENCES "users"("organization_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "sharing_rules" ADD CONSTRAINT "sharing_rules_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sharing_rules" ADD CONSTRAINT "sharing_rules_organization_id_source_user_id_fkey" FOREIGN KEY ("organization_id", "source_user_id") REFERENCES "users"("organization_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "sharing_rules" ADD CONSTRAINT "sharing_rules_organization_id_target_user_id_fkey" FOREIGN KEY ("organization_id", "target_user_id") REFERENCES "users"("organization_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;


-- 汇报关系：按上级查找下属 / reporting lines: look up reports by superior
CREATE INDEX "users_reports_to_idx" ON "users"("organization_id", "reports_to_id") WHERE "reports_to_id" IS NOT NULL;

-- 汇报关系不能成环（含自己汇报给自己）；应用层另在组织级锁内检查，触发器作纵深防御
-- reporting lines must not form a cycle (self included); the application also checks under an organization lock, this trigger is defence in depth
CREATE FUNCTION "users_reports_to_no_cycle"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.reports_to_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.reports_to_id = NEW.id OR EXISTS (
    WITH RECURSIVE up(id, depth) AS (
      SELECT u.reports_to_id, 1 FROM users u WHERE u.id = NEW.reports_to_id
      UNION ALL
      SELECT u.reports_to_id, up.depth + 1 FROM users u JOIN up ON u.id = up.id WHERE up.depth < 100
    )
    SELECT 1 FROM up WHERE up.id = NEW.id
  ) THEN
    RAISE EXCEPTION 'reporting line cycle' USING ERRCODE = 'check_violation', CONSTRAINT = 'users_reports_to_cycle';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "users_reports_to_no_cycle" BEFORE INSERT OR UPDATE OF "reports_to_id" ON "users"
  FOR EACH ROW EXECUTE FUNCTION "users_reports_to_no_cycle"();

-- 共享规则：来源与目标各二选一；对象只能是线索、客户、商机（联系人随客户）；名称去空白且非空
-- sharing rules: one source and one target each; entities are leads, accounts or deals (contacts follow accounts); trimmed non-blank names
ALTER TABLE "sharing_rules" ADD CONSTRAINT "sharing_rules_check" CHECK (
  num_nonnulls("source_user_id", "source_role") = 1
  AND num_nonnulls("target_user_id", "target_role") = 1
  AND "entity" IN ('LEAD', 'ACCOUNT', 'DEAL')
  AND "name" = btrim("name") AND "name" <> ''
);
