-- 对象为自定义模块时必须有模块，其他对象不能有模块（新的枚举值须在上一个迁移提交后才能使用）
-- custom-module reports need a module and other entities must not have one (the new enum value is usable only after the previous migration commits)
ALTER TABLE "custom_reports" ADD CONSTRAINT "custom_reports_module_check" CHECK (("entity" = 'CUSTOM') = ("module_id" IS NOT NULL));
