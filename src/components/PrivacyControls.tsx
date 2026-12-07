/**
 * 隐私标记与匿名化（#83）：详情中显示“已退订邮件”“已匿名化”标签；有 privacy.manage 的管理员可匿名化记录，
 * 须在对话框中输入“匿名化”确认（不可恢复）。权限由服务端判断。
 * Privacy markers and anonymisation (#83): details show "opted out" and "anonymised" tags; admins with
 * privacy.manage may anonymise a record after typing the confirmation word (irreversible). The server enforces access.
 */
'use client';

import { useState } from 'react';
import { Alert, App, Button, Input, Modal, Space, Tag, Typography } from 'antd';
import { usePermissions } from './AuthProvider';
import { t } from '@/i18n';
import { api } from '@/lib/api';

interface Props {
  entity: 'LEAD' | 'CONTACT';
  record: { id: string; emailOptOut?: boolean; anonymizedAt?: string | null };
  onDone: () => void;
}

export function PrivacyControls({ entity, record, onDone }: Props) {
  const { message } = App.useApp();
  const perm = usePermissions();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const word = t('privacy.confirmWord');

  const run = async () => {
    setBusy(true);
    try {
      await api('/api/privacy/anonymize', { method: 'POST', body: { entity, id: record.id } });
      message.success(t('privacy.anonymized'));
      setOpen(false);
      onDone();
    } catch (err) {
      message.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const canAnonymize = perm.can('privacy.manage') && !record.anonymizedAt;
  if (!record.emailOptOut && !record.anonymizedAt && !canAnonymize) return null;
  return (
    <Space data-testid="privacy-controls">
      {record.anonymizedAt && <Tag color="red">{t('privacy.anonymizedTag')}</Tag>}
      {record.emailOptOut && <Tag>{t('privacy.optedOutTag')}</Tag>}
      {canAnonymize && (
        <Button
          danger
          onClick={() => {
            setTyped('');
            setOpen(true);
          }}
          data-testid="anonymize"
        >
          {t('privacy.anonymize')}
        </Button>
      )}
      <Modal
        title={t('privacy.anonymizeTitle')}
        open={open}
        onCancel={() => setOpen(false)}
        onOk={() => void run()}
        okText={t('privacy.anonymize')}
        okButtonProps={{ danger: true, disabled: typed.trim() !== word, loading: busy }}
        destroyOnHidden
      >
        <Alert type="warning" showIcon title={t(entity === 'LEAD' ? 'privacy.anonymizeLeadHint' : 'privacy.anonymizeContactHint')} style={{ marginBottom: 12 }} />
        <Typography.Paragraph>{t('privacy.typeToConfirm', { word })}</Typography.Paragraph>
        <Input value={typed} onChange={(e) => setTyped(e.target.value)} aria-label={t('privacy.confirmInput')} />
      </Modal>
    </Space>
  );
}
