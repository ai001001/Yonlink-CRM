/**
 * SMTP 发送（#64）：配置只来自服务器环境变量，不入库、不返回前端。
 * - SMTP_HOST、SMTP_FROM 必填；SMTP_PORT 默认按加密方式（starttls 587，tls 465，none 25）；
 * - SMTP_TLS：starttls（默认，必须升级为加密连接）、tls（直接加密连接）、none（不加密，只允许本机地址，如本机 Postfix）；
 * - SMTP_USER、SMTP_PASSWORD 可选。证书始终校验。
 * 发送错误归一化为错误码（不含收件人与 SMTP 原始响应），并区分可重试与永久失败。
 * SMTP sending (#64): config comes only from server env (never stored or returned). SMTP_HOST and SMTP_FROM are
 * required; SMTP_PORT defaults by mode (starttls 587, tls 465, none 25); SMTP_TLS is starttls (default, upgrade
 * required), tls (implicit TLS) or none (plain, local addresses only, e.g. a local Postfix); SMTP_USER/SMTP_PASSWORD
 * are optional. Certificates are always verified. Errors are normalized to codes (no recipient or raw SMTP response)
 * and classified as retryable or permanent.
 */
import nodemailer from 'nodemailer';

/** SMTP 配置 / SMTP configuration */
export interface SmtpConfig {
  host: string;
  port: number;
  mode: 'starttls' | 'tls' | 'none';
  user: string | null;
  password: string | null;
  from: string;
}

/** 本机地址 / local addresses */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
/** 发件人：地址，或“名称 <地址>” / sender: an address, or "Name <address>" */
const FROM = /^(?:[^<>\r\n]{1,100} <)?[^\s<>@]{1,64}@[^\s<>@]{1,190}>?$/;

/**
 * 读取 SMTP 配置；未配置或不合法时返回 null。
 * Read the SMTP configuration; null when unset or invalid.
 */
export function smtpConfig(env: Record<string, string | undefined> = process.env): SmtpConfig | null {
  const host = env.SMTP_HOST?.trim();
  const from = env.SMTP_FROM?.trim();
  if (!host || !from || !FROM.test(from) || from.includes('<') !== from.endsWith('>')) return null;
  const mode = (env.SMTP_TLS?.trim() || 'starttls') as SmtpConfig['mode'];
  if (!['starttls', 'tls', 'none'].includes(mode)) return null;
  // 不加密只允许本机中继 / plain SMTP only for a local relay
  if (mode === 'none' && !LOCAL_HOSTS.has(host.toLowerCase())) return null;
  const port = env.SMTP_PORT?.trim() ? Number(env.SMTP_PORT) : mode === 'tls' ? 465 : mode === 'none' ? 25 : 587;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const user = env.SMTP_USER?.trim() || null;
  const password = env.SMTP_PASSWORD ?? null;
  if (!!user !== !!password) return null;
  return { host, port, mode, user, password: user ? password : null, from };
}

/** 发件人地址（不含名称）/ the sender address without the display name */
export const fromAddress = (cfg: SmtpConfig) => (cfg.from.match(/<([^>]+)>$/)?.[1] ?? cfg.from).trim();

/** 待发送的邮件（解密后，只在内存中）/ a message to send (decrypted, in memory only) */
export interface OutgoingMail {
  to: string;
  replyTo: string | null;
  subject: string;
  text: string;
  messageId: string;
}

/** 发送失败（归一化）/ a normalized send failure */
export class SmtpSendError extends Error {
  constructor(
    public readonly code: string,
    public readonly retryable: boolean,
  ) {
    super(`SMTP send failed: ${code}`);
  }
}

/**
 * 发送一封纯文本邮件。
 * Send one plain-text email.
 * @throws SmtpSendError 归一化错误 / normalized error
 */
export async function sendMail(cfg: SmtpConfig, mail: OutgoingMail): Promise<void> {
  const transport = nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.mode === 'tls',
    requireTLS: cfg.mode === 'starttls',
    ignoreTLS: cfg.mode === 'none',
    auth: cfg.user ? { user: cfg.user, pass: cfg.password ?? '' } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
    tls: { rejectUnauthorized: true },
  });
  try {
    await transport.sendMail({ from: cfg.from, to: mail.to, replyTo: mail.replyTo ?? undefined, subject: mail.subject, text: mail.text, messageId: mail.messageId, disableFileAccess: true, disableUrlAccess: true });
  } catch (err) {
    throw classify(err);
  } finally {
    transport.close();
  }
}

/**
 * 把发送错误归一化：4xx 与网络、超时可重试；5xx 与认证失败为永久失败。
 * Normalize a send error: 4xx, network and timeouts are retryable; 5xx and auth failures are permanent.
 */
export function classify(err: unknown): SmtpSendError {
  const e = err as { responseCode?: number; code?: string };
  if (typeof e.responseCode === 'number') {
    if (e.code === 'EAUTH') return new SmtpSendError('smtp_auth', false);
    if (e.responseCode >= 500) return new SmtpSendError('smtp_5xx', false);
    if (e.responseCode >= 400) return new SmtpSendError('smtp_4xx', true);
  }
  if (e.code === 'EAUTH') return new SmtpSendError('smtp_auth', false);
  if (e.code === 'ETIMEDOUT') return new SmtpSendError('smtp_timeout', true);
  if (e.code === 'ECONNECTION' || e.code === 'ESOCKET' || e.code === 'EDNS') return new SmtpSendError('smtp_connection', true);
  if (e.code === 'ETLS') return new SmtpSendError('smtp_tls', true);
  return new SmtpSendError('smtp_error', true);
}
