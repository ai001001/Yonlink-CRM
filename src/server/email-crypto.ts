/**
 * 邮件 Outbox 载荷加密（ER 设计 §3.11.4）：AES-256-GCM，每次 96 位随机 nonce；附加认证数据绑定任务 ID、事件类型、组织与
 * 幂等键，密文不能挪用到其他行。密钥环只来自服务器环境变量，不入库：
 * - EMAIL_OUTBOX_KEYS：`键ID:Base64 的 32 字节密钥`，多个用逗号分隔（轮换期间保留旧密钥）；
 * - EMAIL_OUTBOX_ACTIVE_KEY_ID：新任务使用的键 ID。
 * 解密结果不得写入日志、异常或普通数据库字段。
 * Email outbox payload encryption (ER design §3.11.4): AES-256-GCM with a random 96-bit nonce per message; the AAD binds
 * the item id, event type, organization and idempotency key so ciphertexts cannot move between rows. The keyring
 * comes only from server env, never the database: EMAIL_OUTBOX_KEYS (`keyId:base64 32-byte key`, comma-separated; old
 * keys stay during rotation) and EMAIL_OUTBOX_ACTIVE_KEY_ID (the key for new items). Decrypted data must never reach
 * logs, errors or plain database columns.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/** 键 ID 格式 / key id format */
const KEY_ID = /^[A-Za-z0-9_-]{1,50}$/;

/** 密钥环 / keyring */
export interface Keyring {
  activeId: string;
  keys: Map<string, Buffer>;
}

/**
 * 读取密钥环；格式不对、密钥不是 32 字节或缺少活动密钥时返回 null。
 * Read the keyring; null when malformed, a key is not 32 bytes or the active key is missing.
 */
export function outboxKeyring(env: Record<string, string | undefined> = process.env): Keyring | null {
  const raw = env.EMAIL_OUTBOX_KEYS?.trim();
  const activeId = env.EMAIL_OUTBOX_ACTIVE_KEY_ID?.trim();
  if (!raw || !activeId) return null;
  const keys = new Map<string, Buffer>();
  for (const part of raw.split(',')) {
    const i = part.indexOf(':');
    if (i <= 0) return null;
    const id = part.slice(0, i).trim();
    const key = Buffer.from(part.slice(i + 1).trim(), 'base64');
    if (!KEY_ID.test(id) || key.length !== 32 || keys.has(id)) return null;
    keys.set(id, key);
  }
  return keys.has(activeId) ? { activeId, keys } : null;
}

/** 附加认证数据的内容 / what the AAD binds */
export interface OutboxBinding {
  id: string;
  eventType: string;
  organizationId: string;
  idempotencyKey: string;
}

const aad = (b: OutboxBinding) => Buffer.from(JSON.stringify([b.id, b.eventType, b.organizationId, b.idempotencyKey]), 'utf8');

/**
 * 用活动密钥加密载荷。
 * Encrypt a payload with the active key.
 */
export function encryptPayload(ring: Keyring, binding: OutboxBinding, payload: unknown): { ciphertext: Buffer; nonce: Buffer; keyId: string } {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', ring.keys.get(ring.activeId)!, nonce);
  cipher.setAAD(aad(binding));
  const body = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  return { ciphertext: Buffer.concat([body, cipher.getAuthTag()]), nonce, keyId: ring.activeId };
}

/** 密钥不可用或解密失败 / key unavailable or decryption failed */
export class KeyUnavailableError extends Error {
  constructor() {
    super('Outbox key unavailable');
  }
}

/**
 * 解密载荷；密钥缺失、密文被改或绑定不符时抛出 KeyUnavailableError（不含任何载荷内容）。
 * Decrypt a payload; throws KeyUnavailableError (with no payload content) when the key is missing, the ciphertext was
 * altered or the binding does not match.
 */
export function decryptPayload<T>(ring: Keyring | null, binding: OutboxBinding, sealed: { ciphertext: Uint8Array; nonce: Uint8Array; keyId: string }): T {
  const key = ring?.keys.get(sealed.keyId);
  if (!key || sealed.ciphertext.length < 17) throw new KeyUnavailableError();
  try {
    const data = Buffer.from(sealed.ciphertext);
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(sealed.nonce));
    decipher.setAAD(aad(binding));
    decipher.setAuthTag(data.subarray(data.length - 16));
    const plain = Buffer.concat([decipher.update(data.subarray(0, data.length - 16)), decipher.final()]);
    return JSON.parse(plain.toString('utf8')) as T;
  } catch {
    throw new KeyUnavailableError();
  }
}

/**
 * 脱敏邮箱（如 z***@example.com）。
 * Mask an email address (e.g. z***@example.com).
 */
export function maskEmail(email: string): string {
  const [local = '', domain = ''] = email.split('@');
  return `${local.slice(0, 1) || '*'}***@${domain || '***'}`.slice(0, 254);
}
