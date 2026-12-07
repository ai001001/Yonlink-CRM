-- 查找字段（#85）：自定义字段类型增加 LOOKUP（新枚举值须先提交，约束放在下一个迁移）
-- lookup fields (#85): add LOOKUP to the custom field types (the new value must commit before the checks use it)
ALTER TYPE "custom_field_type" ADD VALUE 'LOOKUP';

-- 关联的对象 / linked entity
ALTER TABLE "custom_fields" ADD COLUMN "lookup_entity" VARCHAR(10);
