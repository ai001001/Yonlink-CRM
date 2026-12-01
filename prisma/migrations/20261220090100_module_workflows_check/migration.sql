-- 新枚举值须先提交才能在约束中使用，故单独迁移 / a new enum value must be committed before constraints can use it
-- 对象为自定义模块当且仅当指定了模块；自定义模块没有跟进记录，不能用“无跟进” / CUSTOM iff a module is set; no inactivity trigger for modules
-- （验证规则已由 validation_rules_entity_check 限定为线索与商机 / validation rules are already limited to leads and deals）
ALTER TABLE "workflow_rules" ADD CONSTRAINT "workflow_rules_module_check" CHECK ((("entity" = 'CUSTOM') = ("module_id" IS NOT NULL)) AND NOT ("entity" = 'CUSTOM' AND "trigger" = 'INACTIVITY'));
