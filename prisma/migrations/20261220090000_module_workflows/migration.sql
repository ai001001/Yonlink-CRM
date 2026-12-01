-- 自定义模块接入工作流（#75b）：规则可指定模块，通知可指向模块记录 / custom modules in workflows (#75b)
-- AlterEnum
ALTER TYPE "workflow_entity" ADD VALUE 'CUSTOM';

-- AlterTable
ALTER TABLE "notifications" ADD COLUMN     "custom_record_id" UUID;

-- AlterTable
ALTER TABLE "workflow_rules" ADD COLUMN     "module_id" UUID;

-- CreateIndex
CREATE UNIQUE INDEX "custom_records_organization_id_id_key" ON "custom_records"("organization_id", "id");

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_organization_id_custom_record_id_fkey" FOREIGN KEY ("organization_id", "custom_record_id") REFERENCES "custom_records"("organization_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "workflow_rules" ADD CONSTRAINT "workflow_rules_organization_id_module_id_fkey" FOREIGN KEY ("organization_id", "module_id") REFERENCES "custom_modules"("organization_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;


-- 按模块查规则、按记录清通知 / look up rules by module and notifications by record
CREATE INDEX "workflow_rules_module_idx" ON "workflow_rules"("organization_id", "module_id") WHERE "module_id" IS NOT NULL;
CREATE INDEX "notifications_custom_record_idx" ON "notifications"("organization_id", "custom_record_id") WHERE "custom_record_id" IS NOT NULL;

-- 通知只指向一个对象（加入模块记录）/ a notification points at exactly one target (custom records added)
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_one_target_check";
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_one_target_check" CHECK (num_nonnulls("lead_id", "account_id", "deal_id", "activity_id", "ticket_id", "product_id", "custom_record_id") = 1);
