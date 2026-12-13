/**
 * BugLens — DOM Locator Extraction, Ranking, Scanning & Verification Engine
 *
 * Runs inside the content script (page DOM) to:
 *  - Extract ranked, resilient locators for any clicked/hovered element ("Pick one")
 *  - Explain confidence ("unique" | "context" | "fragile" | "guessed") and rationale
 *  - Handle same-origin iframes, open Shadow DOM, and repeated table/list row anchors
 *  - Scan key interactive elements on the screen ("Find all")
 *  - Verify any locator live against the page DOM ("Verify")
 */

import type {
  ElementAction,
  ElementKind,
  InspectedElement,
  LocatorConfidence,
  LocatorStrategy,
  RankedLocator,
  RowAnchorInfo,
} from './testCodeGen';
import { toCamelCase } from './testCodeGen';

const OWN_HOST_IDS = new Set([
  '__buglens_recorder_host__',
  '__buglens_inspector_host__',
  '__buglens_verify_overlay__',
  '__bugbuddy_click_highlight__',
  '__bugbuddy_toast__',
]);

const TEST_ID_ATTRS = ['data-testid', 'data-test-id', 'data-test', 'data-cy', 'data-qa'] as const;

export function isOwnBugLensElement(el: Element | null): boolean {
  let cur: Element | null = el;
  while (cur) {
    if (cur.id && OWN_HOST_IDS.has(cur.id)) return true;
    const root = cur.getRootNode();
    if (root instanceof ShadowRoot) {
      cur = root.host;
    } else {
      cur = cur.parentElement;
    }
  }
  return false;
}

export function isDynamicId(id: string): boolean {
  if (!id) return false;
  if (/^:r[0-9a-z]+:$/i.test(id)) return true; // React useId
  if (/^(ember|ng|mat|mui|radix|headlessui|select2|react|vue|chakra|ant)[-_:]?\d+/i.test(id)) return true;
  if (/[0-9a-f]{8}-[0-9a-f]{4}-/i.test(id)) return true; // UUID
  if (/^[a-z0-9_-]*\d{4,}$/i.test(id)) return true; // trailing 4+ digits
  if (/^[a-z]+[-_][0-9a-f]{6,}$/i.test(id)) return true; // hash suffix
  if (/^[0-9]/.test(id)) return true;
  return false;
}

export function isVisibleElement(el: Element): boolean {
  if (!el.isConnected) return false;
  const win = el.ownerDocument?.defaultView || window;
  const style = win.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

export function cssEscapeIdent(ident: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(ident);
  }
  return ident.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`);
}

export function cssAttrString(val: string): string {
  return `"${val.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export function xpathStringLiteral(val: string): string {
  if (!val.includes("'")) return `'${val}'`;
  if (!val.includes('"')) return `"${val}"`;
  const parts = val.split("'").map((part) => `'${part}'`);
  return `concat(${parts.join(`, "'", `)})`;
}

export function inferAriaRole(el: Element): string | undefined {
  const explicit = el.getAttribute('role')?.trim().toLowerCase();
  if (explicit) return explicit;
  const tag = el.tagName.toLowerCase();
  if (tag === 'button') return 'button';
  if (tag === 'a' && el.hasAttribute('href')) return 'link';
  if (tag === 'select') return 'combobox';
  if (tag === 'textarea') return 'textbox';
  if (tag === 'input') {
    const type = (el.getAttribute('type') || 'text').toLowerCase();
    if (type === 'checkbox') return 'checkbox';
    if (type === 'radio') return 'radio';
    if (type === 'submit' || type === 'button' || type === 'reset') return 'button';
    if (type === 'search') return 'searchbox';
    if (type === 'number') return 'spinbutton';
    if (type === 'range') return 'slider';
    if (type === 'file' || type === 'hidden') return undefined;
    return 'textbox';
  }
  if (/^h[1-6]$/.test(tag)) return 'heading';
  return undefined;
}

export function getFormLabelText(el: Element): string | undefined {
  const doc = el.ownerDocument;
  const id = el.getAttribute('id');
  if (id) {
    try {
      const label = doc.querySelector(`label[for="${cssEscapeIdent(id)}"]`);
      const t = label?.textContent?.replace(/\s+/g, ' ').trim();
      if (t) return t.slice(0, 100);
    } catch {
      /* ignore invalid selector */
    }
  }
  const labelledBy = el.getAttribute('aria-labelledby');
  if (labelledBy) {
    const parts = labelledBy
      .split(/\s+/)
      .map((lid) => doc.getElementById(lid)?.textContent?.trim())
      .filter(Boolean);
    if (parts.length > 0) return parts.join(' ').slice(0, 100);
  }
  const wrappingLabel = el.closest('label');
  if (wrappingLabel) {
    const clone = wrappingLabel.cloneNode(true) as Element;
    clone.querySelectorAll('input, select, textarea').forEach((n) => n.remove());
    const t = clone.textContent?.replace(/\s+/g, ' ').trim();
    if (t) return t.slice(0, 100);
  }
  return undefined;
}

export function getElementDisplayName(el: Element): string {
  const aria = el.getAttribute('aria-label')?.trim();
  if (aria) return aria.slice(0, 80);

  const label = getFormLabelText(el);
  if (label) return label;

  const placeholder = el.getAttribute('placeholder')?.trim();
  if (placeholder) return placeholder.slice(0, 80);

  const title = el.getAttribute('title')?.trim();
  if (title) return title.slice(0, 80);

  const alt = el.getAttribute('alt')?.trim();
  if (alt) return alt.slice(0, 80);

  if (el instanceof HTMLInputElement && ['submit', 'button', 'reset'].includes(el.type.toLowerCase()) && el.value.trim()) {
    return el.value.trim().slice(0, 80);
  }

  const text = (el instanceof HTMLElement ? el.innerText : el.textContent || '')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)[0];
  if (text) return text.slice(0, 80);

  const nameAttr = el.getAttribute('name')?.trim();
  if (nameAttr) return nameAttr.slice(0, 80);

  const imgAlt = el.querySelector('img[alt]')?.getAttribute('alt')?.trim();
  if (imgAlt) return imgAlt.slice(0, 80);

  const svgTitle = el.querySelector('svg title')?.textContent?.trim();
  if (svgTitle) return svgTitle.slice(0, 80);

  for (const attr of TEST_ID_ATTRS) {
    const val = el.getAttribute(attr)?.trim();
    if (val) return val.replace(/[-_]+/g, ' ').slice(0, 80);
  }

  return el.tagName.toLowerCase();
}

function queryCountInRoot(root: Document | ShadowRoot, css: string): number {
  try {
    return root.querySelectorAll(css).length;
  } catch {
    return 0;
  }
}

export function buildCssSelector(el: Element): string {
  const root = el.getRootNode() as Document | ShadowRoot;

  for (const attr of TEST_ID_ATTRS) {
    const val = el.getAttribute(attr)?.trim();
    if (val) {
      const sel = `[${attr}=${cssAttrString(val)}]`;
      if (queryCountInRoot(root, sel) === 1) return sel;
    }
  }

  const id = el.getAttribute('id')?.trim();
  if (id && !isDynamicId(id)) {
    const sel = `#${cssEscapeIdent(id)}`;
    if (queryCountInRoot(root, sel) === 1) return sel;
  }

  const tag = el.tagName.toLowerCase();
  const nameAttr = el.getAttribute('name')?.trim();
  if (nameAttr) {
    const sel = `${tag}[name=${cssAttrString(nameAttr)}]`;
    if (queryCountInRoot(root, sel) === 1) return sel;
  }

  const aria = el.getAttribute('aria-label')?.trim();
  if (aria) {
    const sel = `${tag}[aria-label=${cssAttrString(aria)}]`;
    if (queryCountInRoot(root, sel) === 1) return sel;
  }

  const parts: string[] = [];
  let cur: Element | null = el;
  while (cur && cur.nodeType === 1 && cur !== cur.ownerDocument.documentElement) {
    const cTag = cur.tagName.toLowerCase();
    const curId = cur.getAttribute('id')?.trim();
    if (curId && !isDynamicId(curId)) {
      parts.unshift(`#${cssEscapeIdent(curId)}`);
      break;
    }

    const parent: Element | null = cur.parentElement;
    if (!parent) {
      parts.unshift(cTag);
      break;
    }

    const sameTagSiblings = Array.from(parent.children).filter(
      (c: Element) => c.tagName.toLowerCase() === cTag
    );
    if (sameTagSiblings.length > 1) {
      const idx = sameTagSiblings.indexOf(cur) + 1;
      parts.unshift(`${cTag}:nth-of-type(${idx})`);
    } else {
      parts.unshift(cTag);
    }

    const candidate = parts.join(' > ');
    if (queryCountInRoot(root, candidate) === 1) {
      return candidate;
    }
    cur = parent;
  }

  return parts.join(' > ').slice(0, 500) || tag;
}

export function buildXPath(el: Element): string {
  const doc = el.ownerDocument;
  for (const attr of TEST_ID_ATTRS) {
    const val = el.getAttribute(attr)?.trim();
    if (val) {
      return `//*[@${attr}=${xpathStringLiteral(val)}]`;
    }
  }

  const id = el.getAttribute('id')?.trim();
  if (id && !isDynamicId(id)) {
    return `//*[@id=${xpathStringLiteral(id)}]`;
  }

  const tag = el.tagName.toLowerCase();
  const aria = el.getAttribute('aria-label')?.trim();
  if (aria) {
    const xp = `//${tag}[@aria-label=${xpathStringLiteral(aria)}]`;
    try {
      const snap = doc.evaluate(xp, doc, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
      if (snap.snapshotLength === 1) return xp;
    } catch {
      /* fallback */
    }
  }

  const text = (el instanceof HTMLElement ? el.innerText : el.textContent || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (text && text.length <= 60 && (tag === 'button' || tag === 'a')) {
    const xp = `//${tag}[normalize-space()=${xpathStringLiteral(text)}]`;
    try {
      const snap = doc.evaluate(xp, doc, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
      if (snap.snapshotLength === 1) return xp;
    } catch {
      /* fallback */
    }
  }

  const segments: string[] = [];
  let cur: Element | null = el;
  while (cur && cur.nodeType === 1) {
    const curId = cur.getAttribute('id')?.trim();
    if (curId && !isDynamicId(curId)) {
      segments.unshift(`//*[@id=${xpathStringLiteral(curId)}]`);
      return segments.join('/');
    }
    const cTag = cur.tagName.toLowerCase();
    const parent: Element | null = cur.parentElement;
    if (!parent) {
      segments.unshift(cTag);
      break;
    }
    const siblings = Array.from(parent.children).filter(
      (c: Element) => c.tagName.toLowerCase() === cTag
    );
    const pos = siblings.indexOf(cur) + 1;
    segments.unshift(siblings.length > 1 ? `${cTag}[${pos}]` : cTag);
    cur = parent;
  }
  return '//' + segments.join('/');
}

export function getFrameAndShadowChains(
  el: Element,
  topDoc: Document
): { frameChain: string[]; shadowChain: string[] } {
  const shadowChain: string[] = [];
  let curNode: Node = el;

  while (curNode.getRootNode() instanceof ShadowRoot) {
    const sr = curNode.getRootNode() as ShadowRoot;
    const host = sr.host;
    shadowChain.unshift(buildCssSelector(host));
    curNode = host;
  }

  const frameChain: string[] = [];
  let doc = (curNode as Element).ownerDocument;
  while (doc && doc !== topDoc) {
    const win = doc.defaultView;
    const frameEl = win?.frameElement as Element | null;
    if (!frameEl) break;
    frameChain.unshift(buildCssSelector(frameEl));
    doc = frameEl.ownerDocument;
  }

  return { frameChain, shadowChain };
}

export function detectRowAnchor(el: Element): RowAnchorInfo | undefined {
  const row = el.closest('tr, [role="row"]');
  if (!row || !row.parentElement) return undefined;
  const tag = row.tagName.toLowerCase();
  const rowSelector = tag === 'tr' ? (row.closest('tbody') ? 'table tbody tr' : 'table tr') : '[role="row"]';
  const siblingRows = Array.from(row.parentElement.children).filter(
    (c) => c.tagName === row.tagName && c.getAttribute('role') === row.getAttribute('role')
  );
  if (siblingRows.length < 2) return undefined;

  // Pick a concise cell text in the row that identifies this row
  const cells = Array.from(row.querySelectorAll('td, th, [role="cell"]'));
  for (const cell of cells) {
    if (cell.contains(el)) continue;
    const txt = (cell.textContent || '').replace(/\s+/g, ' ').trim();
    if (!txt || txt.length > 40) continue;
    const otherMatches = siblingRows.filter((r) => (r.textContent || '').includes(txt)).length;
    if (otherMatches === 1) {
      const childRole = inferAriaRole(el);
      return {
        rowSelector,
        rowText: txt,
        ...(childRole ? { childRole } : {}),
        childName: getElementDisplayName(el),
      };
    }
  }
  return undefined;
}

export function inferElementKindAndAction(el: Element): {
  kind: ElementKind;
  suggestedAction: ElementAction;
  group: string;
  sampleValue?: string;
} {
  const tag = el.tagName.toLowerCase();
  const role = inferAriaRole(el);

  if (tag === 'select' || role === 'combobox') {
    const firstOpt =
      el instanceof HTMLSelectElement
        ? Array.from(el.options).find((o) => o.value && !o.disabled)?.text?.trim()
        : undefined;
    return { kind: 'select', suggestedAction: 'select', group: 'Dropdowns', sampleValue: firstOpt || 'Option 1' };
  }

  if (tag === 'textarea') {
    return { kind: 'text', suggestedAction: 'fill', group: 'Text boxes', sampleValue: 'Sample text' };
  }

  if (tag === 'input') {
    const type = (el.getAttribute('type') || 'text').toLowerCase();
    if (type === 'checkbox') return { kind: 'check', suggestedAction: 'check', group: 'Checkboxes' };
    if (type === 'radio') return { kind: 'radio', suggestedAction: 'check', group: 'Radios' };
    if (type === 'file') return { kind: 'file', suggestedAction: 'upload', group: 'File inputs', sampleValue: 'fixtures/sample.png' };
    if (type === 'submit' || type === 'button' || type === 'reset') {
      return { kind: 'button', suggestedAction: 'click', group: 'Buttons' };
    }
    const sample =
      type === 'email'
        ? 'qa.user@example.com'
        : type === 'password'
          ? 'P@ssword123!'
          : type === 'number'
            ? '42'
            : 'sample-value';
    return { kind: 'text', suggestedAction: 'fill', group: 'Text boxes', sampleValue: sample };
  }

  if (tag === 'button' || role === 'button') {
    return { kind: 'button', suggestedAction: 'click', group: 'Buttons' };
  }
  if (tag === 'a' || role === 'link') {
    return { kind: 'link', suggestedAction: 'click', group: 'Links' };
  }
  if (role === 'checkbox' || role === 'switch') {
    return { kind: 'check', suggestedAction: 'check', group: 'Checkboxes' };
  }
  if (role === 'radio') {
    return { kind: 'radio', suggestedAction: 'check', group: 'Radios' };
  }
  if (el.getAttribute('contenteditable') === 'true' || role === 'textbox' || role === 'searchbox') {
    return { kind: 'text', suggestedAction: 'fill', group: 'Text boxes', sampleValue: 'Sample text' };
  }
  if (tag === 'tr' || role === 'row') {
    return { kind: 'list', suggestedAction: 'assert_visible', group: 'Lists' };
  }
  return { kind: 'other', suggestedAction: 'assert_visible', group: 'Other' };
}

export function buildRankedLocators(
  el: Element,
  topDoc: Document,
  frameChain: string[],
  shadowChain: string[],
  rowAnchor?: RowAnchorInfo
): { locators: RankedLocator[]; cssSelector: string; xPath: string; bestMatchCount: number } {
  const targetDoc = el.ownerDocument;
  const root: Document | ShadowRoot =
    el.getRootNode() instanceof ShadowRoot ? (el.getRootNode() as ShadowRoot) : targetDoc;

  const cssSelector = buildCssSelector(el);
  const xPath = buildXPath(el);
  const locators: RankedLocator[] = [];
  const role = inferAriaRole(el);
  const name = getElementDisplayName(el);

  const countCss = (sel: string): number => queryCountInRoot(root, sel);

  // 1. Explicit test ID attributes
  for (const attr of TEST_ID_ATTRS) {
    const val = el.getAttribute(attr)?.trim();
    if (val) {
      const sel = attr === 'data-testid' ? val : `[${attr}=${cssAttrString(val)}]`;
      const matches = countCss(`[${attr}=${cssAttrString(val)}]`);
      locators.push({
        strategy: attr === 'data-testid' ? 'testid' : 'css',
        selector: sel,
        confidence: matches === 1 ? 'unique' : 'context',
        reason:
          matches === 1
            ? `Matched unique ${attr}="${val}" attribute — resilient to layout and text changes.`
            : `Matched ${attr}="${val}" (${matches} elements share it; needs parent context).`,
        matchCount: matches,
      });
      break;
    }
  }

  // 2. Semantic ARIA role + accessible name
  if (role && name && name !== el.tagName.toLowerCase()) {
    const matched = findElementsByRoleAndName(root, role, name).length;
    const isRowScoped = Boolean(rowAnchor && matched > 1);
    locators.push({
      strategy: 'role',
      selector: `${role}|${name}`,
      confidence: matched === 1 || isRowScoped ? (isRowScoped ? 'context' : 'unique') : 'fragile',
      reason:
        matched === 1
          ? `Matched semantic ARIA role "${role}" with accessible name "${name}".`
          : isRowScoped
            ? `Multiple "${name}" ${role}s found (${matched}); anchored to row "${rowAnchor!.rowText}".`
            : `${matched} elements match role "${role}" and name "${name}" — consider narrowing scope.`,
      matchCount: isRowScoped ? 1 : matched,
    });
  }

  // 3. Form label
  const labelText = getFormLabelText(el);
  if (labelText) {
    const matched = findElementsByLabel(targetDoc, labelText).length;
    locators.push({
      strategy: 'label',
      selector: labelText,
      confidence: matched === 1 ? 'unique' : 'context',
      reason:
        matched === 1
          ? `Matched unique form <label> "${labelText}".`
          : `Matched label "${labelText}" (${matched} controls on page).`,
      matchCount: matched,
    });
  }

  // 4. Placeholder
  const placeholder = el.getAttribute('placeholder')?.trim();
  if (placeholder) {
    const matched = countCss(`[placeholder=${cssAttrString(placeholder)}]`);
    locators.push({
      strategy: 'placeholder',
      selector: placeholder,
      confidence: matched === 1 ? 'unique' : 'context',
      reason: `Matched placeholder="${placeholder}" (${matched} match${matched === 1 ? '' : 'es'}).`,
      matchCount: matched,
    });
  }

  // 5. Non-dynamic ID
  const id = el.getAttribute('id')?.trim();
  if (id) {
    const dyn = isDynamicId(id);
    const matched = countCss(`#${cssEscapeIdent(id)}`);
    locators.push({
      strategy: 'id',
      selector: id,
      confidence: dyn ? 'fragile' : matched === 1 ? 'unique' : 'context',
      reason: dyn
        ? `ID "#${id}" looks auto-generated/dynamic and may change across builds.`
        : matched === 1
          ? `Matched static #${id} attribute.`
          : `#${id} matched ${matched} elements.`,
      matchCount: matched,
    });
  }

  // 6. Visible text (only for clickable text items without role/testid)
  const visibleText = (el instanceof HTMLElement ? el.innerText : el.textContent || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (
    visibleText &&
    visibleText.length <= 60 &&
    !locators.some((l) => l.strategy === 'role') &&
    ['button', 'a', 'span', 'div', 'h1', 'h2', 'h3', 'p', 'li'].includes(el.tagName.toLowerCase())
  ) {
    const matched = findElementsByExactText(root, visibleText).length;
    locators.push({
      strategy: 'text',
      selector: visibleText,
      confidence: matched === 1 ? 'context' : 'fragile',
      reason: `Matched visible text "${visibleText}" (${matched} match${matched === 1 ? '' : 'es'}; copy changes will affect it).`,
      matchCount: matched,
    });
  }

  // 7. CSS Selector
  const cssMatches = countCss(cssSelector);
  const cssLooksDeep = cssSelector.split('>').length > 4 || cssSelector.includes(':nth-of-type');
  locators.push({
    strategy: 'css',
    selector: cssSelector,
    confidence: cssMatches === 1 ? (cssLooksDeep ? 'context' : 'unique') : 'fragile',
    reason:
      cssMatches === 1
        ? cssLooksDeep
          ? 'Structural CSS path matched 1 element; relies on DOM hierarchy.'
          : 'Concise CSS selector uniquely identifies the element.'
        : `CSS selector matched ${cssMatches} elements.`,
    matchCount: cssMatches,
  });

  // 8. XPath fallback
  let xpathMatches = 0;
  try {
    const snap = targetDoc.evaluate(xPath, targetDoc, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
    xpathMatches = snap.snapshotLength;
  } catch {
    xpathMatches = 0;
  }
  locators.push({
    strategy: 'xpath',
    selector: xPath,
    confidence: xpathMatches === 1 && !xPath.includes('[') ? 'context' : 'fragile',
    reason: 'XPath fallback selector (useful when no semantic attribute exists).',
    matchCount: xpathMatches || 1,
  });

  // Deduplicate exact identical strategy+selector
  const seen = new Set<string>();
  const deduped = locators.filter((l) => {
    const key = `${l.strategy}:${l.selector}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  if (frameChain.length > 0 && deduped[0] && deduped[0].confidence === 'unique') {
    deduped[0].confidence = 'context';
    deduped[0].reason += ` (Inside iframe ${frameChain.join(' -> ')}.)`;
  }
  if (shadowChain.length > 0 && deduped[0] && deduped[0].confidence === 'unique') {
    deduped[0].confidence = 'context';
    deduped[0].reason += ` (Inside shadow root.)`;
  }

  const bestMatchCount = deduped[0]?.matchCount ?? 1;
  return { locators: deduped, cssSelector, xPath, bestMatchCount };
}

export function inspectDomElement(
  el: Element,
  topDoc: Document,
  idPrefix = 'el'
): InspectedElement {
  const { frameChain, shadowChain } = getFrameAndShadowChains(el, topDoc);
  const rowAnchor = detectRowAnchor(el);
  const { kind, suggestedAction, group: baseGroup, sampleValue } = inferElementKindAndAction(el);
  const name = getElementDisplayName(el);
  const role = inferAriaRole(el);
  const testId = TEST_ID_ATTRS.map((a) => el.getAttribute(a)?.trim()).find(Boolean);
  const ariaLabel = el.getAttribute('aria-label')?.trim() || undefined;
  const labelText = getFormLabelText(el);
  const placeholder = el.getAttribute('placeholder')?.trim() || undefined;
  const { locators, cssSelector, xPath, bestMatchCount } = buildRankedLocators(
    el,
    topDoc,
    frameChain,
    shadowChain,
    rowAnchor
  );

  const group =
    frameChain.length > 0
      ? `Inside frame: ${frameChain[frameChain.length - 1]}`
      : shadowChain.length > 0
        ? `Shadow DOM: ${shadowChain[shadowChain.length - 1]}`
        : baseGroup;

  const fieldSuffix =
    kind === 'button'
      ? 'Button'
      : kind === 'link'
        ? 'Link'
        : kind === 'select'
          ? 'Select'
          : kind === 'list'
            ? 'Rows'
            : '';

  return {
    id: `${idPrefix}-${Math.random().toString(36).slice(2, 8)}`,
    name,
    field: toCamelCase(name, 'element') + (fieldSuffix && !name.toLowerCase().endsWith(fieldSuffix.toLowerCase()) ? fieldSuffix : ''),
    kind,
    tagName: el.tagName.toLowerCase(),
    ...(el instanceof HTMLInputElement ? { inputType: el.type.toLowerCase() } : {}),
    ...(role ? { role } : {}),
    group,
    url: topDoc.location?.href || '',
    ...(testId ? { testId } : {}),
    ...(ariaLabel ? { ariaLabel } : {}),
    ...(labelText ? { labelText } : {}),
    ...(placeholder ? { placeholder } : {}),
    ...(frameChain.length > 0 ? { frameChain } : {}),
    ...(shadowChain.length > 0 ? { shadowChain } : {}),
    ...(rowAnchor ? { rowAnchor } : {}),
    cssSelector,
    xPath,
    locators,
    recommendedIndex: 0,
    suggestedAction,
    ...(sampleValue !== undefined ? { sampleValue } : {}),
    matchCount: bestMatchCount,
  };
}

// ─── Find All Scanner ─────────────────────────────────────────────────────────

const INTERACTIVE_QUERY = [
  'input:not([type="hidden"])',
  'textarea',
  'select',
  'button',
  'a[href]',
  '[role="button"]',
  '[role="link"]',
  '[role="textbox"]',
  '[role="combobox"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="switch"]',
].join(',');

function collectRoots(root: Document | ShadowRoot, out: Array<Document | ShadowRoot>, depth = 0): void {
  if (depth > 4) return;
  out.push(root);
  const all = root.querySelectorAll('*');
  for (const node of Array.from(all)) {
    if (isOwnBugLensElement(node)) continue;
    if (node.shadowRoot) {
      collectRoots(node.shadowRoot, out, depth + 1);
    }
    if (node.tagName === 'IFRAME') {
      try {
        const frameDoc = (node as HTMLIFrameElement).contentDocument;
        if (frameDoc) collectRoots(frameDoc, out, depth + 1);
      } catch {
        /* cross-origin iframe cannot be scanned from top frame */
      }
    }
  }
}

export function scanPageElements(topDoc: Document, maxElements = 150): InspectedElement[] {
  const roots: Array<Document | ShadowRoot> = [];
  collectRoots(topDoc, roots);

  const seenEls = new Set<Element>();
  const results: InspectedElement[] = [];

  for (const r of roots) {
    // 1. Scan interactive elements
    const matches = Array.from(r.querySelectorAll(INTERACTIVE_QUERY));
    for (const el of matches) {
      if (results.length >= maxElements) break;
      if (seenEls.has(el) || isOwnBugLensElement(el) || !isVisibleElement(el)) continue;
      seenEls.add(el);
      results.push(inspectDomElement(el, topDoc, 'scan'));
    }

    // 2. Detect multi-row tables as Lists entries
    if (results.length < maxElements) {
      const tables = Array.from(r.querySelectorAll('table'));
      for (const tbl of tables) {
        if (isOwnBugLensElement(tbl) || !isVisibleElement(tbl)) continue;
        const rows = Array.from(tbl.querySelectorAll('tbody tr'));
        if (rows.length >= 2) {
          const firstRow = rows[0]!;
          if (seenEls.has(firstRow)) continue;
          seenEls.add(firstRow);
          const heading =
            tbl.getAttribute('aria-label') ||
            tbl.querySelector('caption')?.textContent?.trim() ||
            'Table rows';
          const listItem = inspectDomElement(firstRow, topDoc, 'list');
          listItem.name = heading.slice(0, 60);
          listItem.kind = 'list';
          listItem.group = 'Lists';
          listItem.matchCount = rows.length;
          listItem.locators.unshift({
            strategy: 'css',
            selector: 'table tbody tr',
            confidence: 'context',
            reason: `Matched ${rows.length} table rows; filter by row text in generated tests.`,
            matchCount: rows.length,
          });
          results.push(listItem);
        }
      }
    }
  }

  const groupPriority: Record<string, number> = {
    'Text boxes': 1,
    Dropdowns: 2,
    Checkboxes: 3,
    Radios: 4,
    Buttons: 5,
    'File inputs': 6,
    Lists: 7,
    Links: 8,
  };
  results.sort((a, b) => (groupPriority[a.group] ?? 9) - (groupPriority[b.group] ?? 9));

  return results;
}

// ─── Live Locator Matching / Verification ─────────────────────────────────────

function selectorForAriaRole(role: string): string {
  const normalized = role.toLowerCase();
  const escaped = cssAttrString(normalized);
  switch (normalized) {
    case 'button':
      return `button, input[type="button"], input[type="submit"], input[type="reset"], [role=${escaped}]`;
    case 'link':
      return `a[href], [role=${escaped}]`;
    case 'combobox':
      return `select, [role=${escaped}]`;
    case 'checkbox':
      return `input[type="checkbox"], [role=${escaped}]`;
    case 'radio':
      return `input[type="radio"], [role=${escaped}]`;
    case 'searchbox':
      return `input[type="search"], [role=${escaped}]`;
    case 'spinbutton':
      return `input[type="number"], [role=${escaped}]`;
    case 'slider':
      return `input[type="range"], [role=${escaped}]`;
    case 'heading':
      return `h1, h2, h3, h4, h5, h6, [role=${escaped}]`;
    case 'textbox':
      return `textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="file"]):not([type="hidden"]):not([type="search"]):not([type="number"]):not([type="range"]), [role=${escaped}]`;
    default:
      return `[role=${escaped}]`;
  }
}

function findElementsByRoleAndName(root: Document | ShadowRoot, role: string, name: string): Element[] {
  const wanted = name.trim();
  let matched: Element[] = [];
  try {
    matched = Array.from(root.querySelectorAll(selectorForAriaRole(role)));
  } catch {
    matched = Array.from(root.querySelectorAll('*'));
  }
  const candidates = matched.filter((el) => {
    if (isOwnBugLensElement(el)) return false;
    return inferAriaRole(el) === role.toLowerCase();
  });
  if (!wanted) return candidates;
  return candidates.filter((el) => getElementDisplayName(el) === wanted);
}

function findElementsByLabel(doc: Document, labelText: string): Element[] {
  const out: Element[] = [];
  const labels = Array.from(doc.querySelectorAll('label'));
  for (const lbl of labels) {
    if (isOwnBugLensElement(lbl)) continue;
    const text = lbl.textContent?.replace(/\s+/g, ' ').trim();
    if (text !== labelText) continue;
    const forId = lbl.getAttribute('for');
    if (forId) {
      const target = doc.getElementById(forId);
      if (target) out.push(target);
    } else {
      const nested = lbl.querySelector('input, textarea, select');
      if (nested) out.push(nested);
    }
  }
  const ariaMatches = Array.from(doc.querySelectorAll(`[aria-label=${cssAttrString(labelText)}]`));
  for (const el of ariaMatches) {
    if (!out.includes(el) && !isOwnBugLensElement(el)) out.push(el);
  }
  return out;
}

function findElementsByExactText(root: Document | ShadowRoot, text: string): Element[] {
  const target = text.trim();
  const out: Element[] = [];
  const all = Array.from(root.querySelectorAll('button, a, span, div, h1, h2, h3, h4, p, li, label'));
  for (const el of all) {
    if (isOwnBugLensElement(el)) continue;
    const direct = (el instanceof HTMLElement ? el.innerText : el.textContent || '')
      .replace(/\s+/g, ' ')
      .trim();
    if (direct === target) {
      out.push(el);
    }
  }
  return out;
}

export interface VerifyLocatorQuery {
  strategy: LocatorStrategy;
  selector: string;
  frameChain?: string[];
  shadowChain?: string[];
  rowAnchor?: RowAnchorInfo;
}

export interface VerifyLocatorResult {
  matchCount: number;
  visibleCount: number;
  elements: Element[];
  error?: string;
}

export function verifyLocatorInDocument(
  topDoc: Document,
  query: VerifyLocatorQuery
): VerifyLocatorResult {
  let targetDoc: Document = topDoc;

  for (const frameSel of query.frameChain ?? []) {
    try {
      const frame = targetDoc.querySelector(frameSel) as HTMLIFrameElement | null;
      if (!frame || !frame.contentDocument) {
        return { matchCount: 0, visibleCount: 0, elements: [], error: `Could not access iframe "${frameSel}".` };
      }
      targetDoc = frame.contentDocument;
    } catch {
      return { matchCount: 0, visibleCount: 0, elements: [], error: `Cross-origin iframe "${frameSel}" blocked.` };
    }
  }

  let root: Document | ShadowRoot = targetDoc;
  for (const shadowSel of query.shadowChain ?? []) {
    const host: Element | null = root.querySelector(shadowSel);
    if (!host?.shadowRoot) {
      return { matchCount: 0, visibleCount: 0, elements: [], error: `Shadow root on "${shadowSel}" not found.` };
    }
    root = host.shadowRoot;
  }

  let elements: Element[] = [];
  try {
    switch (query.strategy) {
      case 'testid':
        elements = Array.from(root.querySelectorAll(`[data-testid=${cssAttrString(query.selector)}]`));
        break;
      case 'role': {
        const sep = query.selector.indexOf('|');
        const role = sep === -1 ? query.selector : query.selector.slice(0, sep);
        const name = sep === -1 ? '' : query.selector.slice(sep + 1);
        elements = findElementsByRoleAndName(root, role, name);
        break;
      }
      case 'label':
        elements = findElementsByLabel(targetDoc, query.selector);
        break;
      case 'placeholder':
        elements = Array.from(root.querySelectorAll(`[placeholder=${cssAttrString(query.selector)}]`));
        break;
      case 'text':
        elements = findElementsByExactText(root, query.selector);
        break;
      case 'id':
        elements = Array.from(root.querySelectorAll(`#${cssEscapeIdent(query.selector.replace(/^#/, ''))}`));
        break;
      case 'css':
        elements = Array.from(root.querySelectorAll(query.selector));
        break;
      case 'xpath': {
        const snap = targetDoc.evaluate(
          query.selector,
          targetDoc,
          null,
          XPathResult.ORDERED_NODE_SNAPSHOT_TYPE,
          null
        );
        for (let i = 0; i < snap.snapshotLength; i++) {
          const item = snap.snapshotItem(i);
          if (item instanceof Element) elements.push(item);
        }
        break;
      }
    }
  } catch (err) {
    return {
      matchCount: 0,
      visibleCount: 0,
      elements: [],
      error: err instanceof Error ? err.message : 'Invalid locator expression',
    };
  }

  elements = elements.filter((el) => !isOwnBugLensElement(el));

  if (query.rowAnchor?.rowText && elements.length > 1) {
    elements = elements.filter((el) => {
      const row = el.closest(query.rowAnchor!.rowSelector);
      return row ? (row.textContent || '').includes(query.rowAnchor!.rowText) : false;
    });
  }

  const visibleCount = elements.filter((el) => isVisibleElement(el)).length;
  return {
    matchCount: elements.length,
    visibleCount,
    elements,
  };
}
