/**
 * 手册流程图：按下方定义逐张生成 PNG（docs/manual/images/flow-*.png），用颜色区分执行人。服务器没有绘图工具，
 * 因此用浏览器渲染 HTML 后截图；流程改动时修改定义并重新运行。
 * Manual flowcharts: renders each definition below to a PNG (docs/manual/images/flow-*.png), colour-coded by who
 * acts. The server has no drawing tools, so HTML is rendered in a browser and captured; edit and re-run to update.
 *
 * 用法 / usage: node scripts/manual-flows.mjs
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from '@playwright/test';

const out = resolve(import.meta.dirname, '..', 'docs', 'manual', 'images');
mkdirSync(out, { recursive: true });

/** 执行人与颜色 / actors and colours */
const ACTORS = {
  buyer: { label: '买家 / 新公司负责人', color: '#7c3aed' },
  platform: { label: '平台运营（你）', color: '#0f766e' },
  admin: { label: '公司管理员', color: '#c2410c' },
  employee: { label: '员工', color: '#1d4ed8' },
  manager: { label: '经理', color: '#9333ea' },
  sales: { label: '销售', color: '#1d4ed8' },
  service: { label: '客服', color: '#0369a1' },
  finance: { label: '财务', color: '#15803d' },
  customer: { label: '客户', color: '#6b7280' },
  system: { label: '系统自动', color: '#475569' },
  ops: { label: '运维（服务器）', color: '#0f766e' },
};

/**
 * 流程定义：steps 中每项为 [执行人, 文字] 或 [执行人, 文字, { decision: 否时的去向 }]。
 * Flow definitions: each step is [actor, text] or [actor, text, { decision: where "no" leads }].
 */
const FLOWS = [
  {
    file: 'flow-overview.png',
    title: '从开通到日常：整体流程',
    steps: [
      ['platform', '生成邀请码，发给买家（第 1 章）'],
      ['buyer', '用邀请码注册公司、验证邮箱（第 1 章）'],
      ['admin', '首次登录，完成公司初始设置（第 1 章）'],
      ['admin', '为员工开通账号（第 2 章）'],
      ['employee', '首次登录改密码，熟悉系统（第 2–3 章）'],
      ['employee', '日常工作：销售、报价收款、服务工单（第 4–6 章）'],
      ['manager', '审批、报表与预测（第 7 章）'],
      ['admin', '人员变动：离职交接、停用账号（第 9 章）'],
    ],
  },
  {
    file: 'flow-new-company.png',
    title: '新公司开通流程',
    steps: [
      ['buyer', '向平台运营方提出试用或购买'],
      ['platform', '平台管理 › 邀请码 › 生成邀请码（只显示一次）'],
      ['platform', '把邀请码和注册地址发给买家'],
      ['buyer', '打开 /register，填写邀请码、公司名称、姓名、邮箱、密码'],
      ['system', '邀请码有效且发信额度未满？', { decision: '提示原因；邀请码不消耗，可明天再试或另要邀请码' }],
      ['system', '建立公司（附演示数据，试用 30 天），发送验证邮件'],
      ['buyer', '收到验证邮件，并在 24 小时内点击链接？', { decision: '在注册页或登录页“重新发送验证邮件”' }],
      ['buyer', '用邮箱和密码登录，成为公司系统管理员'],
      ['admin', '初始设置：停用演示同事、清理演示数据、维护产品与模板'],
      ['platform', '买家续费后，在平台管理中延长到期日'],
    ],
  },
  {
    file: 'flow-new-employee.png',
    title: '新员工入职流程',
    steps: [
      ['admin', '设置 › 用户管理 › 新增用户：姓名、邮箱、角色、上级、初始密码'],
      ['admin', '当面或电话告知登录地址、邮箱和初始密码（不用邮件）'],
      ['employee', '打开系统地址，用邮箱和初始密码登录'],
      ['system', '只显示“修改密码”页面'],
      ['employee', '输入初始密码和自己的新密码（至少 10 位）'],
      ['employee', '进入工作台，熟悉菜单、搜索、通知'],
      ['employee', '按岗位阅读角色手册，第一周按计划练习'],
      ['admin', '在用户管理确认“待改密码”标签已消失'],
    ],
  },
  {
    file: 'flow-leaving.png',
    title: '员工离职与交接流程',
    steps: [
      ['manager', '确定接手的同事'],
      ['manager', '在线索、客户、商机列表按负责人筛选，批量“指派负责人”'],
      ['manager', '检查未完成的跟进、工单、待审批事项并转交'],
      ['admin', '设置 › 用户管理 › 停用该账号（立即退出、不能登录）'],
      ['admin', '如有 API 密钥绑定该账号，在集成中吊销'],
      ['system', '记录保留，审计日志可查'],
    ],
  },
  {
    file: 'flow-sales.png',
    title: '销售日常：从线索到成交',
    steps: [
      ['sales', '新增线索（或网页表单、导入自动生成）'],
      ['system', '按分配规则指派负责人、自动评分'],
      ['sales', '联系客户，记录跟进，更新状态'],
      ['sales', '确认有意向？', { decision: '标记“无效”或继续培育' }],
      ['sales', '转化为客户、联系人和商机'],
      ['sales', '添加产品明细，推进销售阶段'],
      ['system', '满足审批条件？', { decision: '直接继续' }],
      ['manager', '审批（批准或驳回并填写意见）'],
      ['sales', '赢单或输单，记录原因'],
    ],
  },
  {
    file: 'flow-quote-to-cash.png',
    title: '报价到收款流程',
    steps: [
      ['sales', '商机“产品明细”中添加产品'],
      ['sales', '报价单页签 › 生成报价单，设置税率、有效期'],
      ['system', '折扣或金额超过规则？', { decision: '直接发送' }],
      ['manager', '审批报价单'],
      ['sales', '发送给客户（打印或另存 PDF）'],
      ['customer', '接受报价？', { decision: '退回草稿修改，或标记已拒绝' }],
      ['sales', '生成销售订单，安排发货（扣减库存）'],
      ['sales', '生成发票'],
      ['finance', '登记收款（部分或全部），核对应收账款'],
    ],
  },
  {
    file: 'flow-ticket.png',
    title: '服务工单流程',
    steps: [
      ['customer', '来电、来信或在客户门户提交问题'],
      ['service', '新建工单（门户提交的自动生成）'],
      ['system', '按规则指派处理人，按优先级计算处理期限'],
      ['service', '开始处理，记录处理过程'],
      ['service', '需要客户补充信息？', { decision: '直接处理' }],
      ['service', '标记“等待客户”（期限暂停）'],
      ['service', '解决：填写解决方案，关联知识库文章'],
      ['customer', '满意度评价'],
      ['system', '超期未解决则标记“已逾期”并升级通知经理'],
    ],
  },
  {
    file: 'flow-daily.png',
    title: '每天的工作节奏',
    steps: [
      ['employee', '上班：看工作台“我的待办”和通知铃铛'],
      ['employee', '先处理逾期跟进、待审批事项和新分配的线索或工单'],
      ['employee', '每次与客户沟通后，在记录中添加跟进或备注'],
      ['employee', '商机推进时更新阶段和预计成交日期'],
      ['employee', '下班前：把明天要做的事建成跟进任务'],
      ['manager', '每周：查看报表、销售预测和应收账款'],
    ],
  },
  {
    file: 'flow-platform.png',
    title: '平台运营：公司生命周期',
    steps: [
      ['platform', '生成邀请码（备注写明发给谁）'],
      ['buyer', '注册并验证邮箱，试用 30 天'],
      ['system', '到期前 7 天：该公司管理员看到提醒'],
      ['buyer', '决定购买？', { decision: '到期后自动不能登录，数据保留' }],
      ['platform', '平台管理 › 公司 › 到期日：延长或设为不到期'],
      ['platform', '欠费或违规时：停用（填写原因），可随时启用'],
    ],
  },
  {
    file: 'flow-architecture.png',
    title: '系统组成（一次访问经过的环节）',
    steps: [
      ['customer', '浏览器或手机访问 https://yonlink-crm.ixai.online'],
      ['system', 'Cloudflare（域名解析与代理，转发真实客户端 IP）'],
      ['system', 'Caddy :443（HTTPS 证书自动续期、安全响应头、请求大小限制）'],
      ['system', '应用 Next.js 127.0.0.1:3001（页面与接口；每个请求校验会话、公司状态与权限）'],
      ['system', 'PostgreSQL 127.0.0.1:54331，库 yonlink_prod（应用用非超级用户 yonlink_app 连接）'],
      ['system', '附件目录 shared/attachments（按公司分目录，下载须鉴权）'],
      ['system', '定时任务：邮件、工单时限、Webhook、工作流、每日备份'],
    ],
  },
  {
    file: 'flow-release.png',
    title: '发布新版本流程',
    steps: [
      ['ops', '代码合并到 main 并推送'],
      ['ops', '三轮测试通过？', { decision: '修复后再测；负载超时最多重跑一次，仍失败由负责人决定' }],
      ['ops', '手动备份一次'],
      ['ops', '运行 scripts/deploy.sh（导出、构建、迁移、切换、重启）'],
      ['ops', '只读检查：迁移状态、页面、接口、定时任务'],
      ['ops', '有问题？', { decision: '完成，更新文档' }],
      ['ops', '回退到上一个发布目录，必要时从备份恢复'],
    ],
  },
  {
    file: 'flow-backup.png',
    title: '备份与恢复流程',
    steps: [
      ['system', '每天 03:30 自动备份数据库与附件（保留 3 份）'],
      ['ops', '每次发布前、重要操作前手动备份'],
      ['ops', '每月一次：恢复到临时库演练并核对'],
      ['ops', '需要恢复？', { decision: '继续日常' }],
      ['ops', '停止应用，建新库并迁移到同一版本'],
      ['ops', '恢复备份、补授权运行时角色、核对行数与附件'],
      ['ops', '切换连接，启动应用，检查'],
    ],
  },
  {
    file: 'flow-incident.png',
    title: '故障处理流程',
    steps: [
      ['ops', '发现问题：页面打不开、报错或定时任务失败'],
      ['ops', '查服务状态：systemctl --user status yonlink-*'],
      ['ops', '查日志：journalctl --user -u <服务> -n 50'],
      ['ops', '服务停止？', { decision: '按日志定位：数据库、证书、磁盘、配置' }],
      ['ops', '重启对应服务'],
      ['ops', '恢复正常？', { decision: '回退发布或从备份恢复，并通知用户' }],
      ['ops', '记录原因与处理过程'],
    ],
  },
];

/** 生成单张流程图的 HTML / HTML for one flowchart */
function html(flow) {
  const used = [...new Set(flow.steps.map((s) => s[0]))];
  const box = (s, i) => {
    const [actor, text, opts] = s;
    const a = ACTORS[actor];
    const decision = opts?.decision;
    return `
      <div class="row">
        <div class="node ${decision ? 'decision' : ''}" style="border-color:${a.color}">
          <div class="who" style="background:${a.color}">${a.label}</div>
          <div class="text"><span class="num">${i + 1}</span>${text}</div>
        </div>
        ${decision ? `<div class="no"><span class="arrow">否 →</span><span>${decision}</span></div>` : '<div class="no"></div>'}
      </div>
      ${i < flow.steps.length - 1 ? `<div class="down">${decision ? '<span class="yes">是</span>' : ''}▼</div>` : ''}`;
  };
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    body { margin: 0; font-family: 'Noto Sans CJK SC', 'Microsoft YaHei', sans-serif; background: #fff; }
    #flow { width: 900px; padding: 24px 28px; box-sizing: border-box; }
    h1 { font-size: 22px; margin: 0 0 6px; color: #1f3864; }
    .legend { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 16px; font-size: 12px; }
    .legend span { color: #fff; padding: 2px 8px; border-radius: 10px; }
    .row { display: flex; align-items: center; gap: 12px; }
    .node { width: 520px; border: 2px solid; border-radius: 8px; overflow: hidden; background: #fafbfc; }
    .node.decision { border-style: dashed; background: #fffbeb; }
    .who { color: #fff; font-size: 12px; padding: 2px 10px; }
    .text { padding: 8px 12px; font-size: 15px; color: #1f2937; line-height: 1.5; }
    .num { display: inline-block; min-width: 22px; height: 22px; border-radius: 11px; background: #e5e7eb; text-align: center; font-size: 12px; line-height: 22px; margin-right: 8px; }
    .no { flex: 1; font-size: 13px; color: #92400e; display: flex; gap: 6px; }
    .arrow { font-weight: bold; white-space: nowrap; }
    .down { width: 520px; text-align: center; color: #9ca3af; font-size: 14px; line-height: 22px; }
    .yes { color: #15803d; font-size: 12px; margin-right: 6px; }
  </style></head><body><div id="flow"><h1>${flow.title}</h1>
    <div class="legend">${used.map((u) => `<span style="background:${ACTORS[u].color}">${ACTORS[u].label}</span>`).join('')}</div>
    ${flow.steps.map(box).join('')}</div></body></html>`;
}

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? '/usr/bin/chromium' });
const page = await browser.newPage({ viewport: { width: 900, height: 600 }, deviceScaleFactor: 1 });
for (const flow of FLOWS) {
  await page.setContent(html(flow));
  await page.locator('#flow').screenshot({ path: join(out, flow.file) });
  console.log('流程图 / flowchart:', flow.file);
}
await browser.close();
