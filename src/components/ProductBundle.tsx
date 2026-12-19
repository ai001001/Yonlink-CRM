/**
 * 产品组合包（#105）的界面：产品列表中的“组合包”对话框，查看组件、可组装数量与参考价，维护者可编辑组件与数量。
 * UI for product bundles (#105): the "Bundle" dialog on the product list, showing components, the buildable count and
 * the reference price; maintainers edit components and quantities.
 */
'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, App, Button, Descriptions, Empty, InputNumber, Modal, Select, Space, Table, Typography } from 'antd';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { t, type MessageKey } from '@/i18n';
import { api } from '@/lib/api';
import { fmtMoney } from '@/lib/format';

interface Component {
  id: string;
  sku: string;
  name: string;
  unit: string;
  unitPrice: string;
  currency: string;
  stockQuantity: string;
  isActive: boolean;
  quantity: string;
}
interface Bundle {
  isBundle: boolean;
  usedAsComponent: boolean;
  items: Component[];
  buildable: string | null;
  referencePrice: string | null;
  currency: string;
  mixedCurrency: boolean;
}

/**
 * 组合包对话框。
 * The bundle dialog.
 */
export function ProductBundleModal({ product, canManage, onClose, onChanged }: { product: { id: string; name: string; unitPrice: string; currency: string } | null; canManage: boolean; onClose: () => void; onChanged: () => void }) {
  const { message } = App.useApp();
  const [data, setData] = useState<Bundle | null>(null);
  const [editing, setEditing] = useState<{ productId?: string; quantity: number }[] | null>(null);
  const [options, setOptions] = useState<{ value: string; label: string }[]>([]);
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => {
    if (!product) return;
    api<Bundle>(`/api/products/${product.id}/bundle`)
      .then(setData)
      .catch((err: Error) => message.error(err.message));
  }, [product, message]);
  // 换产品时父组件以 key 重建本组件，状态随之重置 / the parent re-keys this component per product, resetting its state
  useEffect(load, [load]);

  /** 组件候选：启用的产品，排除自身 / candidates: active products other than itself */
  const search = (q: string) => {
    api<{ items: { id: string; sku: string; name: string }[] }>(`/api/products?pageSize=50&active=true${q ? `&q=${encodeURIComponent(q)}` : ''}`)
      .then((r) => setOptions(r.items.filter((p) => p.id !== product?.id).map((p) => ({ value: p.id, label: `${p.sku} · ${p.name}` }))))
      .catch(() => setOptions([]));
  };
  const startEdit = () => {
    setEditing(data!.items.map((i) => ({ productId: i.id, quantity: Number(i.quantity) })));
    setOptions(data!.items.map((i) => ({ value: i.id, label: `${i.sku} · ${i.name}` })));
    search('');
  };
  const save = async () => {
    setSaving(true);
    try {
      await api(`/api/products/${product!.id}/bundle`, { method: 'PUT', body: { items: editing!.filter((e) => e.productId).map((e) => ({ productId: e.productId, quantity: String(e.quantity) })) } });
      message.success(t('common.saved'));
      setEditing(null);
      load();
      onChanged();
    } catch (err) {
      const code = (err as { details?: { items?: string[] } }).details?.items?.[0];
      message.error(code ? t(`bundles.error.${code}` as MessageKey) : (err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title={product ? t('bundles.title', { name: product.name }) : ''} open={!!product} onCancel={onClose} footer={null} width={760} destroyOnHidden>
      <Typography.Paragraph type="secondary">{t('bundles.hint')}</Typography.Paragraph>
      {data && !editing && (
        <div data-testid="product-bundle">
          {data.items.length === 0 ? (
            <Empty description={data.usedAsComponent ? t('bundles.usedAsComponent') : t('bundles.empty')} />
          ) : (
            <>
              <Descriptions size="small" column={3} style={{ marginBottom: 12 }}>
                <Descriptions.Item label={t('bundles.buildable')}>
                  <span data-testid="bundle-buildable">{data.buildable}</span>
                </Descriptions.Item>
                <Descriptions.Item label={t('bundles.price')}>{fmtMoney(product!.unitPrice, product!.currency)}</Descriptions.Item>
                <Descriptions.Item label={t('bundles.reference')}>
                  <span data-testid="bundle-reference">{fmtMoney(data.referencePrice, data.currency)}</span>
                </Descriptions.Item>
              </Descriptions>
              {data.mixedCurrency && <Alert type="info" showIcon style={{ marginBottom: 12 }} title={t('bundles.mixedCurrency')} />}
              <Table
                size="small"
                rowKey="id"
                pagination={false}
                dataSource={data.items}
                columns={[
                  { title: t('products.sku'), dataIndex: 'sku' },
                  { title: t('products.name'), dataIndex: 'name' },
                  { title: t('bundles.quantity'), render: (_, r) => `${Number(r.quantity)} ${r.unit}` },
                  { title: t('products.unitPrice'), align: 'right', render: (_, r) => fmtMoney(r.unitPrice, r.currency) },
                  { title: t('stock.quantity'), align: 'right', render: (_, r) => Number(r.stockQuantity) },
                ]}
              />
            </>
          )}
          {canManage && !data.usedAsComponent && (
            <Button style={{ marginTop: 12 }} onClick={startEdit} data-testid="bundle-edit">
              {t('bundles.edit')}
            </Button>
          )}
        </div>
      )}
      {editing && (
        <Space orientation="vertical" style={{ width: '100%' }}>
          {editing.map((e, i) => (
            <Space key={i} wrap>
              <Select
                aria-label={`${t('bundles.component')} ${i + 1}`}
                style={{ width: 360 }}
                showSearch
                filterOption={false}
                onSearch={search}
                value={e.productId}
                onChange={(v: string) => setEditing((list) => list!.map((x, j) => (j === i ? { ...x, productId: v } : x)))}
                options={options.filter((o) => o.value === e.productId || !editing.some((x) => x.productId === o.value))}
              />
              <InputNumber aria-label={`${t('bundles.quantity')} ${i + 1}`} min={0.01} precision={2} value={e.quantity} onChange={(v) => setEditing((list) => list!.map((x, j) => (j === i ? { ...x, quantity: v ?? 1 } : x)))} />
              <Button icon={<DeleteOutlined />} aria-label={`${t('common.delete')} ${i + 1}`} onClick={() => setEditing((list) => list!.filter((_, j) => j !== i))} />
            </Space>
          ))}
          <Button icon={<PlusOutlined />} disabled={editing.length >= 20} onClick={() => setEditing((list) => [...list!, { quantity: 1 }])} data-testid="bundle-add">
            {t('bundles.add')}
          </Button>
          <Space>
            <Button onClick={() => setEditing(null)}>{t('common.cancel')}</Button>
            <Button type="primary" loading={saving} disabled={editing.some((e) => !e.productId)} onClick={() => void save()} data-testid="bundle-save">
              {t('common.save')}
            </Button>
          </Space>
        </Space>
      )}
    </Modal>
  );
}
