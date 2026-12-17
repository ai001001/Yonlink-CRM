-- 自定义按钮的约束（#103）：名称去空白且非空、同一对象内不区分大小写唯一；只用于线索、客户、商机；URL 模板以
-- http:// 或 https:// 开头。合并字段位置等其余规则由服务端校验。
-- Custom button checks (#103): trimmed non-empty labels unique case-insensitively per entity; leads, accounts and deals
-- only; URL templates start with http:// or https://. Merge-field placement and other rules are validated server-side.
ALTER TABLE "custom_buttons" ADD CONSTRAINT "custom_buttons_check" CHECK (
  "label" = btrim("label") AND "label" <> ''
  AND "entity" IN ('LEAD', 'ACCOUNT', 'DEAL')
  AND "url_template" ~ '^https?://'
);
CREATE UNIQUE INDEX "custom_buttons_label_key" ON "custom_buttons" ("organization_id", "entity", lower("label"));
