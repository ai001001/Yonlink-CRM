-- CreateTable
CREATE TABLE "import_batches" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "entity" VARCHAR(20) NOT NULL,
    "file_name" VARCHAR(200),
    "duplicate_policy" VARCHAR(10) NOT NULL,
    "total" INTEGER NOT NULL,
    "created" INTEGER NOT NULL,
    "updated" INTEGER NOT NULL,
    "skipped" INTEGER NOT NULL,
    "failed" INTEGER NOT NULL,
    "undone_at" TIMESTAMPTZ(6),
    "undone_count" INTEGER,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "import_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "import_batch_records" (
    "id" UUID NOT NULL,
    "batch_id" UUID NOT NULL,
    "record_id" UUID NOT NULL,
    "action" VARCHAR(10) NOT NULL,

    CONSTRAINT "import_batch_records_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "import_batches_organization_id_created_at_idx" ON "import_batches"("organization_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "import_batch_records_batch_id_idx" ON "import_batch_records"("batch_id");

-- AddForeignKey
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_organization_id_user_id_fkey" FOREIGN KEY ("organization_id", "user_id") REFERENCES "users"("organization_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "import_batch_records" ADD CONSTRAINT "import_batch_records_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "import_batches"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- 取值约束 / value checks
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_check" CHECK (
  "entity" IN ('leads', 'accounts')
  AND "duplicate_policy" IN ('skip', 'create', 'update')
  AND "total" >= 0 AND "created" >= 0 AND "updated" >= 0 AND "skipped" >= 0 AND "failed" >= 0
  AND ("undone_at" IS NULL) = ("undone_count" IS NULL)
);
ALTER TABLE "import_batch_records" ADD CONSTRAINT "import_batch_records_action_check" CHECK ("action" IN ('CREATED', 'UPDATED'));
