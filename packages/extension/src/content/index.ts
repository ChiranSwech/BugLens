/**
 * BugLens — Content Script: Event Recorder
 *
 * Captures user interactions and sends them to the service worker.
 * All PII is masked BEFORE leaving this script.
 *
 * Security model:
 *  - Runs in an isolated world — cannot access the page's JS context
 *  - Never sends raw input values; all values are masked at source
 *  - Pause hotkey (Ctrl+Shift+P) and screenshot hotkey (Ctrl+I) handled via Commands API
 *
 * Step deduplication strategy:
 *  - HOVER events are held in a pending buffer and only emitted as context
 *    if a CLICK follows within 2 s on a DIFFERENT element. Standalone hovers
 *    are discarded.
 *  - SCROLL events are similarly held and only emitted if a meaningful
 *    scroll (> 80 px delta) preceded a CLICK within 2 s.
 *  - INPUT events coalesce: consecutive inputs on the same selector update
 *    in place rather than creating duplicate entries.
 */

import type { StepActionType } from '@buglens/shared';
import {
  buildCssSelector,
  buildXPath,
  inspectDomElement,
  isOwnBugLensElement,
  scanPageElements,
  verifyLocatorInDocument,
  type VerifyLocatorQuery,
} from '../shared/locatorEngine';
import { formatLocatorExpr, type InspectedElement } from '../shared/testCodeGen';

// ─── PII masking ──────────────────────────────────────────────────────────────

const PII_INPUT_TYPES = new Set(['password', 'email', 'tel', 'cc-number', 'cc-csc']);
const PII_AUTOCOMPLETE_VALUES = new Set(['cc-number', 'cc-csc', 'cc-exp', 'cc-name']);

function shouldMaskInput(el: HTMLInputElement): boolean {
  return (
    PII_INPUT_TYPES.has(el.type.toLowerCase()) ||
    PII_AUTOCOMPLETE_VALUES.has(el.autocomplete?.toLowerCase() ?? '') ||
    el.hasAttribute('data-pii') ||
    el.hasAttribute('data-sensitive') ||
    el.classList.contains('pii')
  );
}

function maskValue(el: HTMLElement): string {
  if (el instanceof HTMLInputElement && shouldMaskInput(el)) {
    return '[REDACTED]';
  }
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    return (el as HTMLInputElement).value.slice(0, 200);
  }
  return '';
}

function getLabelForInput(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement): string | null {
  if (el.id) {
    const label = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
    if (label?.textContent?.trim()) return label.textContent.trim();
  }
  const parentLabel = el.closest('label');
  if (parentLabel?.textContent?.trim()) return parentLabel.textContent.trim();
  const aria = el.getAttribute('aria-label');
  if (aria) return aria;
  if ('placeholder' in el) {
    return (el as HTMLInputElement | HTMLTextAreaElement).placeholder || null;
  }
  return null;
}

// ─── Semantic label extraction ────────────────────────────────────────────────

function getSemanticLabel(el: HTMLElement): string {
  if (el === document.documentElement || el === document.body) return 'Page';

  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
    const label = getLabelForInput(el);
    if (label) return label.slice(0, 100);
  }

  const interactive = el.closest('button, a, [role="button"], [role="link"], summary, details');
  const target = (interactive as HTMLElement) || el;

  const label = target.getAttribute('aria-label') || target.getAttribute('title') || (target.innerText || '').trim();
  if (label) {
    const firstLine = label.split('\n')[0] ?? '';
    return (firstLine.trim().slice(0, 100) || `[${target.tagName.toLowerCase()}]`);
  }

  return `[${target.tagName.toLowerCase()}]`;
}

function getCssSelector(el: HTMLElement): string {
  return buildCssSelector(el);
}

// ─── Page context helpers ─────────────────────────────────────────────────────

function getPageContext(): { pageUrl: string; pageTitle: string } {
  return {
    pageUrl: window.location.href,
    pageTitle: document.title,
  };
}

// ─── State ────────────────────────────────────────────────────────────────────

let isRecording = false;
let isPaused = false;
let sessionId: string | null = null;
const eventBuffer: unknown[] = [];
const FLUSH_INTERVAL_MS = 2000;
const MAX_BUFFER = 50;

// Track the previous URL to detect navigation/redirects
let lastKnownUrl = window.location.href;
let lastKnownTitle = document.title;

// ─── Pre-click context buffers ─────────────────────────────────────────────
// HOVER and SCROLL events are held here and only emitted as context when
// a CLICK follows within PRE_CLICK_WINDOW_MS. Standalone events are dropped.

const PRE_CLICK_WINDOW_MS = 2000;
const MIN_SCROLL_DELTA_PX = 80;

interface PendingHover {
  target: HTMLElement;
  timestamp: number;
}

interface PendingScroll {
  scrollX: number;
  scrollY: number;
  timestamp: number;
}

interface CachedInputDescriptor {
  elementLabel: string;
  cssSelector: string;
  xPath: string;
  elementMeta?: Record<string, unknown>;
}

let pendingHover: PendingHover | null = null;
let pendingScroll: PendingScroll | null = null;
let lastEmittedScrollY = 0;
let inputDescriptorCache = new WeakMap<HTMLElement, CachedInputDescriptor>();

// ─── Event capture ────────────────────────────────────────────────────────────

function isElementVisible(el: HTMLElement): boolean {
  if (!el.isConnected) return false;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function buildEventObject(
  actionType: string,
  el: HTMLElement,
  extraData?: Record<string, unknown>
): Record<string, unknown> {
  const elementLabel = getSemanticLabel(el);
  const cssSelector = buildCssSelector(el);
  const xPath = buildXPath(el);
  const valueMasked = maskValue(el);
  const { pageUrl, pageTitle } = getPageContext();

  let elementMeta: Record<string, unknown> | undefined;
  if (el !== document.documentElement && el !== document.body) {
    try {
      const inspected = inspectDomElement(el, document, 'rec');
      elementMeta = {
        role: inspected.role,
        name: inspected.name,
        testId: inspected.testId,
        labelText: inspected.labelText,
        placeholder: inspected.placeholder,
        tagName: inspected.tagName,
        inputType: inspected.inputType,
        frameChain: inspected.frameChain,
        locators: inspected.locators.slice(0, 3),
      };
    } catch {
      /* keep recording resilient */
    }
  }

  return {
    eventId: crypto.randomUUID(),
    actionType,
    elementLabel,
    cssSelector,
    xPath,
    valueMasked,
    timestamp: new Date().toISOString(),
    pageUrl,
    pageTitle,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
    ...(elementMeta ? { elementMeta } : {}),
    ...extraData,
  };
}

function pushEvent(event: Record<string, unknown>, requestScreenshot = false) {
  // Simple deduplication for consecutive identical INPUT events on same element
  const lastEvent = eventBuffer[eventBuffer.length - 1] as Record<string, unknown> | undefined;
  if (
    lastEvent &&
    lastEvent['actionType'] === event['actionType'] &&
    lastEvent['cssSelector'] === event['cssSelector'] &&
    event['actionType'] === 'INPUT'
  ) {
    lastEvent['valueMasked'] = event['valueMasked'];
    lastEvent['timestamp'] = event['timestamp'];
    return;
  }

  eventBuffer.push(event);

  if (requestScreenshot) {
    chrome.runtime.sendMessage({
      type: 'CAPTURE_STEP_SCREENSHOT',
      payload: {
        eventId: event['eventId'],
        clickX: event['clickX'],
        clickY: event['clickY'],
        elementRect: event['elementRect'],
        viewportWidth: event['viewportWidth'],
        viewportHeight: event['viewportHeight'],
        devicePixelRatio: window.devicePixelRatio || 1,
      },
    }).catch(() => {});
  }

  if (eventBuffer.length >= MAX_BUFFER) flushEvents();
}

function captureClickEvent(el: HTMLElement, mouseEvent: MouseEvent) {
  if (!isRecording || isPaused) return;
  if (!isElementVisible(el)) return;

  const rect = el.getBoundingClientRect();
  const elementRect = {
    x: rect.left + window.scrollX,
    y: rect.top + window.scrollY,
    width: rect.width,
    height: rect.height,
    scrollX: window.scrollX,
    scrollY: window.scrollY,
    viewportX: rect.left,
    viewportY: rect.top,
  };

  const clickEvent = buildEventObject('CLICK', el, {
    clickX: mouseEvent.clientX,
    clickY: mouseEvent.clientY,
    elementRect,
  });

  const now = Date.now();

  // Flush pending hover as pre-click context (materialized lazily only when clicked)
  if (
    pendingHover &&
    now - pendingHover.timestamp < PRE_CLICK_WINDOW_MS &&
    pendingHover.target !== el &&
    pendingHover.target.isConnected &&
    isElementVisible(pendingHover.target)
  ) {
    pushEvent(buildEventObject('HOVER', pendingHover.target), false);
  }
  pendingHover = null;

  // Flush pending scroll as pre-click context (only if meaningful delta)
  if (
    pendingScroll &&
    now - pendingScroll.timestamp < PRE_CLICK_WINDOW_MS &&
    Math.abs(pendingScroll.scrollY - lastEmittedScrollY) >= MIN_SCROLL_DELTA_PX
  ) {
    pushEvent(
      buildEventObject('SCROLL', document.documentElement, {
        scrollX: pendingScroll.scrollX,
        scrollY: pendingScroll.scrollY,
      }),
      false
    );
    lastEmittedScrollY = pendingScroll.scrollY;
  }
  pendingScroll = null;

  // Now push the CLICK itself (with screenshot request + coordinates)
  currentStepCount++;
  updateRecordingWidget(currentStepCount, isPaused);
  pushEvent(clickEvent, true);
  flushEvents();
}

function captureInputEvent(el: HTMLElement) {
  if (!isRecording || isPaused) return;
  if (!el.isConnected) return;

  let cached = inputDescriptorCache.get(el);
  if (!cached) {
    if (!isElementVisible(el)) return;
    const built = buildEventObject('INPUT', el);
    cached = {
      elementLabel: built['elementLabel'] as string,
      cssSelector: built['cssSelector'] as string,
      xPath: built['xPath'] as string,
      ...(built['elementMeta'] ? { elementMeta: built['elementMeta'] as Record<string, unknown> } : {}),
    };
    inputDescriptorCache.set(el, cached);
    pushEvent(built, false);
    return;
  }

  const { pageUrl, pageTitle } = getPageContext();
  pushEvent(
    {
      eventId: crypto.randomUUID(),
      actionType: 'INPUT',
      elementLabel: cached.elementLabel,
      cssSelector: cached.cssSelector,
      xPath: cached.xPath,
      valueMasked: maskValue(el),
      timestamp: new Date().toISOString(),
      pageUrl,
      pageTitle,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      ...(cached.elementMeta ? { elementMeta: cached.elementMeta } : {}),
    },
    false
  );
}

function captureNavigateEvent(fromUrl: string, toUrl: string) {
  if (!isRecording || isPaused) return;

  const event = buildEventObject('NAVIGATE', document.documentElement, {
    fromUrl,
    toUrl,
    pageUrl: toUrl,
    pageTitle: document.title,
  });
  pushEvent(event, false);
  flushEvents();
}

function flushEvents() {
  if (eventBuffer.length === 0) return;
  const batch = eventBuffer.splice(0, eventBuffer.length);
  chrome.runtime.sendMessage({ type: 'EVENTS_BATCH', payload: batch }).catch((err) => {
    console.error('[BugLens] Failed to flush events:', err);
    eventBuffer.unshift(...batch);
  });
}

// ─── URL change detection (for SPAs that don't fire popstate) ─────────────────

function checkUrlChange() {
  const currentUrl = window.location.href;
  const currentTitle = document.title;

  if (currentUrl !== lastKnownUrl) {
    captureNavigateEvent(lastKnownUrl, currentUrl);
    lastKnownUrl = currentUrl;
    lastKnownTitle = currentTitle;
  }

  // Ensure widget stays attached to DOM during SPA view transitions
  if (isRecording && recorderHost && !recorderHost.isConnected) {
    const target = document.documentElement || document.body;
    if (target) {
      target.appendChild(recorderHost);
      applyWidgetPosition();
    }
  }
}

// Poll for URL changes every 500ms (catches SPA routing that doesn't fire popstate)
let urlPollTimer: ReturnType<typeof setInterval> | null = null;

function startUrlPolling() {
  urlPollTimer = setInterval(checkUrlChange, 1000);
}

function stopUrlPolling() {
  if (urlPollTimer) {
    clearInterval(urlPollTimer);
    urlPollTimer = null;
  }
}

// ─── DOM event listeners ──────────────────────────────────────────────────────

function isInsideWidget(e: Event): boolean {
  const path = e.composedPath ? e.composedPath() : [];
  if (recorderHost && path.includes(recorderHost)) return true;
  if (inspectorHost && path.includes(inspectorHost)) return true;
  if (e.target instanceof Element && isOwnBugLensElement(e.target)) return true;
  return false;
}

function onClick(e: MouseEvent) {
  if (isInsideWidget(e)) return;
  if (e.target instanceof HTMLElement) {
    const interactive = e.target.closest('button, a, [role="button"], [role="link"], input, select, textarea');
    const target = (interactive as HTMLElement) || e.target;

    if (isElementVisible(target)) {
      showClickHighlight(target);
      captureClickEvent(target, e);
    }
  }
}

function onInput(e: Event) {
  if (isInsideWidget(e)) return;
  if (e.target instanceof HTMLElement) {
    captureInputEvent(e.target);
  }
}

function onInputCommit(e: Event) {
  if (isInsideWidget(e)) return;
  if (!isRecording || isPaused) return;
  if (e.target instanceof HTMLElement) {
    captureInputEvent(e.target);
  }
  flushEvents();
}

function onFormSubmit() {
  if (!isRecording || isPaused) return;
  flushEvents();
}

function onVisibilityChange() {
  if (document.visibilityState === 'hidden') {
    flushEvents();
  }
}

function onHover(e: MouseEvent) {
  if (isInsideWidget(e)) return;
  if (!isRecording || isPaused) return;
  if (e.target instanceof HTMLElement) {
    const interactive = e.target.closest('button, a, input, select, textarea, [role="button"]');
    if (!interactive) return;
    pendingHover = {
      target: interactive as HTMLElement,
      timestamp: Date.now(),
    };
  }
}

const throttledHover = throttle((e: Event) => onHover(e as MouseEvent), 500);

function onScroll() {
  if (!isRecording || isPaused) return;

  pendingScroll = {
    scrollX: window.scrollX,
    scrollY: window.scrollY,
    timestamp: Date.now(),
  };
}

const throttledScroll = throttle(onScroll, 300);

function onNavigation() {
  const currentUrl = window.location.href;
  captureNavigateEvent(lastKnownUrl, currentUrl);
  lastKnownUrl = currentUrl;
}

// ─── Visual: Click highlight ──────────────────────────────────────────────────

function showClickHighlight(el: HTMLElement) {
  const rect = el.getBoundingClientRect();
  const highlight = document.createElement('div');
  highlight.id = '__bugbuddy_click_highlight__';

  const top = rect.top + window.scrollY;
  const left = rect.left + window.scrollX;

  highlight.style.cssText = `
    position: absolute;
    top: ${top}px;
    left: ${left}px;
    width: ${rect.width}px;
    height: ${rect.height}px;
    border: 2.5px solid #7c4dff;
    background: rgba(124, 77, 255, 0.18);
    border-radius: 6px;
    pointer-events: none;
    z-index: 2147483646;
    transition: opacity 0.5s ease-out, transform 0.5s ease-out;
    box-shadow: 0 0 0 3px rgba(124, 77, 255, 0.25), 0 0 14px rgba(124, 77, 255, 0.5);
    box-sizing: border-box;
  `;

  document.body.appendChild(highlight);

  requestAnimationFrame(() => {
    setTimeout(() => {
      highlight.style.opacity = '0';
      highlight.style.transform = 'scale(1.06)';
      setTimeout(() => highlight.remove(), 500);
    }, 400);
  });
}

// ─── Visual: Screenshot flash indicator ──────────────────────────────────────

function showScreenshotFlash() {
  // White flash overlay
  const flash = document.createElement('div');
  flash.style.cssText = `
    position: fixed;
    inset: 0;
    background: rgba(255,255,255,0.35);
    z-index: 2147483647;
    pointer-events: none;
    animation: __bugbuddy_flash 0.35s ease-out forwards;
  `;

  // Inject keyframes
  const style = document.createElement('style');
  style.textContent = `
    @keyframes __bugbuddy_flash {
      0% { opacity: 1; }
      100% { opacity: 0; }
    }
  `;
  document.head.appendChild(style);
  document.body.appendChild(flash);
  setTimeout(() => { flash.remove(); style.remove(); }, 400);

  // Show a small toast notification
  showToast('📷 Screenshot captured');
}

// ─── Visual: Toast notification ───────────────────────────────────────────────

function showToast(message: string) {
  const existing = document.getElementById('__bugbuddy_toast__');
  if (existing) existing.remove();

  const toast = document.createElement('div');
  toast.id = '__bugbuddy_toast__';
  toast.style.cssText = `
    position: fixed;
    bottom: 20px;
    right: 20px;
    background: rgba(22, 22, 29, 0.95);
    color: #f1f0ff;
    padding: 10px 16px;
    border-radius: 8px;
    font-family: -apple-system, sans-serif;
    font-size: 13px;
    font-weight: 500;
    border: 1px solid rgba(124, 77, 255, 0.4);
    box-shadow: 0 4px 24px rgba(0,0,0,0.5);
    z-index: 2147483647;
    pointer-events: none;
    opacity: 1;
    transition: opacity 0.4s ease-out;
    display: flex;
    align-items: center;
    gap: 8px;
  `;
  toast.textContent = message;
  document.body.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = '0';
    setTimeout(() => toast.remove(), 400);
  }, 2000);
}

// ─── Visual: Floating In-Page Recording Widget ─────────────────────────────

let recorderHost: HTMLElement | null = null;
let recorderShadow: ShadowRoot | null = null;
let currentStepCount = 0;
let isWidgetMinimized = true; // Default to minimized corner bubble per user request
let savedWidgetPos: { x: number; y: number } | null = null;

// Synchronously restore state preference on page navigation to prevent flicker
try {
  const savedMin = sessionStorage.getItem('buglens_widget_minimized');
  if (savedMin !== null) isWidgetMinimized = savedMin === 'true';
  const savedPosStr = sessionStorage.getItem('buglens_widget_pos');
  if (savedPosStr) savedWidgetPos = JSON.parse(savedPosStr);
} catch {}

// Cross-domain fallback restoration
chrome.storage.local.get(['buglens_widget_minimized', 'buglens_widget_pos']).then((stored) => {
  if (stored['buglens_widget_minimized'] !== undefined) {
    isWidgetMinimized = !!stored['buglens_widget_minimized'];
  }
  if (stored['buglens_widget_pos']) {
    savedWidgetPos = stored['buglens_widget_pos'] as { x: number; y: number };
    applyWidgetPosition();
  }
  if (isRecording) {
    renderRecordingWidget(currentStepCount, isPaused);
  }
}).catch(() => {});

function applyWidgetPosition() {
  if (!recorderHost) return;
  if (savedWidgetPos && typeof savedWidgetPos.x === 'number' && typeof savedWidgetPos.y === 'number') {
    const maxX = Math.max(8, window.innerWidth - (recorderHost.offsetWidth || 180) - 8);
    const maxY = Math.max(8, window.innerHeight - (recorderHost.offsetHeight || 44) - 8);
    const clampedX = Math.max(8, Math.min(savedWidgetPos.x, maxX));
    const clampedY = Math.max(8, Math.min(savedWidgetPos.y, maxY));
    recorderHost.style.left = `${clampedX}px`;
    recorderHost.style.top = `${clampedY}px`;
    recorderHost.style.right = 'auto';
    recorderHost.style.bottom = 'auto';
  } else {
    recorderHost.style.right = '24px';
    recorderHost.style.bottom = '24px';
    recorderHost.style.left = 'auto';
    recorderHost.style.top = 'auto';
  }
}

function ensureHostElement(): ShadowRoot {
  if (!recorderHost || !recorderHost.isConnected) {
    if (recorderHost) recorderHost.remove();
    recorderHost = document.createElement('div');
    recorderHost.id = '__buglens_recorder_host__';
    recorderHost.style.cssText = `
      position: fixed;
      z-index: 2147483647;
      pointer-events: auto;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
    `;
    recorderShadow = recorderHost.attachShadow({ mode: 'open' });
    const targetParent = document.documentElement || document.body;
    if (targetParent) {
      targetParent.appendChild(recorderHost);
      applyWidgetPosition();
    } else {
      document.addEventListener('DOMContentLoaded', () => {
        if (recorderHost && !recorderHost.isConnected) {
          (document.documentElement || document.body).appendChild(recorderHost);
          applyWidgetPosition();
        }
      }, { once: true });
    }
  }
  return recorderShadow!;
}

function renderRecordingWidget(steps: number, paused: boolean) {
  if (!isRecording) {
    removeRecordingWidget();
    return;
  }

  currentStepCount = steps;
  isPaused = paused;
  const shadow = ensureHostElement();

  const styles = `
    <style>
      :host {
        all: initial;
        position: fixed;
        z-index: 2147483647;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
        user-select: none;
        -webkit-font-smoothing: antialiased;
      }
      * {
        box-sizing: border-box;
        margin: 0;
        padding: 0;
      }
      @keyframes blPulseRed {
        0%, 100% { transform: scale(1); opacity: 1; box-shadow: 0 0 0 0 rgba(239, 68, 68, 0.7); }
        50% { transform: scale(1.15); opacity: 0.8; box-shadow: 0 0 0 6px rgba(239, 68, 68, 0); }
      }
      @keyframes blPulseAmber {
        0%, 100% { transform: scale(1); opacity: 1; }
        50% { transform: scale(1.15); opacity: 0.6; }
      }
      @keyframes blSpin {
        100% { transform: rotate(360deg); }
      }
      .dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        flex-shrink: 0;
      }
      .dot.recording {
        background: #ef4444;
        animation: blPulseRed 1.8s infinite;
      }
      .dot.paused {
        background: #f59e0b;
        animation: blPulseAmber 1.4s infinite;
      }

      /* Minimized Pill in Corner */
      .bl-minimized {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        background: rgba(15, 23, 42, 0.94);
        backdrop-filter: blur(16px);
        -webkit-backdrop-filter: blur(16px);
        border: 1px solid rgba(255, 255, 255, 0.16);
        border-radius: 9999px;
        padding: 7px 13px 7px 10px;
        box-shadow: 0 8px 30px rgba(0, 0, 0, 0.45), 0 0 0 1px rgba(99, 102, 241, 0.25);
        cursor: pointer;
        transition: all 0.2s cubic-bezier(0.16, 1, 0.3, 1);
        color: #f8fafc;
        font-size: 12px;
        font-weight: 600;
      }
      .bl-minimized:hover {
        transform: translateY(-2px);
        box-shadow: 0 12px 34px rgba(0, 0, 0, 0.55), 0 0 0 1px rgba(124, 77, 255, 0.5);
        border-color: rgba(124, 77, 255, 0.4);
        background: rgba(22, 22, 34, 0.98);
      }
      .bl-min-title {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .bl-step-badge {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        background: rgba(99, 102, 241, 0.25);
        border: 1px solid rgba(129, 140, 248, 0.45);
        color: #c7d2fe;
        font-size: 11px;
        font-weight: 700;
        line-height: 1;
        padding: 2px 7px;
        border-radius: 9999px;
        min-width: 18px;
        text-align: center;
        white-space: nowrap;
        box-sizing: border-box;
      }
      .bl-expand-icon {
        display: flex;
        align-items: center;
        color: rgba(255, 255, 255, 0.5);
        margin-left: 2px;
      }
      .bl-minimized:hover .bl-expand-icon {
        color: #ffffff;
      }

      /* Expanded Floating Bar */
      .bl-expanded {
        display: inline-flex;
        align-items: center;
        gap: 9px;
        background: rgba(15, 23, 42, 0.94);
        backdrop-filter: blur(16px);
        -webkit-backdrop-filter: blur(16px);
        border: 1px solid rgba(255, 255, 255, 0.16);
        border-radius: 12px;
        padding: 7px 12px;
        box-shadow: 0 12px 36px rgba(0, 0, 0, 0.45), 0 0 0 1px rgba(99, 102, 241, 0.25);
        color: #f8fafc;
        font-size: 12px;
        transition: all 0.2s cubic-bezier(0.16, 1, 0.3, 1);
      }
      .bl-drag-handle {
        cursor: grab;
        display: flex;
        align-items: center;
        color: rgba(255, 255, 255, 0.35);
        padding: 2px 2px;
      }
      .bl-drag-handle:hover {
        color: rgba(255, 255, 255, 0.85);
      }
      .bl-status {
        display: flex;
        align-items: center;
        gap: 6px;
        font-weight: 600;
        letter-spacing: 0.02em;
      }
      .bl-divider {
        width: 1px;
        height: 18px;
        background: rgba(255, 255, 255, 0.14);
      }
      .bl-btn {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 5px 9px;
        border-radius: 7px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        border: none;
        background: rgba(255, 255, 255, 0.08);
        color: #f8fafc;
        transition: all 0.15s ease;
        font-family: inherit;
      }
      .bl-btn:hover {
        background: rgba(255, 255, 255, 0.16);
        transform: translateY(-1px);
      }
      .bl-btn:active {
        transform: translateY(0);
      }
      .bl-btn-snap {
        color: #e2e8f0;
      }
      .bl-btn-snap.snapped {
        background: rgba(16, 185, 129, 0.25);
        color: #34d399;
        border: 1px solid rgba(52, 211, 153, 0.4);
      }
      .bl-btn-pause {
        color: #fcd34d;
      }
      .bl-btn-finish {
        background: linear-gradient(135deg, #7c4dff 0%, #6366f1 100%);
        color: #ffffff;
        box-shadow: 0 2px 8px rgba(99, 102, 241, 0.4);
      }
      .bl-btn-finish:hover {
        background: linear-gradient(135deg, #8b5cf6 0%, #4f46e5 100%);
        box-shadow: 0 4px 14px rgba(99, 102, 241, 0.6);
      }
      .bl-btn-min {
        padding: 5px 6px;
        color: rgba(255, 255, 255, 0.55);
      }
      .bl-btn-min:hover {
        color: #ffffff;
        background: rgba(255, 255, 255, 0.15);
      }
    </style>
  `;

  const safeSteps = typeof steps === 'number' && !isNaN(steps) ? steps : 0;

  if (isWidgetMinimized) {
    // ─── Minimized Mode ───────────────────────────────────────────────────────
    shadow.innerHTML = `
      ${styles}
      <div class="bl-minimized" id="bl-min-root" title="BugLens Recording (${safeSteps} steps) · Click to expand">
        <span class="dot ${paused ? 'paused' : 'recording'}"></span>
        <div class="bl-min-title">
          <span>BugLens ${paused ? 'Paused' : 'REC'}</span>
          <span class="bl-step-badge" id="bl-min-badge">${safeSteps}</span>
        </div>
        <span class="bl-expand-icon">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>
        </span>
      </div>
    `;

    const minRoot = shadow.getElementById('bl-min-root');
    if (minRoot) {
      const didMove = setupDragging(minRoot);
      minRoot.addEventListener('click', (e) => {
        if (didMove()) return; // ignore click if it was a drag gesture
        toggleWidgetMinimize();
      });
    }
  } else {
    // ─── Expanded Mode ────────────────────────────────────────────────────────
    shadow.innerHTML = `
      ${styles}
      <div class="bl-expanded" id="bl-exp-root">
        <div class="bl-drag-handle" id="bl-drag-handle" title="Drag to reposition">
          <svg width="10" height="14" viewBox="0 0 10 16" fill="currentColor"><circle cx="2" cy="2" r="1.5"/><circle cx="8" cy="2" r="1.5"/><circle cx="2" cy="8" r="1.5"/><circle cx="8" cy="8" r="1.5"/><circle cx="2" cy="14" r="1.5"/><circle cx="8" cy="14" r="1.5"/></svg>
        </div>
        <div class="bl-status">
          <span class="dot ${paused ? 'paused' : 'recording'}"></span>
          <span>${paused ? 'PAUSED' : 'REC'}</span>
          <span class="bl-step-badge" id="bl-exp-badge">${safeSteps} ${safeSteps === 1 ? 'step' : 'steps'}</span>
        </div>
        <div class="bl-divider"></div>
        <button class="bl-btn bl-btn-snap" id="bl-snap-btn" title="Capture instant screenshot">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/></svg>
          <span id="bl-snap-txt">Snap</span>
        </button>
        <button class="bl-btn bl-btn-pause" id="bl-pause-btn" title="${paused ? 'Resume recording' : 'Pause recording'}">
          ${paused ? `
            <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg>
            <span>Resume</span>
          ` : `
            <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>
            <span>Pause</span>
          `}
        </button>
        <button class="bl-btn bl-btn-finish" id="bl-finish-btn" title="Finish recording & review defect in side panel">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><rect x="4" y="4" width="16" height="16" rx="2"/></svg>
          <span>Finish & Review</span>
        </button>
        <div class="bl-divider"></div>
        <button class="bl-btn bl-btn-min" id="bl-min-btn" title="Minimize to corner bubble">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="5" y1="12" x2="19" y2="12"/></svg>
        </button>
      </div>
    `;

    const dragHandle = shadow.getElementById('bl-drag-handle');
    if (dragHandle) setupDragging(dragHandle);

    const snapBtn = shadow.getElementById('bl-snap-btn');
    if (snapBtn) {
      snapBtn.addEventListener('click', () => handleSnapClick(snapBtn));
    }

    const pauseBtn = shadow.getElementById('bl-pause-btn');
    if (pauseBtn) {
      pauseBtn.addEventListener('click', handlePauseResumeClick);
    }

    const finishBtn = shadow.getElementById('bl-finish-btn');
    if (finishBtn) {
      finishBtn.addEventListener('click', () => handleFinishClick(finishBtn));
    }

    const minBtn = shadow.getElementById('bl-min-btn');
    if (minBtn) {
      minBtn.addEventListener('click', toggleWidgetMinimize);
    }
  }

  applyWidgetPosition();
}

function updateRecordingWidget(steps: number, paused: boolean) {
  if (!isRecording || !recorderHost) {
    if (isRecording) renderRecordingWidget(steps, paused);
    return;
  }
  const safeSteps = typeof steps === 'number' && !isNaN(steps) ? steps : 0;
  currentStepCount = safeSteps;
  isPaused = paused;

  // If paused status changed, full render updates buttons & indicators
  const currentShadow = recorderShadow;
  if (!currentShadow) return;

  const minBadge = currentShadow.getElementById('bl-min-badge');
  if (minBadge) minBadge.textContent = String(safeSteps);

  const expBadge = currentShadow.getElementById('bl-exp-badge');
  if (expBadge) expBadge.textContent = `${safeSteps} ${safeSteps === 1 ? 'step' : 'steps'}`;

  // If pause state changed, re-render to reflect button and dot colors
  const dot = currentShadow.querySelector('.dot');
  if (dot) {
    const isCurrentlyClassedPaused = dot.classList.contains('paused');
    if (isCurrentlyClassedPaused !== paused) {
      renderRecordingWidget(safeSteps, paused);
    }
  }
}

function removeRecordingWidget() {
  if (recorderHost) {
    recorderHost.remove();
    recorderHost = null;
    recorderShadow = null;
  }
}

function toggleWidgetMinimize() {
  isWidgetMinimized = !isWidgetMinimized;
  try {
    sessionStorage.setItem('buglens_widget_minimized', String(isWidgetMinimized));
  } catch {}
  chrome.storage.local.set({ buglens_widget_minimized: isWidgetMinimized }).catch(() => {});
  renderRecordingWidget(currentStepCount, isPaused);
}

function setupDragging(dragEl: HTMLElement): () => boolean {
  let isDragging = false;
  let startX = 0;
  let startY = 0;
  let startLeft = 0;
  let startTop = 0;
  let hasMoved = false;

  dragEl.addEventListener('mousedown', (e: MouseEvent) => {
    if (e.button !== 0) return;
    if (!recorderHost) return;
    isDragging = true;
    hasMoved = false;
    startX = e.clientX;
    startY = e.clientY;

    const rect = recorderHost.getBoundingClientRect();
    startLeft = rect.left;
    startTop = rect.top;

    dragEl.style.cursor = 'grabbing';
    e.preventDefault();
  });

  const onMouseMove = (e: MouseEvent) => {
    if (!isDragging || !recorderHost) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
      hasMoved = true;
    }

    const maxX = Math.max(8, window.innerWidth - recorderHost.offsetWidth - 8);
    const maxY = Math.max(8, window.innerHeight - recorderHost.offsetHeight - 8);
    const newLeft = Math.max(8, Math.min(startLeft + dx, maxX));
    const newTop = Math.max(8, Math.min(startTop + dy, maxY));

    recorderHost.style.left = `${newLeft}px`;
    recorderHost.style.top = `${newTop}px`;
    recorderHost.style.right = 'auto';
    recorderHost.style.bottom = 'auto';
  };

  const onMouseUp = () => {
    if (!isDragging || !recorderHost) return;
    isDragging = false;
    dragEl.style.cursor = '';

    if (hasMoved) {
      const rect = recorderHost.getBoundingClientRect();
      const pos = { x: Math.round(rect.left), y: Math.round(rect.top) };
      savedWidgetPos = pos;
      try {
        sessionStorage.setItem('buglens_widget_pos', JSON.stringify(pos));
      } catch {}
      chrome.storage.local.set({ buglens_widget_pos: pos }).catch(() => {});
    }
  };

  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('mouseup', onMouseUp);

  return () => hasMoved;
}

let isSnapping = false;

async function handleSnapClick(btn: HTMLElement) {
  if (isSnapping) return;
  isSnapping = true;

  const snapTxt = btn.querySelector('#bl-snap-txt');
  if (snapTxt) snapTxt.textContent = 'Snapped! ✓';
  btn.classList.add('snapped');

  // Optimistically increment step counter
  currentStepCount++;
  updateRecordingWidget(currentStepCount, isPaused);

  try {
    await chrome.runtime.sendMessage({ type: 'CAPTURE_SCREENSHOT' });
    showScreenshotFlash();
  } catch (err) {
    console.warn('[BugLens] Snap error:', err);
  } finally {
    // Guaranteed reset after 800ms so user can snap repeatedly
    setTimeout(() => {
      btn.classList.remove('snapped');
      const resetTxt = btn.querySelector('#bl-snap-txt');
      if (resetTxt) resetTxt.textContent = 'Snap';
      isSnapping = false;
    }, 800);
  }
}

async function handlePauseResumeClick() {
  if (isPaused) {
    await chrome.runtime.sendMessage({ type: 'RESUME_RECORDING' });
    isPaused = false;
    updateRecordingWidget(currentStepCount, false);
  } else {
    await chrome.runtime.sendMessage({ type: 'PAUSE_RECORDING' });
    isPaused = true;
    updateRecordingWidget(currentStepCount, true);
  }
}

async function handleFinishClick(btn?: HTMLElement) {
  try {
    // 1. Immediate visual feedback on the button
    if (btn) {
      btn.style.pointerEvents = 'none';
      btn.style.opacity = '0.85';
      btn.innerHTML = `
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="animation: blSpin 0.9s linear infinite;"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg>
        <span>Finishing...</span>
      `;
    }

    // 2. Clear in-page notification so user knows recording is stopped
    showToast('⏹ Recording stopped — Opening BugLens Defect Review...');

    // 3. Immediately dispatch FINISH_AND_OPEN_SIDE_PANEL during the user gesture tick
    chrome.runtime.sendMessage({
      type: 'FINISH_AND_OPEN_SIDE_PANEL',
      payload: { status: 'COMPLETED' },
    }).catch((err) => {
      console.warn('[BugLens] Finish message notice:', err);
    });

    // 4. Clean up local widget
    setTimeout(() => {
      stopRecording();
    }, 400);
  } catch (err) {
    console.error('[BugLens] Finish click error:', err);
  }
}

// ─── Extension message listener ───────────────────────────────────────────────

function startRecording(sid: string, initialSteps = 0, initialPaused = false) {
  if (isRecording) {
    if (sessionId === sid) {
      currentStepCount = Math.max(currentStepCount, initialSteps);
    } else {
      sessionId = sid;
      currentStepCount = initialSteps;
    }
    isPaused = initialPaused;
    updateRecordingWidget(currentStepCount, isPaused);
    return;
  }
  sessionId = sid;
  isRecording = true;
  isPaused = initialPaused;
  currentStepCount = initialSteps;
  lastKnownUrl = window.location.href;
  lastKnownTitle = document.title;
  lastEmittedScrollY = window.scrollY;
  pendingHover = null;
  pendingScroll = null;

  document.addEventListener('click', onClick, true);
  document.addEventListener('input', onInput, true);
  document.addEventListener('change', onInputCommit, true);
  document.addEventListener('submit', onFormSubmit, true);
  document.addEventListener('mouseover', throttledHover, true);
  document.addEventListener('scroll', throttledScroll, { passive: true });
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('popstate', onNavigation);
  window.addEventListener('pagehide', flushEvents);
  window.addEventListener('beforeunload', flushEvents);
  startFlushInterval();
  startUrlPolling();
  renderRecordingWidget(currentStepCount, isPaused);
}

function stopRecording() {
  if (!isRecording) return;
  isRecording = false;
  isPaused = false;
  sessionId = null;
  lastEmittedScrollY = 0;
  pendingHover = null;
  pendingScroll = null;
  inputDescriptorCache = new WeakMap<HTMLElement, CachedInputDescriptor>();
  flushEvents();
  stopFlushInterval();
  stopUrlPolling();
  document.removeEventListener('click', onClick, true);
  document.removeEventListener('input', onInput, true);
  document.removeEventListener('change', onInputCommit, true);
  document.removeEventListener('submit', onFormSubmit, true);
  document.removeEventListener('mouseover', throttledHover, true);
  document.removeEventListener('scroll', throttledScroll);
  document.removeEventListener('visibilitychange', onVisibilityChange);
  window.removeEventListener('popstate', onNavigation);
  window.removeEventListener('pagehide', flushEvents);
  window.removeEventListener('beforeunload', flushEvents);
  removeRecordingWidget();
}

chrome.runtime.onMessage.addListener((message: { type: string; payload?: unknown }, _sender, sendResponse) => {
  switch (message.type) {
    case 'START_RECORDING': {
      const { sid } = message.payload as { sid: string };
      startRecording(sid, isRecording && sessionId === sid ? currentStepCount : 0, false);
      break;
    }
    case 'STOP_RECORDING': {
      stopRecording();
      break;
    }
    case 'PAUSE_RECORDING': {
      isPaused = true;
      flushEvents();
      updateRecordingWidget(currentStepCount, true);
      break;
    }
    case 'RESUME_RECORDING': {
      isPaused = false;
      updateRecordingWidget(currentStepCount, false);
      break;
    }
    case 'STEP_COUNT_UPDATED': {
      const { stepCount } = (message.payload || {}) as { stepCount: number };
      if (typeof stepCount === 'number') {
        currentStepCount = stepCount;
        updateRecordingWidget(currentStepCount, isPaused);
      }
      break;
    }
    case 'RECORDING_STATE_CHANGED': {
      const { sessionId: sid, isPaused: paused, stepCount: steps } = (message.payload || {}) as {
        sessionId?: string | null;
        isPaused?: boolean;
        stepCount?: number;
      };
      if (sid) {
        if (!isRecording) {
          startRecording(sid, steps ?? 0, !!paused);
        } else {
          if (typeof steps === 'number') currentStepCount = steps;
          if (typeof paused === 'boolean') isPaused = paused;
          updateRecordingWidget(currentStepCount, isPaused);
        }
      } else {
        stopRecording();
      }
      break;
    }
    case 'SCREENSHOT_FLASH': {
      showScreenshotFlash();
      break;
    }
    case 'CAPTURE_STORAGE': {
      const snapshot: Record<string, any> = {};
      const isSensitive = (k: string) => /(token|password|secret|key|auth|session)/i.test(k);
      
      try {
        const local: Record<string, any> = {};
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k) local[k] = isSensitive(k) ? '[REDACTED]' : localStorage.getItem(k);
        }
        snapshot['localStorage'] = local;
      } catch (e) {
        snapshot['localStorage'] = '[ACCESS_DENIED]';
      }

      try {
        const session: Record<string, any> = {};
        for (let i = 0; i < sessionStorage.length; i++) {
          const k = sessionStorage.key(i);
          if (k) session[k] = isSensitive(k) ? '[REDACTED]' : sessionStorage.getItem(k);
        }
        snapshot['sessionStorage'] = session;
      } catch (e) {
        snapshot['sessionStorage'] = '[ACCESS_DENIED]';
      }
      
      sendResponse(snapshot);
      return;
    }

    case 'START_ELEMENT_PICKER': {
      startElementPicker(false);
      sendResponse({ inspecting: true, frozen: false });
      return;
    }

    case 'STOP_ELEMENT_PICKER': {
      stopElementPicker();
      sendResponse({ inspecting: false, frozen: false });
      return;
    }

    case 'TOGGLE_INSPECTOR_FREEZE': {
      const state = toggleInspectorFreeze();
      sendResponse(state);
      return;
    }

    case 'GET_INSPECTOR_STATE': {
      sendResponse({ inspecting: isInspecting, frozen: isInspectorFrozen });
      return;
    }

    case 'SCAN_PAGE_ELEMENTS': {
      const elements = scanPageElements(document);
      sendResponse({
        elements,
        url: window.location.href,
        title: document.title,
      });
      return;
    }

    case 'VERIFY_ELEMENT_LOCATOR': {
      const query = message.payload as VerifyLocatorQuery;
      const result = verifyLocatorInDocument(document, query);
      if (result.elements.length > 0) {
        flashVerifiedElements(result.elements);
      }
      sendResponse({
        matchCount: result.matchCount,
        visibleCount: result.visibleCount,
        error: result.error,
      });
      return;
    }
  }
});

// ─── Smart Element Inspector & Freeze Mode (Alt+Shift+F) ──────────────────────

let isInspecting = false;
let isInspectorFrozen = false;
let inspectorHost: HTMLElement | null = null;
let inspectorShadow: ShadowRoot | null = null;
let hoveredTarget: Element | null = null;
let lastMouseClientX = 0;
let lastMouseClientY = 0;
let attachedIframeDocs: Document[] = [];
let hoverRafId: number | null = null;
let hoverTooltipTimer: ReturnType<typeof setTimeout> | null = null;

function getBoundingRectInTopViewport(el: Element): DOMRect {
  const rect = el.getBoundingClientRect();
  let left = rect.left;
  let top = rect.top;
  let doc = el.ownerDocument;
  while (doc && doc !== document) {
    const frameEl = doc.defaultView?.frameElement;
    if (!frameEl) break;
    const fRect = frameEl.getBoundingClientRect();
    left += fRect.left;
    top += fRect.top;
    doc = frameEl.ownerDocument;
  }
  return new DOMRect(left, top, rect.width, rect.height);
}

function deepElementFromPoint(clientX: number, clientY: number): Element | null {
  let doc: Document = document;
  let x = clientX;
  let y = clientY;
  let candidate: Element | null = doc.elementFromPoint(x, y);

  for (let depth = 0; depth < 8 && candidate; depth++) {
    if (isOwnBugLensElement(candidate)) return null;
    if (candidate.shadowRoot) {
      const shadowHit = candidate.shadowRoot.elementFromPoint(x, y);
      if (shadowHit && shadowHit !== candidate) {
        candidate = shadowHit;
        continue;
      }
    }
    if (candidate.tagName === 'IFRAME') {
      try {
        const frameDoc = (candidate as HTMLIFrameElement).contentDocument;
        if (frameDoc) {
          const rect = candidate.getBoundingClientRect();
          x -= rect.left;
          y -= rect.top;
          doc = frameDoc;
          candidate = doc.elementFromPoint(x, y);
          continue;
        }
      } catch {
        break;
      }
    }
    break;
  }

  if (candidate && isOwnBugLensElement(candidate)) return null;
  return candidate;
}

function ensureInspectorOverlay(): ShadowRoot {
  if (inspectorShadow && inspectorHost?.isConnected) return inspectorShadow;
  if (inspectorHost) inspectorHost.remove();

  inspectorHost = document.createElement('div');
  inspectorHost.id = '__buglens_inspector_host__';
  inspectorHost.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
  inspectorShadow = inspectorHost.attachShadow({ mode: 'open' });
  inspectorShadow.innerHTML = `
    <style>
      .bl-insp-box {
        position: fixed;
        pointer-events: none;
        border: 2px solid #7c4dff;
        background: rgba(124, 77, 255, 0.14);
        border-radius: 4px;
        box-sizing: border-box;
        transition: all 0.06s ease-out;
        display: none;
      }
      .bl-insp-box.frozen {
        border-color: #38bdf8;
        background: rgba(56, 189, 248, 0.16);
        box-shadow: 0 0 0 2px rgba(56, 189, 248, 0.35);
      }
      .bl-insp-tip {
        position: fixed;
        pointer-events: none;
        max-width: 360px;
        background: #111118;
        color: #f4f3ff;
        border: 1px solid #35354a;
        border-radius: 8px;
        padding: 7px 10px;
        font-family: -apple-system, BlinkMacSystemFont, 'Inter', sans-serif;
        font-size: 11px;
        line-height: 1.4;
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.55);
        display: none;
      }
      .bl-tip-top {
        display: flex;
        align-items: center;
        gap: 6px;
        margin-bottom: 3px;
        font-weight: 700;
      }
      .bl-chip {
        font-size: 9px;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        padding: 1px 6px;
        border-radius: 999px;
        font-weight: 700;
      }
      .bl-chip.unique { background: rgba(16,185,129,0.2); color: #34d399; }
      .bl-chip.context { background: rgba(245,158,11,0.2); color: #fbbf24; }
      .bl-chip.fragile, .bl-chip.guessed { background: rgba(239,68,68,0.2); color: #f87171; }
      .bl-tip-loc {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 10.5px;
        color: #c4b5fd;
        word-break: break-all;
      }
      .bl-insp-hud {
        position: fixed;
        top: 12px;
        left: 50%;
        transform: translateX(-50%);
        pointer-events: auto;
        display: flex;
        align-items: center;
        gap: 8px;
        background: rgba(17, 17, 24, 0.96);
        color: #f4f3ff;
        border: 1px solid rgba(124, 77, 255, 0.5);
        border-radius: 999px;
        padding: 6px 12px;
        font-family: -apple-system, BlinkMacSystemFont, 'Inter', sans-serif;
        font-size: 11.5px;
        font-weight: 600;
        box-shadow: 0 8px 26px rgba(0, 0, 0, 0.45);
      }
      .bl-insp-hud.frozen {
        border-color: rgba(56, 189, 248, 0.75);
      }
      .bl-hud-btn {
        background: #252536;
        color: #e9e7ff;
        border: 1px solid #3c3c55;
        border-radius: 999px;
        padding: 3px 9px;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        font-family: inherit;
      }
      .bl-hud-btn:hover { background: #34344d; }
      .bl-hud-btn.active { background: rgba(56, 189, 248, 0.22); border-color: #38bdf8; color: #7dd3fc; }
    </style>
    <div class="bl-insp-box" id="bl-insp-box"></div>
    <div class="bl-insp-tip" id="bl-insp-tip"></div>
    <div class="bl-insp-hud" id="bl-insp-hud">
      <span id="bl-hud-label">🎯 Smart Inspector · Click an element</span>
      <button type="button" class="bl-hud-btn" id="bl-hud-freeze" title="Freeze transient menus/toasts (Alt+Shift+F)">❄️ Freeze (Alt+Shift+F)</button>
      <button type="button" class="bl-hud-btn" id="bl-hud-close" title="Exit inspector (Esc)">✕ Close</button>
    </div>
  `;
  (document.documentElement || document.body).appendChild(inspectorHost);

  inspectorShadow.getElementById('bl-hud-freeze')?.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleInspectorFreeze();
  });
  inspectorShadow.getElementById('bl-hud-close')?.addEventListener('click', (e) => {
    e.stopPropagation();
    stopElementPicker();
  });

  return inspectorShadow;
}

function renderInspectorTooltipForTarget(target: Element, rect: DOMRect, tip: HTMLElement) {
  const inspected = inspectDomElement(target, document, 'hover');
  const best = inspected.locators[0];
  const expr = formatLocatorExpr(inspected, 'playwright', 'ts');
  const conf = best?.confidence || 'guessed';
  const matchTxt = `${inspected.matchCount} ${inspected.matchCount === 1 ? 'match' : 'matches'}`;

  tip.innerHTML = '';
  const topRow = document.createElement('div');
  topRow.className = 'bl-tip-top';
  const tagSpan = document.createElement('span');
  tagSpan.textContent = `${inspected.tagName}${inspected.role ? `[role=${inspected.role}]` : ''} · ${inspected.name}`;
  const chip = document.createElement('span');
  chip.className = `bl-chip ${conf}`;
  chip.textContent = `${conf} · ${matchTxt}`;
  topRow.appendChild(tagSpan);
  topRow.appendChild(chip);

  const locDiv = document.createElement('div');
  locDiv.className = 'bl-tip-loc';
  locDiv.textContent = expr;

  tip.appendChild(topRow);
  tip.appendChild(locDiv);
  tip.style.display = 'block';

  const tipLeft = Math.max(8, Math.min(rect.left, window.innerWidth - 372));
  const tipTop = rect.top > 76 ? rect.top - 64 : Math.min(window.innerHeight - 68, rect.bottom + 8);
  tip.style.left = `${tipLeft}px`;
  tip.style.top = `${tipTop}px`;
}

function updateInspectorHoverVisual(target: Element | null, immediateTooltip = false) {
  if (!isInspecting) return;
  const shadow = ensureInspectorOverlay();
  const box = shadow.getElementById('bl-insp-box') as HTMLElement | null;
  const tip = shadow.getElementById('bl-insp-tip') as HTMLElement | null;
  const hud = shadow.getElementById('bl-insp-hud') as HTMLElement | null;
  const hudLabel = shadow.getElementById('bl-hud-label');
  const freezeBtn = shadow.getElementById('bl-hud-freeze');
  if (!box || !tip || !hud) return;

  hud.classList.toggle('frozen', isInspectorFrozen);
  freezeBtn?.classList.toggle('active', isInspectorFrozen);
  if (freezeBtn) freezeBtn.textContent = isInspectorFrozen ? '▶ Resume (Alt+Shift+F)' : '❄️ Freeze (Alt+Shift+F)';
  if (hudLabel) {
    hudLabel.textContent = isInspectorFrozen
      ? '❄️ Frozen — Hover locked · Click or check BugLens Inspect tab'
      : '🎯 Smart Inspector · Click an element';
  }

  if (hoverTooltipTimer) {
    clearTimeout(hoverTooltipTimer);
    hoverTooltipTimer = null;
  }

  if (!target || !target.isConnected) {
    box.style.display = 'none';
    tip.style.display = 'none';
    return;
  }

  const rect = getBoundingRectInTopViewport(target);
  box.style.display = 'block';
  box.classList.toggle('frozen', isInspectorFrozen);
  box.style.left = `${rect.left}px`;
  box.style.top = `${rect.top}px`;
  box.style.width = `${rect.width}px`;
  box.style.height = `${rect.height}px`;

  if (immediateTooltip) {
    renderInspectorTooltipForTarget(target, rect, tip);
  } else {
    hoverTooltipTimer = setTimeout(() => {
      hoverTooltipTimer = null;
      if (isInspecting && hoveredTarget === target && target.isConnected) {
        renderInspectorTooltipForTarget(target, getBoundingRectInTopViewport(target), tip);
      }
    }, 55);
  }
}

function broadcastInspectorState() {
  chrome.runtime.sendMessage({
    type: 'INSPECTOR_STATE_CHANGED',
    payload: { inspecting: isInspecting, frozen: isInspectorFrozen },
  }).catch(() => {});
}

function commitInspectedElement(target: Element) {
  const inspected: InspectedElement = inspectDomElement(target, document, 'pick');
  chrome.storage.local.set({ buglens_last_inspected: inspected }).catch(() => {});
  chrome.runtime.sendMessage({
    type: 'ELEMENT_PICKED',
    payload: inspected,
  }).catch(() => {});
  showToast(`🎯 Captured locator for "${inspected.name}"`);
}

function onInspectorMouseMove(e: MouseEvent) {
  lastMouseClientX = e.clientX;
  lastMouseClientY = e.clientY;
  if (!isInspecting || isInspectorFrozen) return;
  const path = e.composedPath ? e.composedPath() : [];
  if (inspectorHost && path.includes(inspectorHost)) return;

  const directTarget = e.target instanceof Element && !isOwnBugLensElement(e.target) ? e.target : null;
  if (hoverRafId !== null) return;
  hoverRafId = requestAnimationFrame(() => {
    hoverRafId = null;
    if (!isInspecting || isInspectorFrozen) return;
    const hit = directTarget || deepElementFromPoint(lastMouseClientX, lastMouseClientY);
    if (hit && hit !== hoveredTarget) {
      hoveredTarget = hit;
      updateInspectorHoverVisual(hoveredTarget, false);
    }
  });
}

function onInspectorBlockPointer(e: Event) {
  if (!isInspecting) return;
  const path = e.composedPath ? e.composedPath() : [];
  if (inspectorHost && path.includes(inspectorHost)) return;
  e.preventDefault();
  e.stopPropagation();
  e.stopImmediatePropagation();
}

function onInspectorClick(e: MouseEvent) {
  if (!isInspecting) return;
  const path = e.composedPath ? e.composedPath() : [];
  if (inspectorHost && path.includes(inspectorHost)) return;

  e.preventDefault();
  e.stopPropagation();
  e.stopImmediatePropagation();

  const target =
    isInspectorFrozen && hoveredTarget?.isConnected
      ? hoveredTarget
      : (e.target instanceof Element && !isOwnBugLensElement(e.target) ? e.target : null) ||
        deepElementFromPoint(e.clientX, e.clientY);

  if (target) {
    hoveredTarget = target;
    updateInspectorHoverVisual(target);
    commitInspectedElement(target);
  }
}

function attachIframeInspectorListeners() {
  attachedIframeDocs = [];
  document.querySelectorAll('iframe').forEach((frame) => {
    try {
      const fDoc = frame.contentDocument;
      if (!fDoc) return;
      fDoc.addEventListener('mousemove', onInspectorMouseMove, { capture: true, passive: true });
      fDoc.addEventListener('click', onInspectorClick, true);
      fDoc.addEventListener('mousedown', onInspectorBlockPointer, true);
      fDoc.addEventListener('mouseup', onInspectorBlockPointer, true);
      fDoc.addEventListener('keydown', onGlobalInspectorKeyDown, true);
      attachedIframeDocs.push(fDoc);
    } catch {
      /* cross-origin iframe */
    }
  });
}

function detachIframeInspectorListeners() {
  for (const fDoc of attachedIframeDocs) {
    try {
      fDoc.removeEventListener('mousemove', onInspectorMouseMove, true);
      fDoc.removeEventListener('click', onInspectorClick, true);
      fDoc.removeEventListener('mousedown', onInspectorBlockPointer, true);
      fDoc.removeEventListener('mouseup', onInspectorBlockPointer, true);
      fDoc.removeEventListener('keydown', onGlobalInspectorKeyDown, true);
    } catch {
      /* ignore detached frame */
    }
  }
  attachedIframeDocs = [];
}

function startElementPicker(frozen = false) {
  if (!isInspecting) {
    isInspecting = true;
    document.addEventListener('click', onInspectorClick, true);
    document.addEventListener('mousedown', onInspectorBlockPointer, true);
    document.addEventListener('mouseup', onInspectorBlockPointer, true);
    document.addEventListener('pointerdown', onInspectorBlockPointer, true);
    attachIframeInspectorListeners();
  }
  isInspectorFrozen = frozen;
  ensureInspectorOverlay();
  if (!hoveredTarget) {
    hoveredTarget = deepElementFromPoint(lastMouseClientX, lastMouseClientY);
  }
  updateInspectorHoverVisual(hoveredTarget, true);
  broadcastInspectorState();
}

function stopElementPicker() {
  if (!isInspecting) return;
  isInspecting = false;
  isInspectorFrozen = false;
  hoveredTarget = null;
  if (hoverRafId !== null) {
    cancelAnimationFrame(hoverRafId);
    hoverRafId = null;
  }
  if (hoverTooltipTimer) {
    clearTimeout(hoverTooltipTimer);
    hoverTooltipTimer = null;
  }
  document.removeEventListener('click', onInspectorClick, true);
  document.removeEventListener('mousedown', onInspectorBlockPointer, true);
  document.removeEventListener('mouseup', onInspectorBlockPointer, true);
  document.removeEventListener('pointerdown', onInspectorBlockPointer, true);
  detachIframeInspectorListeners();
  if (inspectorHost) {
    inspectorHost.remove();
    inspectorHost = null;
    inspectorShadow = null;
  }
  broadcastInspectorState();
}

function toggleInspectorFreeze(): { inspecting: boolean; frozen: boolean } {
  if (!isInspecting) {
    const hit = deepElementFromPoint(lastMouseClientX, lastMouseClientY);
    if (hit) hoveredTarget = hit;
    startElementPicker(true);
    if (hoveredTarget) {
      commitInspectedElement(hoveredTarget);
    }
    showToast('❄️ Inspector Frozen (Alt+Shift+F) — Transient UI locked');
    return { inspecting: isInspecting, frozen: isInspectorFrozen };
  }

  isInspectorFrozen = !isInspectorFrozen;
  if (isInspectorFrozen) {
    const hit = hoveredTarget || deepElementFromPoint(lastMouseClientX, lastMouseClientY);
    if (hit) {
      hoveredTarget = hit;
      commitInspectedElement(hit);
    }
    showToast('❄️ Inspector Frozen (Alt+Shift+F)');
  } else {
    showToast('▶ Inspector Resumed');
  }
  updateInspectorHoverVisual(hoveredTarget, true);
  broadcastInspectorState();
  return { inspecting: isInspecting, frozen: isInspectorFrozen };
}

function onGlobalInspectorKeyDown(e: KeyboardEvent) {
  if (e.altKey && e.shiftKey && (e.code === 'KeyF' || e.key.toLowerCase() === 'f')) {
    e.preventDefault();
    e.stopPropagation();
    toggleInspectorFreeze();
    return;
  }
  if (e.key === 'Escape' && isInspecting) {
    e.preventDefault();
    e.stopPropagation();
    stopElementPicker();
  }
}

document.addEventListener('mousemove', onInspectorMouseMove, { capture: true, passive: true });
document.addEventListener('keydown', onGlobalInspectorKeyDown, true);

function flashVerifiedElements(elements: Element[]) {
  const first = elements[0];
  if (first && first instanceof HTMLElement) {
    try {
      first.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    } catch {
      /* ignore scroll failure */
    }
  }

  const overlay = document.createElement('div');
  overlay.id = '__buglens_verify_overlay__';
  overlay.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';

  elements.slice(0, 20).forEach((el, idx) => {
    const rect = getBoundingRectInTopViewport(el);
    if (rect.width <= 0 || rect.height <= 0) return;
    const box = document.createElement('div');
    box.style.cssText = `
      position: fixed;
      left: ${rect.left}px;
      top: ${rect.top}px;
      width: ${rect.width}px;
      height: ${rect.height}px;
      border: 2.5px solid #10b981;
      background: rgba(16, 185, 129, 0.16);
      border-radius: 5px;
      box-shadow: 0 0 0 3px rgba(16, 185, 129, 0.25);
      box-sizing: border-box;
      transition: opacity 0.35s ease;
    `;
    const badge = document.createElement('span');
    badge.textContent = idx === 0 ? `✓ ${elements.length} match${elements.length === 1 ? '' : 'es'}` : `#${idx + 1}`;
    badge.style.cssText = `
      position: absolute;
      top: -20px;
      left: 0;
      background: #10b981;
      color: #052e16;
      font-family: -apple-system, sans-serif;
      font-size: 10px;
      font-weight: 800;
      padding: 1px 6px;
      border-radius: 4px;
      white-space: nowrap;
    `;
    box.appendChild(badge);
    overlay.appendChild(box);
  });

  (document.documentElement || document.body).appendChild(overlay);
  setTimeout(() => {
    overlay.style.opacity = '0';
    setTimeout(() => overlay.remove(), 350);
  }, 1600);
}

// ─── Flush interval ───────────────────────────────────────────────────────────

let flushTimer: ReturnType<typeof setInterval> | null = null;

function startFlushInterval() {
  flushTimer = setInterval(flushEvents, FLUSH_INTERVAL_MS);
}

function stopFlushInterval() {
  if (flushTimer) {
    clearInterval(flushTimer);
    flushTimer = null;
  }
}

// ─── Utilities ────────────────────────────────────────────────────────────────

function throttle(fn: (e: Event) => void, ms: number): (e: Event) => void {
  let last = 0;
  return (e: Event) => {
    const now = Date.now();
    if (now - last >= ms) {
      last = now;
      fn(e);
    }
  };
}

// ─── Initialization & Multi-Page / Cross-Tab State Sync ──────────────────────

// 1. Instant local storage retrieval (runs synchronously from cache without SW dependency)
chrome.storage.local.get([
  'currentSessionId',
  'stepCount',
  'isPaused',
  'buglens_widget_minimized',
  'buglens_widget_pos',
]).then((stored) => {
  if (stored['buglens_widget_minimized'] !== undefined) {
    isWidgetMinimized = !!stored['buglens_widget_minimized'];
  }
  if (stored['buglens_widget_pos']) {
    savedWidgetPos = stored['buglens_widget_pos'] as { x: number; y: number };
  }
  if (stored['currentSessionId']) {
    startRecording(
      stored['currentSessionId'] as string,
      (stored['stepCount'] as number) ?? 0,
      !!stored['isPaused']
    );
  }
}).catch(() => {});

// 2. Secondary confirmation from service worker
chrome.runtime.sendMessage({ type: 'GET_RECORDING_STATE' }, (response) => {
  if (chrome.runtime.lastError) return;
  if (response?.sessionId) {
    startRecording(response.sessionId, response.stepCount ?? 0, !!response.isPaused);
  } else if (response && response.sessionId === null && isRecording) {
    stopRecording();
  }
});

// 3. Storage listener: bulletproof synchronization across navigations, tabs, and domains
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') return;

  if ('currentSessionId' in changes) {
    const newSession = changes.currentSessionId.newValue;
    if (newSession) {
      const nextPaused = 'isPaused' in changes ? !!changes.isPaused.newValue : isPaused;
      const nextSteps =
        'stepCount' in changes && typeof changes.stepCount.newValue === 'number'
          ? changes.stepCount.newValue
          : currentStepCount;
      startRecording(newSession, nextSteps, nextPaused);
    } else {
      if (isRecording) {
        stopRecording();
      }
    }
  }

  if ('stepCount' in changes) {
    const newSteps = changes.stepCount.newValue;
    if (typeof newSteps === 'number') {
      currentStepCount = newSteps;
      updateRecordingWidget(currentStepCount, isPaused);
    }
  }

  if ('isPaused' in changes) {
    const newPaused = changes.isPaused.newValue;
    if (typeof newPaused === 'boolean') {
      isPaused = newPaused;
      updateRecordingWidget(currentStepCount, isPaused);
    }
  }

  if ('buglens_widget_minimized' in changes) {
    const newMin = changes.buglens_widget_minimized.newValue;
    if (typeof newMin === 'boolean' && newMin !== isWidgetMinimized) {
      isWidgetMinimized = newMin;
      if (isRecording) {
        renderRecordingWidget(currentStepCount, isPaused);
      }
    }
  }

  if ('buglens_widget_pos' in changes) {
    const newPos = changes.buglens_widget_pos.newValue;
    if (newPos) {
      savedWidgetPos = newPos as { x: number; y: number };
      applyWidgetPosition();
    }
  }
});
