-- 客户层级（#99）：上级客户。同组织复合外键，删除上级时只把 parent_id 置空；触发器禁止成环、限制最多 10 级，
-- 并按组织加事务级咨询锁，避免两个并发修改各自通过检查后成环。
-- Account hierarchy (#99): the parent account. A same-organization composite foreign key that only clears parent_id when
-- the parent is deleted; a trigger forbids cycles and caps the tree at 10 levels, under a per-organization transaction
-- advisory lock so two concurrent changes cannot each pass the check and form a cycle.

-- AlterTable
ALTER TABLE "accounts" ADD COLUMN     "parent_id" UUID;

-- CreateIndex
CREATE INDEX "accounts_organization_id_parent_id_idx" ON "accounts"("organization_id", "parent_id");

-- AddForeignKey
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_organization_id_parent_id_fkey" FOREIGN KEY ("organization_id", "parent_id") REFERENCES "accounts"("organization_id", "id") ON DELETE SET NULL ("parent_id") ON UPDATE NO ACTION;

ALTER TABLE "accounts" ADD CONSTRAINT "accounts_parent_not_self" CHECK ("parent_id" IS NULL OR "parent_id" <> "id");

CREATE FUNCTION account_hierarchy_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  above INT;
  below INT;
BEGIN
  IF NEW.parent_id IS NULL THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('account_hierarchy:' || NEW.organization_id::text));
  -- 上级链：经过自身即成环 / the ancestor chain: reaching this account means a cycle
  WITH RECURSIVE up(id, parent_id, depth) AS (
    SELECT a.id, a.parent_id, 1 FROM accounts a WHERE a.organization_id = NEW.organization_id AND a.id = NEW.parent_id
    UNION ALL
    SELECT a.id, a.parent_id, up.depth + 1 FROM accounts a JOIN up ON a.id = up.parent_id AND a.organization_id = NEW.organization_id
    WHERE up.id <> NEW.id AND up.depth < 12
  )
  SELECT max(depth) INTO above FROM up;
  IF EXISTS (
    WITH RECURSIVE up(id, parent_id, depth) AS (
      SELECT a.id, a.parent_id, 1 FROM accounts a WHERE a.organization_id = NEW.organization_id AND a.id = NEW.parent_id
      UNION ALL
      SELECT a.id, a.parent_id, up.depth + 1 FROM accounts a JOIN up ON a.id = up.parent_id AND a.organization_id = NEW.organization_id
      WHERE up.id <> NEW.id AND up.depth < 12
    )
    SELECT 1 FROM up WHERE up.id = NEW.id
  ) THEN
    RAISE EXCEPTION 'account hierarchy cycle' USING ERRCODE = 'check_violation', CONSTRAINT = 'accounts_parent_no_cycle';
  END IF;
  -- 自身子树高度 / height of this account's subtree
  WITH RECURSIVE down(id, depth) AS (
    SELECT NEW.id, 1
    UNION ALL
    SELECT a.id, down.depth + 1 FROM accounts a JOIN down ON a.parent_id = down.id AND a.organization_id = NEW.organization_id
    WHERE down.depth < 12
  )
  SELECT max(depth) INTO below FROM down;
  IF coalesce(above, 0) + below > 10 THEN
    RAISE EXCEPTION 'account hierarchy too deep' USING ERRCODE = 'check_violation', CONSTRAINT = 'accounts_parent_max_depth';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER accounts_hierarchy_check
  BEFORE INSERT OR UPDATE OF parent_id ON accounts
  FOR EACH ROW EXECUTE FUNCTION account_hierarchy_check();
