-- 重复跟进（#77）：重复频率、间隔、结束条件、系列与已生成的下一次 / recurring activities (#77): frequency, interval, end conditions, series and the generated next occurrence
-- CreateEnum
CREATE TYPE "activity_recurrence" AS ENUM ('DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY');

-- AlterTable
ALTER TABLE "activities" ADD COLUMN     "recur_freq" "activity_recurrence",
ADD COLUMN     "recur_interval" INTEGER,
ADD COLUMN     "recur_next_id" UUID,
ADD COLUMN     "recur_remaining" INTEGER,
ADD COLUMN     "recur_until" DATE,
ADD COLUMN     "series_id" UUID;

-- CreateIndex
CREATE UNIQUE INDEX "activities_recur_next_id_key" ON "activities"("recur_next_id");

-- CreateIndex
CREATE INDEX "activities_organization_id_series_id_idx" ON "activities"("organization_id", "series_id");

-- AddForeignKey
ALTER TABLE "activities" ADD CONSTRAINT "activities_recur_next_id_fkey" FOREIGN KEY ("recur_next_id") REFERENCES "activities"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- 手写约束 / hand-written checks
ALTER TABLE "activities" ADD CONSTRAINT "activities_recurrence_check" CHECK (
  (("recur_freq" IS NULL) = ("recur_interval" IS NULL))
  AND ("recur_interval" IS NULL OR "recur_interval" BETWEEN 1 AND 99)
  AND ("recur_freq" IS NULL OR "due_at" IS NOT NULL)
  AND ("recur_freq" IS NOT NULL OR ("recur_until" IS NULL AND "recur_remaining" IS NULL))
  AND ("recur_remaining" IS NULL OR "recur_remaining" BETWEEN 0 AND 999)
  AND ("recur_next_id" IS NULL OR "recur_next_id" <> "id")
);
