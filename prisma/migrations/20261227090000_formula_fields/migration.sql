-- 公式字段（#81）：自定义字段类型增加 FORMULA（新枚举值须先提交，约束放在下一个迁移）
-- formula fields (#81): add FORMULA to the custom field types (the new value must commit before the checks use it)
ALTER TYPE "custom_field_type" ADD VALUE 'FORMULA';

-- 公式表达式、结果类型与小数位数 / formula expression, result type and decimals
ALTER TABLE "custom_fields" ADD COLUMN     "formula_decimals" SMALLINT,
ADD COLUMN     "formula_expression" VARCHAR(1000),
ADD COLUMN     "formula_result_type" VARCHAR(10);
