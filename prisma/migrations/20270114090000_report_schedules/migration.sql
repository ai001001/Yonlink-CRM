-- 定时报表（#104）/ scheduled reports (#104)
-- CreateEnum
CREATE TYPE "ReportFrequency" AS ENUM ('DAILY', 'WEEKLY', 'MONTHLY');

-- AlterEnum
ALTER TYPE "notification_type" ADD VALUE 'REPORT_READY';

-- AlterTable
ALTER TABLE "notifications" ADD COLUMN     "report_snapshot_id" UUID;

-- CreateTable
CREATE TABLE "report_schedules" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "report_id" UUID NOT NULL,
    "created_by_id" UUID,
    "frequency" "ReportFrequency" NOT NULL,
    "hour" SMALLINT NOT NULL,
    "weekday" SMALLINT,
    "month_day" SMALLINT,
    "timezone" VARCHAR(60) NOT NULL DEFAULT 'Asia/Shanghai',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "next_run_at" TIMESTAMPTZ(6) NOT NULL,
    "last_run_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "report_schedules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "report_schedule_recipients" (
    "organization_id" UUID NOT NULL,
    "schedule_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,

    CONSTRAINT "report_schedule_recipients_pkey" PRIMARY KEY ("schedule_id","user_id")
);

-- CreateTable
CREATE TABLE "report_snapshots" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "schedule_id" UUID,
    "report_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "report_name" VARCHAR(100) NOT NULL,
    "result" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "report_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "report_schedules_is_active_next_run_at_idx" ON "report_schedules"("is_active", "next_run_at");

-- CreateIndex
CREATE INDEX "report_schedules_organization_id_report_id_idx" ON "report_schedules"("organization_id", "report_id");

-- CreateIndex
CREATE UNIQUE INDEX "report_schedules_organization_id_id_key" ON "report_schedules"("organization_id", "id");

-- CreateIndex
CREATE INDEX "report_schedule_recipients_organization_id_user_id_idx" ON "report_schedule_recipients"("organization_id", "user_id");

-- CreateIndex
CREATE INDEX "report_snapshots_organization_id_user_id_created_at_idx" ON "report_snapshots"("organization_id", "user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "report_snapshots_schedule_id_user_id_created_at_idx" ON "report_snapshots"("schedule_id", "user_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "report_snapshots_organization_id_id_key" ON "report_snapshots"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "custom_reports_organization_id_id_key" ON "custom_reports"("organization_id", "id");

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_organization_id_report_snapshot_id_fkey" FOREIGN KEY ("organization_id", "report_snapshot_id") REFERENCES "report_snapshots"("organization_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_organization_id_report_id_fkey" FOREIGN KEY ("organization_id", "report_id") REFERENCES "custom_reports"("organization_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_organization_id_created_by_id_fkey" FOREIGN KEY ("organization_id", "created_by_id") REFERENCES "users"("organization_id", "id") ON DELETE SET NULL ("created_by_id") ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "report_schedule_recipients" ADD CONSTRAINT "report_schedule_recipients_organization_id_schedule_id_fkey" FOREIGN KEY ("organization_id", "schedule_id") REFERENCES "report_schedules"("organization_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "report_schedule_recipients" ADD CONSTRAINT "report_schedule_recipients_organization_id_user_id_fkey" FOREIGN KEY ("organization_id", "user_id") REFERENCES "users"("organization_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "report_snapshots" ADD CONSTRAINT "report_snapshots_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_snapshots" ADD CONSTRAINT "report_snapshots_organization_id_schedule_id_fkey" FOREIGN KEY ("organization_id", "schedule_id") REFERENCES "report_schedules"("organization_id", "id") ON DELETE SET NULL ("schedule_id") ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "report_snapshots" ADD CONSTRAINT "report_snapshots_organization_id_report_id_fkey" FOREIGN KEY ("organization_id", "report_id") REFERENCES "custom_reports"("organization_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "report_snapshots" ADD CONSTRAINT "report_snapshots_organization_id_user_id_fkey" FOREIGN KEY ("organization_id", "user_id") REFERENCES "users"("organization_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
