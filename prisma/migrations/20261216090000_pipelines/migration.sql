-- CreateTable
CREATE TABLE "pipelines" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" VARCHAR(50) NOT NULL,
    "stages" "deal_stage"[],
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "pipelines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "pipelines_organization_id_id_key" ON "pipelines"("organization_id", "id");

-- AddForeignKey
ALTER TABLE "pipelines" ADD CONSTRAINT "pipelines_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 阶段数组不重复（CHECK 中不能用子查询）/ stage arrays without duplicates (CHECK cannot use subqueries)
CREATE FUNCTION "deal_stages_distinct"(s "deal_stage"[]) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT cardinality(s) = (SELECT count(DISTINCT x) FROM unnest(s) AS x)
$$;

-- 名称去空白非空、组织内不区分大小写唯一；阶段 3–6 个、不重复、含赢单与输单；默认管道必须启用且每组织只有一个
-- trimmed unique names; 3–6 distinct stages including won and lost; the default is active and unique per organization
ALTER TABLE "pipelines" ADD CONSTRAINT "pipelines_check" CHECK (
  "name" = btrim("name") AND "name" <> ''
  AND "stages" IS NOT NULL AND cardinality("stages") BETWEEN 3 AND 6
  AND 'CLOSED_WON' = ANY("stages") AND 'CLOSED_LOST' = ANY("stages")
  AND "deal_stages_distinct"("stages")
  AND (NOT "is_default" OR "is_active")
);
CREATE UNIQUE INDEX "pipelines_name_key" ON "pipelines"("organization_id", lower("name"));
CREATE UNIQUE INDEX "pipelines_default_key" ON "pipelines"("organization_id") WHERE "is_default";

-- 已有组织：建立包含全部阶段的默认“标准管道”，已有商机归入其中
-- existing organizations: a default "standard" pipeline with every stage; existing deals join it
INSERT INTO "pipelines" ("id", "organization_id", "name", "stages", "is_default", "updated_at")
SELECT gen_random_uuid(), o."id", '标准管道', ARRAY['QUALIFICATION', 'NEEDS_ANALYSIS', 'PROPOSAL', 'NEGOTIATION', 'CLOSED_WON', 'CLOSED_LOST']::"deal_stage"[], true, now()
FROM "organizations" o;

-- AlterTable：先可空、回填、再设为非空 / nullable first, backfill, then NOT NULL
ALTER TABLE "deals" ADD COLUMN "pipeline_id" UUID;
UPDATE "deals" d SET "pipeline_id" = p."id" FROM "pipelines" p WHERE p."organization_id" = d."organization_id" AND p."is_default";
ALTER TABLE "deals" ALTER COLUMN "pipeline_id" SET NOT NULL;

-- CreateIndex
CREATE INDEX "deals_organization_id_pipeline_id_stage_idx" ON "deals"("organization_id", "pipeline_id", "stage");

-- AddForeignKey
ALTER TABLE "deals" ADD CONSTRAINT "deals_organization_id_pipeline_id_fkey" FOREIGN KEY ("organization_id", "pipeline_id") REFERENCES "pipelines"("organization_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- 商机：未指定管道时取组织默认管道（没有时建立“标准管道”，组织级锁避免并发重复建立）；阶段必须属于所在管道
-- deals: an omitted pipeline becomes the organization's default (created as the standard pipeline when missing, under
-- an organization lock); the stage must belong to the pipeline
CREATE FUNCTION "deals_pipeline_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  allowed "deal_stage"[];
BEGIN
  IF NEW.pipeline_id IS NULL THEN
    SELECT id INTO NEW.pipeline_id FROM pipelines WHERE organization_id = NEW.organization_id AND is_default;
    IF NEW.pipeline_id IS NULL THEN
      PERFORM pg_advisory_xact_lock(hashtextextended('pipeline-default:' || NEW.organization_id::text, 0));
      SELECT id INTO NEW.pipeline_id FROM pipelines WHERE organization_id = NEW.organization_id AND is_default;
      IF NEW.pipeline_id IS NULL THEN
        INSERT INTO pipelines (id, organization_id, name, stages, is_default, updated_at)
        VALUES (gen_random_uuid(), NEW.organization_id, '标准管道', ARRAY['QUALIFICATION', 'NEEDS_ANALYSIS', 'PROPOSAL', 'NEGOTIATION', 'CLOSED_WON', 'CLOSED_LOST']::deal_stage[], true, now())
        RETURNING id INTO NEW.pipeline_id;
      END IF;
    END IF;
  END IF;
  SELECT stages INTO allowed FROM pipelines WHERE id = NEW.pipeline_id AND organization_id = NEW.organization_id;
  IF allowed IS NOT NULL AND NOT (NEW.stage = ANY(allowed)) THEN
    RAISE EXCEPTION 'deal stage not in pipeline' USING ERRCODE = 'check_violation', CONSTRAINT = 'deals_stage_in_pipeline';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "deals_pipeline_guard" BEFORE INSERT OR UPDATE OF "pipeline_id", "stage" ON "deals"
  FOR EACH ROW EXECUTE FUNCTION "deals_pipeline_guard"();

-- 管道：去掉的阶段不能还有商机使用 / pipelines: removed stages must not still be used by deals
CREATE FUNCTION "pipelines_stages_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM deals d WHERE d.organization_id = NEW.organization_id AND d.pipeline_id = NEW.id AND NOT (d.stage = ANY(NEW.stages))) THEN
    RAISE EXCEPTION 'pipeline stage in use' USING ERRCODE = 'check_violation', CONSTRAINT = 'pipelines_stage_in_use';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "pipelines_stages_guard" BEFORE UPDATE OF "stages" ON "pipelines"
  FOR EACH ROW EXECUTE FUNCTION "pipelines_stages_guard"();
