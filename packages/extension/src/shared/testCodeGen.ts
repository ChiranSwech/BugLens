/**
 * BugLens — Deterministic E2E Test & Locator Code Generator
 *
 * Pure module (zero DOM or Chrome API dependencies) that converts:
 *  1. Inspected elements ("Pick one" / "Find all") into Playwright, Cypress, or Selenium code
 *     (TypeScript, JavaScript, Python, Java), Page Objects, Screen Tests, and CSVs.
 *  2. Recorded BugLens bug steps + correlated network/console failures into runnable
 *     reproduction tests (single-file or Page Object).
 */

export type TestFramework = 'playwright' | 'cypress' | 'selenium';
export type TestLanguage = 'ts' | 'js' | 'py' | 'java';
export type LocatorStrategy =
  | 'testid'
  | 'role'
  | 'label'
  | 'placeholder'
  | 'text'
  | 'id'
  | 'css'
  | 'xpath';
export type LocatorConfidence = 'unique' | 'context' | 'fragile' | 'guessed';
export type ElementKind =
  | 'text'
  | 'select'
  | 'check'
  | 'radio'
  | 'button'
  | 'link'
  | 'list'
  | 'file'
  | 'other';
export type ElementAction =
  | 'click'
  | 'fill'
  | 'select'
  | 'check'
  | 'uncheck'
  | 'upload'
  | 'hover'
  | 'assert_visible';

export interface RankedLocator {
  strategy: LocatorStrategy;
  /** Raw selector or descriptor (for role: "role|name", for testid: raw attr value, etc.) */
  selector: string;
  confidence: LocatorConfidence;
  reason: string;
  matchCount?: number;
}

export interface RowAnchorInfo {
  rowSelector: string;
  rowText: string;
  childRole?: string;
  childName?: string;
}

export interface InspectedElement {
  id: string;
  name: string;
  field: string;
  kind: ElementKind;
  tagName: string;
  inputType?: string;
  role?: string;
  group: string;
  url: string;
  testId?: string;
  ariaLabel?: string;
  labelText?: string;
  placeholder?: string;
  textContent?: string;
  frameChain?: string[];
  shadowChain?: string[];
  rowAnchor?: RowAnchorInfo;
  cssSelector: string;
  xPath: string;
  locators: RankedLocator[];
  recommendedIndex: number;
  suggestedAction: ElementAction;
  sampleValue?: string;
  matchCount: number;
}

export interface RecordedStepInput {
  actionType: string;
  elementLabel: string;
  cssSelector?: string;
  xPath?: string;
  valueMasked?: string;
  timestamp?: string;
  pageUrl?: string;
  toUrl?: string;
  fromUrl?: string;
  elementMeta?: {
    role?: string;
    name?: string;
    testId?: string;
    labelText?: string;
    placeholder?: string;
    tagName?: string;
    inputType?: string;
    frameChain?: string[];
    locators?: RankedLocator[];
  };
}

export interface NetworkLogInput {
  id?: string;
  method: string;
  url: string;
  status: number | null;
  statusText?: string | null;
  type?: string;
  duration?: number | null;
  startTime?: number;
  failed: boolean;
  errorText?: string;
}

export interface ConsoleLogInput {
  type: string;
  text: string;
  url?: string;
  line?: number;
  timestamp?: number;
}

export interface GeneratedOutput {
  code: string;
  filename: string;
  notes: string[];
}

// ─── String & Identifier Helpers ──────────────────────────────────────────────

export function normalizeLanguage(framework: TestFramework, language: TestLanguage): TestLanguage {
  if (framework === 'cypress' && (language === 'py' || language === 'java')) {
    return 'ts';
  }
  return language;
}

export function slugify(text: string, fallback = 'test-item'): string {
  const cleaned = (text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return cleaned || fallback;
}

export function toCamelCase(text: string, fallback = 'element'): string {
  const parts = (text || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return fallback;
  const raw = parts
    .map((p, idx) => {
      const lower = p.toLowerCase();
      return idx === 0 ? lower : lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join('');
  return /^[a-zA-Z_$]/.test(raw) ? raw : `el${raw.charAt(0).toUpperCase()}${raw.slice(1)}`;
}

export function toPascalCase(text: string, fallback = 'PageObject'): string {
  const camel = toCamelCase(text, fallback);
  return camel.charAt(0).toUpperCase() + camel.slice(1);
}

export function toSnakeCase(text: string, fallback = 'element'): string {
  const cleaned = (text || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
  if (!cleaned) return fallback;
  return /^[a-zA-Z_]/.test(cleaned) ? cleaned : `el_${cleaned}`;
}

export function sq(value: string): string {
  return `'${String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r?\n/g, '\\n')}'`;
}

export function dq(value: string): string {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n')}"`;
}

function capFirst(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

function baseMethodStem(field: string): string {
  const stripped = field.replace(/(Button|Link|Input|Select|Checkbox|Radio|List|File)$/i, '');
  return capFirst(stripped || field || 'Element');
}

function parseRoleSelector(raw: string): { role: string; name: string } {
  const sep = raw.indexOf('|');
  if (sep === -1) return { role: raw.trim(), name: '' };
  return { role: raw.slice(0, sep).trim(), name: raw.slice(sep + 1) };
}

function javaAriaRole(role: string): string {
  const map: Record<string, string> = {
    button: 'BUTTON',
    link: 'LINK',
    textbox: 'TEXTBOX',
    checkbox: 'CHECKBOX',
    radio: 'RADIO',
    combobox: 'COMBOBOX',
    listbox: 'LISTBOX',
    option: 'OPTION',
    menuitem: 'MENUITEM',
    tab: 'TAB',
    heading: 'HEADING',
    img: 'IMG',
    switch: 'SWITCH',
    searchbox: 'SEARCHBOX',
    spinbutton: 'SPINBUTTON',
    slider: 'SLIDER',
    row: 'ROW',
    cell: 'CELL',
  };
  return `AriaRole.${map[role.toLowerCase()] ?? role.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`;
}

function cssAttrEscape(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

// ─── Locator Formatting ───────────────────────────────────────────────────────

export function getActiveLocator(el: InspectedElement, locatorIndex?: number): RankedLocator {
  const idx =
    typeof locatorIndex === 'number' && locatorIndex >= 0 && locatorIndex < el.locators.length
      ? locatorIndex
      : Math.min(Math.max(0, el.recommendedIndex), Math.max(0, el.locators.length - 1));
  return (
    el.locators[idx] ?? {
      strategy: el.cssSelector ? 'css' : 'xpath',
      selector: el.cssSelector || el.xPath || 'body',
      confidence: 'guessed',
      reason: 'Fallback CSS/XPath selector.',
    }
  );
}

function formatPlaywrightBase(
  loc: RankedLocator,
  language: TestLanguage,
  rootExpr: string,
  rowAnchor?: RowAnchorInfo
): string {
  const py = language === 'py';
  const java = language === 'java';

  const applyRowFilter = (expr: string): string => {
    if (!rowAnchor || !rowAnchor.rowText) return expr;
    const prefix = `${rootExpr}.`;
    const tail = expr.startsWith(prefix) ? expr.slice(prefix.length) : expr.replace(/^[^.]+\./, '');
    if (py) {
      return `${rootExpr}.locator(${dq(rowAnchor.rowSelector)}).filter(has_text=${dq(rowAnchor.rowText)}).${tail}`;
    }
    if (java) {
      return `${rootExpr}.locator(${dq(rowAnchor.rowSelector)}).filter(new Locator.FilterOptions().setHasText(${dq(rowAnchor.rowText)})).${tail}`;
    }
    return `${rootExpr}.locator(${sq(rowAnchor.rowSelector)}).filter({ hasText: ${sq(rowAnchor.rowText)} }).${tail}`;
  };

  let expr: string;
  switch (loc.strategy) {
    case 'testid':
      expr = py
        ? `${rootExpr}.get_by_test_id(${dq(loc.selector)})`
        : java
          ? `${rootExpr}.getByTestId(${dq(loc.selector)})`
          : `${rootExpr}.getByTestId(${sq(loc.selector)})`;
      break;
    case 'role': {
      const { role, name } = parseRoleSelector(loc.selector);
      if (py) {
        expr = name
          ? `${rootExpr}.get_by_role(${dq(role)}, name=${dq(name)}, exact=True)`
          : `${rootExpr}.get_by_role(${dq(role)})`;
      } else if (java) {
        expr = name
          ? `${rootExpr}.getByRole(${javaAriaRole(role)}, new Page.GetByRoleOptions().setName(${dq(name)}).setExact(true))`
          : `${rootExpr}.getByRole(${javaAriaRole(role)})`;
      } else {
        expr = name
          ? `${rootExpr}.getByRole(${sq(role)}, { name: ${sq(name)}, exact: true })`
          : `${rootExpr}.getByRole(${sq(role)})`;
      }
      break;
    }
    case 'label':
      expr = py
        ? `${rootExpr}.get_by_label(${dq(loc.selector)}, exact=True)`
        : java
          ? `${rootExpr}.getByLabel(${dq(loc.selector)}, new Page.GetByLabelOptions().setExact(true))`
          : `${rootExpr}.getByLabel(${sq(loc.selector)}, { exact: true })`;
      break;
    case 'placeholder':
      expr = py
        ? `${rootExpr}.get_by_placeholder(${dq(loc.selector)})`
        : java
          ? `${rootExpr}.getByPlaceholder(${dq(loc.selector)})`
          : `${rootExpr}.getByPlaceholder(${sq(loc.selector)})`;
      break;
    case 'text':
      expr = py
        ? `${rootExpr}.get_by_text(${dq(loc.selector)}, exact=True)`
        : java
          ? `${rootExpr}.getByText(${dq(loc.selector)}, new Page.GetByTextOptions().setExact(true))`
          : `${rootExpr}.getByText(${sq(loc.selector)}, { exact: true })`;
      break;
    case 'id': {
      const css = loc.selector.startsWith('#') ? loc.selector : `#${loc.selector}`;
      expr = py
        ? `${rootExpr}.locator(${dq(css)})`
        : java
          ? `${rootExpr}.locator(${dq(css)})`
          : `${rootExpr}.locator(${sq(css)})`;
      break;
    }
    case 'xpath': {
      const xp = loc.selector.startsWith('xpath=') ? loc.selector : `xpath=${loc.selector}`;
      expr = py
        ? `${rootExpr}.locator(${dq(xp)})`
        : java
          ? `${rootExpr}.locator(${dq(xp)})`
          : `${rootExpr}.locator(${sq(xp)})`;
      break;
    }
    case 'css':
    default:
      expr = py
        ? `${rootExpr}.locator(${dq(loc.selector)})`
        : java
          ? `${rootExpr}.locator(${dq(loc.selector)})`
          : `${rootExpr}.locator(${sq(loc.selector)})`;
      break;
  }

  // Only chain rowAnchor when locator isn't already a row-scoped CSS/XPath
  if (rowAnchor && loc.strategy !== 'css' && loc.strategy !== 'xpath') {
    return applyRowFilter(expr);
  }
  return expr;
}

export function formatLocatorExpr(
  el: Pick<InspectedElement, 'locators' | 'recommendedIndex' | 'cssSelector' | 'xPath' | 'frameChain' | 'shadowChain' | 'rowAnchor' | 'tagName'>,
  framework: TestFramework,
  language: TestLanguage,
  locatorIndex?: number,
  pageVar = 'page'
): string {
  const lang = normalizeLanguage(framework, language);
  const fullEl = {
    locators: el.locators,
    recommendedIndex: el.recommendedIndex,
    cssSelector: el.cssSelector,
    xPath: el.xPath,
  } as InspectedElement;
  const loc = getActiveLocator(fullEl, locatorIndex);
  const frames = el.frameChain ?? [];

  if (framework === 'playwright') {
    const py = lang === 'py';
    const java = lang === 'java';
    let root = pageVar;
    for (const frameSel of frames) {
      if (py) root += `.frame_locator(${dq(frameSel)})`;
      else if (java) root += `.frameLocator(${dq(frameSel)})`;
      else root += `.frameLocator(${sq(frameSel)})`;
    }
    return formatPlaywrightBase(loc, lang, root, el.rowAnchor);
  }

  if (framework === 'cypress') {
    const shadowOpt = el.shadowChain && el.shadowChain.length > 0 ? ', { includeShadowDom: true }' : '';
    const buildCyQuery = (): string => {
      switch (loc.strategy) {
        case 'testid':
          return `cy.get(${sq(`[data-testid="${cssAttrEscape(loc.selector)}"]`)}${shadowOpt})`;
        case 'role': {
          const { role, name } = parseRoleSelector(loc.selector);
          const tagHint =
            role === 'button'
              ? 'button, [role="button"]'
              : role === 'link'
                ? 'a, [role="link"]'
                : `[role="${role}"]`;
          return name ? `cy.contains(${sq(tagHint)}, ${sq(name)})` : `cy.get(${sq(tagHint)}${shadowOpt})`;
        }
        case 'label':
          return el.cssSelector
            ? `cy.get(${sq(el.cssSelector)}${shadowOpt})`
            : `cy.contains('label', ${sq(loc.selector)}).find('input,textarea,select')`;
        case 'placeholder':
          return `cy.get(${sq(`[placeholder="${cssAttrEscape(loc.selector)}"]`)}${shadowOpt})`;
        case 'text':
          return `cy.contains(${sq(loc.selector)})`;
        case 'id': {
          const css = loc.selector.startsWith('#') ? loc.selector : `#${loc.selector}`;
          return `cy.get(${sq(css)}${shadowOpt})`;
        }
        case 'xpath':
          return `cy.xpath(${sq(loc.selector)})`;
        case 'css':
        default:
          return `cy.get(${sq(loc.selector)}${shadowOpt})`;
      }
    };

    const raw = buildCyQuery();
    if (el.rowAnchor?.rowText && loc.strategy !== 'css' && loc.strategy !== 'xpath') {
      const inner = el.cssSelector || el.tagName || '*';
      return `cy.contains(${sq(el.rowAnchor.rowSelector)}, ${sq(el.rowAnchor.rowText)}).find(${sq(inner)})`;
    }
    if (frames.length > 0) {
      const frame = frames[0]!;
      const findTarget =
        loc.strategy === 'testid'
          ? `[data-testid="${cssAttrEscape(loc.selector)}"]`
          : loc.strategy === 'id'
            ? (loc.selector.startsWith('#') ? loc.selector : `#${loc.selector}`)
            : el.cssSelector || '*';
      return `cy.get(${sq(frame)}).its('0.contentDocument.body').should('not.be.empty').then(cy.wrap).find(${sq(findTarget)})`;
    }
    return raw;
  }

  // Selenium By locator
  const py = lang === 'py';
  const java = lang === 'java';
  const byCss = (css: string) =>
    py ? `(By.CSS_SELECTOR, ${dq(css)})` : java ? `By.cssSelector(${dq(css)})` : `By.css(${sq(css)})`;
  const byId = (id: string) => {
    const clean = id.replace(/^#/, '');
    return py ? `(By.ID, ${dq(clean)})` : java ? `By.id(${dq(clean)})` : `By.id(${sq(clean)})`;
  };
  const byXpath = (xp: string) =>
    py ? `(By.XPATH, ${dq(xp)})` : java ? `By.xpath(${dq(xp)})` : `By.xpath(${sq(xp)})`;

  switch (loc.strategy) {
    case 'id':
      return byId(loc.selector);
    case 'testid':
      return byCss(`[data-testid="${cssAttrEscape(loc.selector)}"]`);
    case 'placeholder':
      return byCss(`[placeholder="${cssAttrEscape(loc.selector)}"]`);
    case 'css':
      return byCss(loc.selector);
    case 'xpath':
      return byXpath(loc.selector);
    default:
      if (el.cssSelector) return byCss(el.cssSelector);
      if (el.xPath) return byXpath(el.xPath);
      return byCss(el.tagName || '*');
  }
}

// ─── Single Element Code Generator ("Pick One") ────────────────────────────────

export function generateSingleElementTest(
  el: InspectedElement,
  opts: {
    framework: TestFramework;
    language: TestLanguage;
    action?: ElementAction;
    value?: string;
    locatorIndex?: number;
  }
): GeneratedOutput {
  const lang = normalizeLanguage(opts.framework, opts.language);
  const action = opts.action ?? el.suggestedAction;
  const value = opts.value ?? el.sampleValue ?? (action === 'select' ? 'Option 1' : action === 'upload' ? 'fixtures/sample.txt' : 'sample-value');
  const loc = getActiveLocator(el, opts.locatorIndex);
  const locExpr = formatLocatorExpr(el, opts.framework, lang, opts.locatorIndex);
  const slug = slugify(el.name, 'element');
  const notes: string[] = [];

  if (el.frameChain && el.frameChain.length > 0) {
    notes.push(`Element is inside iframe (${el.frameChain.join(' -> ')}).`);
  }
  if (el.shadowChain && el.shadowChain.length > 0) {
    notes.push(`Element is inside an open Shadow DOM (${el.shadowChain.join(' -> ')}).`);
  }
  if (loc.confidence === 'fragile') {
    notes.push('Warning: Locator is marked fragile; consider adding a data-testid attribute.');
  }

  const py = lang === 'py';
  const java = lang === 'java';
  const ts = lang === 'ts';

  if (opts.framework === 'playwright') {
    const comment = py || false ? `# Locator (${loc.confidence}): ${loc.reason}` : `// Locator (${loc.confidence}): ${loc.reason}`;
    if (py) {
      const actLine =
        action === 'fill'
          ? `    target.fill(${dq(value)})`
          : action === 'select'
            ? `    target.select_option(label=${dq(value)})`
            : action === 'check'
              ? `    target.check()`
              : action === 'uncheck'
                ? `    target.uncheck()`
                : action === 'upload'
                  ? `    target.set_input_files(${dq(value)})`
                  : action === 'hover'
                    ? `    target.hover()`
                    : action === 'assert_visible'
                      ? `    expect(target).to_be_visible()`
                      : `    target.click()`;
      const lines = [
        'from playwright.sync_api import Page, expect',
        '',
        `def test_${toSnakeCase(el.name, 'element')}(page: Page):`,
        `    page.goto(${dq(el.url)})`,
        `    ${comment}`,
        `    target = ${locExpr}`,
        `    expect(target).to_be_visible()`,
        ...(action === 'assert_visible' ? [] : [actLine]),
      ];
      return { code: lines.join('\n'), filename: `test_${toSnakeCase(el.name, 'element')}.py`, notes };
    }

    if (java) {
      const actLine =
        action === 'fill'
          ? `    target.fill(${dq(value)});`
          : action === 'select'
            ? `    target.selectOption(${dq(value)});`
            : action === 'check'
              ? `    target.check();`
              : action === 'uncheck'
                ? `    target.uncheck();`
                : action === 'upload'
                  ? `    target.setInputFiles(Paths.get(${dq(value)}));`
                  : action === 'hover'
                    ? `    target.hover();`
                    : action === 'assert_visible'
                      ? `    assertThat(target).isVisible();`
                      : `    target.click();`;
      const lines = [
        'import com.microsoft.playwright.*;',
        'import com.microsoft.playwright.options.AriaRole;',
        'import static com.microsoft.playwright.assertions.PlaywrightAssertions.assertThat;',
        ...(action === 'upload' ? ['import java.nio.file.Paths;'] : []),
        '',
        `public class ${toPascalCase(el.name, 'Element')}Test {`,
        '  public static void run(Page page) {',
        `    page.navigate(${dq(el.url)});`,
        `    ${comment}`,
        `    Locator target = ${locExpr};`,
        '    assertThat(target).isVisible();',
        ...(action === 'assert_visible' ? [] : [actLine]),
        '  }',
        '}',
      ];
      return { code: lines.join('\n'), filename: `${toPascalCase(el.name, 'Element')}Test.java`, notes };
    }

    const actLine =
      action === 'fill'
        ? `  await target.fill(${sq(value)});`
        : action === 'select'
          ? `  await target.selectOption({ label: ${sq(value)} });`
          : action === 'check'
            ? `  await target.check();`
            : action === 'uncheck'
              ? `  await target.uncheck();`
              : action === 'upload'
                ? `  await target.setInputFiles(${sq(value)});`
                : action === 'hover'
                  ? `  await target.hover();`
                  : action === 'assert_visible'
                    ? `  await expect(target).toBeVisible();`
                    : `  await target.click();`;
    const lines = [
      ts ? "import { test, expect } from '@playwright/test';" : "const { test, expect } = require('@playwright/test');",
      '',
      `test(${sq(`interact with ${el.name}`)}, async ({ page }) => {`,
      `  await page.goto(${sq(el.url)});`,
      `  ${comment}`,
      `  const target = ${locExpr};`,
      '  await expect(target).toBeVisible();',
      ...(action === 'assert_visible' ? [] : [actLine]),
      '});',
    ];
    return { code: lines.join('\n'), filename: `${slug}.spec.${lang}`, notes };
  }

  if (opts.framework === 'cypress') {
    const actChain =
      action === 'fill'
        ? `.clear().type(${sq(value)})`
        : action === 'select'
          ? `.select(${sq(value)})`
          : action === 'check'
            ? '.check()'
            : action === 'uncheck'
              ? '.uncheck()'
              : action === 'upload'
                ? `.selectFile(${sq(value)})`
                : action === 'hover'
                  ? ".trigger('mouseover')"
                  : action === 'assert_visible'
                    ? ".should('be.visible')"
                    : '.click()';
    const lines = [
      `describe(${sq(el.name)}, () => {`,
      `  it(${sq(`performs ${action} on ${el.name}`)}, () => {`,
      `    cy.visit(${sq(el.url)});`,
      `    // Locator (${loc.confidence}): ${loc.reason}`,
      action === 'assert_visible'
        ? `    ${locExpr}.should('be.visible');`
        : `    ${locExpr}.should('be.visible')${actChain};`,
      '  });',
      '});',
    ];
    return { code: lines.join('\n'), filename: `${slug}.cy.${lang}`, notes };
  }

  // Selenium
  const frames = el.frameChain ?? [];
  if (py) {
    const frameEnter = frames.map(f => `        driver.switch_to.frame(driver.find_element(By.CSS_SELECTOR, ${dq(f)}))`);
    const frameExit = frames.length ? ['        driver.switch_to.default_content()'] : [];
    const actLines =
      action === 'fill'
        ? ['        el.clear()', `        el.send_keys(${dq(value)})`]
        : action === 'select'
          ? ['        Select(el).select_by_visible_text(' + dq(value) + ')']
          : action === 'check'
            ? ['        if not el.is_selected():', '            el.click()']
            : action === 'uncheck'
              ? ['        if el.is_selected():', '            el.click()']
              : action === 'upload'
                ? [`        el.send_keys(${dq(value)})`]
                : action === 'hover'
                  ? ['        ActionChains(driver).move_to_element(el).perform()']
                  : action === 'assert_visible'
                    ? ['        assert el.is_displayed()']
                    : ['        el.click()'];
    const lines = [
      'from selenium import webdriver',
      'from selenium.webdriver.common.by import By',
      'from selenium.webdriver.support.ui import WebDriverWait',
      'from selenium.webdriver.support import expected_conditions as EC',
      ...(action === 'select' ? ['from selenium.webdriver.support.ui import Select'] : []),
      ...(action === 'hover' ? ['from selenium.webdriver.common.action_chains import ActionChains'] : []),
      '',
      `def test_${toSnakeCase(el.name, 'element')}():`,
      '    driver = webdriver.Chrome()',
      '    try:',
      `        driver.get(${dq(el.url)})`,
      ...frameEnter,
      `        # Locator (${loc.confidence}): ${loc.reason}`,
      `        el = WebDriverWait(driver, 10).until(EC.visibility_of_element_located(${locExpr}))`,
      ...actLines,
      ...frameExit,
      '    finally:',
      '        driver.quit()',
    ];
    return { code: lines.join('\n'), filename: `test_${toSnakeCase(el.name, 'element')}.py`, notes };
  }

  if (java) {
    const frameEnter = frames.map(f => `      driver.switchTo().frame(driver.findElement(By.cssSelector(${dq(f)})));`);
    const frameExit = frames.length ? ['      driver.switchTo().defaultContent();'] : [];
    const actLines =
      action === 'fill'
        ? ['      el.clear();', `      el.sendKeys(${dq(value)});`]
        : action === 'select'
          ? [`      new Select(el).selectByVisibleText(${dq(value)});`]
          : action === 'check'
            ? ['      if (!el.isSelected()) el.click();']
            : action === 'uncheck'
              ? ['      if (el.isSelected()) el.click();']
              : action === 'upload'
                ? [`      el.sendKeys(${dq(value)});`]
                : action === 'hover'
                  ? ['      new Actions(driver).moveToElement(el).perform();']
                  : action === 'assert_visible'
                    ? ['      if (!el.isDisplayed()) throw new AssertionError("Element not visible");']
                    : ['      el.click();'];
    const lines = [
      'import java.time.Duration;',
      'import org.openqa.selenium.*;',
      'import org.openqa.selenium.chrome.ChromeDriver;',
      'import org.openqa.selenium.support.ui.*;',
      ...(action === 'hover' ? ['import org.openqa.selenium.interactions.Actions;'] : []),
      '',
      `public class ${toPascalCase(el.name, 'Element')}Test {`,
      '  public static void main(String[] args) {',
      '    WebDriver driver = new ChromeDriver();',
      '    try {',
      `      driver.get(${dq(el.url)});`,
      ...frameEnter,
      `      // Locator (${loc.confidence}): ${loc.reason}`,
      `      WebElement el = new WebDriverWait(driver, Duration.ofSeconds(10)).until(ExpectedConditions.visibilityOfElementLocated(${locExpr}));`,
      ...actLines,
      ...frameExit,
      '    } finally {',
      '      driver.quit();',
      '    }',
      '  }',
      '}',
    ];
    return { code: lines.join('\n'), filename: `${toPascalCase(el.name, 'Element')}Test.java`, notes };
  }

  const frameEnter = frames.map(f => `    await driver.switchTo().frame(await driver.findElement(By.css(${sq(f)})));`);
  const frameExit = frames.length ? ['    await driver.switchTo().defaultContent();'] : [];
  const actLines =
    action === 'fill'
      ? ['    await el.clear();', `    await el.sendKeys(${sq(value)});`]
      : action === 'check'
        ? ['    if (!(await el.isSelected())) await el.click();']
        : action === 'uncheck'
          ? ['    if (await el.isSelected()) await el.click();']
          : action === 'upload'
            ? [`    await el.sendKeys(${sq(value)});`]
            : action === 'hover'
              ? ['    await driver.actions({ async: true }).move({ origin: el }).perform();']
              : action === 'assert_visible'
                ? ['    if (!(await el.isDisplayed())) throw new Error("Element not visible");']
                : ['    await el.click();'];
  const lines = [
    ts
      ? "import { Builder, By, until } from 'selenium-webdriver';"
      : "const { Builder, By, until } = require('selenium-webdriver');",
    '',
    `(async function test${toPascalCase(el.name, 'Element')}() {`,
    "  const driver = await new Builder().forBrowser('chrome').build();",
    '  try {',
    `    await driver.get(${sq(el.url)});`,
    ...frameEnter,
    `    // Locator (${loc.confidence}): ${loc.reason}`,
    `    const el = await driver.wait(until.elementLocated(${locExpr}), 10000);`,
    '    await driver.wait(until.elementIsVisible(el), 10000);',
    ...actLines,
    ...frameExit,
    '  } finally {',
    '    await driver.quit();',
    '  }',
    '})();',
  ];
  return { code: lines.join('\n'), filename: `${slug}.selenium.${lang}`, notes };
}

// ─── Find All: Page Object, Screen Test, CSV ──────────────────────────────────

function dedupeFields(elements: InspectedElement[]): Array<InspectedElement & { uniqueField: string }> {
  const counts = new Map<string, number>();
  return elements.map((el) => {
    const base = toCamelCase(el.field || el.name, 'element');
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    const uniqueField = seen === 0 ? base : `${base}${seen + 1}`;
    return { ...el, uniqueField };
  });
}

export function generatePageObject(
  elements: InspectedElement[],
  opts: {
    framework: TestFramework;
    language: TestLanguage;
    className?: string;
    pageUrl: string;
  }
): GeneratedOutput {
  const lang = normalizeLanguage(opts.framework, opts.language);
  const cls = toPascalCase(opts.className || 'AppScreenPage', 'AppScreenPage');
  const items = dedupeFields(elements);
  const notes: string[] = [];

  if (opts.framework === 'playwright') {
    if (lang === 'py') {
      const L = [
        'from playwright.sync_api import Page',
        '',
        `class ${cls}:`,
        '    def __init__(self, page: Page):',
        '        self.page = page',
        ...items.map((it) => `        self.${toSnakeCase(it.uniqueField)} = ${formatLocatorExpr(it, 'playwright', 'py')}`),
        '',
        '    def goto(self):',
        `        self.page.goto(${dq(opts.pageUrl)})`,
      ];
      for (const it of items) {
        const f = `self.${toSnakeCase(it.uniqueField)}`;
        const stem = toSnakeCase(baseMethodStem(it.uniqueField));
        L.push('');
        if (it.kind === 'text') {
          L.push(`    def fill_${stem}(self, value: str):`, `        ${f}.fill(value)`);
        } else if (it.kind === 'select') {
          L.push(`    def select_${stem}(self, option: str):`, `        ${f}.select_option(label=option)`);
        } else if (it.kind === 'check') {
          L.push(`    def check_${stem}(self):`, `        ${f}.check()`, '', `    def uncheck_${stem}(self):`, `        ${f}.uncheck()`);
        } else if (it.kind === 'file') {
          L.push(`    def upload_${stem}(self, file_path: str):`, `        ${f}.set_input_files(file_path)`);
        } else if (it.kind === 'list') {
          L.push(`    def ${stem}_row(self, text: str):`, `        return ${f}.filter(has_text=text)`);
        } else {
          L.push(`    def click_${stem}(self):`, `        ${f}.click()`);
        }
      }
      return { code: L.join('\n'), filename: `${toSnakeCase(cls)}.py`, notes };
    }

    if (lang === 'java') {
      const L = [
        'import com.microsoft.playwright.*;',
        'import com.microsoft.playwright.options.AriaRole;',
        '',
        `public class ${cls} {`,
        '  private final Page page;',
        ...items.map((it) => `  public final Locator ${it.uniqueField};`),
        '',
        `  public ${cls}(Page page) {`,
        '    this.page = page;',
        ...items.map((it) => `    this.${it.uniqueField} = ${formatLocatorExpr(it, 'playwright', 'java')};`),
        '  }',
        '',
        '  public void gotoPage() {',
        `    page.navigate(${dq(opts.pageUrl)});`,
        '  }',
      ];
      for (const it of items) {
        const stem = baseMethodStem(it.uniqueField);
        L.push('');
        if (it.kind === 'text') {
          L.push(`  public void fill${stem}(String value) {`, `    ${it.uniqueField}.fill(value);`, '  }');
        } else if (it.kind === 'select') {
          L.push(`  public void select${stem}(String option) {`, `    ${it.uniqueField}.selectOption(option);`, '  }');
        } else if (it.kind === 'check') {
          L.push(`  public void check${stem}() {`, `    ${it.uniqueField}.check();`, '  }');
        } else if (it.kind === 'list') {
          L.push(`  public Locator ${it.uniqueField}Row(String text) {`, `    return ${it.uniqueField}.filter(new Locator.FilterOptions().setHasText(text));`, '  }');
        } else {
          L.push(`  public void click${stem}() {`, `    ${it.uniqueField}.click();`, '  }');
        }
      }
      L.push('}');
      return { code: L.join('\n'), filename: `${cls}.java`, notes };
    }

    const ts = lang === 'ts';
    const T = ts ? ': string' : '';
    const L = [
      ...(ts ? ["import { Page, Locator } from '@playwright/test';", ''] : []),
      `export class ${cls} {`,
      ...(ts ? ['  readonly page: Page;', ...items.map((it) => `  readonly ${it.uniqueField}: Locator;`), ''] : []),
      `  constructor(page${ts ? ': Page' : ''}) {`,
      '    this.page = page;',
      ...items.map((it) => `    this.${it.uniqueField} = ${formatLocatorExpr(it, 'playwright', lang)};`),
      '  }',
      '',
      '  async goto() {',
      `    await this.page.goto(${sq(opts.pageUrl)});`,
      '  }',
    ];
    for (const it of items) {
      const f = `this.${it.uniqueField}`;
      const stem = baseMethodStem(it.uniqueField);
      L.push('');
      if (it.kind === 'text') {
        L.push(`  async fill${stem}(value${T}) {`, `    await ${f}.fill(value);`, '  }');
      } else if (it.kind === 'select') {
        L.push(`  async select${stem}(option${T}) {`, `    await ${f}.selectOption({ label: option });`, '  }');
      } else if (it.kind === 'check') {
        L.push(`  async check${stem}() {`, `    await ${f}.check();`, '  }', '', `  async uncheck${stem}() {`, `    await ${f}.uncheck();`, '  }');
      } else if (it.kind === 'file') {
        L.push(`  async upload${stem}(filePath${T}) {`, `    await ${f}.setInputFiles(filePath);`, '  }');
      } else if (it.kind === 'list') {
        L.push(`  row${stem}(text${T}) {`, `    return ${f}.filter({ hasText: text });`, '  }');
      } else {
        L.push(`  async click${stem}() {`, `    await ${f}.click();`, '  }');
      }
    }
    L.push('}');
    return { code: L.join('\n'), filename: `${cls}.${lang}`, notes };
  }

  if (opts.framework === 'cypress') {
    const ts = lang === 'ts';
    const T = ts ? ': string' : '';
    const L = [
      `export class ${cls} {`,
      '  visit() {',
      `    cy.visit(${sq(opts.pageUrl)});`,
      '  }',
    ];
    for (const it of items) {
      L.push('', `  get ${it.uniqueField}() {`, `    return ${formatLocatorExpr(it, 'cypress', lang)};`, '  }');
    }
    for (const it of items) {
      const f = `this.${it.uniqueField}`;
      const stem = baseMethodStem(it.uniqueField);
      L.push('');
      if (it.kind === 'text') {
        L.push(`  fill${stem}(value${T}) {`, `    ${f}.clear().type(value);`, '  }');
      } else if (it.kind === 'select') {
        L.push(`  select${stem}(option${T}) {`, `    ${f}.select(option);`, '  }');
      } else if (it.kind === 'check') {
        L.push(`  check${stem}() {`, `    ${f}.check();`, '  }', '', `  uncheck${stem}() {`, `    ${f}.uncheck();`, '  }');
      } else if (it.kind === 'file') {
        L.push(`  upload${stem}(filePath${T}) {`, `    ${f}.selectFile(filePath);`, '  }');
      } else if (it.kind === 'list') {
        L.push(`  row${stem}(text${T}) {`, `    return ${f}.contains(text);`, '  }');
      } else {
        L.push(`  click${stem}() {`, `    ${f}.click();`, '  }');
      }
    }
    const inst = toCamelCase(cls, 'pageObject');
    L.push('}', '', `export const ${inst} = new ${cls}();`);
    return { code: L.join('\n'), filename: `${cls}.${lang}`, notes };
  }

  // Selenium Page Object
  if (lang === 'py') {
    const L = [
      'from selenium.webdriver.common.by import By',
      'from selenium.webdriver.support.ui import Select',
      '',
      `class ${cls}:`,
      '    def __init__(self, driver):',
      '        self.driver = driver',
      '',
      '    def open(self):',
      `        self.driver.get(${dq(opts.pageUrl)})`,
    ];
    for (const it of items) {
      const fn = toSnakeCase(it.uniqueField);
      L.push('', `    def ${fn}(self):`);
      for (const f of it.frameChain ?? []) {
        L.push('        self.driver.switch_to.default_content()', `        self.driver.switch_to.frame(self.driver.find_element(By.CSS_SELECTOR, ${dq(f)}))`);
      }
      L.push(`        return self.driver.${it.kind === 'list' ? 'find_elements' : 'find_element'}(*${formatLocatorExpr(it, 'selenium', 'py')})`);
    }
    for (const it of items.filter((i) => i.kind !== 'list')) {
      const fn = `self.${toSnakeCase(it.uniqueField)}()`;
      const stem = toSnakeCase(baseMethodStem(it.uniqueField));
      const exitFrame = it.frameChain?.length ? ['        self.driver.switch_to.default_content()'] : [];
      L.push('');
      if (it.kind === 'text') {
        L.push(`    def fill_${stem}(self, value: str):`, `        el = ${fn}`, '        el.clear()', '        el.send_keys(value)', ...exitFrame);
      } else if (it.kind === 'select') {
        L.push(`    def select_${stem}(self, option: str):`, `        Select(${fn}).select_by_visible_text(option)`, ...exitFrame);
      } else if (it.kind === 'check') {
        L.push(`    def check_${stem}(self):`, `        el = ${fn}`, '        if not el.is_selected():', '            el.click()', ...exitFrame);
      } else {
        L.push(`    def click_${stem}(self):`, `        ${fn}.click()`, ...exitFrame);
      }
    }
    return { code: L.join('\n'), filename: `${toSnakeCase(cls)}.py`, notes };
  }

  if (lang === 'java') {
    const L = [
      'import java.util.List;',
      'import org.openqa.selenium.*;',
      'import org.openqa.selenium.support.ui.Select;',
      '',
      `public class ${cls} {`,
      '  private final WebDriver driver;',
      '',
      `  public ${cls}(WebDriver driver) {`,
      '    this.driver = driver;',
      '  }',
      '',
      '  public void open() {',
      `    driver.get(${dq(opts.pageUrl)});`,
      '  }',
    ];
    for (const it of items) {
      const retType = it.kind === 'list' ? 'List<WebElement>' : 'WebElement';
      const finder = it.kind === 'list' ? 'findElements' : 'findElement';
      L.push('', `  public ${retType} ${it.uniqueField}() {`);
      for (const f of it.frameChain ?? []) {
        L.push('    driver.switchTo().defaultContent();', `    driver.switchTo().frame(driver.findElement(By.cssSelector(${dq(f)})));`);
      }
      L.push(`    return driver.${finder}(${formatLocatorExpr(it, 'selenium', 'java')});`, '  }');
    }
    for (const it of items.filter((i) => i.kind !== 'list')) {
      const stem = baseMethodStem(it.uniqueField);
      const exitFrame = it.frameChain?.length ? ['    driver.switchTo().defaultContent();'] : [];
      L.push('');
      if (it.kind === 'text') {
        L.push(`  public void fill${stem}(String value) {`, `    WebElement el = ${it.uniqueField}();`, '    el.clear();', '    el.sendKeys(value);', ...exitFrame, '  }');
      } else if (it.kind === 'select') {
        L.push(`  public void select${stem}(String option) {`, `    new Select(${it.uniqueField}()).selectByVisibleText(option);`, ...exitFrame, '  }');
      } else {
        L.push(`  public void click${stem}() {`, `    ${it.uniqueField}().click();`, ...exitFrame, '  }');
      }
    }
    L.push('}');
    return { code: L.join('\n'), filename: `${cls}.java`, notes };
  }

  const ts = lang === 'ts';
  const L = [
    ...(ts ? ["import { WebDriver, By, WebElement } from 'selenium-webdriver';", ''] : ["const { By } = require('selenium-webdriver');", '']),
    `export class ${cls} {`,
    ...(ts ? ['  private driver: WebDriver;', ''] : []),
    `  constructor(driver${ts ? ': WebDriver' : ''}) {`,
    '    this.driver = driver;',
    '  }',
    '',
    '  async open() {',
    `    await this.driver.get(${sq(opts.pageUrl)});`,
    '  }',
  ];
  for (const it of items) {
    const finder = it.kind === 'list' ? 'findElements' : 'findElement';
    L.push('', `  async ${it.uniqueField}()${ts ? `: Promise<${it.kind === 'list' ? 'WebElement[]' : 'WebElement'}>` : ''} {`);
    for (const f of it.frameChain ?? []) {
      L.push('    await this.driver.switchTo().defaultContent();', `    await this.driver.switchTo().frame(await this.driver.findElement(By.css(${sq(f)})));`);
    }
    L.push(`    return this.driver.${finder}(${formatLocatorExpr(it, 'selenium', lang)});`, '  }');
  }
  for (const it of items.filter((i) => i.kind !== 'list')) {
    const stem = baseMethodStem(it.uniqueField);
    const exitFrame = it.frameChain?.length ? ['    await this.driver.switchTo().defaultContent();'] : [];
    L.push('');
    if (it.kind === 'text') {
      L.push(`  async fill${stem}(value${ts ? ': string' : ''}) {`, `    const el = await this.${it.uniqueField}();`, '    await el.clear();', '    await el.sendKeys(value);', ...exitFrame, '  }');
    } else {
      L.push(`  async click${stem}() {`, `    const el = await this.${it.uniqueField}();`, '    await el.click();', ...exitFrame, '  }');
    }
  }
  L.push('}');
  return { code: L.join('\n'), filename: `${cls}.${lang}`, notes };
}

export function generateScreenTest(
  elements: InspectedElement[],
  opts: {
    framework: TestFramework;
    language: TestLanguage;
    pageUrl: string;
  }
): GeneratedOutput {
  const lang = normalizeLanguage(opts.framework, opts.language);
  const notes: string[] = [];

  if (opts.framework === 'playwright') {
    if (lang === 'py') {
      const L = [
        'from playwright.sync_api import Page, expect',
        '',
        'def test_screen_shows_key_elements(page: Page):',
        `    page.goto(${dq(opts.pageUrl)})`,
        ...elements.map((it) => `    expect(${formatLocatorExpr(it, 'playwright', 'py')}${it.kind === 'list' ? '.first' : ''}).to_be_visible()`),
      ];
      return { code: L.join('\n'), filename: 'test_screen_elements.py', notes };
    }
    if (lang === 'java') {
      const L = [
        'import com.microsoft.playwright.*;',
        'import com.microsoft.playwright.options.AriaRole;',
        'import static com.microsoft.playwright.assertions.PlaywrightAssertions.assertThat;',
        '',
        'public class ScreenElementsTest {',
        '  public static void run(Page page) {',
        `    page.navigate(${dq(opts.pageUrl)});`,
        ...elements.map((it) => `    assertThat(${formatLocatorExpr(it, 'playwright', 'java')}${it.kind === 'list' ? '.first()' : ''}).isVisible();`),
        '  }',
        '}',
      ];
      return { code: L.join('\n'), filename: 'ScreenElementsTest.java', notes };
    }
    const ts = lang === 'ts';
    const L = [
      ts ? "import { test, expect } from '@playwright/test';" : "const { test, expect } = require('@playwright/test');",
      '',
      "test('screen shows key elements', async ({ page }) => {",
      `  await page.goto(${sq(opts.pageUrl)});`,
      ...elements.map((it) => `  await expect(${formatLocatorExpr(it, 'playwright', lang)}${it.kind === 'list' ? '.first()' : ''}).toBeVisible();`),
      '});',
    ];
    return { code: L.join('\n'), filename: `screen-elements.spec.${lang}`, notes };
  }

  if (opts.framework === 'cypress') {
    const L = [
      "describe('Screen elements', () => {",
      "  it('displays key elements', () => {",
      `    cy.visit(${sq(opts.pageUrl)});`,
      ...elements.map((it) =>
        `    ${formatLocatorExpr(it, 'cypress', lang)}${it.kind === 'list' ? ".should('have.length.at.least', 1);" : ".should('be.visible');"}`
      ),
      '  });',
      '});',
    ];
    return { code: L.join('\n'), filename: `screen-elements.cy.${lang}`, notes };
  }

  // Selenium screen test
  const body = elements.flatMap((it) => {
    const locExpr = formatLocatorExpr(it, 'selenium', lang);
    const frames = it.frameChain ?? [];
    if (lang === 'py') {
      const enter = frames.map((f) => `        driver.switch_to.frame(driver.find_element(By.CSS_SELECTOR, ${dq(f)}))`);
      const exit = frames.length ? ['        driver.switch_to.default_content()'] : [];
      const check =
        it.kind === 'list'
          ? `        assert len(driver.find_elements(*${locExpr})) > 0`
          : `        assert driver.find_element(*${locExpr}).is_displayed()`;
      return [...enter, check, ...exit];
    }
    if (lang === 'java') {
      const enter = frames.map((f) => `      driver.switchTo().frame(driver.findElement(By.cssSelector(${dq(f)})));`);
      const exit = frames.length ? ['      driver.switchTo().defaultContent();'] : [];
      const check =
        it.kind === 'list'
          ? `      if (driver.findElements(${locExpr}).isEmpty()) throw new AssertionError(${dq(`Missing ${it.name}`)});`
          : `      if (!driver.findElement(${locExpr}).isDisplayed()) throw new AssertionError(${dq(`Not visible: ${it.name}`)});`;
      return [...enter, check, ...exit];
    }
    const enter = frames.map((f) => `    await driver.switchTo().frame(await driver.findElement(By.css(${sq(f)})));`);
    const exit = frames.length ? ['    await driver.switchTo().defaultContent();'] : [];
    const check =
      it.kind === 'list'
        ? `    if ((await driver.findElements(${locExpr})).length === 0) throw new Error(${sq(`Missing ${it.name}`)});`
        : `    if (!(await (await driver.findElement(${locExpr})).isDisplayed())) throw new Error(${sq(`Not visible: ${it.name}`)});`;
    return [...enter, check, ...exit];
  });

  if (lang === 'py') {
    return {
      code: [
        'from selenium import webdriver',
        'from selenium.webdriver.common.by import By',
        '',
        'def test_screen_shows_key_elements():',
        '    driver = webdriver.Chrome()',
        '    try:',
        `        driver.get(${dq(opts.pageUrl)})`,
        ...body,
        '    finally:',
        '        driver.quit()',
      ].join('\n'),
      filename: 'test_screen_elements.py',
      notes,
    };
  }
  if (lang === 'java') {
    return {
      code: [
        'import org.openqa.selenium.*;',
        'import org.openqa.selenium.chrome.ChromeDriver;',
        '',
        'public class ScreenElementsTest {',
        '  public static void main(String[] args) {',
        '    WebDriver driver = new ChromeDriver();',
        '    try {',
        `      driver.get(${dq(opts.pageUrl)});`,
        ...body,
        '    } finally {',
        '      driver.quit();',
        '    }',
        '  }',
        '}',
      ].join('\n'),
      filename: 'ScreenElementsTest.java',
      notes,
    };
  }
  const ts = lang === 'ts';
  return {
    code: [
      ts ? "import { Builder, By } from 'selenium-webdriver';" : "const { Builder, By } = require('selenium-webdriver');",
      '',
      '(async function testScreenElements() {',
      "  const driver = await new Builder().forBrowser('chrome').build();",
      '  try {',
      `    await driver.get(${sq(opts.pageUrl)});`,
      ...body,
      '  } finally {',
      '    await driver.quit();',
      '  }',
      '})();',
    ].join('\n'),
    filename: `screen-elements.selenium.${lang}`,
    notes,
  };
}

function csvEscape(v: string): string {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function generateElementsCsv(
  elements: InspectedElement[],
  opts: { framework: TestFramework; language: TestLanguage }
): GeneratedOutput {
  const lang = normalizeLanguage(opts.framework, opts.language);
  const header = ['Name', 'Kind', 'Group', 'Confidence', 'MatchCount', 'CSS', 'XPath', 'Locator', 'Reason'].join(',');
  const rows = elements.map((el) => {
    const loc = getActiveLocator(el);
    const expr = formatLocatorExpr(el, opts.framework, lang);
    return [
      el.name,
      el.kind,
      el.group,
      loc.confidence,
      String(el.matchCount),
      el.cssSelector,
      el.xPath,
      expr,
      loc.reason,
    ]
      .map(csvEscape)
      .join(',');
  });
  return {
    code: [header, ...rows].join('\n'),
    filename: 'page-elements.csv',
    notes: [],
  };
}

// ─── Feature #2: Bug Repro Test Generator ─────────────────────────────────────

function stepToElement(step: RecordedStepInput, idx: number): InspectedElement {
  const meta = step.elementMeta;
  const locators: RankedLocator[] = meta?.locators && meta.locators.length > 0 ? [...meta.locators] : [];
  if (locators.length === 0) {
    if (meta?.testId) {
      locators.push({
        strategy: 'testid',
        selector: meta.testId,
        confidence: 'unique',
        reason: 'Captured data-testid during recording.',
      });
    }
    if (meta?.role && (meta?.name || step.elementLabel)) {
      locators.push({
        strategy: 'role',
        selector: `${meta.role}|${meta.name || step.elementLabel}`,
        confidence: 'unique',
        reason: `Captured ARIA role "${meta.role}" during recording.`,
      });
    }
    if (meta?.labelText) {
      locators.push({
        strategy: 'label',
        selector: meta.labelText,
        confidence: 'unique',
        reason: 'Captured associated label during recording.',
      });
    }
    if (step.cssSelector) {
      locators.push({
        strategy: 'css',
        selector: step.cssSelector,
        confidence: step.cssSelector.includes('[data-testid') || step.cssSelector.startsWith('#') ? 'unique' : 'context',
        reason: 'Captured CSS selector during recording.',
      });
    }
    if (step.xPath) {
      locators.push({
        strategy: 'xpath',
        selector: step.xPath,
        confidence: 'fragile',
        reason: 'Captured XPath fallback during recording.',
      });
    }
    if (locators.length === 0 && step.elementLabel) {
      locators.push({
        strategy: 'text',
        selector: step.elementLabel,
        confidence: 'guessed',
        reason: 'Derived from visible element label.',
      });
    }
  }

  const actionUpper = (step.actionType || 'CLICK').toUpperCase();
  const kind: ElementKind =
    actionUpper === 'INPUT'
      ? 'text'
      : meta?.role === 'link' || meta?.tagName === 'a'
        ? 'link'
        : 'button';

  return {
    id: `step-${idx}`,
    name: step.elementLabel || `Step ${idx + 1} element`,
    field: toCamelCase(step.elementLabel || `step${idx + 1}`, `step${idx + 1}`),
    kind,
    tagName: meta?.tagName || 'div',
    ...(meta?.inputType ? { inputType: meta.inputType } : {}),
    ...(meta?.role ? { role: meta.role } : {}),
    group: 'Recorded',
    url: step.pageUrl || '',
    ...(meta?.frameChain ? { frameChain: meta.frameChain } : {}),
    cssSelector: step.cssSelector || '',
    xPath: step.xPath || '',
    locators,
    recommendedIndex: 0,
    suggestedAction: actionUpper === 'INPUT' ? 'fill' : actionUpper === 'HOVER' ? 'hover' : 'click',
    ...(step.valueMasked !== undefined ? { sampleValue: step.valueMasked } : {}),
    matchCount: 1,
  };
}

function correlateFailuresToSteps(
  steps: RecordedStepInput[],
  networkLogs: NetworkLogInput[] = [],
  consoleLogs: ConsoleLogInput[] = []
): Map<number, string[]> {
  const map = new Map<number, string[]>();
  const stepTimes = steps.map((s) => (s.timestamp ? Date.parse(s.timestamp) : NaN));
  const addNote = (idx: number, note: string) => {
    const arr = map.get(idx) ?? [];
    arr.push(note);
    map.set(idx, arr);
  };

  const findNearestStep = (tsMs: number): number => {
    if (!Number.isFinite(tsMs) || steps.length === 0) return Math.max(0, steps.length - 1);
    let bestIdx = 0;
    for (let i = 0; i < stepTimes.length; i++) {
      const st = stepTimes[i]!;
      if (Number.isFinite(st) && st <= tsMs + 1500) bestIdx = i;
    }
    return bestIdx;
  };

  for (const net of networkLogs) {
    if (!net.failed && !(net.status !== null && net.status >= 400)) continue;
    const idx = findNearestStep(net.startTime ?? NaN);
    addNote(idx, `API failure observed: ${net.method} ${net.url} -> ${net.status ?? net.errorText ?? 'Failed'}`);
  }

  for (const con of consoleLogs) {
    if (con.type !== 'error' && con.type !== 'exception') continue;
    const ts = con.timestamp && con.timestamp < 1e12 ? con.timestamp * 1000 : (con.timestamp ?? NaN);
    const idx = findNearestStep(ts);
    addNote(idx, `Console ${con.type}: ${(con.text || '').replace(/\s+/g, ' ').slice(0, 140)}`);
  }

  return map;
}

export function generateBugReproTest(
  steps: RecordedStepInput[],
  opts: {
    framework: TestFramework;
    language: TestLanguage;
    mode?: 'single-file' | 'page-object';
    title?: string;
    bugUrl?: string;
    expectedResult?: string;
    actualResult?: string;
    networkLogs?: NetworkLogInput[];
    consoleLogs?: ConsoleLogInput[];
  }
): GeneratedOutput {
  const lang = normalizeLanguage(opts.framework, opts.language);
  const mode = opts.mode ?? 'single-file';
  const bugTitle = (opts.title || 'Reproduce recorded bug').trim();
  const slug = slugify(bugTitle, 'bug-repro');
  const startUrl = opts.bugUrl || steps.find((s) => s.pageUrl || s.toUrl)?.pageUrl || steps[0]?.toUrl || 'https://example.com';
  const notes: string[] = [];
  const stepNotes = correlateFailuresToSteps(steps, opts.networkLogs, opts.consoleLogs);

  const actionable = steps
    .map((step, idx) => ({ step, idx, el: stepToElement(step, idx) }))
    .filter(({ step }) => {
      const act = (step.actionType || '').toUpperCase();
      return act !== 'SCREENSHOT' && act !== 'PAUSE' && act !== 'RESUME';
    });

  const hasRedactedInput = actionable.some(({ step }) => step.actionType?.toUpperCase() === 'INPUT' && step.valueMasked === '[REDACTED]');
  if (hasRedactedInput) {
    notes.push('Masked credentials ([REDACTED]) were replaced with environment variable lookups (BUGLENS_SECRET).');
  }

  const secretExpr = (label: string): string => {
    const envName = `BUGLENS_${toSnakeCase(label, 'SECRET').toUpperCase()}`;
    if (opts.framework === 'cypress') return `Cypress.env(${sq(envName)}) || 'REPLACE_ME'`;
    if (lang === 'py') return `os.environ.get(${dq(envName)}, "REPLACE_ME")`;
    if (lang === 'java') return `System.getenv().getOrDefault(${dq(envName)}, "REPLACE_ME")`;
    return `process.env.${envName} ?? 'REPLACE_ME'`;
  };

  if (mode === 'page-object') {
    const interactiveEls = actionable
      .filter(({ step }) => {
        const a = (step.actionType || '').toUpperCase();
        return a === 'CLICK' || a === 'INPUT' || a === 'HOVER';
      })
      .map(({ el }) => el);
    const po = generatePageObject(interactiveEls, {
      framework: opts.framework,
      language: lang,
      className: `${toPascalCase(bugTitle, 'BugRepro')}Page`,
      pageUrl: startUrl,
    });
    const commentPrefix = lang === 'py' ? '# ' : '// ';
    const headerComments = [
      `${commentPrefix}Bug Repro Page Object: ${bugTitle}`,
      ...(opts.expectedResult ? [`${commentPrefix}Expected: ${opts.expectedResult.replace(/\r?\n/g, ' ')}`] : []),
      ...(opts.actualResult ? [`${commentPrefix}Actual: ${opts.actualResult.replace(/\r?\n/g, ' ')}`] : []),
      '',
    ];
    return {
      code: headerComments.join('\n') + po.code,
      filename: po.filename,
      notes: [...notes, ...po.notes],
    };
  }

  // Single-file runnable reproduction test
  const py = lang === 'py';
  const java = lang === 'java';
  const ts = lang === 'ts';
  const comment = (s: string) => (py ? `# ${s}` : `// ${s}`);

  const buildStepLines = (): string[] => {
    const out: string[] = [];
    for (const { step, idx, el } of actionable) {
      const act = (step.actionType || 'CLICK').toUpperCase();
      const diagNotes = stepNotes.get(idx) ?? [];
      const pad = opts.framework === 'selenium' ? (py ? '        ' : java ? '      ' : '    ') : py ? '    ' : java ? '    ' : '  ';
      const stepDesc = `${idx + 1}. ${act} "${step.elementLabel || 'element'}"`;
      out.push(`${pad}${comment(stepDesc)}`);
      for (const dn of diagNotes) {
        out.push(`${pad}${comment(`DIAGNOSTIC: ${dn}`)}`);
      }

      if (act === 'NAVIGATE') {
        const dest = step.toUrl || step.pageUrl || startUrl;
        if (opts.framework === 'playwright') {
          out.push(
            py
              ? `${pad}page.goto(${dq(dest)})`
              : java
                ? `${pad}page.navigate(${dq(dest)});`
                : `${pad}await page.goto(${sq(dest)});`
          );
        } else if (opts.framework === 'cypress') {
          out.push(`${pad}cy.visit(${sq(dest)});`);
        } else {
          out.push(
            py
              ? `${pad}driver.get(${dq(dest)})`
              : java
                ? `${pad}driver.get(${dq(dest)});`
                : `${pad}await driver.get(${sq(dest)});`
          );
        }
        continue;
      }

      if (act === 'SCROLL') {
        if (opts.framework === 'playwright') {
          out.push(
            py
              ? `${pad}page.mouse.wheel(0, 400)`
              : java
                ? `${pad}page.mouse().wheel(0, 400);`
                : `${pad}await page.mouse.wheel(0, 400);`
          );
        } else if (opts.framework === 'cypress') {
          out.push(`${pad}cy.scrollTo(0, 400);`);
        } else {
          out.push(
            py
              ? `${pad}driver.execute_script("window.scrollBy(0, 400)")`
              : java
                ? `${pad}((JavascriptExecutor) driver).executeScript("window.scrollBy(0, 400)");`
                : `${pad}await driver.executeScript('window.scrollBy(0, 400)');`
          );
        }
        continue;
      }

      const locExpr = formatLocatorExpr(el, opts.framework, lang);
      const isSecret = step.valueMasked === '[REDACTED]';
      const valCode = isSecret
        ? secretExpr(step.elementLabel || 'SECRET')
        : py || java
          ? dq(step.valueMasked ?? '')
          : sq(step.valueMasked ?? '');

      if (opts.framework === 'playwright') {
        if (act === 'INPUT') {
          out.push(
            py
              ? `${pad}${locExpr}.fill(${valCode})`
              : java
                ? `${pad}${locExpr}.fill(${valCode});`
                : `${pad}await ${locExpr}.fill(${valCode});`
          );
        } else if (act === 'HOVER') {
          out.push(
            py
              ? `${pad}${locExpr}.hover()`
              : java
                ? `${pad}${locExpr}.hover();`
                : `${pad}await ${locExpr}.hover();`
          );
        } else {
          out.push(
            py
              ? `${pad}${locExpr}.click()`
              : java
                ? `${pad}${locExpr}.click();`
                : `${pad}await ${locExpr}.click();`
          );
        }
      } else if (opts.framework === 'cypress') {
        if (act === 'INPUT') {
          out.push(`${pad}${locExpr}.clear().type(${valCode});`);
        } else if (act === 'HOVER') {
          out.push(`${pad}${locExpr}.trigger('mouseover');`);
        } else {
          out.push(`${pad}${locExpr}.click();`);
        }
      } else {
        // Selenium
        if (py) {
          out.push(`${pad}el = WebDriverWait(driver, 10).until(EC.element_to_be_clickable(${locExpr}))`);
          if (act === 'INPUT') {
            out.push(`${pad}el.clear()`, `${pad}el.send_keys(${valCode})`);
          } else if (act === 'HOVER') {
            out.push(`${pad}ActionChains(driver).move_to_element(el).perform()`);
          } else {
            out.push(`${pad}el.click()`);
          }
        } else if (java) {
          out.push(`${pad}WebElement el${idx} = new WebDriverWait(driver, Duration.ofSeconds(10)).until(ExpectedConditions.elementToBeClickable(${locExpr}));`);
          if (act === 'INPUT') {
            out.push(`${pad}el${idx}.clear();`, `${pad}el${idx}.sendKeys(${valCode});`);
          } else if (act === 'HOVER') {
            out.push(`${pad}new Actions(driver).moveToElement(el${idx}).perform();`);
          } else {
            out.push(`${pad}el${idx}.click();`);
          }
        } else {
          out.push(`${pad}const el${idx} = await driver.wait(until.elementLocated(${locExpr}), 10000);`);
          if (act === 'INPUT') {
            out.push(`${pad}await el${idx}.clear();`, `${pad}await el${idx}.sendKeys(${valCode});`);
          } else if (act === 'HOVER') {
            out.push(`${pad}await driver.actions({ async: true }).move({ origin: el${idx} }).perform();`);
          } else {
            out.push(`${pad}await el${idx}.click();`);
          }
        }
      }
    }
    return out;
  };

  const stepLines = buildStepLines();
  const hasFailedNet = (opts.networkLogs ?? []).some((n) => n.failed || (n.status !== null && n.status >= 400));

  if (opts.framework === 'playwright') {
    if (py) {
      const L = [
        ...(hasRedactedInput ? ['import os'] : []),
        'from playwright.sync_api import Page, expect',
        '',
        `def test_${toSnakeCase(bugTitle, 'repro_bug')}(page: Page):`,
        ...(opts.expectedResult ? [`    # Expected: ${opts.expectedResult.replace(/\r?\n/g, ' ')}`] : []),
        ...(opts.actualResult ? [`    # Actual: ${opts.actualResult.replace(/\r?\n/g, ' ')}`] : []),
        ...(hasFailedNet ? ['    failed_responses = []', '    page.on("response", lambda r: failed_responses.append(f"{r.status} {r.url}") if r.status >= 400 else None)'] : []),
        `    page.goto(${dq(startUrl)})`,
        ...stepLines,
        ...(hasFailedNet ? ['    assert not failed_responses, f"HTTP errors observed: {failed_responses}"'] : ['    expect(page.locator("body")).to_be_visible()']),
      ];
      return { code: L.join('\n'), filename: `test_${toSnakeCase(bugTitle, 'bug_repro')}.py`, notes };
    }
    if (java) {
      const L = [
        'import com.microsoft.playwright.*;',
        'import com.microsoft.playwright.options.AriaRole;',
        'import static com.microsoft.playwright.assertions.PlaywrightAssertions.assertThat;',
        '',
        `public class ${toPascalCase(bugTitle, 'BugRepro')}Test {`,
        '  public static void run(Page page) {',
        ...(opts.expectedResult ? [`    // Expected: ${opts.expectedResult.replace(/\r?\n/g, ' ')}`] : []),
        ...(opts.actualResult ? [`    // Actual: ${opts.actualResult.replace(/\r?\n/g, ' ')}`] : []),
        `    page.navigate(${dq(startUrl)});`,
        ...stepLines,
        '    assertThat(page.locator("body")).isVisible();',
        '  }',
        '}',
      ];
      return { code: L.join('\n'), filename: `${toPascalCase(bugTitle, 'BugRepro')}Test.java`, notes };
    }
    const L = [
      ts ? "import { test, expect } from '@playwright/test';" : "const { test, expect } = require('@playwright/test');",
      '',
      `test(${sq(bugTitle)}, async ({ page }) => {`,
      ...(opts.expectedResult ? [`  // Expected: ${opts.expectedResult.replace(/\r?\n/g, ' ')}`] : []),
      ...(opts.actualResult ? [`  // Actual: ${opts.actualResult.replace(/\r?\n/g, ' ')}`] : []),
      ...(hasFailedNet
        ? [
            '  const failedResponses' + (ts ? ': string[]' : '') + ' = [];',
            "  page.on('response', (res) => { if (res.status() >= 400) failedResponses.push(`${res.status()} ${res.url()}`); });",
          ]
        : []),
      `  await page.goto(${sq(startUrl)});`,
      ...stepLines,
      ...(hasFailedNet
        ? ["  expect(failedResponses, 'Expected zero 4xx/5xx API errors').toEqual([]);"]
        : ["  await expect(page.locator('body')).toBeVisible();"]),
      '});',
    ];
    return { code: L.join('\n'), filename: `${slug}.spec.${lang}`, notes };
  }

  if (opts.framework === 'cypress') {
    const L = [
      `describe(${sq('Bug Reproduction')}, () => {`,
      `  it(${sq(bugTitle)}, () => {`,
      ...(opts.expectedResult ? [`    // Expected: ${opts.expectedResult.replace(/\r?\n/g, ' ')}`] : []),
      ...(opts.actualResult ? [`    // Actual: ${opts.actualResult.replace(/\r?\n/g, ' ')}`] : []),
      `    cy.visit(${sq(startUrl)});`,
      ...stepLines,
      "    cy.get('body').should('be.visible');",
      '  });',
      '});',
    ];
    return { code: L.join('\n'), filename: `${slug}.cy.${lang}`, notes };
  }

  // Selenium repro
  if (py) {
    const L = [
      ...(hasRedactedInput ? ['import os'] : []),
      'from selenium import webdriver',
      'from selenium.webdriver.common.by import By',
      'from selenium.webdriver.support.ui import WebDriverWait',
      'from selenium.webdriver.support import expected_conditions as EC',
      'from selenium.webdriver.common.action_chains import ActionChains',
      '',
      `def test_${toSnakeCase(bugTitle, 'bug_repro')}():`,
      '    driver = webdriver.Chrome()',
      '    try:',
      `        driver.get(${dq(startUrl)})`,
      ...stepLines,
      '    finally:',
      '        driver.quit()',
    ];
    return { code: L.join('\n'), filename: `test_${toSnakeCase(bugTitle, 'bug_repro')}.py`, notes };
  }

  if (java) {
    const L = [
      'import java.time.Duration;',
      'import org.openqa.selenium.*;',
      'import org.openqa.selenium.chrome.ChromeDriver;',
      'import org.openqa.selenium.interactions.Actions;',
      'import org.openqa.selenium.support.ui.*;',
      '',
      `public class ${toPascalCase(bugTitle, 'BugRepro')}Test {`,
      '  public static void main(String[] args) {',
      '    WebDriver driver = new ChromeDriver();',
      '    try {',
      `      driver.get(${dq(startUrl)});`,
      ...stepLines,
      '    } finally {',
      '      driver.quit();',
      '    }',
      '  }',
      '}',
    ];
    return { code: L.join('\n'), filename: `${toPascalCase(bugTitle, 'BugRepro')}Test.java`, notes };
  }

  const L = [
    ts
      ? "import { Builder, By, until } from 'selenium-webdriver';"
      : "const { Builder, By, until } = require('selenium-webdriver');",
    '',
    `(async function repro${toPascalCase(bugTitle, 'Bug')}() {`,
    "  const driver = await new Builder().forBrowser('chrome').build();",
    '  try {',
    `    await driver.get(${sq(startUrl)});`,
    ...stepLines,
    '  } finally {',
    '    await driver.quit();',
    '  }',
    '})();',
  ];
  return { code: L.join('\n'), filename: `${slug}.selenium.${lang}`, notes };
}
