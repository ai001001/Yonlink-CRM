-- 工作时间与节假日（#93）/ business hours and holidays (#93)
-- AlterTable
ALTER TABLE "ticket_sla_policies" ADD COLUMN     "use_business_hours" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "business_hours" (
    "organization_id" UUID NOT NULL,
    "timezone" VARCHAR(64) NOT NULL DEFAULT 'Asia/Shanghai',
    "week" JSONB NOT NULL,
    "updated_by_id" UUID,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "business_hours_pkey" PRIMARY KEY ("organization_id")
);

-- CreateTable
CREATE TABLE "holidays" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "name" VARCHAR(50) NOT NULL,
    "kind" VARCHAR(10) NOT NULL DEFAULT 'OFF',
    "start" VARCHAR(5),
    "end" VARCHAR(5),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "holidays_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "holidays_organization_id_date_key" ON "holidays"("organization_id", "date");

-- AddForeignKey
ALTER TABLE "business_hours" ADD CONSTRAINT "business_hours_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "holidays" ADD CONSTRAINT "holidays_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- 手写约束 / hand-written checks
ALTER TABLE "business_hours" ADD CONSTRAINT "business_hours_check" CHECK (jsonb_typeof("week") = 'array' AND jsonb_array_length("week") = 7 AND btrim("timezone") <> '');
ALTER TABLE "holidays" ADD CONSTRAINT "holidays_check" CHECK (
  btrim("name") <> ''
  AND "kind" IN ('OFF', 'WORKDAY')
  AND (("kind" = 'WORKDAY') = ("start" IS NOT NULL AND "end" IS NOT NULL))
  AND ("start" IS NULL OR ("start" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "end" ~ '^([01][0-9]|2[0-4]):[0-5][0-9]$' AND "start" < "end"))
);
