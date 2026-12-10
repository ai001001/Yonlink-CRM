-- 通用审批流程（#91）的约束与触发器 / checks and triggers for generic approval processes (#91)

-- 流程名称组织内不区分大小写唯一 / process names unique per organization, case-insensitive
CREATE UNIQUE INDEX "approval_processes_name_key" ON "approval_processes"("organization_id", lower("name"));

-- 流程：线索、客户、商机；名称非空；1–5 个条件；审批角色为经理级或管理员级 / processes: leads, accounts, deals; non-blank name; 1–5 conditions; manager- or admin-level approvers
ALTER TABLE "approval_processes" ADD CONSTRAINT "approval_processes_check" CHECK (
  "entity" IN ('LEAD', 'ACCOUNT', 'DEAL')
  AND btrim("name") <> ''
  AND jsonb_typeof("conditions") = 'array' AND jsonb_array_length("conditions") BETWEEN 1 AND 5
  AND "approver_role" IN ('MANAGER', 'ADMIN')
);

-- 每条记录同时只有一个待审批 / at most one pending request per record
CREATE UNIQUE INDEX "record_approvals_pending_key" ON "record_approvals"("organization_id", "entity", "record_id") WHERE "status" = 'PENDING';

-- 请求：对象与审批角色；待审批时没有审批结果，结束后有处理人与时间；驳回须有意见 / requests: entity and role; pending has no decision, finished ones have who and when; rejections need a comment
ALTER TABLE "record_approvals" ADD CONSTRAINT "record_approvals_check" CHECK (
  "entity" IN ('LEAD', 'ACCOUNT', 'DEAL')
  AND "approver_role" IN ('MANAGER', 'ADMIN')
  AND (("status" = 'PENDING') = ("decided_by_id" IS NULL AND "decided_at" IS NULL))
  AND ("status" <> 'PENDING' OR "decision_comment" IS NULL)
  AND ("status" <> 'REJECTED' OR btrim(COALESCE("decision_comment", '')) <> '')
);

-- 记录与流程须属于同一组织 / the record and the process must belong to the same organization
CREATE FUNCTION record_approvals_check_refs() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT (
    (NEW.entity = 'LEAD' AND EXISTS (SELECT 1 FROM leads WHERE id = NEW.record_id AND organization_id = NEW.organization_id))
    OR (NEW.entity = 'ACCOUNT' AND EXISTS (SELECT 1 FROM accounts WHERE id = NEW.record_id AND organization_id = NEW.organization_id))
    OR (NEW.entity = 'DEAL' AND EXISTS (SELECT 1 FROM deals WHERE id = NEW.record_id AND organization_id = NEW.organization_id))
  ) THEN
    RAISE EXCEPTION 'record_approvals: record % not found in organization', NEW.record_id USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF NEW.process_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM approval_processes WHERE id = NEW.process_id AND organization_id = NEW.organization_id) THEN
    RAISE EXCEPTION 'record_approvals: process % not found in organization', NEW.process_id USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER record_approvals_check_refs BEFORE INSERT OR UPDATE OF entity, record_id, organization_id, process_id ON "record_approvals"
  FOR EACH ROW EXECUTE FUNCTION record_approvals_check_refs();

-- 记录删除时删除其审批请求 / requests go with their record
CREATE FUNCTION record_approvals_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM record_approvals WHERE organization_id = OLD.organization_id AND entity = TG_ARGV[0]::custom_entity AND record_id = OLD.id;
  RETURN OLD;
END $$;
CREATE TRIGGER record_approvals_cleanup AFTER DELETE ON "leads" FOR EACH ROW EXECUTE FUNCTION record_approvals_cleanup('LEAD');
CREATE TRIGGER record_approvals_cleanup AFTER DELETE ON "accounts" FOR EACH ROW EXECUTE FUNCTION record_approvals_cleanup('ACCOUNT');
CREATE TRIGGER record_approvals_cleanup AFTER DELETE ON "deals" FOR EACH ROW EXECUTE FUNCTION record_approvals_cleanup('DEAL');
