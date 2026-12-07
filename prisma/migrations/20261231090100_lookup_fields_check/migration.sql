-- 查找字段约束（#85）：只有查找字段有关联对象，取值固定；查找字段没有选项；自定义模块的字段不支持查找
-- lookup checks (#85): only lookups have a linked entity, from a fixed list; lookups have no options; custom module
-- fields have no lookups
ALTER TABLE "custom_fields" ADD CONSTRAINT "custom_fields_lookup_check" CHECK (
  ("type" = 'LOOKUP') = ("lookup_entity" IS NOT NULL)
  AND ("lookup_entity" IS NULL OR "lookup_entity" IN ('LEAD', 'ACCOUNT', 'CONTACT', 'DEAL'))
);
ALTER TABLE "custom_module_fields" ADD CONSTRAINT "custom_module_fields_lookup_check" CHECK ("type" <> 'LOOKUP');
