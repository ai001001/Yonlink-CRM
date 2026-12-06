-- 联系人与商机导入（#80）：导入记录的对象增加 contacts 与 deals
-- contact & deal import (#80): import batches may record contacts and deals
ALTER TABLE "import_batches" DROP CONSTRAINT "import_batches_check";
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_check" CHECK (
  "entity" IN ('leads', 'accounts', 'contacts', 'deals')
  AND "duplicate_policy" IN ('skip', 'create', 'update')
  AND "total" >= 0 AND "created" >= 0 AND "updated" >= 0 AND "skipped" >= 0 AND "failed" >= 0
  AND ("undone_at" IS NULL) = ("undone_count" IS NULL)
);
