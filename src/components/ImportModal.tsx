/**
 * 导入向导：下载模板 → 选择文件（CSV 或 Excel）→ 对应字段（按表头自动对应，可逐列调整）→ 选择重复处理与预检（逐行列出错误）
 * → 确认导入。正式导入后可在“导入记录”中撤销。
 * Import wizard: download a template → choose a file (CSV or Excel) → map fields (suggested from the headers, adjustable
 * per column) → pick the duplicate policy and run a dry run (row errors listed) → confirm. Committed imports can be
 * undone from the import history.
 */
'use client';

import { useState } from 'react';
import { Alert, App, Button, Modal, Radio, Select, Space, Steps, Table, Typography, Upload } from 'antd';
import Link from 'next/link';
import { usePermissions } from './AuthProvider';
import { DownloadOutlined, UploadOutlined } from '@ant-design/icons';
import { getLocale, t, tEnum, type MessageKey } from '@/i18n';
import { api, apiDownload, ClientApiError } from '@/lib/api';

/** 服务端导入报告 / Server import report */
interface Report {
  dryRun: boolean;
  total: number;
  valid: number;
  created: number;
  updated?: number;
  batchId?: string;
  assignedByRule?: number;
  duplicates: { row: number; value: string }[];
  errors: { row: number; field: string; reason: string }[];
  unknownColumns: string[];
}

/** 文件大小上限（与服务端一致）/ File size cap (matches the server) */
const MAX_BYTES = 1_000_000;
/** Excel 文件上限（Base64 后低于反向代理的 1MB 限制）/ Excel cap (under the proxy's 1 MB limit once Base64-encoded) */
const MAX_XLSX_BYTES = 700_000;

/** 分析结果 / file analysis */
interface Analysis {
  headers: string[];
  sample: string[][];
  rows: number;
  maxRows: number;
  mapping: Record<string, string | null>;
  fields: { key: string; label: string; required: boolean }[];
}

/** 文件内容转 Base64（分块，避免参数过多）/ file bytes to Base64 (chunked to avoid too many arguments) */
function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

// 字段 → 文案 key / field → message key
const FIELD_LABELS: Record<string, MessageKey> = {
  name: 'leads.name',
  company: 'leads.company',
  title: 'leads.jobTitle',
  phone: 'leads.phone',
  mobile: 'leads.mobile',
  email: 'leads.email',
  source: 'leads.source',
  status: 'leads.status',
  ownerEmail: 'import.ownerEmail',
  description: 'common.description',
  industry: 'accounts.industry',
  website: 'accounts.website',
  address: 'accounts.address',
  'contact.name': 'import.contactName',
  'contact.title': 'import.contactTitle',
  'contact.phone': 'import.contactPhone',
  'contact.email': 'import.contactEmail',
  isPrimary: 'contacts.isPrimary',
  amount: 'deals.amount',
  currency: 'deals.currency',
  stage: 'deals.stage',
  pipelineName: 'pipelines.pipeline',
  expectedCloseDate: 'deals.expectedCloseDate',
};

/** 与线索含义不同的字段（按导入对象）/ fields whose labels differ from leads, per import entity */
const ENTITY_FIELD_LABELS: Partial<Record<ImportResource, Record<string, MessageKey>>> = {
  accounts: { name: 'accounts.name', phone: 'accounts.phone' },
  contacts: { name: 'contacts.name', title: 'contacts.title', phone: 'contacts.phone', email: 'contacts.email', accountName: 'contacts.account' },
  deals: { name: 'deals.name', accountName: 'deals.account' },
};

/** 导入对象 / import entity */
export type ImportResource = 'leads' | 'accounts' | 'contacts' | 'deals';

/** 各对象的标题与重复说明 / title and duplicate wording per entity */
const TEXTS: Record<ImportResource, { title: MessageKey; duplicates: MessageKey }> = {
  leads: { title: 'import.titleLeads', duplicates: 'import.duplicatesLeads' },
  accounts: { title: 'import.titleAccounts', duplicates: 'import.duplicatesAccounts' },
  contacts: { title: 'import.titleContacts', duplicates: 'import.duplicatesContacts' },
  deals: { title: 'import.titleDeals', duplicates: 'import.duplicatesDeals' },
};

interface Props {
  resource: ImportResource;
  open: boolean;
  onClose: () => void;
  onImported: () => void;
}

/**
 * 把文件级错误（服务端 details.csv）翻译为提示。
 * Translate file-level errors (server details.csv) into messages.
 */
function fileErrors(err: unknown): string[] {
  if (!(err instanceof ClientApiError)) return [(err as Error).message];
  const list = err.details?.csv;
  if (!list?.length) return [err.message];
  return list.map((code) => {
    if (code.startsWith('missing_column:')) return t('import.fileError.missing_column', { col: code.split(':')[1] ?? '' });
    return t(`import.fileError.${code}` as MessageKey);
  });
}

export function ImportModal({ resource, open, onClose, onImported }: Props) {
  const { message } = App.useApp();
  // 文件内容：CSV 文本或 Excel 的 Base64 / file content: CSV text or Excel Base64
  const [file, setFile] = useState<{ csv?: string; xlsx?: string } | null>(null);
  const [fileName, setFileName] = useState('');
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [mapping, setMapping] = useState<Record<string, string | null>>({});
  const [duplicates, setDuplicates] = useState<'skip' | 'create' | 'update'>('skip');
  // 未指定负责人的行：归我或按分配规则（仅线索且可指派他人时）/ rows without an owner: me or the assignment rules (leads, owner.assign)
  const [owner, setOwner] = useState<'self' | 'rules'>('self');
  const perm = usePermissions();
  const canUseRules = resource === 'leads' && perm.canAssign;
  const [report, setReport] = useState<Report | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const reset = () => {
    setFile(null);
    setAnalysis(null);
    setMapping({});
    setFileName('');
    setReport(null);
    setProblems([]);
  };

  // 必填字段须有对应的列 / required fields need a column
  const mappedFields = new Set(Object.values(mapping).filter(Boolean));
  const missingRequired = (analysis?.fields ?? []).filter((f) => f.required && !mappedFields.has(f.key));

  const analyse = async (content: { csv?: string; xlsx?: string }) => {
    setBusy(true);
    try {
      const a = await api<Analysis>(`/api/${resource}/import/analyze`, { method: 'POST', body: { ...content, lang: getLocale() } });
      setAnalysis(a);
      setMapping(a.mapping);
    } catch (err) {
      setAnalysis(null);
      setProblems(fileErrors(err));
    } finally {
      setBusy(false);
    }
  };

  const send = async (dryRun: boolean) => {
    if (!file) return;
    setBusy(true);
    setProblems([]);
    try {
      const r = await api<Report>(`/api/${resource}/import`, { method: 'POST', body: { ...file, fileName: fileName || undefined, mapping, dryRun, duplicates, lang: getLocale(), owner: canUseRules ? owner : 'self' } });
      if (dryRun) setReport(r);
      else {
        const done = r.assignedByRule ? t('import.doneRules', { n: r.created, m: r.assignedByRule }) : t('import.done', { n: r.created });
        message.success(r.updated ? `${done}${t('common.sentenceSep')}${t('import.doneUpdated', { n: r.updated })}` : done);
        reset();
        onImported();
      }
    } catch (err) {
      setReport(null);
      setProblems(fileErrors(err));
    } finally {
      setBusy(false);
    }
  };

  const title = t(TEXTS[resource].title);
  // 联系人与商机按客户名称挂接，不支持“更新已有记录” / contacts and deals attach by account name; no "update existing"
  const related = resource === 'contacts' || resource === 'deals';

  return (
    <Modal
      title={title}
      open={open}
      onCancel={() => {
        reset();
        onClose();
      }}
      width={720}
      footer={[
        <Button key="check" onClick={() => send(true)} disabled={!file || !analysis || missingRequired.length > 0} loading={busy && !report}>
          {t('import.check')}
        </Button>,
        <Button key="go" type="primary" disabled={!report || report.valid === 0} loading={busy && !!report} onClick={() => send(false)}>
          {report && report.valid > 0 ? t('import.confirm', { n: report.valid }) : t('import.nothing')}
        </Button>,
      ]}
    >
      <Space orientation="vertical" size={16} style={{ width: '100%' }} data-testid="import-modal">
        <Steps
          size="small"
          current={!file ? 0 : !report ? 1 : 2}
          items={[{ title: t('import.wizard.file') }, { title: t('import.wizard.mapping') }, { title: t('import.wizard.check') }, { title: t('import.wizard.import') }]}
        />
        <div>
          <Typography.Paragraph style={{ marginBottom: 8 }}>{t('import.step1')}</Typography.Paragraph>
          {related && <Typography.Paragraph type="secondary">{t('import.relatedHint')}</Typography.Paragraph>}
          <Button
            icon={<DownloadOutlined />}
            onClick={() => apiDownload(`/api/${resource}/import/template?lang=${getLocale()}`, `${resource}-import-template.csv`).catch((e: Error) => message.error(e.message))}
          >
            {t('import.template')}
          </Button>
        </div>
        <div>
          <Typography.Paragraph style={{ marginBottom: 8 }}>{t('import.step2')}</Typography.Paragraph>
          <Upload
            accept=".csv,text/csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            maxCount={1}
            showUploadList={false}
            beforeUpload={async (f) => {
              const excel = f.name.toLowerCase().endsWith('.xlsx');
              if (f.size > (excel ? MAX_XLSX_BYTES : MAX_BYTES)) {
                message.error(excel ? t('import.tooLargeXlsx') : t('import.tooLarge'));
                return Upload.LIST_IGNORE;
              }
              const content = excel ? { xlsx: toBase64(await f.arrayBuffer()) } : { csv: await f.text() };
              setFile(content);
              setFileName(f.name);
              setReport(null);
              setProblems([]);
              void analyse(content);
              return false;
            }}
          >
            <Button icon={<UploadOutlined />}>{t('import.choose')}</Button>
          </Upload>
          {fileName && (
            <Typography.Text style={{ marginLeft: 12 }} data-testid="import-file">
              {fileName}
            </Typography.Text>
          )}
        </div>
        {analysis && (
          <div data-testid="import-mapping">
            <Typography.Paragraph style={{ marginBottom: 8 }}>{t('import.mappingHint', { rows: analysis.rows })}</Typography.Paragraph>
            <Table
              size="small"
              rowKey="index"
              pagination={false}
              scroll={{ x: 'max-content', y: 260 }}
              dataSource={analysis.headers.map((h, index) => ({ index: String(index), header: h, sample: analysis.sample.map((r) => r[index]).filter(Boolean).slice(0, 2).join(' / ') }))}
              columns={[
                { title: t('import.fileColumn'), dataIndex: 'header', render: (h: string) => h || t('import.noHeader') },
                { title: t('import.sampleValues'), dataIndex: 'sample', ellipsis: true },
                {
                  title: t('import.targetField'),
                  render: (_, r) => (
                    <Select
                      style={{ width: 200 }}
                      aria-label={t('import.targetFor', { col: r.header || String(Number(r.index) + 1) })}
                      value={mapping[r.index] ?? ''}
                      onChange={(v: string) => {
                        setMapping((m) => ({ ...m, [r.index]: v || null }));
                        setReport(null);
                      }}
                      options={[
                        { value: '', label: t('import.skipColumn') },
                        ...analysis.fields.map((f) => ({ value: f.key, label: f.required ? `${f.label} *` : f.label, disabled: mappedFields.has(f.key) && mapping[r.index] !== f.key })),
                      ]}
                    />
                  ),
                },
              ]}
            />
            {missingRequired.length > 0 && <Alert type="warning" showIcon style={{ marginTop: 8 }} title={t('import.missingRequired', { list: missingRequired.map((f) => f.label).join(t('common.listSep')) })} />}
          </div>
        )}
        <div>
          <Typography.Text>{t(TEXTS[resource].duplicates)}
            {t('common.colon')}
          </Typography.Text>
          <Radio.Group
            value={duplicates}
            onChange={(e) => {
              setDuplicates(e.target.value);
              setReport(null);
            }}
            options={[
              { value: 'skip', label: t('import.skip') },
              { value: 'create', label: t('import.create') },
              ...(related ? [] : [{ value: 'update' as const, label: t('import.update') }]),
            ]}
          />
        </div>
        {canUseRules && (
          <div>
            <Typography.Text>
              {t('import.ownerMode')}
              {t('common.colon')}
            </Typography.Text>
            <Radio.Group
              data-testid="import-owner-mode"
              value={owner}
              onChange={(e) => setOwner(e.target.value)}
              options={[
                { value: 'self', label: t('import.ownerSelf') },
                { value: 'rules', label: t('import.ownerRules') },
              ]}
            />
          </div>
        )}
        {problems.length > 0 && <Alert type="error" showIcon title={problems.join(t('common.sentenceSep'))} />}
        {report && (
          <div data-testid="import-report">
            <Alert
              type={report.errors.length ? 'warning' : 'success'}
              showIcon
              title={t('import.summary', { total: report.total, valid: report.valid, dup: report.duplicates.length, err: report.errors.length })}
              action={<Link href="/imports">{t('import.history')}</Link>}
              description={report.unknownColumns.length ? t('import.unknownColumns', { cols: report.unknownColumns.join(t('common.listSep')) }) : undefined}
            />
            {report.errors.length > 0 && (
              <Table
                size="small"
                style={{ marginTop: 12 }}
                rowKey={(r) => `${r.row}-${r.field}-${r.reason}`}
                pagination={{ pageSize: 8, hideOnSinglePage: true }}
                dataSource={report.errors}
                columns={[
                  { title: t('import.row'), dataIndex: 'row', width: 80 },
                  {
                    title: t('import.field'),
                    dataIndex: 'field',
                    render: (f: string) => {
                      const key = ENTITY_FIELD_LABELS[resource]?.[f] ?? FIELD_LABELS[f];
                      return key ? t(key) : f;
                    },
                  },
                  { title: t('import.reason'), dataIndex: 'reason', render: (r: string) => tEnum('importReason', r) },
                ]}
              />
            )}
          </div>
        )}
      </Space>
    </Modal>
  );
}
