-- 记录锁定规则（#90）/ record lock rules (#90)
-- CreateTable
CREATE TABLE "record_lock_rules" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "entity" "custom_entity" NOT NULL,
    "conditions" JSONB NOT NULL,
    "exempt_roles" "user_role"[] DEFAULT ARRAY[]::"user_role"[],
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "record_lock_rules_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "record_lock_rules_organization_id_entity_is_active_idx" ON "record_lock_rules"("organization_id", "entity", "is_active");

-- AddForeignKey
ALTER TABLE "record_lock_rules" ADD CONSTRAINT "record_lock_rules_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "record_lock_rules" ADD CONSTRAINT "record_lock_rules_organization_id_created_by_id_fkey" FOREIGN KEY ("organization_id", "created_by_id") REFERENCES "users"("organization_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;


-- 名称组织内不区分大小写唯一 / names unique per organization, case-insensitive
CREATE UNIQUE INDEX "record_lock_rules_name_key" ON "record_lock_rules"("organization_id", lower("name"));

-- 手写约束：只用于线索、客户、商机；名称非空；1–5 个条件；管理员不需要列为豁免 / checks: leads, accounts, deals; non-blank name; 1–5 conditions; admins are never listed as exempt
ALTER TABLE "record_lock_rules" ADD CONSTRAINT "record_lock_rules_check" CHECK (
  "entity" IN ('LEAD', 'ACCOUNT', 'DEAL')
  AND btrim("name") <> ''
  AND jsonb_typeof("conditions") = 'array' AND jsonb_array_length("conditions") BETWEEN 1 AND 5
  AND NOT ('ADMIN' = ANY(COALESCE("exempt_roles", ARRAY[]::"user_role"[])))
);
