/**
 * 商机赢单预测（#76，对标 Zoho Zia 的赢单预测；纯统计，不使用模型服务）。
 * - 样本：本组织最近 730 天内结束（赢单或输单）的全部商机；结束时间取首次进入赢单/输单的阶段历史。
 *   少于 10 个、或没有赢单、或没有输单时为“数据不足”，不给数值。
 * - 基础：到达过当前阶段的已结束商机的赢单率（向整体赢单率收缩：(赢单 + 5 × 整体) / (数量 + 5)）。
 * - 修正因素（各自的样本不少于 5 个才使用，按对数几率相加，单项修正限制在 ±1.5）：
 *   - 金额区间：同币种已结束商机按金额三等分（同币种不少于 9 个才使用）；
 *   - 负责人：同一负责人的已结束商机；
 *   - 客户历史：该客户此前是否有赢单；
 *   - 来源：是否来自市场活动。
 *   每个因素返回其赢单率与整体的差（百分点），便于解释。最终可能性限制在 1%–99%。
 * - 风险提示（不计入可能性）：预计成交日已过；在当前阶段已停留超过同阶段历史中位数的 2 倍（且不少于 14 天）；
 *   30 天内没有跟进（跟进的新建或完成时间）。
 * - 商机须对查看者可见；已结束的商机返回 closed。统计使用全组织的已结束商机（只返回汇总比率，不返回具体商机）。
 * Deal win prediction (#76, cf. Zoho Zia win prediction; statistics only, no model service). Sample: every deal of the
 * organization closed (won or lost) within 730 days, closing time being the first won/lost history row; fewer than 10,
 * or no wins, or no losses → "insufficient". Base: the win rate of closed deals that reached the current stage, shrunk
 * toward the overall rate ((won + 5 × overall) / (n + 5)). Adjustments (each needs at least 5 samples; added in log
 * odds, each capped at ±1.5): amount tertile within the currency (needs 9 in the currency), owner, whether the account
 * won before, and campaign source. Each factor reports its rate minus the overall rate in points. The result is kept
 * within 1–99 %. Risks (not part of the probability): expected close date passed; current stay over twice the stage's
 * median stay (and at least 14 days); no activity created or completed in 30 days. The deal must be visible; closed
 * deals return "closed". Statistics use all closed deals of the organization (only aggregate rates are returned).
 */
import { DealStage } from '@/generated/prisma/enums';
import type { AuthContext } from '../auth';
import { prisma } from '../db';
import { getDeal } from './deals';

/** 样本窗口与门槛 / sample window and thresholds */
const WINDOW_DAYS = 730;
const MIN_CLOSED = 10;
const MIN_FACTOR = 5;
const SHRINK = 5;
const MAX_EFFECT = 1.5;
const DAY = 86_400_000;
const CLOSED: DealStage[] = [DealStage.CLOSED_WON, DealStage.CLOSED_LOST];

/** 修正因素 / adjustment factor */
export interface PredictionFactor {
  key: 'amount' | 'owner' | 'account' | 'campaign';
  /** 该商机所属的分组 / the group this deal falls in */
  group: string;
  /** 分组赢单率（%）/ the group's win rate (%) */
  rate: number;
  /** 与整体的差（百分点）/ difference from the overall rate (points) */
  delta: number;
  samples: number;
}

/** 风险 / risk */
export type PredictionRisk = { key: 'overdue'; days: number } | { key: 'stalled'; days: number; median: number } | { key: 'inactive'; days: number | null };

/** 预测结果 / prediction */
export type Prediction =
  | { status: 'closed'; stage: DealStage }
  | { status: 'insufficient'; closed: number; won: number; required: number; risks: PredictionRisk[] }
  | { status: 'ok'; probability: number; stageRate: number; overall: number; closed: number; won: number; factors: PredictionFactor[]; risks: PredictionRisk[] };

const logit = (p: number) => Math.log(p / (1 - p));
const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));
const pct = (p: number) => Math.round(p * 100);
const shrunk = (won: number, n: number, base: number) => (won + SHRINK * base) / (n + SHRINK);
const clamp = (p: number) => Math.min(0.99, Math.max(0.01, p));
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/** 已结束商机的样本 / a closed sample */
interface Sample {
  id: string;
  won: boolean;
  amount: number;
  currency: string;
  ownerId: string | null;
  accountId: string;
  campaign: boolean;
  closedAt: Date;
  reached: Set<DealStage>;
  /** 各阶段停留天数 / stay days per stage */
  stays: [DealStage, number][];
}

/**
 * 读取本组织窗口内结束的商机及其阶段历史。
 * Load the organization's deals closed within the window with their stage history.
 */
async function loadSamples(organizationId: string, now: Date): Promise<Sample[]> {
  const deals = await prisma.deal.findMany({
    where: { organizationId, stage: { in: CLOSED } },
    select: { id: true, stage: true, amount: true, currency: true, ownerId: true, accountId: true, campaignId: true, updatedAt: true, stageHistory: { select: { stage: true, changedAt: true }, orderBy: [{ changedAt: 'asc' }, { id: 'asc' }] } },
  });
  const since = now.getTime() - WINDOW_DAYS * DAY;
  const out: Sample[] = [];
  for (const d of deals) {
    const h = d.stageHistory;
    const closing = h.find((x) => CLOSED.includes(x.stage));
    const closedAt = closing?.changedAt ?? d.updatedAt;
    if (closedAt.getTime() < since) continue;
    const stays: [DealStage, number][] = [];
    // 连续相同阶段合并为一段停留 / consecutive same-stage rows form one stay
    for (let i = 0; i < h.length; i++) {
      if (CLOSED.includes(h[i]!.stage)) break;
      if (i > 0 && h[i - 1]!.stage === h[i]!.stage) continue;
      let j = i + 1;
      while (j < h.length && h[j]!.stage === h[i]!.stage) j++;
      const end = h[j]?.changedAt ?? closedAt;
      stays.push([h[i]!.stage, (end.getTime() - h[i]!.changedAt.getTime()) / DAY]);
    }
    out.push({ id: d.id, won: d.stage === DealStage.CLOSED_WON, amount: Number(d.amount), currency: d.currency, ownerId: d.ownerId, accountId: d.accountId, campaign: !!d.campaignId, closedAt, reached: new Set(stays.map(([s]) => s)), stays });
  }
  return out;
}

/**
 * 预测一个可见商机的赢单可能性。
 * Predict the win probability of a visible deal.
 * @throws ApiError 404 商机不可见 / deal not visible
 */
export async function predictDeal(ctx: AuthContext, dealId: string, now = new Date()): Promise<Prediction> {
  const deal = await getDeal(ctx, dealId);
  if (CLOSED.includes(deal.stage)) return { status: 'closed', stage: deal.stage };
  const org = ctx.organizationId;
  const [samples, history, lastActivity] = await Promise.all([
    loadSamples(org, now),
    prisma.dealStageHistory.findMany({ where: { organizationId: org, dealId }, select: { stage: true, changedAt: true }, orderBy: [{ changedAt: 'desc' }, { id: 'asc' }] }),
    prisma.activity.findFirst({ where: { organizationId: org, dealId }, select: { createdAt: true, completedAt: true }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }] }),
  ]);
  const won = samples.filter((s) => s.won).length;

  // 风险 / risks
  const risks: PredictionRisk[] = [];
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  if (deal.expectedCloseDate && deal.expectedCloseDate.getTime() < today) risks.push({ key: 'overdue', days: Math.round((today - deal.expectedCloseDate.getTime()) / DAY) });
  // 当前阶段的停留开始时间：最近一段连续相同阶段的最早一条 / start of the current stay
  let stayStart = deal.createdAt;
  for (const h of history) {
    if (h.stage !== deal.stage) break;
    stayStart = h.changedAt;
  }
  const stayDays = (now.getTime() - stayStart.getTime()) / DAY;
  const stageStays = samples.flatMap((s) => s.stays.filter(([st]) => st === deal.stage).map(([, d]) => d));
  if (stageStays.length >= MIN_FACTOR) {
    const med = median(stageStays);
    if (stayDays >= 14 && stayDays > 2 * med) risks.push({ key: 'stalled', days: Math.floor(stayDays), median: Math.round(med) });
  }
  const touched = lastActivity ? Math.max(lastActivity.createdAt.getTime(), lastActivity.completedAt?.getTime() ?? 0) : null;
  const quiet = (now.getTime() - (touched ?? deal.createdAt.getTime())) / DAY;
  if (quiet >= 30) risks.push({ key: 'inactive', days: touched ? Math.floor(quiet) : null });

  if (samples.length < MIN_CLOSED || won === 0 || won === samples.length) return { status: 'insufficient', closed: samples.length, won, required: MIN_CLOSED, risks };

  const overall = (won + 1) / (samples.length + 2);
  const rateOf = (group: Sample[]) => shrunk(group.filter((s) => s.won).length, group.length, overall);
  const atStage = samples.filter((s) => s.reached.has(deal.stage));
  const stageRate = atStage.length ? rateOf(atStage) : overall;
  const factors: PredictionFactor[] = [];
  let adjust = 0;
  const consider = (key: PredictionFactor['key'], group: string, members: Sample[]) => {
    if (members.length < MIN_FACTOR) return;
    const rate = rateOf(members);
    adjust += Math.max(-MAX_EFFECT, Math.min(MAX_EFFECT, logit(clamp(rate)) - logit(clamp(overall))));
    factors.push({ key, group, rate: pct(rate), delta: pct(rate) - pct(overall), samples: members.length });
  };
  // 金额区间（同币种三等分）/ amount tertile within the currency
  const sameCurrency = samples.filter((s) => s.currency === deal.currency).sort((a, b) => a.amount - b.amount);
  if (sameCurrency.length >= 9) {
    const t1 = sameCurrency[Math.floor(sameCurrency.length / 3)]!.amount;
    const t2 = sameCurrency[Math.floor((2 * sameCurrency.length) / 3)]!.amount;
    const band = (x: number) => (x < t1 ? 'low' : x < t2 ? 'mid' : 'high');
    const mine = band(Number(deal.amount));
    consider('amount', mine, sameCurrency.filter((s) => band(s.amount) === mine));
  }
  if (deal.ownerId) consider('owner', 'same', samples.filter((s) => s.ownerId === deal.ownerId));
  // 客户历史：样本按其结束前该客户是否已有赢单分组 / account history: whether the account had won before each sample closed
  const wonByAccount = new Map<string, Date[]>();
  for (const s of samples) if (s.won) wonByAccount.set(s.accountId, [...(wonByAccount.get(s.accountId) ?? []), s.closedAt]);
  const wonBefore = (s: Sample) => (wonByAccount.get(s.accountId) ?? []).some((d) => d < s.closedAt);
  const accountWon = (await prisma.deal.count({ where: { organizationId: org, accountId: deal.accountId, stage: DealStage.CLOSED_WON, id: { not: deal.id } } })) > 0;
  consider('account', accountWon ? 'repeat' : 'new', samples.filter((s) => wonBefore(s) === accountWon));
  consider('campaign', deal.campaignId ? 'yes' : 'no', samples.filter((s) => s.campaign === !!deal.campaignId));

  const probability = Math.min(99, Math.max(1, Math.round(sigmoid(logit(clamp(stageRate)) + adjust) * 100)));
  return { status: 'ok', probability, stageRate: pct(stageRate), overall: pct(overall), closed: samples.length, won, factors, risks };
}
