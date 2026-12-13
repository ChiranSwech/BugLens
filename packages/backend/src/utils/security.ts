import { createHmac, timingSafeEqual } from 'crypto';
import { lookup } from 'dns/promises';
import net from 'net';

export function escapeHtml(value: unknown): string {
  const str = value === null || value === undefined ? '' : String(value);
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizeHttpUrl(rawUrl: unknown): string {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.href;
  } catch {
    return '';
  }
}

export function parseAllowedCorsOrigins(rawCors: string): string[] {
  if (!rawCors || rawCors.trim() === '*') return [];
  return rawCors
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0 && entry !== '*')
    .map((entry) => {
      const withScheme =
        entry.startsWith('http://') || entry.startsWith('https://') ? entry : `https://${entry}`;
      try {
        return new URL(withScheme).origin;
      } catch {
        return '';
      }
    })
    .filter(Boolean);
}

const CHROME_EXTENSION_ORIGIN_RE = /^chrome-extension:\/\/[a-p]{32}$/i;
const LOCALHOST_DEV_ORIGIN_RE = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/i;
const CHROMIUMAPP_HOST_RE = /^[a-p]{32}\.chromiumapp\.org$/i;

export function isAllowedCorsOrigin(
  originHeader: string | undefined,
  configCors: string,
  isProd: boolean
): boolean {
  if (!originHeader) return true;
  if (CHROME_EXTENSION_ORIGIN_RE.test(originHeader)) return true;
  if (!isProd && LOCALHOST_DEV_ORIGIN_RE.test(originHeader)) return true;

  const allowedOrigins = parseAllowedCorsOrigins(configCors);
  if (allowedOrigins.includes(originHeader)) return true;

  return false;
}

export function isAllowedOAuthRedirect(
  rawUrl: string,
  allowedWebOrigins: string[],
  isProd: boolean
): boolean {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username || parsed.password) return false;

    if (parsed.protocol === 'https:' && CHROMIUMAPP_HOST_RE.test(parsed.hostname)) {
      return true;
    }
    if (parsed.protocol === 'chrome-extension:' && /^[a-p]{32}$/i.test(parsed.hostname)) {
      return true;
    }
    if (!isProd && LOCALHOST_DEV_ORIGIN_RE.test(parsed.origin)) {
      return true;
    }
    if (parsed.origin === 'http://localhost:3000') {
      // Preserves local web dashboard default without accepting localhost:3000.evil.com
      return !isProd || allowedWebOrigins.includes(parsed.origin);
    }
    return allowedWebOrigins.includes(parsed.origin);
  } catch {
    return false;
  }
}

export interface OAuthStatePayload {
  r: string;
  n: string;
  exp: number;
}

export function signOAuthState(
  redirectUrl: string,
  nonce: string,
  secret: string,
  ttlMs = 10 * 60_000,
  nowMs = Date.now()
): string {
  const payload: OAuthStatePayload = {
    r: redirectUrl,
    n: nonce,
    exp: nowMs + ttlMs,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyOAuthState(
  token: string,
  secret: string,
  nowMs = Date.now()
): OAuthStatePayload | null {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [encoded, receivedSig] = parts;
  const expectedSig = createHmac('sha256', secret).update(encoded).digest('base64url');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  const receivedBuf = Buffer.from(receivedSig, 'utf8');
  if (expectedBuf.length !== receivedBuf.length || !timingSafeEqual(expectedBuf, receivedBuf)) {
    return null;
  }
  try {
    const decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as unknown;
    if (!decoded || typeof decoded !== 'object') return null;
    const obj = decoded as Partial<OAuthStatePayload>;
    if (typeof obj.r !== 'string' || typeof obj.n !== 'string' || typeof obj.exp !== 'number') {
      return null;
    }
    if (nowMs > obj.exp) return null;
    return { r: obj.r, n: obj.n, exp: obj.exp };
  } catch {
    return null;
  }
}

function ipv4ToInt(ip: string): number {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return 0;
  }
  return (((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0);
}

function isPrivateIpv4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  const first = (n >>> 24) & 0xff;
  const second = (n >>> 16) & 0xff;
  if (first === 0) return true; // 0.0.0.0/8
  if (first === 10) return true; // 10.0.0.0/8
  if (first === 100 && second >= 64 && second <= 127) return true; // 100.64.0.0/10 CGNAT
  if (first === 127) return true; // 127.0.0.0/8 loopback
  if (first === 169 && second === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (first === 172 && second >= 16 && second <= 31) return true; // 172.16.0.0/12
  if (first === 192 && second === 168) return true; // 192.168.0.0/16
  if (first === 192 && second === 0 && ((n >>> 8) & 0xff) === 0) return true; // 192.0.0.0/24
  if (first === 198 && (second === 18 || second === 19)) return true; // 198.18.0.0/15
  if (first >= 224) return true; // multicast/reserved
  return false;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const cleaned = ip.replace(/%.+$/, '').toLowerCase();
  const family = net.isIP(cleaned);
  if (family === 4) return isPrivateIpv4(cleaned);
  if (family !== 6) return true;

  if (cleaned === '::' || cleaned === '::1') return true;
  if (cleaned.startsWith('::ffff:')) {
    const v4Part = cleaned.slice('::ffff:'.length);
    if (net.isIPv4(v4Part)) return isPrivateIpv4(v4Part);
  }
  if (cleaned.startsWith('fc') || cleaned.startsWith('fd')) return true; // ULA fc00::/7
  if (cleaned.startsWith('fe8') || cleaned.startsWith('fe9') || cleaned.startsWith('fea') || cleaned.startsWith('feb')) {
    return true; // link-local fe80::/10
  }
  if (cleaned.startsWith('ff')) return true; // multicast
  return false;
}

export interface ExternalUrlValidationOptions {
  requireHttps?: boolean;
  allowedHosts?: string[];
  allowPrivateNetwork?: boolean;
}

export async function assertSafeExternalUrl(
  rawUrl: string,
  options: ExternalUrlValidationOptions = {}
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid external URL');
  }

  if (parsed.username || parsed.password) {
    throw new Error('External URL must not contain embedded credentials');
  }

  const allowedProtocols = options.requireHttps ? ['https:'] : ['https:', 'http:'];
  if (!allowedProtocols.includes(parsed.protocol)) {
    throw new Error(`Unsupported URL protocol: ${parsed.protocol}`);
  }

  const hostLower = parsed.hostname.toLowerCase();
  if (options.allowedHosts && options.allowedHosts.length > 0) {
    const matchesAllowed = options.allowedHosts.some(
      (allowed) => hostLower === allowed.toLowerCase() || hostLower.endsWith(`.${allowed.toLowerCase()}`)
    );
    if (!matchesAllowed) {
      throw new Error(`URL host "${hostLower}" is not in the permitted host list`);
    }
  }

  if (!options.allowPrivateNetwork) {
    if (hostLower === 'localhost' || hostLower.endsWith('.localhost') || hostLower.endsWith('.internal')) {
      throw new Error('Private or localhost targets are not permitted');
    }
    if (net.isIP(hostLower) !== 0) {
      if (isPrivateOrReservedIp(hostLower)) {
        throw new Error('Private or reserved IP targets are not permitted');
      }
      return parsed;
    }

    const resolved = await lookup(hostLower, { all: true, verbatim: true });
    if (!resolved.length) {
      throw new Error('Could not resolve external host');
    }
    for (const entry of resolved) {
      if (isPrivateOrReservedIp(entry.address)) {
        throw new Error('Resolved host points to a private or reserved IP address');
      }
    }
  }

  return parsed;
}
