/**
 * 审计字段名称 第二轮：集成测试（经接口新建、删除线索与联系人，渲染审计快照，不出现原始字段名 emailOptOut）。
 * Audit field labels round 2: integration (create and delete a lead and a contact via the API, render the audit
 * snapshots, and the raw emailOptOut key never appears).
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it } from 'vitest';
import * as accountContacts from '@/app/api/accounts/[id]/contacts/route';
import * as accounts from '@/app/api/accounts/route';
import * as auditLogs from '@/app/api/audit-logs/route';
import * as contactItem from '@/app/api/contacts/[id]/route';
import * as leads from '@/app/api/leads/route';
import * as leadItem from '@/app/api/leads/[id]/route';
import { AuditChanges, type AuditLogEntry } from '@/components/AuditChanges';
import { call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('audit field labels R2', () => {
  it('线索与联系人的新建、删除快照 / lead and contact create and delete snapshots', async () => {
    const lead = (await call(leads.POST, { token: a.token, body: { name: '张三', emailOptOut: true } })).json;
    await call(leadItem.DELETE, { token: a.token, method: 'DELETE', params: { id: lead.id } });
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '客户' } })).json;
    const contact = (await call(accountContacts.POST, { token: a.token, params: { id: acc.id }, body: { name: '李四' } })).json;
    await call(contactItem.DELETE, { token: a.token, method: 'DELETE', params: { id: contact.id } });

    const items = (await call(auditLogs.GET, { token: a.token })).json.items as AuditLogEntry[];
    const snaps = items.filter((i) => ['lead', 'contact'].includes(i.entityType) && /\.(create|delete)$/.test(i.action));
    expect(snaps.length).toBe(4);
    const users = new Map<string, string>();
    let labelled = 0;
    for (const entry of snaps) {
      const html = renderToStaticMarkup(createElement(AuditChanges, { entry, users }));
      expect(html).not.toContain('emailOptOut');
      if (html.includes('退订邮件')) labelled++;
    }
    // 线索快照一定包含该字段 / lead snapshots always carry the field
    expect(labelled).toBeGreaterThanOrEqual(2);
  });
});
