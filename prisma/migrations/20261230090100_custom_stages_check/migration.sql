-- 管道最多 12 个阶段（6 个内置 + 6 个自定义，#84）；其余约束不变
-- pipelines hold up to 12 stages (6 built-in + 6 custom, #84); other checks unchanged
ALTER TABLE "pipelines" DROP CONSTRAINT "pipelines_check";
ALTER TABLE "pipelines" ADD CONSTRAINT "pipelines_check" CHECK (
  "name" = btrim("name") AND "name" <> ''
  AND "stages" IS NOT NULL AND cardinality("stages") BETWEEN 3 AND 12
  AND 'CLOSED_WON' = ANY("stages") AND 'CLOSED_LOST' = ANY("stages")
  AND "deal_stages_distinct"("stages")
  AND (NOT "is_default" OR "is_active")
);
