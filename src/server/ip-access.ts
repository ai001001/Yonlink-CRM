/**
 * IP 访问限制：取得可信的客户端 IP，校验并匹配允许的 IP 或网段（IPv4、IPv6，单个地址或 CIDR）。
 * 客户端 IP 取 X-Forwarded-For 中由可信反向代理追加的最右侧一项（TRUSTED_PROXY_HOPS，默认 1 层），
 * 客户端自带的最左侧值可以伪造，不使用；没有该头时取 X-Real-IP。
 * IP access restriction: the trusted client IP, and validation/matching of allowed IPs or ranges (IPv4, IPv6, single
 * addresses or CIDR). The client IP is the rightmost X-Forwarded-For entry appended by the trusted reverse proxy
 * (TRUSTED_PROXY_HOPS, default 1); the leftmost value can be forged by clients and is never used. X-Real-IP is the
 * fallback.
 */
import { BlockList, isIP } from 'node:net';

/** 每个组织最多条数（数据库约束同步）/ max entries per organization (mirrors a database check) */
export const MAX_ALLOWED_IPS = 50;

/** 去掉 IPv4 映射前缀 / strip the IPv4-mapped prefix */
const plain = (ip: string) => (ip.startsWith('::ffff:') && isIP(ip.slice(7)) === 4 ? ip.slice(7) : ip);

/**
 * 可信的客户端 IP；无法确定时为 null。
 * The trusted client IP; null when unknown.
 */
export function clientIp(req: Request): string | null {
  const hops = Math.max(1, Number(process.env.TRUSTED_PROXY_HOPS ?? 1) || 1);
  const chain = (req.headers.get('x-forwarded-for') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const candidate = chain.length ? chain[Math.max(0, chain.length - hops)] : req.headers.get('x-real-ip')?.trim();
  return candidate && isIP(plain(candidate)) ? plain(candidate) : null;
}

/**
 * 校验并规范化一条设置（IP 或 CIDR）；不合法时为 null。
 * Validate and normalise one entry (IP or CIDR); null when invalid.
 */
export function normalizeEntry(raw: string): string | null {
  const text = raw.trim();
  const [addr = '', prefix, extra] = text.split('/');
  if (extra !== undefined) return null;
  const ip = plain(addr);
  const v = isIP(ip);
  if (!v) return null;
  if (prefix === undefined) return ip;
  if (!/^\d{1,3}$/.test(prefix)) return null;
  const n = Number(prefix);
  if (n > (v === 4 ? 32 : 128)) return null;
  return `${ip}/${n}`;
}

/**
 * 是否允许：列表为空时不限制；IP 未知时不允许。
 * Whether allowed: an empty list is unrestricted; an unknown IP is refused.
 */
export function ipAllowed(list: readonly string[] | null | undefined, ip: string | null): boolean {
  if (!list?.length) return true;
  if (!ip) return false;
  const v = isIP(ip);
  if (!v) return false;
  const block = new BlockList();
  for (const entry of list) {
    const [addr = '', prefix] = entry.split('/');
    const type = isIP(addr) === 6 ? 'ipv6' : 'ipv4';
    try {
      if (prefix === undefined) block.addAddress(addr, type);
      else block.addSubnet(addr, Number(prefix), type);
    } catch {
      // 不合法的条目忽略（写入时已校验）/ invalid entries are ignored (validated on write)
    }
  }
  return block.check(ip, v === 6 ? 'ipv6' : 'ipv4');
}
