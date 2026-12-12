-- 工单分配规则（#94）/ ticket assignment rules (#94)
-- AlterEnum
ALTER TYPE "assignment_entity" ADD VALUE 'TICKET';

-- AlterTable
ALTER TABLE "assignment_rules" ADD COLUMN     "strategy" VARCHAR(20) NOT NULL DEFAULT 'ROUND_ROBIN';

