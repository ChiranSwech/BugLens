/**
 * BugLens — Bug Bundle Exporter (cURL, HAR 1.2, Markdown, and PKZIP)
 *
 * Pure TypeScript, zero third-party dependencies.
 * Works identically in Extension UI (Blob downloads) and Node.js unit tests.
 */

import type {
  ConsoleLogInput,
  NetworkLogInput,
  RecordedStepInput,
  TestFramework,
  TestLanguage,
} from './testCodeGen';
import { generateBugReproTest } from './testCodeGen';

export interface FullNetworkLog extends NetworkLogInput {
  wallTime?: number;
  requestHeaders?: Record<string, string>;
  responseHeaders?: Record<string, string>;
  requestBody?: string;
  responseBody?: string;
}

const SENSITIVE_HEADER_RE = /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|x-csrf-token)$/i;

function shellSingleQuote(value: string): string {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function redactHeaderValue(name: string, value: string, redact: boolean): string {
  if (!redact) return value;
  if (SENSITIVE_HEADER_RE.test(name.trim())) {
    if (/^bearer\s+/i.test(value)) return 'Bearer [REDACTED]';
    return '[REDACTED]';
  }
  return value;
}

// ─── cURL Export ──────────────────────────────────────────────────────────────

export function generateCurlCommand(
  log: FullNetworkLog,
  options: { redactSensitive?: boolean } = {}
): string {
  const redact = options.redactSensitive ?? true;
  const method = (log.method || 'GET').toUpperCase();
  const parts: string[] = [`curl -X ${method} ${shellSingleQuote(log.url)}`];

  const reqHeaders = log.requestHeaders ?? {};
  for (const [rawKey, rawVal] of Object.entries(reqHeaders)) {
    const key = rawKey.trim();
    if (!key || key.startsWith(':') || /^content-length$/i.test(key) || /^host$/i.test(key)) {
      continue;
    }
    const safeVal = redactHeaderValue(key, String(rawVal ?? ''), redact);
    parts.push(`  -H ${shellSingleQuote(`${key}: ${safeVal}`)}`);
  }

  if (log.requestBody && !['GET', 'HEAD'].includes(method)) {
    parts.push(`  --data-raw ${shellSingleQuote(log.requestBody)}`);
  }

  return parts.join(' \\\n');
}

// ─── HAR 1.2 Export ───────────────────────────────────────────────────────────

function toValidIsoTimestamp(wallTimeMs?: number, monotonicStartMs?: number, fallbackIso?: string): string {
  if (typeof wallTimeMs === 'number' && Number.isFinite(wallTimeMs) && wallTimeMs > 1_000_000_000_000) {
    return new Date(wallTimeMs).toISOString();
  }
  if (typeof monotonicStartMs === 'number' && Number.isFinite(monotonicStartMs) && monotonicStartMs > 1_000_000_000_000) {
    return new Date(monotonicStartMs).toISOString();
  }
  return fallbackIso || new Date().toISOString();
}

function parseQueryString(urlStr: string): Array<{ name: string; value: string }> {
  try {
    const u = new URL(urlStr);
    const out: Array<{ name: string; value: string }> = [];
    u.searchParams.forEach((value, name) => {
      out.push({ name, value });
    });
    return out;
  } catch {
    return [];
  }
}

function headersRecordToHar(
  headers: Record<string, string> | undefined,
  redact: boolean
): Array<{ name: string; value: string }> {
  if (!headers) return [];
  return Object.entries(headers)
    .filter(([k]) => !k.startsWith(':'))
    .map(([name, value]) => ({
      name,
      value: redactHeaderValue(name, String(value ?? ''), redact),
    }));
}

function findHeader(headers: Record<string, string> | undefined, target: string): string | undefined {
  if (!headers) return undefined;
  const lower = target.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

export interface HarArchive {
  log: {
    version: '1.2';
    creator: { name: string; version: string };
    pages: Array<{
      startedDateTime: string;
      id: string;
      title: string;
      pageTimings: { onContentLoad: number; onLoad: number };
    }>;
    entries: Array<Record<string, unknown>>;
  };
}

export function buildHarArchive(
  logs: FullNetworkLog[],
  meta: {
    title?: string;
    pageUrl?: string;
    redactSensitive?: boolean;
    startedAt?: string;
  } = {}
): HarArchive {
  const redact = meta.redactSensitive ?? true;
  const pageId = 'page_1';
  const fallbackIso = meta.startedAt || new Date().toISOString();

  const entries = (logs || []).map((entry) => {
    const timeMs = typeof entry.duration === 'number' && entry.duration >= 0 ? Math.round(entry.duration) : 0;
    const reqHeaders = headersRecordToHar(entry.requestHeaders, redact);
    const resHeaders = headersRecordToHar(entry.responseHeaders, redact);
    const reqContentType = findHeader(entry.requestHeaders, 'content-type') || 'application/octet-stream';
    const resContentType = findHeader(entry.responseHeaders, 'content-type') || 'application/octet-stream';
    const reqBody = entry.requestBody ?? '';
    const resBody = entry.responseBody ?? '';

    return {
      pageref: pageId,
      startedDateTime: toValidIsoTimestamp(entry.wallTime, entry.startTime, fallbackIso),
      time: timeMs,
      request: {
        method: (entry.method || 'GET').toUpperCase(),
        url: entry.url,
        httpVersion: 'HTTP/1.1',
        cookies: [],
        headers: reqHeaders,
        queryString: parseQueryString(entry.url),
        ...(reqBody
          ? {
              postData: {
                mimeType: reqContentType,
                text: reqBody,
              },
            }
          : {}),
        headersSize: -1,
        bodySize: reqBody ? reqBody.length : 0,
      },
      response: {
        status: entry.status ?? 0,
        statusText: entry.statusText || (entry.failed ? entry.errorText || 'Failed' : 'OK'),
        httpVersion: 'HTTP/1.1',
        cookies: [],
        headers: resHeaders,
        content: {
          size: resBody.length,
          mimeType: resContentType,
          ...(resBody ? { text: resBody } : {}),
        },
        redirectURL: '',
        headersSize: -1,
        bodySize: resBody.length,
      },
      cache: {},
      timings: {
        blocked: -1,
        dns: -1,
        connect: -1,
        send: 0,
        wait: timeMs,
        receive: 0,
        ssl: -1,
      },
      ...(entry.failed && entry.errorText ? { _error: entry.errorText } : {}),
    };
  });

  return {
    log: {
      version: '1.2',
      creator: { name: 'BugLens', version: '2.0.3' },
      pages: [
        {
          startedDateTime: fallbackIso,
          id: pageId,
          title: meta.title || meta.pageUrl || 'BugLens Recording',
          pageTimings: { onContentLoad: -1, onLoad: -1 },
        },
      ],
      entries,
    },
  };
}

// ─── Pure TypeScript PKZIP Builder ────────────────────────────────────────────

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function deflateRawIfSupported(data: Uint8Array): Promise<{ method: number; payload: Uint8Array }> {
  if (typeof CompressionStream === 'function' && data.length > 64) {
    try {
      const cs = new CompressionStream('deflate-raw');
      const writer = cs.writable.getWriter();
      const copy = new Uint8Array(data.byteLength);
      copy.set(data);
      const writePromise = writer.write(copy).then(() => writer.close());
      const compressedBuf = await new Response(cs.readable).arrayBuffer();
      await writePromise;
      const deflated = new Uint8Array(compressedBuf);
      if (deflated.length < data.length) {
        return { method: 8, payload: deflated };
      }
    } catch {
      /* fallback to STORE */
    }
  }
  return { method: 0, payload: data };
}

function toDosTimeDate(d: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, d.getFullYear()) - 1980;
  const month = d.getMonth() + 1;
  const day = d.getDate();
  const hours = d.getHours();
  const mins = d.getMinutes();
  const secs = Math.floor(d.getSeconds() / 2);
  return {
    dosTime: ((hours & 0x1f) << 11) | ((mins & 0x3f) << 5) | (secs & 0x1f),
    dosDate: ((year & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f),
  };
}

export interface ZipInputEntry {
  name: string;
  content: string | Uint8Array;
}

export async function buildZipArchive(entries: ZipInputEntry[]): Promise<Uint8Array> {
  const encoder = new TextEncoder();
  const now = new Date();
  const { dosTime, dosDate } = toDosTimeDate(now);

  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name.replace(/^\/+/, ''));
    const rawBytes = typeof entry.content === 'string' ? encoder.encode(entry.content) : entry.content;
    const crc = crc32(rawBytes);
    const { method, payload } = await deflateRawIfSupported(rawBytes);

    // Local file header (30 bytes + filename)
    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true); // version needed: 2.0
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, method, true);
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, payload.length, true);
    lv.setUint32(22, rawBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    // Central directory header (46 bytes + filename)
    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, method, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, payload.length, true);
    cv.setUint32(24, rawBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    localParts.push(localHeader, payload);
    centralParts.push(centralHeader);
    offset += localHeader.length + payload.length;
  }

  const centralSize = centralParts.reduce((acc, p) => acc + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalLength = offset + centralSize + eocd.length;
  const archive = new Uint8Array(totalLength);
  let cursor = 0;
  for (const part of localParts) {
    archive.set(part, cursor);
    cursor += part.length;
  }
  for (const part of centralParts) {
    archive.set(part, cursor);
    cursor += part.length;
  }
  archive.set(eocd, cursor);
  return archive;
}

// ─── Bug Bundle Export (.zip) ─────────────────────────────────────────────────

function dataUrlToBytes(dataUrl: string): { ext: string; bytes: Uint8Array } | null {
  const m = /^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/i.exec(dataUrl);
  if (!m) return null;
  const ext = m[1]!.toLowerCase() === 'jpeg' ? 'jpg' : m[1]!.toLowerCase();
  const binStr = atob(m[2]!);
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) {
    bytes[i] = binStr.charCodeAt(i);
  }
  return { ext, bytes };
}

export function buildBugMarkdown(params: {
  title: string;
  severity: string;
  bugUrl?: string;
  description?: string;
  expectedResult?: string;
  actualResult?: string;
  steps: RecordedStepInput[];
  networkLogs: FullNetworkLog[];
  consoleLogs: ConsoleLogInput[];
}): string {
  const failedNet = params.networkLogs.filter((n) => n.failed || (n.status !== null && n.status >= 400));
  const errCons = params.consoleLogs.filter((c) => c.type === 'error' || c.type === 'exception');

  const lines: string[] = [
    `# [${params.severity}] ${params.title || 'Recorded Bug Report'}`,
    '',
    params.bugUrl ? `- **URL:** ${params.bugUrl}` : '',
    `- **Steps Recorded:** ${params.steps.length}`,
    `- **Failed Network Calls:** ${failedNet.length}`,
    `- **Console Errors:** ${errCons.length}`,
    '',
    ...(params.description ? ['## Summary', params.description, ''] : []),
    ...(params.expectedResult ? ['## Expected Result', params.expectedResult, ''] : []),
    ...(params.actualResult ? ['## Actual Result', params.actualResult, ''] : []),
    '## Reproduction Steps',
    ...params.steps.map((s, idx) => {
      const val = s.valueMasked ? ` (\`${s.valueMasked}\`)` : '';
      const sel = s.cssSelector ? ` — \`${s.cssSelector}\`` : '';
      return `${idx + 1}. **${s.actionType}** on "${s.elementLabel || 'element'}"${val}${sel}`;
    }),
    '',
  ];

  if (failedNet.length > 0) {
    lines.push('## Failed Network Requests');
    for (const n of failedNet) {
      lines.push(`- \`${n.method} ${n.url}\` -> **${n.status ?? 'Failed'}** (${n.errorText || 'HTTP Error'})`);
    }
    lines.push('');
  }

  if (errCons.length > 0) {
    lines.push('## Console Errors');
    for (const c of errCons) {
      lines.push(`- \`[${c.type.toUpperCase()}]\` ${c.text}`);
    }
    lines.push('');
  }

  return lines.filter((l) => l !== undefined).join('\n');
}

export async function createBugExportBundle(params: {
  title: string;
  severity: string;
  bugUrl?: string;
  description?: string;
  expectedResult?: string;
  actualResult?: string;
  htmlReport: string;
  steps: RecordedStepInput[];
  screenshots: Record<number, string>;
  networkLogs: FullNetworkLog[];
  consoleLogs: ConsoleLogInput[];
  framework?: TestFramework;
  language?: TestLanguage;
  redactSensitive?: boolean;
}): Promise<{ zipBytes: Uint8Array; reproFilename: string }> {
  const redact = params.redactSensitive ?? true;
  const fw = params.framework ?? 'playwright';
  const lang = params.language ?? 'ts';

  const har = buildHarArchive(params.networkLogs, {
    title: params.title,
    ...(params.bugUrl !== undefined ? { pageUrl: params.bugUrl } : {}),
    redactSensitive: redact,
  });

  const repro = generateBugReproTest(params.steps, {
    framework: fw,
    language: lang,
    mode: 'single-file',
    title: params.title || 'Reproduce recorded bug',
    ...(params.bugUrl !== undefined ? { bugUrl: params.bugUrl } : {}),
    ...(params.expectedResult !== undefined ? { expectedResult: params.expectedResult } : {}),
    ...(params.actualResult !== undefined ? { actualResult: params.actualResult } : {}),
    networkLogs: params.networkLogs,
    consoleLogs: params.consoleLogs,
  });

  const md = buildBugMarkdown({
    title: params.title,
    severity: params.severity,
    ...(params.bugUrl !== undefined ? { bugUrl: params.bugUrl } : {}),
    ...(params.description !== undefined ? { description: params.description } : {}),
    ...(params.expectedResult !== undefined ? { expectedResult: params.expectedResult } : {}),
    ...(params.actualResult !== undefined ? { actualResult: params.actualResult } : {}),
    steps: params.steps,
    networkLogs: params.networkLogs,
    consoleLogs: params.consoleLogs,
  });

  const entries: ZipInputEntry[] = [
    { name: 'bug-report.html', content: params.htmlReport },
    { name: 'bug-report.md', content: md },
    { name: 'steps.json', content: JSON.stringify(params.steps, null, 2) },
    { name: 'network.har', content: JSON.stringify(har, null, 2) },
    { name: 'console-logs.json', content: JSON.stringify(params.consoleLogs ?? [], null, 2) },
    { name: `repro-test/${repro.filename}`, content: repro.code },
  ];

  for (const [idxStr, dataUrl] of Object.entries(params.screenshots ?? {})) {
    const decoded = dataUrlToBytes(dataUrl);
    if (decoded) {
      entries.push({
        name: `screenshots/step-${Number(idxStr) + 1}.${decoded.ext}`,
        content: decoded.bytes,
      });
    }
  }

  const zipBytes = await buildZipArchive(entries);
  return { zipBytes, reproFilename: repro.filename };
}
