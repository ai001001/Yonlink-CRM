-- 字段依赖（#79）/ field dependencies (#79)
-- CreateTable
CREATE TABLE "field_dependencies" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "entity" "custom_entity" NOT NULL,
    "parent_field" VARCHAR(40) NOT NULL,
    "child_field" VARCHAR(40) NOT NULL,
    "mapping" JSONB NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "field_dependencies_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "field_dependencies_organization_id_entity_is_active_idx" ON "field_dependencies"("organization_id", "entity", "is_active");

-- CreateIndex
CREATE UNIQUE INDEX "field_dependencies_organization_id_entity_child_field_key" ON "field_dependencies"("organization_id", "entity", "child_field");

-- AddForeignKey
ALTER TABLE "field_dependencies" ADD CONSTRAINT "field_dependencies_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "field_dependencies" ADD CONSTRAINT "field_dependencies_organization_id_created_by_id_fkey" FOREIGN KEY ("organization_id", "created_by_id") REFERENCES "users"("organization_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;


-- 手写约束：子字段为自定义字段、父子不同、映射为非空对象 / checks: the child is custom, parent differs, mapping is a non-empty object
ALTER TABLE "field_dependencies" ADD CONSTRAINT "field_dependencies_check" CHECK (
  "child_field" LIKE 'custom.%'
  AND "parent_field" <> "child_field"
  AND btrim("parent_field") <> ''
  AND jsonb_typeof("mapping") = 'object' AND "mapping" <> '{}'::jsonb
);
