-- 商机检查阶段时对管道行加共享锁：与修改管道阶段（行锁）串行，避免同时去掉阶段与把商机改到该阶段时都通过检查
-- the deal guard share-locks the pipeline row so it serialises with stage changes on the pipeline (row lock); a stage
-- cannot be removed while a deal is concurrently moved into it
CREATE OR REPLACE FUNCTION "deals_pipeline_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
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
  SELECT stages INTO allowed FROM pipelines WHERE id = NEW.pipeline_id AND organization_id = NEW.organization_id FOR SHARE;
  IF allowed IS NOT NULL AND NOT (NEW.stage = ANY(allowed)) THEN
    RAISE EXCEPTION 'deal stage not in pipeline' USING ERRCODE = 'check_violation', CONSTRAINT = 'deals_stage_in_pipeline';
  END IF;
  RETURN NEW;
END;
$$;
