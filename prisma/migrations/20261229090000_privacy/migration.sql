-- 隐私与合规（#83）：退订邮件、匿名化、线索保留期限 / privacy (#83): email opt-out, anonymisation, lead retention
-- AlterTable
ALTER TABLE "contacts" ADD COLUMN     "anonymized_at" TIMESTAMPTZ(6),
ADD COLUMN     "email_opt_out" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "email_opt_out_at" TIMESTAMPTZ(6);

-- AlterTable
ALTER TABLE "leads" ADD COLUMN     "anonymized_at" TIMESTAMPTZ(6),
ADD COLUMN     "email_opt_out" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "email_opt_out_at" TIMESTAMPTZ(6);

-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "lead_retention_days" INTEGER;


-- 手写约束：退订时间与标记一致；保留期限 30–3650 天 / checks: opt-out time matches the flag; retention 30–3650 days
ALTER TABLE "leads" ADD CONSTRAINT "leads_email_opt_out_check" CHECK ("email_opt_out" = ("email_opt_out_at" IS NOT NULL));
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_email_opt_out_check" CHECK ("email_opt_out" = ("email_opt_out_at" IS NOT NULL));
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_lead_retention_days_check" CHECK ("lead_retention_days" IS NULL OR "lead_retention_days" BETWEEN 30 AND 3650);
