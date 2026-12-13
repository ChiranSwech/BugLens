import React, { useMemo, useState } from 'react';
import { generateCurlCommand } from '../shared/bugExportBundle';
import {
  formatPageGroupLabel,
  groupNetworkLogsByPage,
  isFailedNetworkLog,
  type NetworkLogLike,
  type StepPageContextLike,
} from '../shared/networkGrouping';

export interface NetworkLogItem extends NetworkLogLike {
  type: string;
  requestHeaders?: Record<string, string>;
  responseHeaders?: Record<string, string>;
  requestBody?: string;
  responseBody?: string;
}

interface NetworkTabProps {
  networkLogs: NetworkLogItem[];
  events: StepPageContextLike[];
}

type NetworkViewMode = 'by-page' | 'all';

function statusClass(status?: number | null): string {
  if (!status) return 'unknown';
  if (status >= 500) return 'error';
  if (status >= 400) return 'warn';
  if (status >= 300) return 'info';
  return 'success';
}

function shortRequestUrl(url: string): string {
  return url.replace(/^https?:\/\/[^/]+/, '') || url;
}

export const NetworkTab: React.FC<NetworkTabProps> = ({ networkLogs, events }) => {
  const [netSearch, setNetSearch] = useState('');
  const [showFailedOnly, setShowFailedOnly] = useState(false);
  const [viewMode, setViewMode] = useState<NetworkViewMode>('by-page');
  const [selectedPageKey, setSelectedPageKey] = useState<string | null>(null);
  const [collapsedPages, setCollapsedPages] = useState<Record<string, boolean>>({});
  const [expandedNetId, setExpandedNetId] = useState<string | null>(null);
  const [copiedCurlId, setCopiedCurlId] = useState<string | null>(null);
  const [redactCurl, setRedactCurl] = useState(true);

  const filteredLogs = useMemo(() => {
    const q = netSearch.trim().toLowerCase();
    return (networkLogs || []).filter((log) => {
      if (!log) return false;
      if (showFailedOnly && !isFailedNetworkLog(log)) return false;
      if (q) {
        const hay = `${log.url} ${log.pageUrl || ''} ${log.pageTitle || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [networkLogs, netSearch, showFailedOnly]);

  const allGroups = useMemo(
    () => groupNetworkLogsByPage(filteredLogs, events),
    [filteredLogs, events]
  );

  // Page groups across unfiltered/search-matched logs for failure summary navigation
  const allSessionPageGroups = useMemo(
    () => groupNetworkLogsByPage(networkLogs || [], events),
    [networkLogs, events]
  );

  const failingPageGroups = useMemo(
    () => allSessionPageGroups.filter((g) => g.failedCount > 0),
    [allSessionPageGroups]
  );

  const activeSelectedPageKey =
    selectedPageKey && allGroups.some((g) => g.key === selectedPageKey)
      ? selectedPageKey
      : null;

  const visibleGroups = useMemo(
    () => (activeSelectedPageKey ? allGroups.filter((g) => g.key === activeSelectedPageKey) : allGroups),
    [allGroups, activeSelectedPageKey]
  );

  const flatLogs = useMemo(() => {
    if (!activeSelectedPageKey) return filteredLogs;
    const targetGroup = allGroups.find((g) => g.key === activeSelectedPageKey);
    return targetGroup ? targetGroup.logs : filteredLogs;
  }, [activeSelectedPageKey, allGroups, filteredLogs]);

  const togglePageCollapsed = (key: string) => {
    setCollapsedPages((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const setAllCollapsed = (collapsed: boolean) => {
    const next: Record<string, boolean> = {};
    for (const g of visibleGroups) next[g.key] = collapsed;
    setCollapsedPages(next);
  };

  const allCollapsed = visibleGroups.length > 0 && visibleGroups.every((g) => !!collapsedPages[g.key]);

  const renderNetworkTable = (logs: NetworkLogItem[], showPageHint = false) => (
    <table className="net-table">
      <thead>
        <tr>
          <th>Method</th>
          <th>URL</th>
          <th>Status</th>
          <th>Duration</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        {logs.map((log) => {
          const isExpanded = expandedNetId === log.id;
          const isSlow = typeof log.duration === 'number' && log.duration > 1000;
          const isFailed = isFailedNetworkLog(log);
          const pageInfo = showPageHint && log.pageUrl ? formatPageGroupLabel(log.pageUrl, log.pageTitle) : null;

          const copyCurl = (e: React.MouseEvent) => {
            e.stopPropagation();
            const curl = generateCurlCommand(log, { redactSensitive: redactCurl });
            navigator.clipboard.writeText(curl).then(() => {
              setCopiedCurlId(log.id);
              setTimeout(() => setCopiedCurlId((cur) => (cur === log.id ? null : cur)), 1600);
            }).catch(() => {});
          };

          return (
            <React.Fragment key={log.id}>
              <tr
                className={`net-row${isFailed ? ' failed' : ''}`}
                onClick={() => setExpandedNetId(isExpanded ? null : log.id)}
                title="Click to inspect headers, body & cURL"
              >
                <td>
                  <span className={`net-method ${log.method}`}>{log.method}</span>
                </td>
                <td>
                  <span className="net-url" title={log.url}>
                    {shortRequestUrl(log.url)}
                  </span>
                  {pageInfo && (
                    <span className="net-page-hint" title={pageInfo.fullUrl}>
                      {pageInfo.pathLabel}
                    </span>
                  )}
                </td>
                <td>
                  <span className={`net-status ${statusClass(log.status)}`}>
                    {log.failed
                      ? `✕ ${log.errorText ?? 'Failed'}`
                      : (log.status ?? '…')}
                  </span>
                </td>
                <td className="net-duration">
                  {log.duration ? `${Math.round(log.duration)}ms` : '…'}
                  {isSlow && <span className="net-slow-pill">SLOW</span>}
                </td>
                <td>
                  <button
                    type="button"
                    className="insp-mini-btn"
                    onClick={copyCurl}
                    title="Copy as cURL"
                  >
                    {copiedCurlId === log.id ? '✓' : 'cURL'}
                  </button>
                </td>
              </tr>
              {isExpanded && (
                <tr>
                  <td colSpan={5} style={{ padding: 0 }}>
                    <div className="net-detail-box">
                      <div className="insp-row" style={{ justifyContent: 'space-between' }}>
                        <span style={{ color: 'var(--text2)', wordBreak: 'break-all', fontSize: 10 }}>
                          {log.url}
                        </span>
                        <button type="button" className="insp-mini-btn" onClick={copyCurl}>
                          {copiedCurlId === log.id ? '✓ Copied cURL' : '📋 Copy as cURL'}
                        </button>
                      </div>
                      {log.pageUrl && (
                        <div style={{ fontSize: 10, color: 'var(--text3)', wordBreak: 'break-all' }}>
                          Page: <span style={{ color: 'var(--text2)' }}>{log.pageUrl}</span>
                        </div>
                      )}
                      {log.requestBody && (
                        <div>
                          <div className="form-label" style={{ fontSize: 9 }}>
                            Request Body
                          </div>
                          <pre className="insp-code" style={{ maxHeight: 100 }}>
                            {log.requestBody.slice(0, 2000)}
                          </pre>
                        </div>
                      )}
                      {log.responseBody && (
                        <div>
                          <div className="form-label" style={{ fontSize: 9 }}>
                            Response Body
                          </div>
                          <pre className="insp-code" style={{ maxHeight: 120 }}>
                            {log.responseBody.slice(0, 2000)}
                          </pre>
                        </div>
                      )}
                    </div>
                  </td>
                </tr>
              )}
            </React.Fragment>
          );
        })}
      </tbody>
    </table>
  );

  return (
    <div className="net-tab-root">
      <div className="net-toolbar">
        <input
          className="net-search"
          placeholder="Filter by request or page URL…"
          value={netSearch}
          onChange={(e) => setNetSearch(e.target.value)}
        />
        <button
          type="button"
          className={`net-filter${showFailedOnly ? ' active' : ''}`}
          onClick={() => setShowFailedOnly(!showFailedOnly)}
        >
          {showFailedOnly ? '✕ Errors only' : '⚠ Errors only'}
        </button>
        <label
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            fontSize: 10,
            color: 'var(--text3)',
            cursor: 'pointer',
          }}
          title="Mask Authorization & Cookie headers in Copy as cURL"
        >
          <input
            type="checkbox"
            checked={redactCurl}
            onChange={(e) => setRedactCurl(e.target.checked)}
          />
          Mask
        </label>
        <span className="net-count">{flatLogs.length} req</span>
      </div>

      {allSessionPageGroups.length > 0 && (
        <div className="net-subbar">
          <div className="net-view-toggle" role="tablist" aria-label="Network view mode">
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'by-page'}
              className={`net-view-btn${viewMode === 'by-page' ? ' active' : ''}`}
              onClick={() => setViewMode('by-page')}
            >
              By Page ({allGroups.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'all'}
              className={`net-view-btn${viewMode === 'all' ? ' active' : ''}`}
              onClick={() => setViewMode('all')}
            >
              All Requests
            </button>
          </div>

          {viewMode === 'by-page' && visibleGroups.length > 1 && (
            <button
              type="button"
              className="insp-mini-btn"
              onClick={() => setAllCollapsed(!allCollapsed)}
            >
              {allCollapsed ? 'Expand all' : 'Collapse all'}
            </button>
          )}
        </div>
      )}

      {/* Page-wise Failure Breakdown Bar */}
      {failingPageGroups.length > 0 && (
        <div className="net-fail-summary" id="net-page-failure-summary">
          <div className="net-fail-summary-title">
            <span>
              ⚠ Failing requests across <strong>{failingPageGroups.length}</strong>{' '}
              {failingPageGroups.length === 1 ? 'page' : 'pages'}
            </span>
            {activeSelectedPageKey && (
              <button
                type="button"
                className="insp-mini-btn"
                onClick={() => setSelectedPageKey(null)}
              >
                Show all pages
              </button>
            )}
          </div>
          <div className="net-fail-pills">
            {failingPageGroups.map((group) => {
              const label = formatPageGroupLabel(group.pageUrl, group.pageTitle);
              const isSelected = activeSelectedPageKey === group.key;
              return (
                <button
                  key={group.key}
                  type="button"
                  className={`net-fail-page-pill${isSelected ? ' active' : ''}`}
                  title={label.fullUrl || label.pathLabel}
                  onClick={() => {
                    setSelectedPageKey(isSelected ? null : group.key);
                    setCollapsedPages((prev) => ({ ...prev, [group.key]: false }));
                  }}
                >
                  <span>P{group.pageNumber}: {label.pathLabel}</span>
                  <span className="net-fail-pill-count">{group.failedCount} err</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {flatLogs.length === 0 ? (
        <div className="empty-state">
          <span className="empty-icon">🌐</span>
          {(networkLogs || []).length === 0
            ? 'No network requests captured yet.'
            : 'No requests match the active filters.'}
        </div>
      ) : viewMode === 'all' ? (
        renderNetworkTable(flatLogs, allSessionPageGroups.length > 1)
      ) : (
        <div className="net-pages-list">
          {visibleGroups.map((group) => {
            const isCollapsed = !!collapsedPages[group.key];
            const label = formatPageGroupLabel(group.pageUrl, group.pageTitle);
            return (
              <div
                key={group.key}
                className={`net-page-card${group.failedCount > 0 ? ' has-failures' : ''}`}
              >
                <button
                  type="button"
                  className="net-page-header"
                  onClick={() => togglePageCollapsed(group.key)}
                  aria-expanded={!isCollapsed}
                  title={label.fullUrl || label.pathLabel}
                >
                  <div className="net-page-title-wrap">
                    <span className="net-page-chevron" aria-hidden="true">
                      {isCollapsed ? '▸' : '▾'}
                    </span>
                    <span className="net-page-num">Page {group.pageNumber}</span>
                    <div className="net-page-url-stack">
                      <span className="net-page-path">{label.pathLabel}</span>
                      {(label.title || label.host) && (
                        <span className="net-page-sub">
                          {label.title ? `${label.title} · ` : ''}
                          {label.host}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="net-page-badges">
                    <span className="net-page-req-pill">{group.logs.length} req</span>
                    {group.failedCount > 0 ? (
                      <span className="net-page-fail-pill">⚠ {group.failedCount} failed</span>
                    ) : (
                      <span className="net-page-ok-pill">✓ OK</span>
                    )}
                  </div>
                </button>

                {!isCollapsed && (
                  <div className="net-page-body">
                    {renderNetworkTable(group.logs)}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
