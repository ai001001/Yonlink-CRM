-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "allowed_ips" TEXT[] DEFAULT ARRAY[]::TEXT[];


-- 最多 50 条 / at most 50 entries
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_allowed_ips_check" CHECK (cardinality("allowed_ips") <= 50);
