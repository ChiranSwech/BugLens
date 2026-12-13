export interface NetworkLogLike {
  id: string;
  method: string;
  url: string;
  status: number | null;
  statusText?: string | null;
  type?: string;
  duration: number | null;
  startTime: number;
  wallTime?: number;
  failed: boolean;
  errorText?: string;
  pageUrl?: string;
  pageTitle?: string;
}

export interface StepPageContextLike {
  actionType?: string;
  pageUrl?: string;
  toUrl?: string;
  pageTitle?: string;
  timestamp?: string;
}

export interface PageNetworkGroup<T extends NetworkLogLike = NetworkLogLike> {
  key: string;
  pageUrl: string;
  pageTitle: string;
  pageNumber: number;
  logs: T[];
  failedCount: number;
  slowCount: number;
  firstSeenTime: number;
}

export interface FormattedPageLabel {
  pathLabel: string;
  host: string;
  title: string;
  fullUrl: string;
}

const HTTP_URL_RE = /^https?:\/\//i;

export function isFailedNetworkLog(log: Pick<NetworkLogLike, 'failed' | 'status' | 'errorText'> | null | undefined): boolean {
  if (!log) return false;
  return Boolean(log.failed || (log.status !== null && log.status !== undefined && log.status >= 400) || log.errorText);
}

/**
 * Normalizes a page URL for grouping across requests from the same page/route.
 * Preserves pathname, query string, and non-empty hash routes (for SPAs).
 */
export function normalizePageUrl(rawUrl?: string | null): string {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed || !HTTP_URL_RE.test(trimmed)) return '';
  try {
    const parsed = new URL(trimmed);
    const hash = parsed.hash && parsed.hash !== '#' ? parsed.hash : '';
    const pathname = parsed.pathname.length > 1 && parsed.pathname.endsWith('/')
      ? parsed.pathname.slice(0, -1)
      : parsed.pathname;
    return `${parsed.origin}${pathname}${parsed.search}${hash}`;
  } catch {
    return trimmed;
  }
}

/**
 * Resolves the page URL a network request belongs to using explicit tag metadata
 * first, falling back to the chronologically nearest recorded step URL.
 */
export function resolveNetworkLogPageUrl(
  log: NetworkLogLike,
  events: readonly StepPageContextLike[] = []
): { pageUrl: string; pageTitle: string } {
  const direct = normalizePageUrl(log.pageUrl);
  if (direct) {
    let title = log.pageTitle?.trim() || '';
    if (!title) {
      const matchedEvent = events.find((ev) => normalizePageUrl(ev.toUrl || ev.pageUrl) === direct && ev.pageTitle);
      if (matchedEvent?.pageTitle) title = matchedEvent.pageTitle.trim();
    }
    return { pageUrl: direct, pageTitle: title };
  }

  const logWall = typeof log.wallTime === 'number' && Number.isFinite(log.wallTime) ? log.wallTime : null;
  let candidateUrl = '';
  let candidateTitle = '';

  if (logWall !== null) {
    let bestTs = -Infinity;
    for (const ev of events) {
      const evUrl = normalizePageUrl(ev.toUrl || ev.pageUrl);
      if (!evUrl) continue;
      const evTs = ev.timestamp ? Date.parse(ev.timestamp) : NaN;
      if (Number.isFinite(evTs) && evTs <= logWall + 500 && evTs >= bestTs) {
        bestTs = evTs;
        candidateUrl = evUrl;
        candidateTitle = ev.pageTitle?.trim() || '';
      }
    }
  }

  if (!candidateUrl) {
    for (const ev of events) {
      const evUrl = normalizePageUrl(ev.toUrl || ev.pageUrl);
      if (evUrl) {
        candidateUrl = evUrl;
        candidateTitle = ev.pageTitle?.trim() || '';
        break;
      }
    }
  }

  return { pageUrl: candidateUrl, pageTitle: candidateTitle };
}

export function formatPageGroupLabel(pageUrl: string, pageTitle = ''): FormattedPageLabel {
  if (!pageUrl) {
    return {
      pathLabel: 'Other / Unattributed Requests',
      host: '',
      title: pageTitle || '',
      fullUrl: '',
    };
  }
  try {
    const parsed = new URL(pageUrl);
    const hash = parsed.hash && parsed.hash !== '#' ? parsed.hash : '';
    const pathLabel = `${parsed.pathname}${parsed.search}${hash}` || '/';
    return {
      pathLabel,
      host: parsed.host,
      title: pageTitle,
      fullUrl: pageUrl,
    };
  } catch {
    return {
      pathLabel: pageUrl,
      host: '',
      title: pageTitle,
      fullUrl: pageUrl,
    };
  }
}

/**
 * Groups network logs by page URL in chronological order of first activity.
 */
export function groupNetworkLogsByPage<T extends NetworkLogLike>(
  logs: readonly T[],
  events: readonly StepPageContextLike[] = []
): PageNetworkGroup<T>[] {
  const groupsMap = new Map<string, Omit<PageNetworkGroup<T>, 'pageNumber'>>();

  for (const log of logs) {
    const { pageUrl, pageTitle } = resolveNetworkLogPageUrl(log, events);
    const key = pageUrl || '__unattributed__';
    const ts = typeof log.wallTime === 'number' && Number.isFinite(log.wallTime)
      ? log.wallTime
      : (typeof log.startTime === 'number' && Number.isFinite(log.startTime) ? log.startTime : 0);

    let group = groupsMap.get(key);
    if (!group) {
      group = {
        key,
        pageUrl,
        pageTitle,
        logs: [],
        failedCount: 0,
        slowCount: 0,
        firstSeenTime: ts,
      };
      groupsMap.set(key, group);
    } else if (!group.pageTitle && pageTitle) {
      group.pageTitle = pageTitle;
    }

    group.logs.push(log);
    if (isFailedNetworkLog(log)) group.failedCount += 1;
    if (typeof log.duration === 'number' && log.duration > 1000) group.slowCount += 1;
    if (ts > 0 && (group.firstSeenTime === 0 || ts < group.firstSeenTime)) {
      group.firstSeenTime = ts;
    }
  }

  return Array.from(groupsMap.values())
    .sort((a, b) => a.firstSeenTime - b.firstSeenTime)
    .map((group, index) => ({
      ...group,
      pageNumber: index + 1,
    }));
}
