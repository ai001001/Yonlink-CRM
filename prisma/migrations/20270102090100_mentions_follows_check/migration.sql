-- @提及与关注记录（#89）的约束与触发器 / checks and triggers for mentions and followed records (#89)

-- 备注最多提到 20 人 / a note mentions at most 20 users
ALTER TABLE "notes" ADD CONSTRAINT "notes_mentioned_ids_check" CHECK (cardinality(COALESCE("mentioned_ids", ARRAY[]::uuid[])) <= 20);

-- 关注只用于线索、客户、商机 / follows: leads, accounts and deals only
ALTER TABLE "record_follows" ADD CONSTRAINT "record_follows_entity_check" CHECK ("entity" IN ('LEAD', 'ACCOUNT', 'DEAL'));

-- 记录须属于同一组织（record_id 没有外键，防止跨组织引用）/ the record must belong to the same organization (no FK on record_id)
CREATE FUNCTION record_follows_check_record() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT (
    (NEW.entity = 'LEAD' AND EXISTS (SELECT 1 FROM leads WHERE id = NEW.record_id AND organization_id = NEW.organization_id))
    OR (NEW.entity = 'ACCOUNT' AND EXISTS (SELECT 1 FROM accounts WHERE id = NEW.record_id AND organization_id = NEW.organization_id))
    OR (NEW.entity = 'DEAL' AND EXISTS (SELECT 1 FROM deals WHERE id = NEW.record_id AND organization_id = NEW.organization_id))
  ) THEN
    RAISE EXCEPTION 'record_follows: record % not found in organization', NEW.record_id USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER record_follows_check_record BEFORE INSERT OR UPDATE OF entity, record_id, organization_id ON "record_follows"
  FOR EACH ROW EXECUTE FUNCTION record_follows_check_record();

-- 记录删除时删除其关注（含回收站、合并与级联删除）/ follows go with their record (recycle bin, merges and cascades too)
CREATE FUNCTION record_follows_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM record_follows WHERE organization_id = OLD.organization_id AND entity = TG_ARGV[0]::custom_entity AND record_id = OLD.id;
  RETURN OLD;
END $$;
CREATE TRIGGER record_follows_cleanup AFTER DELETE ON "leads" FOR EACH ROW EXECUTE FUNCTION record_follows_cleanup('LEAD');
CREATE TRIGGER record_follows_cleanup AFTER DELETE ON "accounts" FOR EACH ROW EXECUTE FUNCTION record_follows_cleanup('ACCOUNT');
CREATE TRIGGER record_follows_cleanup AFTER DELETE ON "deals" FOR EACH ROW EXECUTE FUNCTION record_follows_cleanup('DEAL');
