-- 列表列设置（#97）/ list column preferences (#97)
-- CreateTable
CREATE TABLE "list_column_prefs" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "list" VARCHAR(20) NOT NULL,
    "columns" JSONB NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "list_column_prefs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "list_column_prefs_organization_id_user_id_list_key" ON "list_column_prefs"("organization_id", "user_id", "list");

-- AddForeignKey
ALTER TABLE "list_column_prefs" ADD CONSTRAINT "list_column_prefs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "list_column_prefs" ADD CONSTRAINT "list_column_prefs_organization_id_user_id_fkey" FOREIGN KEY ("organization_id", "user_id") REFERENCES "users"("organization_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;


-- 手写约束：列表名与列数组 / checks: list name and the column array
ALTER TABLE "list_column_prefs" ADD CONSTRAINT "list_column_prefs_check" CHECK ("list" IN ('leads', 'accounts', 'deals') AND jsonb_typeof("columns") = 'array' AND jsonb_array_length("columns") BETWEEN 1 AND 30);
