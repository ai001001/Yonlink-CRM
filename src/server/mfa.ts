/**
 * 两步验证的基础算法：TOTP（RFC 6238，HMAC-SHA1、30 秒、6 位，与常见验证器 App 兼容）、Base32、
 * 密钥加密（AES-256-GCM，加密密钥只来自环境变量 MFA_ENCRYPTION_KEY，不入库）与恢复码。
 * Two-step verification primitives: TOTP (RFC 6238, HMAC-SHA1, 30 s, 6 digits, compatible with common authenticator
 * apps), Base32, secret encryption (AES-256-GCM; the key comes only from MFA_ENCRYPTION_KEY, never the database) and
 * recovery codes.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { ApiError } from './errors';

/** 时间步长（秒）/ time step (seconds) */
export const TOTP_STEP = 30;
/** 允许的时间偏差（前后各 1 步）/ allowed drift (one step either way) */
const DRIFT = 1;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** Base32 编码（无填充）/ Base32 encode (no padding) */
export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/** Base32 解码（忽略空格与大小写）/ Base32 decode (spaces and case ignored) */
export function base32Decode(text: string): Buffer {
  const clean = text.replace(/[\s=]/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) throw new Error('invalid base32');
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** 新密钥（160 位，Base32）/ a new secret (160 bits, Base32) */
export const newSecret = (): string => base32Encode(randomBytes(20));

/**
 * 某个时间步的验证码。
 * The code for a time step.
 */
export function totpAt(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const offset = mac[mac.length - 1]! & 15;
  const bin = ((mac[offset]! & 127) << 24) | (mac[offset + 1]! << 16) | (mac[offset + 2]! << 8) | mac[offset + 3]!;
  return String(bin % 1_000_000).padStart(6, '0');
}

/** 当前时间步 / the current time step */
export const currentStep = (now = Date.now()): number => Math.floor(now / 1000 / TOTP_STEP);

/**
 * 校验验证码：允许前后 1 步，且时间步必须大于上次使用的（同一验证码不能重复使用）。
 * Verify a code: one step of drift either way, and the step must be later than the last used one (no replay).
 * @returns 命中的时间步；不通过时为 null / the matched step, or null
 */
export function verifyTotp(secret: string, code: string, lastStep: number | null, now = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const step = currentStep(now);
  for (let d = -DRIFT; d <= DRIFT; d++) {
    const s = step + d;
    if (lastStep !== null && s <= lastStep) continue;
    if (timingSafeEqual(Buffer.from(totpAt(secret, s)), Buffer.from(code))) return s;
  }
  return null;
}

/**
 * 加密密钥（环境变量 MFA_ENCRYPTION_KEY，Base64 编码的 32 字节）；未配置时两步验证不可用。
 * The encryption key (MFA_ENCRYPTION_KEY, 32 bytes in Base64); two-step verification is unavailable without it.
 * @throws ApiError 503 未配置 / not configured
 */
function key(): Buffer {
  const raw = process.env.MFA_ENCRYPTION_KEY ?? '';
  const k = Buffer.from(raw, 'base64');
  if (k.length !== 32) throw new ApiError(503, 'NOT_CONFIGURED', 'Two-step verification is not configured', { mfa: ['not_configured'] });
  return k;
}

/** 是否已配置加密密钥 / whether the encryption key is configured */
export function mfaConfigured(): boolean {
  try {
    key();
    return true;
  } catch {
    return false;
  }
}

/** 加密密钥文本：iv.tag.密文（Base64）/ encrypt a secret: iv.tag.ciphertext (Base64) */
export function encryptSecret(secret: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const ct = Buffer.concat([c.update(secret, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), ct].map((b) => b.toString('base64')).join('.');
}

/** 解密密钥文本 / decrypt a secret */
export function decryptSecret(enc: string): string {
  const [iv, tag, ct] = enc.split('.').map((p) => Buffer.from(p, 'base64'));
  const d = createDecipheriv('aes-256-gcm', key(), iv!);
  d.setAuthTag(tag!);
  return Buffer.concat([d.update(ct!), d.final()]).toString('utf8');
}

/** 恢复码数量 / number of recovery codes */
export const RECOVERY_CODES = 10;

/** 新恢复码（xxxxx-xxxxx，小写字母与数字）/ new recovery codes (xxxxx-xxxxx, lowercase letters and digits) */
export function newRecoveryCodes(): string[] {
  return Array.from({ length: RECOVERY_CODES }, () => {
    const s = base32Encode(randomBytes(7)).slice(0, 10).toLowerCase();
    return `${s.slice(0, 5)}-${s.slice(5)}`;
  });
}

/** 恢复码哈希（忽略大小写、空格与连字符）/ recovery code hash (case, spaces and hyphens ignored) */
export const recoveryHash = (code: string): string => createHash('sha256').update(code.replace(/[\s-]/g, '').toLowerCase()).digest('hex');

/** 验证器 App 用的 otpauth 地址 / the otpauth URI for authenticator apps */
export function otpauthUrl(secret: string, account: string, issuer = 'Yonlink-CRM'): string {
  return `otpauth://totp/${encodeURIComponent(`${issuer}:${account}`)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${TOTP_STEP}`;
}
