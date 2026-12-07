-- 单条记录手动共享（#82）/ manual record sharing (#82)
-- AlterEnum
ALTER TYPE "notification_type" ADD VALUE 'RECORD_SHARED';

-- CreateTable
CREATE TABLE "record_shares" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "entity" "custom_entity" NOT NULL,
    "record_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "access" "sharing_access" NOT NULL DEFAULT 'READ',
    "shared_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "record_shares_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "record_shares_organization_id_user_id_entity_idx" ON "record_shares"("organization_id", "user_id", "entity");

-- CreateIndex
CREATE UNIQUE INDEX "record_shares_organization_id_entity_record_id_user_id_key" ON "record_shares"("organization_id", "entity", "record_id", "user_id");

-- AddForeignKey
ALTER TABLE "record_shares" ADD CONSTRAINT "record_shares_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "record_shares" ADD CONSTRAINT "record_shares_organization_id_user_id_fkey" FOREIGN KEY ("organization_id", "user_id") REFERENCES "users"("organization_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "record_shares" ADD CONSTRAINT "record_shares_organization_id_shared_by_id_fkey" FOREIGN KEY ("organization_id", "shared_by_id") REFERENCES "users"("organization_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;


-- 手写约束：只用于线索、客户、商机 / checks: leads, accounts and deals only
ALTER TABLE "record_shares" ADD CONSTRAINT "record_shares_entity_check" CHECK ("entity" IN ('LEAD', 'ACCOUNT', 'DEAL'));

-- 记录须属于同一组织（record_id 没有外键，防止跨组织引用）/ the record must belong to the same organization (no FK on record_id)
CREATE FUNCTION record_shares_check_record() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT (
    (NEW.entity = 'LEAD' AND EXISTS (SELECT 1 FROM leads WHERE id = NEW.record_id AND organization_id = NEW.organization_id))
    OR (NEW.entity = 'ACCOUNT' AND EXISTS (SELECT 1 FROM accounts WHERE id = NEW.record_id AND organization_id = NEW.organization_id))
    OR (NEW.entity = 'DEAL' AND EXISTS (SELECT 1 FROM deals WHERE id = NEW.record_id AND organization_id = NEW.organization_id))
  ) THEN
    RAISE EXCEPTION 'record_shares: record % not found in organization', NEW.record_id USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER record_shares_check_record BEFORE INSERT OR UPDATE OF entity, record_id, organization_id ON "record_shares"
  FOR EACH ROW EXECUTE FUNCTION record_shares_check_record();

-- 记录删除时删除其共享（含回收站、合并与级联删除）/ shares go with their record (recycle bin, merges and cascades too)
CREATE FUNCTION record_shares_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM record_shares WHERE organization_id = OLD.organization_id AND entity = TG_ARGV[0]::custom_entity AND record_id = OLD.id;
  RETURN OLD;
END $$;
CREATE TRIGGER record_shares_cleanup AFTER DELETE ON "leads" FOR EACH ROW EXECUTE FUNCTION record_shares_cleanup('LEAD');
CREATE TRIGGER record_shares_cleanup AFTER DELETE ON "accounts" FOR EACH ROW EXECUTE FUNCTION record_shares_cleanup('ACCOUNT');
CREATE TRIGGER record_shares_cleanup AFTER DELETE ON "deals" FOR EACH ROW EXECUTE FUNCTION record_shares_cleanup('DEAL');
