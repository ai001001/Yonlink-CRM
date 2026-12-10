-- 通用审批流程（#91）/ generic approval processes (#91)
-- CreateEnum
CREATE TYPE "record_approval_status" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'RECALLED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "notification_type" ADD VALUE 'RECORD_APPROVAL_REQUEST';
ALTER TYPE "notification_type" ADD VALUE 'RECORD_APPROVAL_DECIDED';

-- CreateTable
CREATE TABLE "approval_processes" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "entity" "custom_entity" NOT NULL,
    "conditions" JSONB NOT NULL,
    "approver_role" "user_role" NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "approval_processes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "record_approvals" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "entity" "custom_entity" NOT NULL,
    "record_id" UUID NOT NULL,
    "process_id" UUID,
    "process_name" VARCHAR(100) NOT NULL,
    "approver_role" "user_role" NOT NULL,
    "status" "record_approval_status" NOT NULL DEFAULT 'PENDING',
    "submitted_by_id" UUID NOT NULL,
    "comment" VARCHAR(500),
    "submitted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_by_id" UUID,
    "decision_comment" VARCHAR(500),
    "decided_at" TIMESTAMPTZ(6),

    CONSTRAINT "record_approvals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "approval_processes_organization_id_entity_is_active_idx" ON "approval_processes"("organization_id", "entity", "is_active");

-- CreateIndex
CREATE INDEX "record_approvals_organization_id_entity_record_id_submitted_idx" ON "record_approvals"("organization_id", "entity", "record_id", "submitted_at" DESC);

-- CreateIndex
CREATE INDEX "record_approvals_organization_id_status_approver_role_idx" ON "record_approvals"("organization_id", "status", "approver_role");

-- AddForeignKey
ALTER TABLE "approval_processes" ADD CONSTRAINT "approval_processes_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_processes" ADD CONSTRAINT "approval_processes_organization_id_created_by_id_fkey" FOREIGN KEY ("organization_id", "created_by_id") REFERENCES "users"("organization_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "record_approvals" ADD CONSTRAINT "record_approvals_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "record_approvals" ADD CONSTRAINT "record_approvals_process_id_fkey" FOREIGN KEY ("process_id") REFERENCES "approval_processes"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "record_approvals" ADD CONSTRAINT "record_approvals_organization_id_submitted_by_id_fkey" FOREIGN KEY ("organization_id", "submitted_by_id") REFERENCES "users"("organization_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "record_approvals" ADD CONSTRAINT "record_approvals_organization_id_decided_by_id_fkey" FOREIGN KEY ("organization_id", "decided_by_id") REFERENCES "users"("organization_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

