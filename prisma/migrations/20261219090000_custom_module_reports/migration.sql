-- AlterEnum
ALTER TYPE "report_entity" ADD VALUE 'CUSTOM';

-- AlterTable
ALTER TABLE "custom_reports" ADD COLUMN     "module_id" UUID;

-- AddForeignKey
ALTER TABLE "custom_reports" ADD CONSTRAINT "custom_reports_organization_id_module_id_fkey" FOREIGN KEY ("organization_id", "module_id") REFERENCES "custom_modules"("organization_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;


-- 按模块查找报表（模块删除时级联）/ look up reports by module (cascades when a module is deleted)
CREATE INDEX "custom_reports_module_idx" ON "custom_reports"("organization_id", "module_id") WHERE "module_id" IS NOT NULL;
