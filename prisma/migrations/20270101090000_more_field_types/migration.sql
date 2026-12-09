-- 更多字段类型（#88）：多选下拉、货币、百分比、自动编号、关联用户（新枚举值须先提交，约束与触发器放在下一个迁移）
-- more field types (#88): multi-select, currency, percent, auto-number and user (new enum values commit first; checks
-- and triggers follow in the next migration)
ALTER TYPE "custom_field_type" ADD VALUE 'MULTI_PICKLIST';
ALTER TYPE "custom_field_type" ADD VALUE 'CURRENCY';
ALTER TYPE "custom_field_type" ADD VALUE 'PERCENT';
ALTER TYPE "custom_field_type" ADD VALUE 'AUTO_NUMBER';
ALTER TYPE "custom_field_type" ADD VALUE 'USER';

-- 自动编号设置 / auto-number settings
ALTER TABLE "custom_fields" ADD COLUMN "auto_digits" SMALLINT,
ADD COLUMN "auto_next" BIGINT,
ADD COLUMN "auto_prefix" VARCHAR(20);
