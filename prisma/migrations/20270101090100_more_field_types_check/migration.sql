-- 更多字段类型的约束与自动编号触发器（#88）/ checks and the auto-number trigger for more field types (#88)

-- 下拉与多选下拉才有选项（原约束只允许单选下拉）/ only picklists and multi-selects have options (was single picklists only)
ALTER TABLE "custom_fields" DROP CONSTRAINT "custom_fields_check";
ALTER TABLE "custom_fields" ADD CONSTRAINT "custom_fields_check" CHECK (
  "key" ~ '^cf_[a-z0-9]{8}$' AND btrim("label") <> '' AND "position" >= 0
  AND jsonb_typeof("options") = 'array' AND jsonb_array_length("options") <= 50
  AND (("type" IN ('PICKLIST', 'MULTI_PICKLIST')) = (jsonb_array_length("options") > 0))
);

-- 自动编号：只有该类型有设置；前缀可为空串；下一个号码 ≥ 0；位数 1–10；不能必填
-- auto-number: settings only for that type; the prefix may be empty; next ≥ 0; digits 1–10; never required
ALTER TABLE "custom_fields" ADD CONSTRAINT "custom_fields_auto_number_check" CHECK (
  ("type" = 'AUTO_NUMBER') = ("auto_next" IS NOT NULL)
  AND ("type" = 'AUTO_NUMBER') = ("auto_digits" IS NOT NULL)
  AND ("type" = 'AUTO_NUMBER') = ("auto_prefix" IS NOT NULL)
  AND ("auto_next" IS NULL OR "auto_next" >= 0)
  AND ("auto_digits" IS NULL OR "auto_digits" BETWEEN 1 AND 10)
  AND NOT ("type" = 'AUTO_NUMBER' AND "required")
);

-- 自定义模块的字段不支持这些类型 / custom module fields do not support these types
ALTER TABLE "custom_module_fields" ADD CONSTRAINT "custom_module_fields_types_check" CHECK ("type" NOT IN ('MULTI_PICKLIST', 'CURRENCY', 'PERCENT', 'AUTO_NUMBER', 'USER'));

-- 新建记录时按启用的自动编号字段生成号码（所有写入路径一致：表单、导入、网页表单、转化、工作流）；记录已带该值
-- （如从回收站恢复）时保留。号码按字段行锁递增，不重复。
-- number new records for each active auto-number field on every write path (forms, imports, web forms, conversion,
-- workflows); records that already carry the value (such as recycle-bin restores) keep it. Numbers increment under the
-- field's row lock and never repeat.
CREATE FUNCTION assign_auto_numbers() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  f record;
  n bigint;
BEGIN
  FOR f IN
    SELECT "id", "key", "auto_prefix", "auto_digits" FROM "custom_fields"
    WHERE "organization_id" = NEW."organization_id" AND "entity" = TG_ARGV[0]::"custom_entity" AND "type" = 'AUTO_NUMBER' AND "is_active"
    ORDER BY "position"
  LOOP
    IF NOT (COALESCE(NEW."custom", '{}'::jsonb) ? f."key") THEN
      UPDATE "custom_fields" SET "auto_next" = "auto_next" + 1 WHERE "id" = f."id" RETURNING "auto_next" - 1 INTO n;
      NEW."custom" := jsonb_set(COALESCE(NEW."custom", '{}'::jsonb), ARRAY[f."key"],
        to_jsonb(f."auto_prefix" || CASE WHEN length(n::text) >= f."auto_digits" THEN n::text ELSE lpad(n::text, f."auto_digits", '0') END));
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
CREATE TRIGGER assign_auto_numbers BEFORE INSERT ON "leads" FOR EACH ROW EXECUTE FUNCTION assign_auto_numbers('LEAD');
CREATE TRIGGER assign_auto_numbers BEFORE INSERT ON "accounts" FOR EACH ROW EXECUTE FUNCTION assign_auto_numbers('ACCOUNT');
CREATE TRIGGER assign_auto_numbers BEFORE INSERT ON "contacts" FOR EACH ROW EXECUTE FUNCTION assign_auto_numbers('CONTACT');
CREATE TRIGGER assign_auto_numbers BEFORE INSERT ON "deals" FOR EACH ROW EXECUTE FUNCTION assign_auto_numbers('DEAL');
