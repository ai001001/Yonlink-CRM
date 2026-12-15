-- 打印模板（#100）/ print templates (#100)
-- CreateEnum
CREATE TYPE "PrintDocType" AS ENUM ('QUOTE', 'INVOICE');

-- CreateTable
CREATE TABLE "print_templates" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "doc_type" "PrintDocType" NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "title" VARCHAR(60),
    "header" VARCHAR(1000),
    "footer" VARCHAR(3000),
    "accent_color" VARCHAR(7) NOT NULL DEFAULT '#1677ff',
    "show_signature" BOOLEAN NOT NULL DEFAULT false,
    "show_notes" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "print_templates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "print_templates_organization_id_doc_type_idx" ON "print_templates"("organization_id", "doc_type");

-- AddForeignKey
ALTER TABLE "print_templates" ADD CONSTRAINT "print_templates_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "print_templates" ADD CONSTRAINT "print_templates_organization_id_created_by_id_fkey" FOREIGN KEY ("organization_id", "created_by_id") REFERENCES "users"("organization_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;
