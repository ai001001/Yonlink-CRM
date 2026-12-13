-- 最近访问与收藏（#95）/ recently viewed and favorites (#95)
-- CreateTable
CREATE TABLE "recent_views" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "entity" "custom_entity" NOT NULL,
    "record_id" UUID NOT NULL,
    "viewed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recent_views_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "favorites" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "entity" "custom_entity" NOT NULL,
    "record_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "favorites_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "recent_views_organization_id_user_id_viewed_at_idx" ON "recent_views"("organization_id", "user_id", "viewed_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "recent_views_organization_id_user_id_entity_record_id_key" ON "recent_views"("organization_id", "user_id", "entity", "record_id");

-- CreateIndex
CREATE INDEX "favorites_organization_id_user_id_created_at_idx" ON "favorites"("organization_id", "user_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "favorites_organization_id_user_id_entity_record_id_key" ON "favorites"("organization_id", "user_id", "entity", "record_id");

-- AddForeignKey
ALTER TABLE "recent_views" ADD CONSTRAINT "recent_views_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recent_views" ADD CONSTRAINT "recent_views_organization_id_user_id_fkey" FOREIGN KEY ("organization_id", "user_id") REFERENCES "users"("organization_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "favorites" ADD CONSTRAINT "favorites_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "favorites" ADD CONSTRAINT "favorites_organization_id_user_id_fkey" FOREIGN KEY ("organization_id", "user_id") REFERENCES "users"("organization_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;


-- 手写约束与触发器 / hand-written checks and triggers
-- 记录须属于同一组织（record_id 没有外键）/ the record must belong to the same organization (no FK on record_id)
CREATE FUNCTION quick_access_check_record() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT (
    (NEW.entity = 'LEAD' AND EXISTS (SELECT 1 FROM leads WHERE id = NEW.record_id AND organization_id = NEW.organization_id))
    OR (NEW.entity = 'ACCOUNT' AND EXISTS (SELECT 1 FROM accounts WHERE id = NEW.record_id AND organization_id = NEW.organization_id))
    OR (NEW.entity = 'CONTACT' AND EXISTS (SELECT 1 FROM contacts WHERE id = NEW.record_id AND organization_id = NEW.organization_id))
    OR (NEW.entity = 'DEAL' AND EXISTS (SELECT 1 FROM deals WHERE id = NEW.record_id AND organization_id = NEW.organization_id))
  ) THEN
    RAISE EXCEPTION '%: record % not found in organization', TG_TABLE_NAME, NEW.record_id USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER recent_views_check_record BEFORE INSERT OR UPDATE OF entity, record_id, organization_id ON "recent_views" FOR EACH ROW EXECUTE FUNCTION quick_access_check_record();
CREATE TRIGGER favorites_check_record BEFORE INSERT OR UPDATE OF entity, record_id, organization_id ON "favorites" FOR EACH ROW EXECUTE FUNCTION quick_access_check_record();

-- 记录删除时一并删除（含回收站、合并与级联删除）/ removed with the record (recycle bin, merges and cascades too)
CREATE FUNCTION quick_access_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM recent_views WHERE organization_id = OLD.organization_id AND entity = TG_ARGV[0]::custom_entity AND record_id = OLD.id;
  DELETE FROM favorites WHERE organization_id = OLD.organization_id AND entity = TG_ARGV[0]::custom_entity AND record_id = OLD.id;
  RETURN OLD;
END $$;
CREATE TRIGGER quick_access_cleanup AFTER DELETE ON "leads" FOR EACH ROW EXECUTE FUNCTION quick_access_cleanup('LEAD');
CREATE TRIGGER quick_access_cleanup AFTER DELETE ON "accounts" FOR EACH ROW EXECUTE FUNCTION quick_access_cleanup('ACCOUNT');
CREATE TRIGGER quick_access_cleanup AFTER DELETE ON "contacts" FOR EACH ROW EXECUTE FUNCTION quick_access_cleanup('CONTACT');
CREATE TRIGGER quick_access_cleanup AFTER DELETE ON "deals" FOR EACH ROW EXECUTE FUNCTION quick_access_cleanup('DEAL');
