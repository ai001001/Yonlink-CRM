/**
 * 运维故障提醒：根据各项检查结果和上次状态，决定是否发送提醒邮件。
 * - 同一项连续失败 2 次才算故障（避免偶发抖动），之后不重复提醒，直到恢复；恢复时发一封恢复通知；
 * - 故障持续超过 24 小时再提醒一次；
 * - 每天（UTC）最多发送 DAILY_LIMIT 封，避免占满发信额度；超出时只记录，不发送。
 * 本模块只做判断，不访问网络、文件或数据库，便于测试。
 * Ops alerting: decide from check results and the previous state whether to send an alert email.
 * - A check counts as failing after 2 consecutive failures (no flapping); no repeats until it recovers, then one
 *   recovery notice;
 * - a failure lasting over 24 hours is reminded once more;
 * - at most DAILY_LIMIT mails per UTC day so the sending quota is not used up; beyond that they are only recorded.
 * Pure decision logic: no network, file or database access, so it is easy to test.
 */

/** 连续失败多少次算故障 / consecutive failures before alerting */
export const FAIL_THRESHOLD = 2;
/** 故障持续多久再提醒一次（毫秒）/ re-remind after this long (ms) */
export const REMIND_AFTER_MS = 24 * 3600_000;
/** 每天最多发送的提醒封数 / max alert mails per UTC day */
export const DAILY_LIMIT = 10;

/** 一项检查的结果 / one check result */
export interface CheckResult {
  /** 检查标识，如 site、backup / check id such as site, backup */
  id: string;
  /** 中文名称 / display name */
  label: string;
  ok: boolean;
  /** 简短说明，不含密钥 / short detail, never secrets */
  detail: string;
}

/** 单项状态 / per-check state */
export interface CheckState {
  fails: number;
  /** 已发出故障提醒的时间（ISO）；null 表示未处于已提醒状态 / when the alert was sent (ISO); null when not alerted */
  alertedAt: string | null;
}

/** 持久状态 / persisted state */
export interface AlertState {
  checks: Record<string, CheckState>;
  /** 当天（UTC 日期）与已发送封数 / the UTC day and mails sent on it */
  day: string;
  sent: number;
}

/** 待发送的提醒 / an alert to send */
export interface AlertMail {
  subject: string;
  text: string;
}

/** 判断结果 / decision */
export interface Decision {
  state: AlertState;
  mails: AlertMail[];
  /** 因超过每日上限未发送的封数 / mails suppressed by the daily limit */
  suppressed: number;
}

/**
 * 空状态。
 * An empty state.
 */
export const emptyState = (): AlertState => ({ checks: {}, day: '', sent: 0 });

/**
 * 根据检查结果与上次状态做出决定（不修改入参）。
 * Decide from results and the previous state (inputs are not mutated).
 * @param results 本次检查结果 / this run's results
 * @param prev 上次状态 / previous state
 * @param now 当前时间 / current time
 * @param site 系统名称或地址，写进邮件主题 / system name or URL for the subject
 */
export function decide(results: CheckResult[], prev: AlertState, now: Date, site: string): Decision {
  const day = now.toISOString().slice(0, 10);
  const state: AlertState = { checks: {}, day, sent: prev.day === day ? prev.sent : 0 };
  const down: CheckResult[] = [];
  const recovered: CheckResult[] = [];

  for (const r of results) {
    const old = prev.checks[r.id] ?? { fails: 0, alertedAt: null };
    if (r.ok) {
      if (old.alertedAt) recovered.push(r);
      state.checks[r.id] = { fails: 0, alertedAt: null };
      continue;
    }
    const fails = old.fails + 1;
    const due =
      fails >= FAIL_THRESHOLD &&
      (!old.alertedAt || now.getTime() - Date.parse(old.alertedAt) >= REMIND_AFTER_MS);
    if (due) down.push(r);
    state.checks[r.id] = { fails, alertedAt: due ? null : old.alertedAt };
  }

  const wanted: { mail: AlertMail; ids: CheckResult[] }[] = [];
  if (down.length) {
    wanted.push({
      ids: down,
      mail: {
        subject: `【故障】${site}：${down.map((r) => r.label).join('、')}`,
        text: [
          `检查时间（UTC）：${now.toISOString()}`,
          '',
          ...down.map((r) => `× ${r.label}：${r.detail}`),
          '',
          '处理方法见《运维手册》第 4、5 章。问题未恢复时，24 小时后会再提醒一次。',
        ].join('\n'),
      },
    });
  }
  if (recovered.length) {
    wanted.push({
      ids: [],
      mail: {
        subject: `【已恢复】${site}：${recovered.map((r) => r.label).join('、')}`,
        text: [`检查时间（UTC）：${now.toISOString()}`, '', ...recovered.map((r) => `✓ ${r.label}：${r.detail}`)].join('\n'),
      },
    });
  }

  const mails: AlertMail[] = [];
  let suppressed = 0;
  for (const w of wanted) {
    if (state.sent >= DAILY_LIMIT) {
      suppressed++;
      continue;
    }
    mails.push(w.mail);
    state.sent++;
    // 发出故障提醒后才标记“已提醒”；被上限拦下的下次再试 / mark alerted only when sent; suppressed ones retry next run
    for (const r of w.ids) state.checks[r.id] = { fails: state.checks[r.id]?.fails ?? 0, alertedAt: now.toISOString() };
  }
  return { state, mails, suppressed };
}

/**
 * 解析保存的状态；格式不对时返回空状态。
 * Parse a saved state; an empty state when malformed.
 */
export function parseState(raw: string | null): AlertState {
  if (!raw) return emptyState();
  try {
    const v = JSON.parse(raw) as Partial<AlertState>;
    if (!v || typeof v !== 'object' || typeof v.checks !== 'object' || v.checks === null) return emptyState();
    return { checks: v.checks, day: typeof v.day === 'string' ? v.day : '', sent: typeof v.sent === 'number' ? v.sent : 0 };
  } catch {
    return emptyState();
  }
}
