/**
 * 审计字段名称 第一轮：功能测试（退订邮件字段在线索、联系人上显示为中文/英文名称，而不是原始字段名）。
 * Audit field labels round 1: functional tests (emailOptOut shows a translated label for leads and contacts, not the raw key).
 */
import { describe, expect, it } from 'vitest';
import { fieldLabel } from '@/components/AuditChanges';
import { translate } from '@/i18n';

describe('audit field labels R1', () => {
  it('退订邮件显示名称 / emailOptOut is labelled', () => {
    expect(fieldLabel('emailOptOut', 'lead')).toBe('退订邮件');
    expect(fieldLabel('emailOptOut', 'contact')).toBe('退订邮件');
    expect(translate('en-US', 'massUpdate.field.emailOptOut')).toBe('Email opt-out');
  });
});
