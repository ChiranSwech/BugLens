import { generateCurlCommand, type FullNetworkLog } from '../shared/bugExportBundle';
import { isFailedNetworkLog } from '../shared/networkGrouping';

interface DevToolsNetworkLog extends FullNetworkLog {
  pageUrl?: string;
  pageTitle?: string;
}

declare global {
  interface Window {
    __buglensUpdate?: () => void;
    __bugbuddyUpdate?: () => void;
  }
}

let logs: DevToolsNetworkLog[] = [];
let filteredLogs: DevToolsNetworkLog[] = [];
let showErrorsOnly = false;

function escapeHtml(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderLogs(): void {
  const searchInput = document.getElementById('search-input') as HTMLInputElement | null;
  const search = (searchInput?.value ?? '').trim().toLowerCase();

  filteredLogs = logs.filter((l) => {
    if (!l) return false;
    if (showErrorsOnly && !isFailedNetworkLog(l)) return false;
    if (search) {
      const hay = `${l.url} ${l.pageUrl ?? ''} ${l.pageTitle ?? ''}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });

  const empty = document.getElementById('empty-state');
  const table = document.getElementById('net-table') as HTMLTableElement | null;
  const body = document.getElementById('net-body');
  const count = document.getElementById('count-label');

  if (count) {
    count.textContent = `${filteredLogs.length} request${filteredLogs.length !== 1 ? 's' : ''}`;
  }
  if (!empty || !table || !body) return;

  if (filteredLogs.length === 0) {
    empty.style.display = 'flex';
    table.style.display = 'none';
    body.innerHTML = '';
    return;
  }

  empty.style.display = 'none';
  table.style.display = '';

  body.innerHTML = filteredLogs
    .map((l, idx) => {
      const isFailed = isFailedNetworkLog(l);
      const statusClass = !l.status ? '' : l.status < 300 ? 'ok' : l.status < 400 ? 'warn' : 'err';
      const statusText = l.failed
        ? `<span class="status err">✕ ${escapeHtml(l.errorText ?? 'Failed')}</span>`
        : l.status
          ? `<span class="status ${statusClass}">${l.status}</span>`
          : '<span style="color:#5f5c7a">…</span>';
      const dur = typeof l.duration === 'number' ? `${Math.round(l.duration)}ms` : '…';
      const urlPath = (l.url || '').replace(/^https?:\/\/[^/]+/, '') || l.url || '';
      const pageHint = l.pageUrl ? `Page: ${l.pageUrl}` : '';
      const titleText = pageHint ? `${l.url} (${pageHint})` : l.url;

      return `<tr class="${isFailed ? 'failed' : ''}">
        <td><span class="method ${escapeHtml((l.method || 'GET').toUpperCase())}">${escapeHtml((l.method || 'GET').toUpperCase())}</span></td>
        <td><span class="url-cell" title="${escapeHtml(titleText)}">${escapeHtml(urlPath)}</span></td>
        <td>${statusText}</td>
        <td class="duration">${dur}</td>
        <td style="text-align:right"><button type="button" class="btn curl-btn" data-curl-idx="${idx}" style="padding:2px 7px;font-size:10px">cURL</button></td>
      </tr>`;
    })
    .join('');
}

function refresh(): void {
  chrome.runtime.sendMessage({ type: 'GET_NETWORK_LOGS' }, (res) => {
    if (chrome.runtime.lastError) return;
    if (Array.isArray(res?.logs)) {
      logs = res.logs as DevToolsNetworkLog[];
      renderLogs();
    }
  });

  chrome.runtime.sendMessage({ type: 'GET_RECORDING_STATE' }, (res) => {
    if (chrome.runtime.lastError) return;
    const dot = document.getElementById('status-dot');
    const label = document.getElementById('status-label');
    const badge = document.getElementById('session-badge');
    if (!dot || !label || !badge) return;

    if (res?.sessionId) {
      dot.classList.add('recording');
      label.textContent = `${res.isPaused ? 'Paused' : 'Recording'} · ${res.stepCount ?? 0} steps`;
      badge.textContent = `#${String(res.sessionId).slice(-6).toUpperCase()}`;
      badge.style.display = '';
    } else {
      dot.classList.remove('recording');
      label.textContent = 'Not recording';
      badge.style.display = 'none';
    }
  });
}

function clearLogs(): void {
  logs = [];
  renderLogs();
}

function toggleErrorFilter(): void {
  showErrorsOnly = !showErrorsOnly;
  const btn = document.getElementById('error-filter');
  if (btn) {
    btn.classList.toggle('active', showErrorsOnly);
    btn.textContent = showErrorsOnly ? '✕ Errors only' : '⚠ Errors only';
  }
  renderLogs();
}

function init(): void {
  document.getElementById('clear-btn')?.addEventListener('click', clearLogs);
  document.getElementById('search-input')?.addEventListener('input', renderLogs);
  document.getElementById('error-filter')?.addEventListener('click', toggleErrorFilter);

  document.getElementById('net-body')?.addEventListener('click', (e) => {
    const target = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('button[data-curl-idx]');
    if (!target) return;
    const idx = Number(target.dataset.curlIdx);
    const log = filteredLogs[idx];
    if (!log) return;

    const curl = generateCurlCommand(log, { redactSensitive: true });
    navigator.clipboard
      .writeText(curl)
      .then(() => {
        const old = target.textContent;
        target.textContent = '✓';
        setTimeout(() => {
          target.textContent = old;
        }, 1200);
      })
      .catch(() => {});
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'STEP_COUNT_UPDATED' || msg?.type === 'RECORDING_STATE_CHANGED') {
      refresh();
    }
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'local' && Array.isArray(changes.networkLogs?.newValue)) {
      logs = changes.networkLogs.newValue as DevToolsNetworkLog[];
      renderLogs();
    }
  });

  window.__buglensUpdate = refresh;
  window.__bugbuddyUpdate = refresh;

  refresh();
  setInterval(refresh, 3000);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init, { once: true });
} else {
  init();
}
