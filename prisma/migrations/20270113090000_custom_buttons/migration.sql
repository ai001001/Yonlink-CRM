-- 自定义按钮与链接（#103）/ custom buttons and links (#103)
-- CreateTable
CREATE TABLE "custom_buttons" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "entity" "custom_entity" NOT NULL,
    "label" VARCHAR(40) NOT NULL,
    "url_template" VARCHAR(2000) NOT NULL,
    "roles" "user_role"[] DEFAULT ARRAY[]::"user_role"[],
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "custom_buttons_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "custom_buttons_organization_id_entity_idx" ON "custom_buttons"("organization_id", "entity");

-- AddForeignKey
ALTER TABLE "custom_buttons" ADD CONSTRAINT "custom_buttons_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "custom_buttons" ADD CONSTRAINT "custom_buttons_organization_id_created_by_id_fkey" FOREIGN KEY ("organization_id", "created_by_id") REFERENCES "users"("organization_id", "id") ON DELETE SET NULL ("created_by_id") ON UPDATE NO ACTION;
