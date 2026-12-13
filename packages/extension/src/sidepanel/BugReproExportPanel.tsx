import React, { useMemo, useState } from 'react';
import {
  buildBugMarkdown,
  buildHarArchive,
  createBugExportBundle,
  type FullNetworkLog,
} from '../shared/bugExportBundle';
import {
  generateBugReproTest,
  normalizeLanguage,
  type ConsoleLogInput,
  type RecordedStepInput,
  type TestFramework,
  type TestLanguage,
} from '../shared/testCodeGen';

interface BugReproExportPanelProps {
  events: RecordedStepInput[];
  screenshots: Record<number, string>;
  networkLogs: FullNetworkLog[];
  consoleLogs: ConsoleLogInput[];
  title: string;
  severity: string;
  bugUrl: string;
  description: string;
  expectedResult: string;
  actualResult: string;
  buildHtmlReport: () => string;
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  chrome.downloads.download({ url, filename, saveAs: true }, () => {
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  });
}

export const BugReproExportPanel: React.FC<BugReproExportPanelProps> = ({
  events,
  screenshots,
  networkLogs,
  consoleLogs,
  title,
  severity,
  bugUrl,
  description,
  expectedResult,
  actualResult,
  buildHtmlReport,
}) => {
  const [framework, setFramework] = useState<TestFramework>('playwright');
  const [language, setLanguage] = useState<TestLanguage>('ts');
  const [reproMode, setReproMode] = useState<'single-file' | 'page-object'>('single-file');
  const [redactSecrets, setRedactSecrets] = useState(true);
  const [showCodePreview, setShowCodePreview] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [isZipping, setIsZipping] = useState(false);

  const effectiveLang = normalizeLanguage(framework, language);

  const reproOutput = useMemo(() => {
    if (events.length === 0) return null;
    return generateBugReproTest(events, {
      framework,
      language: effectiveLang,
      mode: reproMode,
      title: title || 'Reproduce recorded bug',
      bugUrl,
      expectedResult,
      actualResult,
      networkLogs,
      consoleLogs,
    });
  }, [events, framework, effectiveLang, reproMode, title, bugUrl, expectedResult, actualResult, networkLogs, consoleLogs]);

  const copyToClipboard = (key: string, text: string) => {
    navigator.clipboard.writeText(text).then(() => {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1800);
    }).catch(() => {});
  };

  const handleExportZipBundle = async () => {
    if (events.length === 0 || isZipping) return;
    setIsZipping(true);
    try {
      const { zipBytes } = await createBugExportBundle({
        title: title || 'Recorded Bug Report',
        severity,
        bugUrl,
        description,
        expectedResult,
        actualResult,
        htmlReport: buildHtmlReport(),
        steps: events,
        screenshots,
        networkLogs,
        consoleLogs,
        framework,
        language: effectiveLang,
        redactSensitive: redactSecrets,
      });
      const copy = new Uint8Array(zipBytes.byteLength);
      copy.set(zipBytes);
      downloadBlob(new Blob([copy], { type: 'application/zip' }), `buglens-bundle-${Date.now()}.zip`);
    } finally {
      setIsZipping(false);
    }
  };

  const handleExportHar = () => {
    const har = buildHarArchive(networkLogs, {
      title: title || 'BugLens Recording',
      pageUrl: bugUrl,
      redactSensitive: redactSecrets,
    });
    downloadBlob(
      new Blob([JSON.stringify(har, null, 2)], { type: 'application/json' }),
      `buglens-network-${Date.now()}.har`
    );
  };

  const handleCopyMarkdown = () => {
    const md = buildBugMarkdown({
      title: title || 'Recorded Bug Report',
      severity,
      bugUrl,
      description,
      expectedResult,
      actualResult,
      steps: events,
      networkLogs,
      consoleLogs,
    });
    copyToClipboard('md', md);
  };

  return (
    <div className="insp-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div className="insp-row" style={{ justifyContent: 'space-between' }}>
        <span style={{ fontWeight: 700, fontSize: 12, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--accent2)' }}>
          🧪 Repro Test &amp; Bundle Export
        </span>
        <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 10, color: 'var(--text2)', cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={redactSecrets}
            onChange={(e) => setRedactSecrets(e.target.checked)}
          />
          Mask auth headers
        </label>
      </div>

      {/* Framework / Language / Output Mode */}
      <div className="insp-row">
        <select
          className="insp-select"
          value={framework}
          onChange={(e) => setFramework(e.target.value as TestFramework)}
          aria-label="Repro test framework"
        >
          <option value="playwright">Playwright</option>
          <option value="cypress">Cypress</option>
          <option value="selenium">Selenium</option>
        </select>
        <select
          className="insp-select"
          value={effectiveLang}
          onChange={(e) => setLanguage(e.target.value as TestLanguage)}
          aria-label="Repro test language"
        >
          <option value="ts">TS</option>
          <option value="js">JS</option>
          {framework !== 'cypress' && <option value="py">Python</option>}
          {framework !== 'cypress' && <option value="java">Java</option>}
        </select>
        <select
          className="insp-select"
          value={reproMode}
          onChange={(e) => setReproMode(e.target.value as 'single-file' | 'page-object')}
          aria-label="Repro test structure"
        >
          <option value="single-file">Single test file</option>
          <option value="page-object">Page Object</option>
        </select>
      </div>

      {/* Repro code actions */}
      <div className="export-actions-row" style={{ marginTop: 0 }}>
        <button
          type="button"
          className="export-btn"
          disabled={!reproOutput}
          onClick={() => reproOutput && copyToClipboard('repro', reproOutput.code)}
        >
          {copiedKey === 'repro' ? '✓ Copied Repro Test' : '📋 Copy Repro Test'}
        </button>
        <button
          type="button"
          className="export-btn"
          disabled={!reproOutput}
          onClick={() =>
            reproOutput &&
            downloadBlob(
              new Blob([reproOutput.code], { type: 'text/plain;charset=utf-8' }),
              reproOutput.filename
            )
          }
        >
          ⬇ Download Test
        </button>
      </div>

      {reproOutput && (
        <div>
          <button
            type="button"
            className="insp-mini-btn"
            onClick={() => setShowCodePreview(!showCodePreview)}
          >
            {showCodePreview ? `▾ Hide ${reproOutput.filename}` : `▸ Preview ${reproOutput.filename}`}
          </button>
          {showCodePreview && <pre className="insp-code" style={{ marginTop: 6 }}>{reproOutput.code}</pre>}
        </div>
      )}

      {/* Bundle & HAR & Markdown exports */}
      <div className="export-actions-row" style={{ marginTop: 2 }}>
        <button
          type="button"
          className="export-btn"
          disabled={events.length === 0 || isZipping}
          onClick={handleExportZipBundle}
        >
          {isZipping ? '⏳ Zipping…' : '📦 Export Bundle (.zip)'}
        </button>
        <button
          type="button"
          className="export-btn"
          disabled={networkLogs.length === 0}
          onClick={handleExportHar}
        >
          🌐 Export HAR
        </button>
      </div>
      <button
        type="button"
        className="export-btn"
        style={{ width: '100%' }}
        disabled={events.length === 0}
        onClick={handleCopyMarkdown}
      >
        {copiedKey === 'md' ? '✓ Copied Jira/GitHub Markdown' : '📝 Copy Bug Markdown (Jira / GitHub)'}
      </button>
    </div>
  );
};
