-- 商机团队的约束（#102）：
-- - 拆分比例 0–100；同一商机的团队合计不超过 100（按商机加事务级咨询锁后检查，防止并发超出）。
-- - 负责人不能同时是成员；商机换负责人时，新负责人的成员行被移除（负责人获得剩余比例）。
-- Deal team checks (#102):
-- - Splits are 0–100; a deal's team total is at most 100 (checked under a per-deal transaction advisory lock, so
--   concurrent writes cannot exceed it).
-- - The owner is never also a member; when a deal changes owner, the new owner's member row is removed (the owner gets
--   the rest).
ALTER TABLE "deal_team_members" ADD CONSTRAINT "deal_team_members_check" CHECK ("split_percent" >= 0 AND "split_percent" <= 100);

CREATE FUNCTION deal_team_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  total NUMERIC;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('deal_team:' || NEW.deal_id::text));
  IF EXISTS (SELECT 1 FROM deals d WHERE d.organization_id = NEW.organization_id AND d.id = NEW.deal_id AND d.owner_id = NEW.user_id) THEN
    RAISE EXCEPTION 'deal owner cannot be a team member' USING ERRCODE = 'check_violation', CONSTRAINT = 'deal_team_members_not_owner';
  END IF;
  SELECT coalesce(sum(split_percent), 0) INTO total FROM deal_team_members
   WHERE organization_id = NEW.organization_id AND deal_id = NEW.deal_id AND id <> NEW.id;
  IF total + NEW.split_percent > 100 THEN
    RAISE EXCEPTION 'deal team splits exceed 100' USING ERRCODE = 'check_violation', CONSTRAINT = 'deal_team_members_total';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER deal_team_members_check
  BEFORE INSERT OR UPDATE ON deal_team_members
  FOR EACH ROW EXECUTE FUNCTION deal_team_check();

CREATE FUNCTION deal_team_owner_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.owner_id IS NOT NULL THEN
    DELETE FROM deal_team_members WHERE organization_id = NEW.organization_id AND deal_id = NEW.id AND user_id = NEW.owner_id;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER deals_team_owner_change
  AFTER UPDATE OF owner_id ON deals
  FOR EACH ROW WHEN (NEW.owner_id IS DISTINCT FROM OLD.owner_id)
  EXECUTE FUNCTION deal_team_owner_change();
