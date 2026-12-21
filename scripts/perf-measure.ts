/**
 * 性能测量（上线检查清单第 4 项）：对运行中的应用逐个调用常用只读接口，测量响应时间，输出每个接口的 P50、P95 与最大值，
 * 并标出超过目标的接口（列表、搜索、详情 P95 < 1 秒；报表、仪表盘、预测 P95 < 3 秒）。
 * - 只发 GET 请求；令牌来自 perf-seed.ts 生成的文件，只在性能库有效。
 * - 管理员（看全部数据）与销售（按负责人与汇报关系过滤）各测一遍。
 * Performance measurement (launch checklist item 4): calls common read-only endpoints of a running app, reporting P50,
 * P95 and max per endpoint and flagging those over target (lists, search, details P95 < 1 s; reports, dashboard,
 * forecast P95 < 3 s).
 * - GET requests only; tokens come from the file written by perf-seed.ts and only work in the performance database.
 * - Measured as an admin (all data) and as a rep (filtered by owner and reporting lines).
 *
 * 用法 / usage: PERF_BASE=http://127.0.0.1:3098 PERF_TOKENS=<文件 / file> [PERF_RUNS=10] npx tsx scripts/perf-measure.ts
 */
import { readFileSync } from 'node:fs';

const base = process.env.PERF_BASE ?? 'http://127.0.0.1:3098';
const tokens = JSON.parse(readFileSync(process.env.PERF_TOKENS!, 'utf8')) as { admin: string; rep: string };
const runs = Number(process.env.PERF_RUNS ?? 10);
const month = new Date().toISOString().slice(0, 7);

/** 接口与目标（毫秒）/ endpoints and targets (ms) */
const ENDPOINTS: [string, number][] = [
  ['/api/leads?page=1&pageSize=20', 1000],
  ['/api/leads?page=100&pageSize=20', 1000],
  ['/api/leads?q=%E5%85%AC%E5%8F%B8%201234&pageSize=20', 1000],
  ['/api/leads?status=QUALIFIED&sort=score&pageSize=20', 1000],
  ['/api/leads/board', 1000],
  ['/api/accounts?pageSize=20', 1000],
  ['/api/accounts?q=%E5%AE%A2%E6%88%B7%209&pageSize=20', 1000],
  ['/api/contacts?pageSize=20', 1000],
  ['/api/deals?pageSize=20', 1000],
  ['/api/deals/board', 1000],
  ['/api/activities?pageSize=20', 1000],
  ['/api/search?q=%E6%80%A7%E8%83%BD', 1000],
  ['/api/notifications?pageSize=20', 1000],
  ['/api/dashboard', 3000],
  ['/api/reports/sales?currency=CNY', 3000],
  [`/api/forecasts?period=${month}&currency=CNY`, 3000],
  [`/api/deals/splits?period=${month}&currency=CNY`, 3000],
];

/** 一次请求的耗时（毫秒）/ one request's time (ms) */
async function time(path: string, token: string): Promise<{ ms: number; status: number }> {
  const t0 = performance.now();
  const res = await fetch(base + path, { headers: { Authorization: `Bearer ${token}` } });
  await res.arrayBuffer();
  return { ms: performance.now() - t0, status: res.status };
}

const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.ceil((p / 100) * xs.length) - 1)]!;
let over = 0;
for (const [who, token] of Object.entries(tokens)) {
  console.log(`\n== ${who}`);
  console.log('接口 / endpoint'.padEnd(58), 'P50', 'P95', 'max', '状态 / status');
  for (const [path, target] of ENDPOINTS) {
    await time(path, token); // 预热 / warm-up
    const samples: number[] = [];
    const statuses = new Set<number>();
    for (let i = 0; i < runs; i++) {
      const r = await time(path, token);
      samples.push(r.ms);
      statuses.add(r.status);
    }
    const p95 = pct(samples, 95);
    const flag = p95 > target ? `  ⚠ 超过目标 ${target}ms / over target` : '';
    if (p95 > target) over++;
    console.log(path.slice(0, 58).padEnd(58), Math.round(pct(samples, 50)), Math.round(p95), Math.round(Math.max(...samples)), [...statuses].join(','), flag);
  }
}
console.log(`\n超过目标的接口 / over target: ${over}`);
