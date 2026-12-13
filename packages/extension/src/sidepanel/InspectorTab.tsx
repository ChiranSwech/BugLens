import React, { useEffect, useMemo, useState } from 'react';
import {
  formatLocatorExpr,
  generateElementsCsv,
  generatePageObject,
  generateScreenTest,
  generateSingleElementTest,
  getActiveLocator,
  normalizeLanguage,
  type ElementAction,
  type InspectedElement,
  type LocatorConfidence,
  type TestFramework,
  type TestLanguage,
} from '../shared/testCodeGen';

interface InspectorTabProps {
  onError?: (msg: string) => void;
}

const ACTION_OPTIONS: Array<{ value: ElementAction; label: string }> = [
  { value: 'click', label: 'Click' },
  { value: 'fill', label: 'Fill / Type' },
  { value: 'select', label: 'Select option' },
  { value: 'check', label: 'Check' },
  { value: 'uncheck', label: 'Uncheck' },
  { value: 'hover', label: 'Hover' },
  { value: 'upload', label: 'Upload file' },
  { value: 'assert_visible', label: 'Assert visible' },
];

const CONF_COLORS: Record<string, { bg: string; color: string; label: string }> = {
  unique: { bg: 'rgba(16,185,129,0.16)', color: '#34d399', label: 'Unique' },
  context: { bg: 'rgba(245,158,11,0.16)', color: '#fbbf24', label: 'Needs context' },
  fragile: { bg: 'rgba(239,68,68,0.16)', color: '#f87171', label: 'Fragile' },
  guessed: { bg: 'rgba(148,163,184,0.16)', color: '#cbd5e1', label: 'Guessed' },
};

type ConfidenceFilter = 'all' | 'unique' | 'context' | 'fragile' | 'selected';

function triggerDownload(content: string, filename: string, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  chrome.downloads.download({ url, filename, saveAs: true }, () => {
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  });
}

export const InspectorTab: React.FC<InspectorTabProps> = ({ onError }) => {
  const [mode, setMode] = useState<'pick' | 'findall'>('pick');
  const [isInspecting, setIsInspecting] = useState(false);
  const [isFrozen, setIsFrozen] = useState(false);
  const [framework, setFramework] = useState<TestFramework>('playwright');
  const [language, setLanguage] = useState<TestLanguage>('ts');
  const [statusError, setStatusError] = useState<string | null>(null);

  // Pick One state
  const [picked, setPicked] = useState<InspectedElement | null>(null);
  const [selectedLocIdx, setSelectedLocIdx] = useState<number>(0);
  const [action, setAction] = useState<ElementAction>('click');
  const [actionValue, setActionValue] = useState<string>('');
  const [verifyState, setVerifyState] = useState<Record<string, { count: number; visible: number; error?: string }>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Find All state
  const [scannedElements, setScannedElements] = useState<InspectedElement[]>([]);
  const [isScanning, setIsScanning] = useState(false);
  const [scanUrl, setScanUrl] = useState<string>('');
  const [disabledIds, setDisabledIds] = useState<Set<string>>(new Set());
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
  const [searchQuery, setSearchQuery] = useState('');
  const [confFilter, setConfFilter] = useState<ConfidenceFilter>('all');
  const [findAllSubView, setFindAllSubView] = useState<'elements' | 'code'>('elements');
  const [className, setClassName] = useState('ScreenPage');
  const [findAllPreviewKind, setFindAllPreviewKind] = useState<'pom' | 'screen' | 'csv'>('pom');

  const effectiveLang = normalizeLanguage(framework, language);

  useEffect(() => {
    chrome.storage.local.get(['buglens_last_inspected'], (res) => {
      if (res.buglens_last_inspected) {
        const el = res.buglens_last_inspected as InspectedElement;
        setPicked(el);
        setSelectedLocIdx(el.recommendedIndex ?? 0);
        setAction(el.suggestedAction ?? 'click');
        setActionValue(el.sampleValue ?? '');
      }
    });

    chrome.runtime.sendMessage({ type: 'GET_INSPECTOR_STATE' }, (res) => {
      if (res && !res.error) {
        setIsInspecting(!!res.inspecting);
        setIsFrozen(!!res.frozen);
      }
    });

    const listener = (msg: any) => {
      if (msg?.type === 'ELEMENT_PICKED' && msg.payload) {
        const el = msg.payload as InspectedElement;
        setPicked(el);
        setSelectedLocIdx(el.recommendedIndex ?? 0);
        setAction(el.suggestedAction ?? 'click');
        setActionValue(el.sampleValue ?? '');
        setMode('pick');
        setStatusError(null);
      }
      if (msg?.type === 'INSPECTOR_STATE_CHANGED' && msg.payload) {
        setIsInspecting(!!msg.payload.inspecting);
        setIsFrozen(!!msg.payload.frozen);
      }
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, []);

  const reportErr = (msg: string) => {
    setStatusError(msg);
    onError?.(msg);
  };

  const togglePicker = async () => {
    setStatusError(null);
    const msgType = isInspecting ? 'STOP_ELEMENT_PICKER' : 'START_ELEMENT_PICKER';
    const res = await chrome.runtime.sendMessage({ type: msgType });
    if (res?.error) {
      reportErr(res.error);
      return;
    }
    setIsInspecting(!!res?.inspecting);
    setIsFrozen(!!res?.frozen);
  };

  const toggleFreeze = async () => {
    setStatusError(null);
    const res = await chrome.runtime.sendMessage({ type: 'TOGGLE_INSPECTOR_FREEZE' });
    if (res?.error) {
      reportErr(res.error);
      return;
    }
    setIsInspecting(!!res?.inspecting);
    setIsFrozen(!!res?.frozen);
  };

  const runScanAll = async () => {
    setIsScanning(true);
    setStatusError(null);
    try {
      const res = await chrome.runtime.sendMessage({ type: 'SCAN_PAGE_ELEMENTS' });
      if (res?.error) {
        reportErr(res.error);
        return;
      }
      const list = (res?.elements as InspectedElement[]) || [];
      setScannedElements(list);
      setScanUrl(res?.url || '');
      setDisabledIds(new Set());
      setSearchQuery('');
      setConfFilter('all');
      setFindAllSubView('elements');

      // On large pages (>20 elements), keep only the first group expanded by default so the UI stays clean
      const groupNames = Array.from(new Set(list.map((e) => e.group)));
      if (list.length > 20 && groupNames.length > 1) {
        setCollapsedGroups(new Set(groupNames.slice(1)));
      } else {
        setCollapsedGroups(new Set());
      }
      setMode('findall');
    } catch (err: any) {
      reportErr(err?.message || 'Failed to scan page elements.');
    } finally {
      setIsScanning(false);
    }
  };

  const verifyLocator = async (el: InspectedElement, locIdx = 0) => {
    setStatusError(null);
    const loc = getActiveLocator(el, locIdx);
    const res = await chrome.runtime.sendMessage({
      type: 'VERIFY_ELEMENT_LOCATOR',
      payload: {
        strategy: loc.strategy,
        selector: loc.selector,
        frameChain: el.frameChain,
        shadowChain: el.shadowChain,
        rowAnchor: el.rowAnchor,
      },
    });
    if (res?.error) {
      setVerifyState((prev) => ({ ...prev, [el.id]: { count: 0, visible: 0, error: res.error } }));
      return;
    }
    setVerifyState((prev) => ({
      ...prev,
      [el.id]: { count: res?.matchCount ?? 0, visible: res?.visibleCount ?? 0 },
    }));
  };

  const copyText = (key: string, text: string) => {
    navigator.clipboard.writeText(text).then(() => {
      setCopiedId(key);
      setTimeout(() => setCopiedId((cur) => (cur === key ? null : cur)), 1600);
    }).catch(() => {});
  };

  const singleGenerated = useMemo(() => {
    if (!picked) return null;
    return generateSingleElementTest(picked, {
      framework,
      language: effectiveLang,
      action,
      value: actionValue,
      locatorIndex: selectedLocIdx,
    });
  }, [picked, framework, effectiveLang, action, actionValue, selectedLocIdx]);

  const selectedScanElements = useMemo(
    () => scannedElements.filter((el) => !disabledIds.has(el.id)),
    [scannedElements, disabledIds]
  );

  const confidenceStats = useMemo(() => {
    const stats = { unique: 0, context: 0, fragile: 0, guessed: 0 };
    for (const el of scannedElements) {
      const c = getActiveLocator(el).confidence;
      stats[c] = (stats[c] ?? 0) + 1;
    }
    return stats;
  }, [scannedElements]);

  const filteredScanElements = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return scannedElements.filter((el) => {
      const conf: LocatorConfidence = getActiveLocator(el).confidence;
      if (confFilter === 'selected' && disabledIds.has(el.id)) return false;
      if (confFilter === 'unique' && conf !== 'unique') return false;
      if (confFilter === 'context' && conf !== 'context') return false;
      if (confFilter === 'fragile' && conf !== 'fragile' && conf !== 'guessed') return false;

      if (!q) return true;
      const expr = formatLocatorExpr(el, framework, effectiveLang).toLowerCase();
      return (
        el.name.toLowerCase().includes(q) ||
        el.group.toLowerCase().includes(q) ||
        el.tagName.toLowerCase().includes(q) ||
        expr.includes(q) ||
        (el.testId?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [scannedElements, searchQuery, confFilter, disabledIds, framework, effectiveLang]);

  const groupedScan = useMemo(() => {
    const groups = new Map<string, InspectedElement[]>();
    for (const el of filteredScanElements) {
      const arr = groups.get(el.group) ?? [];
      arr.push(el);
      groups.set(el.group, arr);
    }
    return Array.from(groups.entries());
  }, [filteredScanElements]);

  const findAllGenerated = useMemo(() => {
    if (selectedScanElements.length === 0) return null;
    const url = scanUrl || selectedScanElements[0]?.url || 'https://example.com';
    if (findAllPreviewKind === 'pom') {
      return generatePageObject(selectedScanElements, {
        framework,
        language: effectiveLang,
        className,
        pageUrl: url,
      });
    }
    if (findAllPreviewKind === 'screen') {
      return generateScreenTest(selectedScanElements, {
        framework,
        language: effectiveLang,
        pageUrl: url,
      });
    }
    return generateElementsCsv(selectedScanElements, {
      framework,
      language: effectiveLang,
    });
  }, [selectedScanElements, findAllPreviewKind, framework, effectiveLang, className, scanUrl]);

  const needsValueInput = action === 'fill' || action === 'select' || action === 'upload';
  const hasActiveFilter = searchQuery.trim().length > 0 || confFilter !== 'all';

  return (
    <div className="insp-wrap">
      {/* Top Mode & Language Header */}
      <div className="insp-card">
        <div className="insp-row" style={{ justifyContent: 'space-between' }}>
          <div className="insp-seg">
            <button
              type="button"
              className={`insp-seg-btn${mode === 'pick' ? ' active' : ''}`}
              onClick={() => setMode('pick')}
            >
              🎯 Pick One
            </button>
            <button
              type="button"
              className={`insp-seg-btn${mode === 'findall' ? ' active' : ''}`}
              onClick={() => {
                setMode('findall');
                if (scannedElements.length === 0 && !isScanning) {
                  runScanAll();
                }
              }}
            >
              🔎 Find All {scannedElements.length > 0 ? `(${scannedElements.length})` : ''}
            </button>
          </div>

          {mode === 'pick' ? (
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                className={`insp-action-btn${isInspecting ? ' active' : ''}`}
                onClick={togglePicker}
              >
                {isInspecting ? '⏹ Stop' : '🎯 Pick Element'}
              </button>
              <button
                type="button"
                className={`insp-action-btn freeze${isFrozen ? ' active' : ''}`}
                onClick={toggleFreeze}
                title="Freeze transient tooltips, toasts, and dropdowns (Alt+Shift+F)"
              >
                {isFrozen ? '▶ Resume' : '❄️ Freeze'}
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="insp-action-btn"
              onClick={runScanAll}
              disabled={isScanning}
            >
              {isScanning ? 'Scanning…' : scannedElements.length ? '↻ Rescan' : '⚡ Scan Screen'}
            </button>
          )}
        </div>

        {/* Framework & Language bar */}
        <div className="insp-row" style={{ marginTop: 8 }}>
          <select
            className="insp-select"
            value={framework}
            onChange={(e) => setFramework(e.target.value as TestFramework)}
            aria-label="Test framework"
          >
            <option value="playwright">Playwright</option>
            <option value="cypress">Cypress</option>
            <option value="selenium">Selenium</option>
          </select>
          <select
            className="insp-select"
            value={effectiveLang}
            onChange={(e) => setLanguage(e.target.value as TestLanguage)}
            aria-label="Language"
          >
            <option value="ts">TypeScript</option>
            <option value="js">JavaScript</option>
            {framework !== 'cypress' && <option value="py">Python</option>}
            {framework !== 'cypress' && <option value="java">Java</option>}
          </select>
          <span style={{ fontSize: 10, color: 'var(--text3)', marginLeft: 'auto' }}>
            {mode === 'pick' ? 'Alt+Shift+F to freeze' : 'Click any row to highlight on page'}
          </span>
        </div>
      </div>

      {statusError && <div className="error-box">⚠ {statusError}</div>}

      {/* ── Pick One View ── */}
      {mode === 'pick' && (
        <>
          {!picked ? (
            <div className="empty-state">
              <span className="empty-icon">🎯</span>
              Click <strong>Pick Element</strong> and click any control on the page.<br />
              <small>Supports Shadow DOM, same-origin iframes, table row anchors, and <kbd>Alt+Shift+F</kbd> freeze.</small>
            </div>
          ) : (
            <div className="insp-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {/* Element identity + Verify */}
              <div className="insp-row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontWeight: 700, fontSize: 13, color: 'var(--text)', wordBreak: 'break-word' }}>{picked.name}</div>
                  <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 2 }}>
                    &lt;{picked.tagName}&gt;{picked.role ? ` · role=${picked.role}` : ''} · {picked.group}
                  </div>
                </div>
                <button
                  type="button"
                  className="insp-verify-btn"
                  onClick={() => verifyLocator(picked, selectedLocIdx)}
                >
                  {verifyState[picked.id]
                    ? verifyState[picked.id]!.error
                      ? '✕ Error'
                      : `✓ ${verifyState[picked.id]!.count} match${verifyState[picked.id]!.count === 1 ? '' : 'es'}`
                    : '📍 Verify on page'}
                </button>
              </div>

              {verifyState[picked.id]?.error && (
                <div className="error-box" style={{ padding: '6px 8px', fontSize: 11 }}>
                  {verifyState[picked.id]!.error}
                </div>
              )}

              {/* Active locator + Why */}
              {(() => {
                const activeLoc = getActiveLocator(picked, selectedLocIdx);
                const conf = CONF_COLORS[activeLoc.confidence] ?? CONF_COLORS.guessed!;
                const formatted = formatLocatorExpr(picked, framework, effectiveLang, selectedLocIdx);
                return (
                  <div className="insp-why-box">
                    <div className="insp-row" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
                      <span
                        className="insp-conf-pill"
                        style={{ background: conf.bg, color: conf.color }}
                      >
                        {conf.label} · {activeLoc.strategy.toUpperCase()}
                      </span>
                      <button
                        type="button"
                        className="insp-mini-btn"
                        onClick={() => copyText('loc', formatted)}
                      >
                        {copiedId === 'loc' ? '✓ Copied' : '📋 Copy Locator'}
                      </button>
                    </div>
                    <code className="insp-loc-code">{formatted}</code>
                    <div style={{ fontSize: 11, color: 'var(--text2)', marginTop: 6 }}>
                      <strong>Why this locator?</strong> {activeLoc.reason}
                    </div>
                  </div>
                );
              })()}

              {/* Ranked alternatives */}
              <div>
                <div className="form-label" style={{ marginBottom: 4 }}>Ranked Locators ({picked.locators.length})</div>
                <div className="insp-alt-list">
                  {picked.locators.map((loc, idx) => {
                    const conf = CONF_COLORS[loc.confidence] ?? CONF_COLORS.guessed!;
                    const isSel = idx === selectedLocIdx;
                    return (
                      <button
                        key={`${loc.strategy}-${idx}`}
                        type="button"
                        className={`insp-alt-item${isSel ? ' active' : ''}`}
                        onClick={() => setSelectedLocIdx(idx)}
                      >
                        <span className="insp-conf-pill" style={{ background: conf.bg, color: conf.color }}>
                          {loc.strategy}
                        </span>
                        <span className="insp-alt-sel">{loc.selector}</span>
                        <span style={{ fontSize: 10, color: 'var(--text3)', marginLeft: 'auto' }}>
                          {loc.matchCount ?? 1}×
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Action + Value */}
              <div className="insp-row">
                <select
                  className="insp-select"
                  value={action}
                  onChange={(e) => setAction(e.target.value as ElementAction)}
                  aria-label="Action"
                >
                  {ACTION_OPTIONS.map((a) => (
                    <option key={a.value} value={a.value}>{a.label}</option>
                  ))}
                </select>
                {needsValueInput && (
                  <input
                    className="insp-input"
                    value={actionValue}
                    onChange={(e) => setActionValue(e.target.value)}
                    placeholder={action === 'upload' ? 'fixtures/file.png' : 'Value to enter or select'}
                  />
                )}
              </div>

              {/* Generated Code */}
              {singleGenerated && (
                <div>
                  <div className="insp-row" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
                    <span className="form-label">{singleGenerated.filename}</span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="insp-mini-btn"
                        onClick={() => copyText('single-code', singleGenerated.code)}
                      >
                        {copiedId === 'single-code' ? '✓ Copied' : '📋 Copy Code'}
                      </button>
                      <button
                        type="button"
                        className="insp-mini-btn"
                        onClick={() => triggerDownload(singleGenerated.code, singleGenerated.filename)}
                      >
                        ⬇ Download
                      </button>
                    </div>
                  </div>
                  <pre className="insp-code">{singleGenerated.code}</pre>
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* ── Find All View ── */}
      {mode === 'findall' && (
        <>
          {scannedElements.length === 0 ? (
            <div className="empty-state">
              <span className="empty-icon">🔎</span>
              Click <strong>Scan Screen</strong> to list all interactive elements on the active page.<br />
              <small>Search, locate on page, copy individual locators, or export a Page Object.</small>
              <div style={{ marginTop: 12 }}>
                <button type="button" className="insp-action-btn" onClick={runScanAll} disabled={isScanning}>
                  {isScanning ? 'Scanning…' : '⚡ Scan Active Screen'}
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Find All Sub-View Switcher: Browse Elements vs Code Output */}
              <div className="insp-subnav">
                <button
                  type="button"
                  className={`insp-subnav-btn${findAllSubView === 'elements' ? ' active' : ''}`}
                  onClick={() => setFindAllSubView('elements')}
                >
                  📋 Elements ({filteredScanElements.length})
                </button>
                <button
                  type="button"
                  className={`insp-subnav-btn${findAllSubView === 'code' ? ' active' : ''}`}
                  onClick={() => setFindAllSubView('code')}
                >
                  💻 Generated Code ({selectedScanElements.length})
                </button>
              </div>

              {findAllSubView === 'elements' ? (
                <>
                  {/* Search & Confidence Filters */}
                  <div className="insp-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div className="insp-search-wrap">
                      <input
                        className="insp-input"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="🔍 Search by name, tag, CSS, or testId…"
                        aria-label="Search scanned elements"
                      />
                      {searchQuery && (
                        <button
                          type="button"
                          className="insp-mini-btn"
                          onClick={() => setSearchQuery('')}
                          title="Clear search"
                        >
                          ✕
                        </button>
                      )}
                    </div>

                    {/* Filter Pills */}
                    <div className="insp-filter-row">
                      <button
                        type="button"
                        className={`insp-chip-btn${confFilter === 'all' ? ' active' : ''}`}
                        onClick={() => setConfFilter('all')}
                      >
                        All ({scannedElements.length})
                      </button>
                      <button
                        type="button"
                        className={`insp-chip-btn${confFilter === 'unique' ? ' active' : ''}`}
                        onClick={() => setConfFilter('unique')}
                      >
                        <span className="dot-u">●</span> Unique ({confidenceStats.unique})
                      </button>
                      <button
                        type="button"
                        className={`insp-chip-btn${confFilter === 'context' ? ' active' : ''}`}
                        onClick={() => setConfFilter('context')}
                      >
                        <span className="dot-c">●</span> Context ({confidenceStats.context})
                      </button>
                      <button
                        type="button"
                        className={`insp-chip-btn${confFilter === 'fragile' ? ' active' : ''}`}
                        onClick={() => setConfFilter('fragile')}
                      >
                        <span className="dot-f">●</span> Fragile ({confidenceStats.fragile + confidenceStats.guessed})
                      </button>
                      <button
                        type="button"
                        className={`insp-chip-btn${confFilter === 'selected' ? ' active' : ''}`}
                        onClick={() => setConfFilter('selected')}
                      >
                        ✓ Selected ({selectedScanElements.length})
                      </button>
                    </div>

                    {/* Bulk Selection & Expand/Collapse Bar */}
                    <div className="insp-row" style={{ justifyContent: 'space-between', paddingTop: 4, borderTop: '1px solid rgba(255,255,255,0.05)' }}>
                      <div style={{ display: 'flex', gap: 5 }}>
                        <button
                          type="button"
                          className="insp-mini-btn"
                          onClick={() => {
                            setDisabledIds((prev) => {
                              const next = new Set(prev);
                              for (const el of filteredScanElements) next.delete(el.id);
                              return next;
                            });
                          }}
                        >
                          ☑ Select {hasActiveFilter ? 'Matches' : 'All'}
                        </button>
                        <button
                          type="button"
                          className="insp-mini-btn"
                          onClick={() => {
                            setDisabledIds((prev) => {
                              const next = new Set(prev);
                              for (const el of filteredScanElements) next.add(el.id);
                              return next;
                            });
                          }}
                        >
                          ☐ Clear {hasActiveFilter ? 'Matches' : 'All'}
                        </button>
                      </div>
                      <div style={{ display: 'flex', gap: 5 }}>
                        <button
                          type="button"
                          className="insp-mini-btn"
                          onClick={() => setCollapsedGroups(new Set())}
                        >
                          Expand All
                        </button>
                        <button
                          type="button"
                          className="insp-mini-btn"
                          onClick={() => setCollapsedGroups(new Set(groupedScan.map(([g]) => g)))}
                        >
                          Collapse All
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Grouped Element Accordion — Natural Flow (no flexbox squashing!) */}
                  {groupedScan.length === 0 ? (
                    <div className="empty-state" style={{ padding: '24px 16px' }}>
                      No elements match "{searchQuery || confFilter}".
                    </div>
                  ) : (
                    <div className="insp-groups-list">
                      {groupedScan.map(([group, rows]) => {
                        const collapsed = !searchQuery.trim() && collapsedGroups.has(group);
                        const allOn = rows.every((r) => !disabledIds.has(r.id));
                        const someOn = rows.some((r) => !disabledIds.has(r.id));
                        return (
                          <div key={group} className="insp-group">
                            <div className="insp-group-head">
                              <input
                                type="checkbox"
                                checked={allOn}
                                ref={(input) => {
                                  if (input) input.indeterminate = !allOn && someOn;
                                }}
                                onChange={() => {
                                  setDisabledIds((prev) => {
                                    const next = new Set(prev);
                                    for (const r of rows) {
                                      if (allOn) next.add(r.id);
                                      else next.delete(r.id);
                                    }
                                    return next;
                                  });
                                }}
                                aria-label={`Include ${group}`}
                              />
                              <button
                                type="button"
                                className="insp-group-toggle"
                                onClick={() => {
                                  setCollapsedGroups((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(group)) next.delete(group);
                                    else next.add(group);
                                    return next;
                                  });
                                }}
                              >
                                <span>{group}</span>
                                <span className="tab-badge">{rows.length}</span>
                                <span style={{ marginLeft: 'auto', fontSize: 12 }}>{collapsed ? '▸' : '▾'}</span>
                              </button>
                            </div>

                            {!collapsed && (
                              <div className="insp-group-rows">
                                {rows.map((el) => {
                                  const loc = getActiveLocator(el);
                                  const conf = CONF_COLORS[loc.confidence] ?? CONF_COLORS.guessed!;
                                  const checked = !disabledIds.has(el.id);
                                  const v = verifyState[el.id];
                                  const formattedLoc = formatLocatorExpr(el, framework, effectiveLang);
                                  return (
                                    <div key={el.id} className={`insp-item${checked ? '' : ' off'}`}>
                                      <div className="insp-item-top">
                                        <input
                                          type="checkbox"
                                          checked={checked}
                                          onChange={() => {
                                            setDisabledIds((prev) => {
                                              const next = new Set(prev);
                                              if (next.has(el.id)) next.delete(el.id);
                                              else next.add(el.id);
                                              return next;
                                            });
                                          }}
                                          aria-label={`Select ${el.name}`}
                                        />
                                        <button
                                          type="button"
                                          className="insp-item-title-btn"
                                          onClick={() => verifyLocator(el, 0)}
                                          title="Click to highlight & locate on page"
                                        >
                                          <span className="insp-item-name">{el.name}</span>
                                          <span className="insp-item-tag">&lt;{el.tagName}&gt;</span>
                                        </button>
                                        <span className="insp-conf-pill" style={{ background: conf.bg, color: conf.color }}>
                                          {conf.label}
                                        </span>
                                      </div>

                                      <div
                                        className="insp-item-loc"
                                        onClick={() => verifyLocator(el, 0)}
                                        title={formattedLoc}
                                      >
                                        {formattedLoc}
                                      </div>

                                      <div className="insp-item-actions">
                                        <button
                                          type="button"
                                          className={`insp-mini-btn${v && !v.error ? ' verified' : ''}`}
                                          onClick={() => verifyLocator(el, 0)}
                                          title="Scroll to & flash this element on the page"
                                        >
                                          {v ? (v.error ? '✕ Not found' : `✓ ${v.count} on page`) : '📍 Locate'}
                                        </button>
                                        <button
                                          type="button"
                                          className="insp-mini-btn"
                                          onClick={() => copyText(`row-${el.id}`, formattedLoc)}
                                        >
                                          {copiedId === `row-${el.id}` ? '✓ Copied' : '📋 Copy'}
                                        </button>
                                        <button
                                          type="button"
                                          className="insp-mini-btn"
                                          onClick={() => {
                                            setPicked(el);
                                            setSelectedLocIdx(0);
                                            setAction(el.suggestedAction);
                                            setActionValue(el.sampleValue ?? '');
                                            setMode('pick');
                                          }}
                                        >
                                          🎯 Inspect
                                        </button>
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Sticky Quick-Export Footer */}
                  <div className="insp-sticky-bar">
                    <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--text2)' }}>
                      {selectedScanElements.length} selected
                    </span>
                    <div style={{ display: 'flex', gap: 6, marginLeft: 'auto' }}>
                      <button
                        type="button"
                        className="insp-mini-btn"
                        disabled={!findAllGenerated}
                        onClick={() => findAllGenerated && copyText('findall-quick', findAllGenerated.code)}
                      >
                        {copiedId === 'findall-quick' ? '✓ Copied!' : '📋 Copy Code'}
                      </button>
                      <button
                        type="button"
                        className="insp-action-btn"
                        disabled={selectedScanElements.length === 0}
                        onClick={() => setFindAllSubView('code')}
                      >
                        💻 View / Export →
                      </button>
                    </div>
                  </div>
                </>
              ) : (
                /* Export Code View */
                <div className="insp-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div className="insp-row" style={{ justifyContent: 'space-between' }}>
                    <button
                      type="button"
                      className="insp-mini-btn"
                      onClick={() => setFindAllSubView('elements')}
                    >
                      ← Back to Elements
                    </button>
                    <div className="insp-seg">
                      <button
                        type="button"
                        className={`insp-seg-btn${findAllPreviewKind === 'pom' ? ' active' : ''}`}
                        onClick={() => setFindAllPreviewKind('pom')}
                      >
                        Page Object
                      </button>
                      <button
                        type="button"
                        className={`insp-seg-btn${findAllPreviewKind === 'screen' ? ' active' : ''}`}
                        onClick={() => setFindAllPreviewKind('screen')}
                      >
                        Screen Test
                      </button>
                      <button
                        type="button"
                        className={`insp-seg-btn${findAllPreviewKind === 'csv' ? ' active' : ''}`}
                        onClick={() => setFindAllPreviewKind('csv')}
                      >
                        CSV
                      </button>
                    </div>
                  </div>

                  {findAllPreviewKind === 'pom' && (
                    <div className="insp-row">
                      <label className="form-label" style={{ margin: 0 }}>Class Name</label>
                      <input
                        className="insp-input"
                        value={className}
                        onChange={(e) => setClassName(e.target.value)}
                        placeholder="ScreenPage"
                        aria-label="Page Object class name"
                      />
                    </div>
                  )}

                  {findAllGenerated ? (
                    <>
                      <div className="insp-row" style={{ justifyContent: 'space-between' }}>
                        <span className="form-label">{findAllGenerated.filename}</span>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button
                            type="button"
                            className="insp-mini-btn"
                            onClick={() => copyText('findall-code', findAllGenerated.code)}
                          >
                            {copiedId === 'findall-code' ? '✓ Copied' : '📋 Copy'}
                          </button>
                          <button
                            type="button"
                            className="insp-mini-btn"
                            onClick={() => triggerDownload(findAllGenerated.code, findAllGenerated.filename)}
                          >
                            ⬇ Download
                          </button>
                        </div>
                      </div>
                      <pre className="insp-code" style={{ maxHeight: 380 }}>{findAllGenerated.code}</pre>
                    </>
                  ) : (
                    <div className="empty-state" style={{ padding: 20 }}>
                      Select at least 1 element from the Elements list to generate code.
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
};
