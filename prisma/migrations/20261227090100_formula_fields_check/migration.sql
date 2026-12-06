-- 公式字段约束（#81）/ formula field checks (#81)
-- 只有公式字段有表达式与结果类型；结果类型取值固定；小数位数只用于数字结果，0–4；公式字段不能必填、没有选项
-- only formula fields have an expression and a result type; fixed result types; decimals only for number results
-- (0–4); formula fields are never required and have no options
ALTER TABLE "custom_fields" ADD CONSTRAINT "custom_fields_formula_check" CHECK (
  ("type" = 'FORMULA') = ("formula_expression" IS NOT NULL)
  AND ("type" = 'FORMULA') = ("formula_result_type" IS NOT NULL)
  AND ("formula_expression" IS NULL OR btrim("formula_expression") <> '')
  AND ("formula_result_type" IS NULL OR "formula_result_type" IN ('NUMBER', 'TEXT', 'DATE', 'BOOLEAN'))
  AND (("formula_result_type" = 'NUMBER') = ("formula_decimals" IS NOT NULL))
  AND ("formula_decimals" IS NULL OR "formula_decimals" BETWEEN 0 AND 4)
  AND NOT ("type" = 'FORMULA' AND "required")
);

-- 自定义模块的字段不支持公式 / custom module fields have no formulas
ALTER TABLE "custom_module_fields" ADD CONSTRAINT "custom_module_fields_formula_check" CHECK ("type" <> 'FORMULA');
