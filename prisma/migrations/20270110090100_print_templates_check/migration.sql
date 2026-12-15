-- 打印模板的约束（#100）：名称去空白且非空、同类文档内不区分大小写唯一；主题色为 #RRGGBB；每类文档最多一个默认模板；
-- 可授予自定义角色的权限加入 printtemplate.manage。
-- Print template checks (#100): trimmed non-empty names unique case-insensitively per document type; accent colour
-- #RRGGBB; at most one default per document type; printtemplate.manage becomes grantable to custom roles.
ALTER TABLE "print_templates" ADD CONSTRAINT "print_templates_check" CHECK (
  "name" = btrim("name") AND "name" <> ''
  AND "accent_color" ~ '^#[0-9a-fA-F]{6}$'
  AND ("title" IS NULL OR ("title" = btrim("title") AND "title" <> ''))
);
CREATE UNIQUE INDEX "print_templates_name_key" ON "print_templates" ("organization_id", "doc_type", lower("name"));
CREATE UNIQUE INDEX "print_templates_default_key" ON "print_templates" ("organization_id", "doc_type") WHERE "is_default";

ALTER TABLE "custom_roles" DROP CONSTRAINT "custom_roles_check";
ALTER TABLE "custom_roles" ADD CONSTRAINT "custom_roles_check" CHECK (
  "name" = btrim("name") AND "name" <> ''
  AND "base_role" <> 'ADMIN'
  AND "permissions" <@ ARRAY['record.read.all', 'record.create', 'record.update.all', 'record.update.own', 'record.delete', 'owner.assign', 'audit.read', 'product.manage', 'tag.manage', 'recycle.purge', 'view.share', 'forecast.manage', 'campaign.manage', 'sla.manage', 'scoring.manage', 'assignment.manage', 'workflow.manage', 'approval.manage', 'quote.approve', 'validation.manage', 'customfield.manage', 'portal.manage', 'cadence.manage', 'blueprint.manage', 'macro.manage', 'territory.manage', 'purchase.read', 'purchase.manage', 'kb.manage', 'rate.manage', 'data.export', 'emailtemplate.manage', 'printtemplate.manage']::text[]
);
