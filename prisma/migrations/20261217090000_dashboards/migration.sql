-- CreateTable
CREATE TABLE "dashboards" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "description" VARCHAR(500),
    "shared" BOOLEAN NOT NULL DEFAULT false,
    "components" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "dashboards_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "dashboards_organization_id_owner_id_idx" ON "dashboards"("organization_id", "owner_id");

-- CreateIndex
CREATE INDEX "dashboards_organization_id_shared_idx" ON "dashboards"("organization_id", "shared");

-- AddForeignKey
ALTER TABLE "dashboards" ADD CONSTRAINT "dashboards_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dashboards" ADD CONSTRAINT "dashboards_organization_id_owner_id_fkey" FOREIGN KEY ("organization_id", "owner_id") REFERENCES "users"("organization_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;


-- 名称去空白非空、同一负责人不区分大小写唯一；组件为数组且最多 12 个
-- trimmed non-blank names unique per owner (case-insensitive); components are an array of at most 12
ALTER TABLE "dashboards" ADD CONSTRAINT "dashboards_check" CHECK (
  "name" = btrim("name") AND "name" <> ''
  AND jsonb_typeof("components") = 'array' AND jsonb_array_length("components") <= 12
);
CREATE UNIQUE INDEX "dashboards_name_key" ON "dashboards"("organization_id", "owner_id", lower("name"));
