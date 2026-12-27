/**
 * 公司是否可用：被平台停用，或已过到期时间（试用期结束未续期）时不可用。登录、会话、API 密钥与客户门户共用这一判断。
 * Whether a company is usable: not when disabled by the platform or past its expiry (a trial not extended). Shared
 * by sign-in, sessions, API keys and the customer portal.
 */

/** 不可用的原因 / why a company is not usable */
export type OrgBlock = 'disabled' | 'expired';

/**
 * @returns 不可用的原因；可用时为 null / the reason it is not usable; null when usable
 */
export function orgBlock(org: { disabledAt: Date | null; expiresAt: Date | null }, now: number = Date.now()): OrgBlock | null {
  if (org.disabledAt) return 'disabled';
  if (org.expiresAt && org.expiresAt.getTime() <= now) return 'expired';
  return null;
}
