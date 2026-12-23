/**
 * 修改密码表单（个人设置页与首次登录的强制改密页共用）：校验当前密码、新密码至少 10 位且两次一致；成功后回调。
 * Password change form (shared by the profile page and the forced change on first sign-in): checks the current
 * password, a new password of at least 10 characters entered twice; calls back on success.
 */
'use client';

import { useState } from 'react';
import { App, Button, Form, Input, Typography } from 'antd';
import { t, type MessageKey } from '@/i18n';
import { api, ClientApiError } from '@/lib/api';

/**
 * @param onChanged 修改成功后调用（参数为被退出的其他会话数）/ called after a successful change (with the number of other sessions signed out)
 */
export function PasswordChangeForm({ onChanged }: { onChanged?: (revokedSessions: number) => void }) {
  const { message } = App.useApp();
  const [form] = Form.useForm<{ currentPassword: string; newPassword: string; confirm: string }>();
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    const v = await form.validateFields();
    setSaving(true);
    try {
      const r = await api<{ revokedSessions: number }>('/api/profile/password', { method: 'POST', body: { currentPassword: v.currentPassword, newPassword: v.newPassword } });
      message.success(t('profile.passwordChanged', { n: r.revokedSessions }));
      form.resetFields();
      onChanged?.(r.revokedSessions);
    } catch (err) {
      const d = err instanceof ClientApiError ? err.details : undefined;
      const code = d?.currentPassword?.[0] ?? d?.newPassword?.[0];
      if (code === 'incorrect') form.setFields([{ name: 'currentPassword', errors: [t('profile.error.incorrect')] }]);
      else if (code === 'same') form.setFields([{ name: 'newPassword', errors: [t('profile.error.same')] }]);
      message.error(code && ['incorrect', 'same', 'demo'].includes(code) ? t(`profile.error.${code}` as MessageKey) : (err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Form form={form} name="profile-password" layout="vertical" onFinish={submit}>
      <Typography.Paragraph type="secondary">{t('profile.passwordRule')}</Typography.Paragraph>
      <Form.Item name="currentPassword" label={t('profile.currentPassword')} rules={[{ required: true, message: t('common.required', { field: t('profile.currentPassword') }) }]}>
        <Input.Password autoComplete="current-password" maxLength={200} />
      </Form.Item>
      <Form.Item
        name="newPassword"
        label={t('profile.newPassword')}
        rules={[
          { required: true, message: t('common.required', { field: t('profile.newPassword') }) },
          { min: 10, message: t('profile.passwordRule') },
        ]}
      >
        <Input.Password autoComplete="new-password" maxLength={200} />
      </Form.Item>
      <Form.Item
        name="confirm"
        label={t('profile.confirmPassword')}
        dependencies={['newPassword']}
        rules={[
          { required: true, message: t('common.required', { field: t('profile.confirmPassword') }) },
          ({ getFieldValue }) => ({
            validator: (_, v: string) => (!v || v === getFieldValue('newPassword') ? Promise.resolve() : Promise.reject(new Error(t('profile.passwordMismatch')))),
          }),
        ]}
      >
        <Input.Password autoComplete="new-password" maxLength={200} />
      </Form.Item>
      <Button type="primary" htmlType="submit" loading={saving}>
        {t('profile.password')}
      </Button>
    </Form>
  );
}
