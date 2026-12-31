/**
 * 故障提醒 第一轮：功能测试（连续失败阈值、不重复提醒、恢复通知、24 小时再提醒、每日上限、状态解析）。
 * Ops alert round 1: functional tests (threshold, no repeats, recovery, 24h reminder, daily limit, state parsing).
 */
import { describe, expect, it } from 'vitest';
import { DAILY_LIMIT, decide, emptyState, parseState, type CheckResult } from '@/server/ops-alert';

const ok = (id: string): CheckResult => ({ id, label: id, ok: true, detail: '正常' });
const bad = (id: string): CheckResult => ({ id, label: id, ok: false, detail: '返回 502' });
const t = (min: number) => new Date(Date.UTC(2027, 0, 5, 1, 0) + min * 60_000);

describe('ops alert R1 decide', () => {
  it('第一次失败不提醒，连续第二次失败才提醒 / alert only after 2 consecutive failures', () => {
    const d1 = decide([bad('site')], emptyState(), t(0), 'crm');
    expect(d1.mails).toHaveLength(0);
    const d2 = decide([bad('site')], d1.state, t(5), 'crm');
    expect(d2.mails).toHaveLength(1);
    expect(d2.mails[0]?.subject).toBe('【故障】crm：site');
    expect(d2.mails[0]?.text).toContain('返回 502');
  });

  it('偶发一次失败后恢复，不发任何邮件 / a single blip sends nothing', () => {
    const d1 = decide([bad('site')], emptyState(), t(0), 'crm');
    const d2 = decide([ok('site')], d1.state, t(5), 'crm');
    expect(d2.mails).toHaveLength(0);
  });

  it('故障持续时不重复提醒，恢复时发一封恢复通知 / no repeats while down, one recovery notice', () => {
    let s = emptyState();
    const sent: string[] = [];
    for (let i = 0; i < 6; i++) {
      const d = decide([bad('site'), ok('disk')], s, t(i * 5), 'crm');
      sent.push(...d.mails.map((m) => m.subject));
      s = d.state;
    }
    const r = decide([ok('site'), ok('disk')], s, t(40), 'crm');
    expect(sent).toEqual(['【故障】crm：site']);
    expect(r.mails.map((m) => m.subject)).toEqual(['【已恢复】crm：site']);
    expect(decide([ok('site')], r.state, t(45), 'crm').mails).toHaveLength(0);
  });

  it('故障超过 24 小时再提醒一次 / remind again after 24 hours', () => {
    let s = decide([bad('backup')], emptyState(), t(0), 'crm').state;
    s = decide([bad('backup')], s, t(5), 'crm').state;
    expect(decide([bad('backup')], s, t(5 + 23 * 60), 'crm').mails).toHaveLength(0);
    expect(decide([bad('backup')], s, t(5 + 24 * 60), 'crm').mails).toHaveLength(1);
  });

  it('同时多项故障合并为一封 / several failures share one mail', () => {
    const s = decide([bad('a'), bad('b')], emptyState(), t(0), 'crm').state;
    const d = decide([bad('a'), bad('b')], s, t(5), 'crm');
    expect(d.mails).toHaveLength(1);
    expect(d.mails[0]?.subject).toBe('【故障】crm：a、b');
  });

  it('每天最多发送上限封数，超出的下次（次日）再发 / daily limit, suppressed alerts retry later', () => {
    const full = { checks: { x: { fails: 1, alertedAt: null } }, day: '2027-01-05', sent: DAILY_LIMIT };
    const d = decide([bad('x')], full, t(0), 'crm');
    expect(d.mails).toHaveLength(0);
    expect(d.suppressed).toBe(1);
    expect(d.state.checks.x?.alertedAt).toBeNull();
    const next = decide([bad('x')], d.state, new Date(Date.UTC(2027, 0, 6, 0, 1)), 'crm');
    expect(next.mails).toHaveLength(1);
    expect(next.state.sent).toBe(1);
  });

  it('不修改传入的状态 / input state is not mutated', () => {
    const prev = { checks: { site: { fails: 1, alertedAt: null } }, day: '2027-01-05', sent: 0 };
    const copy = structuredClone(prev);
    decide([bad('site')], prev, t(0), 'crm');
    expect(prev).toEqual(copy);
  });

  it('状态文件缺失或损坏时按空状态处理 / missing or corrupt state means empty', () => {
    expect(parseState(null)).toEqual(emptyState());
    expect(parseState('{坏的')).toEqual(emptyState());
    expect(parseState('{"checks":null}')).toEqual(emptyState());
    expect(parseState('{"checks":{"a":{"fails":1,"alertedAt":null}},"day":"2027-01-05","sent":3}').sent).toBe(3);
  });
});
