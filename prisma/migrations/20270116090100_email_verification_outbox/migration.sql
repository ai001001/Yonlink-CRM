-- 发件队列允许注册验证邮件（其余条件与原约束相同）/ the outbox accepts verification emails (other conditions unchanged)
ALTER TABLE "email_outbox" DROP CONSTRAINT "email_outbox_check";
ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_check" CHECK (
  "event_type" IN ('crm.email', 'auth.email_verification')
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
