export function escapeHtml(value: unknown): string {
  const str = value === null || value === undefined ? '' : String(value);
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizeExternalUrl(rawUrl: unknown): string {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    return parsed.href;
  } catch {
    return '';
  }
}

const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i;

export function sanitizeScreenshotUrl(rawUrl: unknown): string {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (SAFE_DATA_IMAGE_RE.test(trimmed)) {
    return trimmed.replace(/\s+/g, '');
  }
  return sanitizeExternalUrl(trimmed);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

/**
 * MV3-safe JSON download URI builder (service workers lack URL.createObjectURL).
 */
export function encodeJsonAsDataUrl(data: unknown): string {
  const json = JSON.stringify(data ?? null, null, 2);
  const bytes = new TextEncoder().encode(json);
  return `data:application/json;charset=utf-8;base64,${bytesToBase64(bytes)}`;
}

function decodeBase64UrlToUtf8(segment: string): string {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const paddedLength = normalized.length + ((4 - (normalized.length % 4)) % 4);
  const padded = normalized.padEnd(paddedLength, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

export function isJwtExpired(token: string, nowMs = Date.now(), skewMs = 30_000): boolean {
  if (typeof token !== 'string' || !token.trim()) return true;
  try {
    const parts = token.split('.');
    if (parts.length < 2 || !parts[1]) return true;
    const payload = JSON.parse(decodeBase64UrlToUtf8(parts[1])) as unknown;
    if (!payload || typeof payload !== 'object') return true;
    const exp = (payload as { exp?: unknown }).exp;
    if (exp === undefined) return false;
    if (typeof exp !== 'number' || !Number.isFinite(exp)) return true;
    return exp * 1000 < nowMs + skewMs;
  } catch {
    return true;
  }
}

export function isAllowedExtensionCallbackUrl(rawUrl: string, extensionId: string): boolean {
  if (typeof rawUrl !== 'string' || !rawUrl || typeof extensionId !== 'string' || !extensionId) {
    return false;
  }
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.searchParams.has('access_token')) return false;
    const expectedIdentityHost = `${extensionId.toLowerCase()}.chromiumapp.org`;
    const isIdentityCallback =
      parsed.protocol === 'https:' && parsed.hostname.toLowerCase() === expectedIdentityHost;
    const isExtensionPageCallback =
      parsed.protocol === 'chrome-extension:' && parsed.hostname.toLowerCase() === extensionId.toLowerCase();
    return isIdentityCallback || isExtensionPageCallback;
  } catch {
    return false;
  }
}

export interface ClickAnnotationInput {
  bitmapWidth: number;
  bitmapHeight: number;
  clickX: number;
  clickY: number;
  viewportWidth?: number | undefined;
  viewportHeight?: number | undefined;
  devicePixelRatio?: number | undefined;
  elementRect?:
    | {
        x: number;
        y: number;
        width: number;
        height: number;
        scrollX?: number | undefined;
        scrollY?: number | undefined;
        viewportX?: number | undefined;
        viewportY?: number | undefined;
      }
    | undefined;
}

export interface ScaledClickAnnotation {
  scale: number;
  clickX: number;
  clickY: number;
  rect: { x: number; y: number; width: number; height: number } | null;
}

export function computeScaledClickCoordinates(input: ClickAnnotationInput): ScaledClickAnnotation {
  const rawScaleX =
    input.viewportWidth && input.viewportWidth > 0
      ? input.bitmapWidth / input.viewportWidth
      : input.devicePixelRatio && input.devicePixelRatio > 0
        ? input.devicePixelRatio
        : 1;
  const rawScaleY =
    input.viewportHeight && input.viewportHeight > 0
      ? input.bitmapHeight / input.viewportHeight
      : rawScaleX;

  const scaleX = Number.isFinite(rawScaleX) && rawScaleX > 0 ? rawScaleX : 1;
  const scaleY = Number.isFinite(rawScaleY) && rawScaleY > 0 ? rawScaleY : scaleX;
  const scale = Math.max(0.5, (scaleX + scaleY) / 2);

  let rect: { x: number; y: number; width: number; height: number } | null = null;
  if (input.elementRect && input.elementRect.width > 0 && input.elementRect.height > 0) {
    const cssX =
      typeof input.elementRect.viewportX === 'number'
        ? input.elementRect.viewportX
        : input.elementRect.x - (input.elementRect.scrollX ?? 0);
    const cssY =
      typeof input.elementRect.viewportY === 'number'
        ? input.elementRect.viewportY
        : input.elementRect.y - (input.elementRect.scrollY ?? 0);
    rect = {
      x: cssX * scaleX,
      y: cssY * scaleY,
      width: input.elementRect.width * scaleX,
      height: input.elementRect.height * scaleY,
    };
  }

  return {
    scale,
    clickX: input.clickX * scaleX,
    clickY: input.clickY * scaleY,
    rect,
  };
}

/**
 * Escapes HTML entities in JSON first so keys/values cannot break out into HTML tags,
 * then applies syntax highlighting spans safely.
 */
export function highlightJsonToSafeHtml(value: unknown): string {
  const json = JSON.stringify(value ?? {}, null, 2) ?? '{}';
  const escaped = escapeHtml(json);
  return escaped.replace(
    /(&quot;(?:\\u[\da-fA-F]{4}|\\[^u]|[^\\&]|&(?!quot;))*&quot;(?:\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)/g,
    (match) => {
      if (match.startsWith('&quot;')) {
        if (match.endsWith(':')) {
          const keyPart = match.slice(0, -1);
          return `<span class="json-key">${keyPart}</span>:`;
        }
        return `<span class="json-string">${match}</span>`;
      }
      if (match === 'true' || match === 'false') {
        return `<span class="json-boolean">${match}</span>`;
      }
      if (match === 'null') {
        return `<span class="json-boolean">${match}</span>`;
      }
      return `<span class="json-number">${match}</span>`;
    }
  );
}
