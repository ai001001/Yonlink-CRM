-- 邮件框架（#64 第一部分）：事务性 Outbox（ER 设计 §3.11.3）、记录邮件元数据与邮件模板 / email framework (#64 part 1): transactional outbox (ER §3.11.3), record email metadata and templates
-- CreateEnum
CREATE TYPE "email_outbox_status" AS ENUM ('PENDING', 'PROCESSING', 'RETRY_WAIT', 'SENT', 'FAILED', 'CANCELLED');

-- CreateTable
CREATE TABLE "email_outbox" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "event_type" VARCHAR(50) NOT NULL,
    "idempotency_key" VARCHAR(200) NOT NULL,
    "subject_type" VARCHAR(30),
    "subject_id" UUID,
    "recipient_hint" VARCHAR(254) NOT NULL,
    "payload_ciphertext" BYTEA,
    "payload_nonce" BYTEA,
    "payload_key_id" VARCHAR(50),
    "payload_purged_at" TIMESTAMPTZ(6),
    "status" "email_outbox_status" NOT NULL DEFAULT 'PENDING',
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 8,
    "next_attempt_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deliver_before" TIMESTAMPTZ(6) NOT NULL,
    "locked_by" VARCHAR(100),
    "locked_at" TIMESTAMPTZ(6),
    "lease_expires_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "sent_at" TIMESTAMPTZ(6),
    "failed_at" TIMESTAMPTZ(6),
    "cancelled_at" TIMESTAMPTZ(6),
    "last_error_code" VARCHAR(50),
    "last_error_at" TIMESTAMPTZ(6),
    "cancel_reason" VARCHAR(50),

    CONSTRAINT "email_outbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_messages" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "outbox_id" UUID NOT NULL,
    "sender_id" UUID NOT NULL,
    "lead_id" UUID,
    "contact_id" UUID,
    "recipient_hint" VARCHAR(254) NOT NULL,
    "template_id" UUID,
    "template_name" VARCHAR(100),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_templates" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "subject" VARCHAR(200) NOT NULL,
    "body" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "email_templates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "email_outbox_idempotency_key_key" ON "email_outbox"("idempotency_key");

-- CreateIndex
CREATE INDEX "email_outbox_status_created_at_idx" ON "email_outbox"("status", "created_at");

-- CreateIndex
CREATE INDEX "email_outbox_organization_id_created_at_idx" ON "email_outbox"("organization_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "email_outbox_organization_id_id_key" ON "email_outbox"("organization_id", "id");

-- CreateIndex
CREATE INDEX "email_messages_organization_id_sender_id_created_at_idx" ON "email_messages"("organization_id", "sender_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "email_messages_organization_id_lead_id_created_at_idx" ON "email_messages"("organization_id", "lead_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "email_messages_organization_id_contact_id_created_at_idx" ON "email_messages"("organization_id", "contact_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "email_messages_organization_id_outbox_id_key" ON "email_messages"("organization_id", "outbox_id");

-- CreateIndex
CREATE INDEX "email_templates_organization_id_name_idx" ON "email_templates"("organization_id", "name");

-- AddForeignKey
ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_organization_id_outbox_id_fkey" FOREIGN KEY ("organization_id", "outbox_id") REFERENCES "email_outbox"("organization_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_organization_id_sender_id_fkey" FOREIGN KEY ("organization_id", "sender_id") REFERENCES "users"("organization_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_organization_id_lead_id_fkey" FOREIGN KEY ("organization_id", "lead_id") REFERENCES "leads"("organization_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_organization_id_contact_id_fkey" FOREIGN KEY ("organization_id", "contact_id") REFERENCES "contacts"("organization_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "email_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_templates" ADD CONSTRAINT "email_templates_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_templates" ADD CONSTRAINT "email_templates_organization_id_created_by_id_fkey" FOREIGN KEY ("organization_id", "created_by_id") REFERENCES "users"("organization_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;


-- 领取到期与租约过期的任务 / claim due items and expired leases
CREATE INDEX "email_outbox_due_idx" ON "email_outbox"("next_attempt_at") WHERE "status" IN ('PENDING', 'RETRY_WAIT');
CREATE INDEX "email_outbox_lease_idx" ON "email_outbox"("lease_expires_at") WHERE "status" = 'PROCESSING';
-- 模板名称组织内不区分大小写唯一 / template names unique per organization, case-insensitive
CREATE UNIQUE INDEX "email_templates_name_key" ON "email_templates"("organization_id", lower("name"));

-- Outbox 状态与字段一致（ER 设计 §3.11.3）/ outbox state consistency (ER §3.11.3)
ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_check" CHECK (
  "event_type" IN ('crm.email')
  AND btrim("idempotency_key") <> '' AND btrim("recipient_hint") <> ''
  AND (("subject_type" IS NULL) = ("subject_id" IS NULL))
  AND "attempt_count" >= 0 AND "max_attempts" BETWEEN 1 AND 20
  AND (("status" = 'PROCESSING') = ("locked_by" IS NOT NULL AND "locked_at" IS NOT NULL AND "lease_expires_at" IS NOT NULL))
  AND ("status" <> 'SENT' OR "sent_at" IS NOT NULL)
  AND ("status" <> 'FAILED' OR "failed_at" IS NOT NULL)
  AND ("status" <> 'CANCELLED' OR ("cancelled_at" IS NOT NULL AND "cancel_reason" IS NOT NULL))
  AND ("status" NOT IN ('PENDING', 'PROCESSING', 'RETRY_WAIT') OR ("payload_ciphertext" IS NOT NULL AND "payload_nonce" IS NOT NULL AND "payload_key_id" IS NOT NULL))
  AND ("payload_purged_at" IS NULL OR ("payload_ciphertext" IS NULL AND "payload_nonce" IS NULL AND "payload_key_id" IS NULL))
  AND ("status" NOT IN ('SENT', 'FAILED', 'CANCELLED') OR "payload_purged_at" IS NOT NULL)
  AND ("payload_nonce" IS NULL OR octet_length("payload_nonce") = 12)
);
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_check" CHECK (
  num_nonnulls("lead_id", "contact_id") = 1 AND btrim("recipient_hint") <> '' AND ("template_name" IS NULL OR btrim("template_name") <> '')
);
ALTER TABLE "email_templates" ADD CONSTRAINT "email_templates_check" CHECK (
  btrim("name") <> '' AND btrim("subject") <> '' AND char_length("body") BETWEEN 1 AND 20000
);
