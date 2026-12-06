-- 布局规则（#78）/ layout rules (#78)
-- CreateTable
CREATE TABLE "layout_rules" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "entity" "custom_entity" NOT NULL,
    "conditions" JSONB NOT NULL,
    "show_fields" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "require_fields" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "layout_rules_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "layout_rules_organization_id_entity_is_active_idx" ON "layout_rules"("organization_id", "entity", "is_active");

-- AddForeignKey
ALTER TABLE "layout_rules" ADD CONSTRAINT "layout_rules_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "layout_rules" ADD CONSTRAINT "layout_rules_organization_id_created_by_id_fkey" FOREIGN KEY ("organization_id", "created_by_id") REFERENCES "users"("organization_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;


-- 名称组织内不区分大小写唯一 / names unique per organization, case-insensitive
CREATE UNIQUE INDEX "layout_rules_name_key" ON "layout_rules"("organization_id", lower("name"));
-- 手写约束 / hand-written checks
ALTER TABLE "layout_rules" ADD CONSTRAINT "layout_rules_check" CHECK (
  btrim("name") <> ''
  AND jsonb_typeof("conditions") = 'array' AND jsonb_array_length("conditions") BETWEEN 1 AND 5
  AND cardinality("show_fields") + cardinality("require_fields") BETWEEN 1 AND 40
);
