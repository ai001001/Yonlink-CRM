-- 可授予自定义角色的权限加入 emailtemplate.manage（维护邮件模板，#64）
-- add emailtemplate.manage (maintain email templates, #64) to the permissions grantable to custom roles
ALTER TABLE "custom_roles" DROP CONSTRAINT "custom_roles_check";
ALTER TABLE "custom_roles" ADD CONSTRAINT "custom_roles_check" CHECK (
  "name" = btrim("name") AND "name" <> ''
  AND "base_role" <> 'ADMIN'
  AND "permissions" <@ ARRAY['record.read.all', 'record.create', 'record.update.all', 'record.update.own', 'record.delete', 'owner.assign', 'audit.read', 'product.manage', 'tag.manage', 'recycle.purge', 'view.share', 'forecast.manage', 'campaign.manage', 'sla.manage', 'scoring.manage', 'assignment.manage', 'workflow.manage', 'approval.manage', 'quote.approve', 'validation.manage', 'customfield.manage', 'portal.manage', 'cadence.manage', 'blueprint.manage', 'macro.manage', 'territory.manage', 'purchase.read', 'purchase.manage', 'kb.manage', 'rate.manage', 'data.export', 'emailtemplate.manage']::text[]
);
