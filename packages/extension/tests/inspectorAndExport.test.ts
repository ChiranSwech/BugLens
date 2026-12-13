import assert from 'node:assert/strict';
import test from 'node:test';
import { inflateRawSync } from 'node:zlib';
import {
  formatLocatorExpr,
  generateBugReproTest,
  generateElementsCsv,
  generatePageObject,
  generateScreenTest,
  generateSingleElementTest,
  type InspectedElement,
  type RecordedStepInput,
} from '../src/shared/testCodeGen';
import {
  buildHarArchive,
  createBugExportBundle,
  generateCurlCommand,
  type FullNetworkLog,
} from '../src/shared/bugExportBundle';
import { isDynamicId, xpathStringLiteral } from '../src/shared/locatorEngine';
import {
  DEFAULT_EXTENSION_SETTINGS,
  extractSettingsFromStorage,
  hasUnsavedSettingsChanges,
  normalizeSettingsForStorage,
} from '../src/shared/settingsConfig';
import {
  formatPageGroupLabel,
  groupNetworkLogsByPage,
  isFailedNetworkLog,
  normalizePageUrl,
} from '../src/shared/networkGrouping';
import {
  computeScaledClickCoordinates,
  encodeJsonAsDataUrl,
  escapeHtml,
  highlightJsonToSafeHtml,
  isAllowedExtensionCallbackUrl,
  isJwtExpired,
  sanitizeExternalUrl,
  sanitizeScreenshotUrl,
} from '../src/shared/securityHelpers';

const sampleButton: InspectedElement = {
  id: 'el-1',
  name: 'Sign in',
  field: 'signInButton',
  kind: 'button',
  tagName: 'button',
  role: 'button',
  group: 'Buttons',
  url: 'https://app.example.test/login',
  testId: 'login-submit',
  cssSelector: '[data-testid="login-submit"]',
  xPath: "//button[normalize-space()='Sign in']",
  locators: [
    {
      strategy: 'testid',
      selector: 'login-submit',
      confidence: 'unique',
      reason: 'Matched unique data-testid="login-submit".',
      matchCount: 1,
    },
    {
      strategy: 'role',
      selector: 'button|Sign in',
      confidence: 'unique',
      reason: 'Matched semantic ARIA role button.',
      matchCount: 1,
    },
  ],
  recommendedIndex: 0,
  suggestedAction: 'click',
  matchCount: 1,
};

const iframeRowButton: InspectedElement = {
  id: 'el-2',
  name: 'View',
  field: 'viewButton',
  kind: 'button',
  tagName: 'button',
  role: 'button',
  group: 'Inside frame: #orders-frame',
  url: 'https://app.example.test/orders',
  frameChain: ['#orders-frame'],
  rowAnchor: {
    rowSelector: 'table tbody tr',
    rowText: '#1042',
    childRole: 'button',
    childName: 'View',
  },
  cssSelector: 'button.view-btn',
  xPath: "//tbody/tr[1]//button[normalize-space()='View']",
  locators: [
    {
      strategy: 'role',
      selector: 'button|View',
      confidence: 'context',
      reason: 'Anchored to row #1042 inside iframe #orders-frame.',
      matchCount: 1,
    },
  ],
  recommendedIndex: 0,
  suggestedAction: 'click',
  matchCount: 1,
};

const shadowInput: InspectedElement = {
  id: 'el-3',
  name: 'Email',
  field: 'emailInput',
  kind: 'text',
  tagName: 'input',
  inputType: 'email',
  role: 'textbox',
  group: 'Shadow DOM: my-login-form',
  url: 'https://app.example.test/login',
  shadowChain: ['my-login-form'],
  cssSelector: 'input[name="email"]',
  xPath: '//input[@name="email"]',
  locators: [
    {
      strategy: 'placeholder',
      selector: 'you@company.com',
      confidence: 'context',
      reason: 'Matched placeholder inside shadow root.',
      matchCount: 1,
    },
  ],
  recommendedIndex: 0,
  suggestedAction: 'fill',
  sampleValue: 'qa@example.com',
  matchCount: 1,
};

test('formatLocatorExpr generates idiomatic Playwright, Cypress, and Selenium locators including iframes, row anchors, and Shadow DOM', () => {
  assert.equal(
    formatLocatorExpr(sampleButton, 'playwright', 'ts'),
    "page.getByTestId('login-submit')"
  );
  assert.equal(
    formatLocatorExpr(sampleButton, 'playwright', 'py'),
    'page.get_by_test_id("login-submit")'
  );
  assert.equal(
    formatLocatorExpr(iframeRowButton, 'playwright', 'ts'),
    "page.frameLocator('#orders-frame').locator('table tbody tr').filter({ hasText: '#1042' }).getByRole('button', { name: 'View', exact: true })"
  );
  assert.equal(
    formatLocatorExpr(iframeRowButton, 'playwright', 'java'),
    'page.frameLocator("#orders-frame").locator("table tbody tr").filter(new Locator.FilterOptions().setHasText("#1042")).getByRole(AriaRole.BUTTON, new Page.GetByRoleOptions().setName("View").setExact(true))'
  );
  assert.equal(
    formatLocatorExpr(shadowInput, 'cypress', 'ts'),
    "cy.get('[placeholder=\"you@company.com\"]', { includeShadowDom: true })"
  );
  assert.equal(
    formatLocatorExpr(sampleButton, 'selenium', 'py'),
    '(By.CSS_SELECTOR, "[data-testid=\\"login-submit\\"]")'
  );
});

test('generateSingleElementTest produces runnable tests across Playwright, Cypress, and Selenium', () => {
  const pwTs = generateSingleElementTest(sampleButton, {
    framework: 'playwright',
    language: 'ts',
    action: 'click',
  });
  assert.equal(pwTs.filename, 'sign-in.spec.ts');
  assert.match(pwTs.code, /import \{ test, expect \} from '@playwright\/test'/);
  assert.match(pwTs.code, /await target\.click\(\);/);

  const cyJs = generateSingleElementTest(shadowInput, {
    framework: 'cypress',
    language: 'js',
    action: 'fill',
    value: 'tester@example.com',
  });
  assert.equal(cyJs.filename, 'email.cy.js');
  assert.match(cyJs.code, /\.clear\(\)\.type\('tester@example\.com'\)/);

  const seJava = generateSingleElementTest(iframeRowButton, {
    framework: 'selenium',
    language: 'java',
    action: 'click',
  });
  assert.equal(seJava.filename, 'ViewTest.java');
  assert.match(seJava.code, /driver\.switchTo\(\)\.frame/);
  assert.match(seJava.code, /driver\.switchTo\(\)\.defaultContent\(\)/);
});

test('generatePageObject, generateScreenTest, and generateElementsCsv handle Find All output cleanly', () => {
  const duplicateButton: InspectedElement = { ...sampleButton, id: 'el-dup' };
  const po = generatePageObject([shadowInput, sampleButton, duplicateButton], {
    framework: 'playwright',
    language: 'ts',
    className: 'LoginPage',
    pageUrl: 'https://app.example.test/login',
  });
  assert.equal(po.filename, 'LoginPage.ts');
  assert.match(po.code, /readonly signInButton: Locator;/);
  assert.match(po.code, /readonly signInButton2: Locator;/);
  assert.match(po.code, /async fillEmail\(value: string\)/);
  assert.match(po.code, /async clickSignIn\(\)/);

  const screen = generateScreenTest([shadowInput, sampleButton], {
    framework: 'cypress',
    language: 'ts',
    pageUrl: 'https://app.example.test/login',
  });
  assert.match(screen.code, /\.should\('be\.visible'\)/);

  const csv = generateElementsCsv([sampleButton], { framework: 'playwright', language: 'ts' });
  assert.equal(csv.filename, 'page-elements.csv');
  assert.match(csv.code, /^Name,Kind,Group,Confidence,MatchCount,CSS,XPath,Locator,Reason/m);
  assert.match(csv.code, /page\.getByTestId\('login-submit'\)/);
  assert.match(csv.code, /"\[data-testid=""login-submit""\]"/);
});

test('generateBugReproTest converts recorded BugLens steps with masked secrets and correlated failures', () => {
  const steps: RecordedStepInput[] = [
    {
      actionType: 'INPUT',
      elementLabel: 'Password',
      cssSelector: '#password',
      valueMasked: '[REDACTED]',
      timestamp: '2026-12-12T10:00:00.000Z',
      pageUrl: 'https://app.example.test/login',
      elementMeta: {
        role: 'textbox',
        labelText: 'Password',
        tagName: 'input',
        inputType: 'password',
      },
    },
    {
      actionType: 'CLICK',
      elementLabel: 'Checkout',
      cssSelector: '[data-testid="checkout-btn"]',
      timestamp: '2026-12-12T10:00:02.000Z',
      pageUrl: 'https://app.example.test/cart',
      elementMeta: {
        testId: 'checkout-btn',
        role: 'button',
        name: 'Checkout',
      },
    },
  ];
  const netLogs: FullNetworkLog[] = [
    {
      id: 'req-1',
      method: 'POST',
      url: 'https://app.example.test/api/checkout',
      status: 500,
      failed: true,
      errorText: 'Internal Server Error',
      startTime: Date.parse('2026-12-12T10:00:02.500Z'),
    },
  ];
  const consoleLogs = [
    {
      type: 'error',
      text: 'Uncaught TypeError: Cannot read properties of undefined',
      timestamp: Date.parse('2026-12-12T10:00:02.600Z'),
    },
  ];

  const pw = generateBugReproTest(steps, {
    framework: 'playwright',
    language: 'ts',
    mode: 'single-file',
    title: 'Checkout crashes with 500',
    bugUrl: 'https://app.example.test/login',
    expectedResult: 'Order succeeds',
    actualResult: '500 Internal Server Error',
    networkLogs: netLogs,
    consoleLogs,
  });

  assert.equal(pw.filename, 'checkout-crashes-with-500.spec.ts');
  assert.match(pw.code, /process\.env\.BUGLENS_PASSWORD \?\? 'REPLACE_ME'/);
  assert.doesNotMatch(pw.code, /fill\('\[REDACTED\]'\)/);
  assert.match(pw.code, /DIAGNOSTIC: API failure observed: POST https:\/\/app\.example\.test\/api\/checkout -> 500/);
  assert.match(pw.code, /DIAGNOSTIC: Console error: Uncaught TypeError/);
  assert.match(pw.code, /expect\(failedResponses/);

  const po = generateBugReproTest(steps, {
    framework: 'playwright',
    language: 'py',
    mode: 'page-object',
    title: 'Checkout crashes',
    bugUrl: 'https://app.example.test/login',
  });
  assert.equal(po.filename, 'checkout_crashes_page.py');
  assert.match(po.code, /class CheckoutCrashesPage:/);
});

test('generateCurlCommand redacts secrets by default and escapes quotes safely', () => {
  const log: FullNetworkLog = {
    id: '1',
    method: 'POST',
    url: "https://api.example.test/items?q=a'b",
    status: 500,
    failed: true,
    startTime: Date.now(),
    requestHeaders: {
      ':method': 'POST',
      Host: 'api.example.test',
      Authorization: 'Bearer super-secret-jwt',
      Cookie: 'sid=abc123',
      'Content-Type': 'application/json',
    },
    requestBody: '{"note":"it\'s broken"}',
  };

  const masked = generateCurlCommand(log, { redactSensitive: true });
  assert.doesNotMatch(masked, /super-secret-jwt/);
  assert.doesNotMatch(masked, /sid=abc123/);
  assert.match(masked, /Authorization: Bearer \[REDACTED\]/);
  assert.match(masked, /Cookie: \[REDACTED\]/);
  assert.match(masked, /--data-raw/);
  assert.doesNotMatch(masked, /:method/);

  const unmasked = generateCurlCommand(log, { redactSensitive: false });
  assert.match(unmasked, /super-secret-jwt/);
});

test('buildHarArchive and createBugExportBundle create valid HAR 1.2 and PKZIP archives', async () => {
  const logs: FullNetworkLog[] = [
    {
      id: 'r1',
      method: 'GET',
      url: 'https://app.example.test/api/orders?page=2',
      status: 200,
      statusText: 'OK',
      duration: 45.7,
      startTime: 123456.78, // monotonic CDP timestamp (< 1e12)
      wallTime: Date.parse('2026-12-12T10:15:00.000Z'),
      requestHeaders: { Authorization: 'Bearer tok123' },
      responseHeaders: { 'Content-Type': 'application/json' },
      failed: false,
      responseBody: '{"ok":true}',
    },
  ];

  const har = buildHarArchive(logs, { title: 'Order Test', redactSensitive: true });
  assert.equal(har.log.version, '1.2');
  assert.equal(har.log.entries.length, 1);
  const entry = har.log.entries[0] as any;
  assert.equal(entry.startedDateTime, '2026-12-12T10:15:00.000Z');
  assert.deepEqual(entry.request.queryString, [{ name: 'page', value: '2' }]);
  assert.equal(entry.request.headers[0].value, 'Bearer [REDACTED]');

  const tinyPngDataUrl =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';

  const { zipBytes, reproFilename } = await createBugExportBundle({
    title: 'Broken Checkout',
    severity: 'P1',
    bugUrl: 'https://app.example.test/checkout',
    description: 'Button fails',
    htmlReport: '<html><body>Report</body></html>',
    steps: [{ actionType: 'CLICK', elementLabel: 'Pay', cssSelector: '#pay', timestamp: '2026-12-12T10:15:01.000Z' }],
    screenshots: { 0: tinyPngDataUrl },
    networkLogs: logs,
    consoleLogs: [{ type: 'error', text: 'Boom' }],
    framework: 'playwright',
    language: 'ts',
  });

  assert.equal(reproFilename, 'broken-checkout.spec.ts');
  // Check PKZIP signature PK\x03\x04
  assert.equal(zipBytes[0], 0x50);
  assert.equal(zipBytes[1], 0x4b);
  assert.equal(zipBytes[2], 0x03);
  assert.equal(zipBytes[3], 0x04);
  const textView = Buffer.from(zipBytes).toString('latin1');
  assert.match(textView, /bug-report\.html/);
  assert.match(textView, /bug-report\.md/);
  assert.match(textView, /network\.har/);
  assert.match(textView, /repro-test\/broken-checkout\.spec\.ts/);
  assert.match(textView, /screenshots\/step-1\.png/);

  // Parse local ZIP entries and verify DEFLATE/STORE payloads match byte-for-byte
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  let pos = 0;
  const extracted = new Map<string, Buffer>();
  while (pos + 4 <= zipBytes.length && view.getUint32(pos, true) === 0x04034b50) {
    const method = view.getUint16(pos + 8, true);
    const compSize = view.getUint32(pos + 18, true);
    const nameLen = view.getUint16(pos + 26, true);
    const extraLen = view.getUint16(pos + 28, true);
    const nameStart = pos + 30;
    const name = Buffer.from(zipBytes.subarray(nameStart, nameStart + nameLen)).toString('utf8');
    const dataStart = nameStart + nameLen + extraLen;
    const raw = Buffer.from(zipBytes.subarray(dataStart, dataStart + compSize));
    extracted.set(name, method === 8 ? inflateRawSync(raw) : raw);
    pos = dataStart + compSize;
  }
  assert.equal(extracted.get('bug-report.html')?.toString('utf8'), '<html><body>Report</body></html>');
  assert.match(extracted.get('repro-test/broken-checkout.spec.ts')?.toString('utf8') ?? '', /Broken Checkout/);
  const parsedHar = JSON.parse(extracted.get('network.har')?.toString('utf8') ?? '{}');
  assert.equal(parsedHar.log.version, '1.2');
});

test('locatorEngine helpers identify dynamic IDs and escape mixed-quote XPath literals', () => {
  assert.equal(isDynamicId(':r0:'), true);
  assert.equal(isDynamicId('mui-91823'), true);
  assert.equal(isDynamicId('btn-123456'), true);
  assert.equal(isDynamicId('550e8400-e29b-41d4-a716-446655440000'), true);
  assert.equal(isDynamicId('checkout-submit'), false);
  assert.equal(isDynamicId('email'), false);

  assert.equal(xpathStringLiteral('Sign in'), "'Sign in'");
  assert.equal(xpathStringLiteral("It's broken"), '"It\'s broken"');
  assert.equal(xpathStringLiteral(`Say "It's fine"`), `concat('Say "It', "'", 's fine"')`);
});

test('settingsConfig helpers extract storage, normalize fields, and detect unsaved changes accurately', () => {
  const initial = extractSettingsFromStorage({
    userAiProvider: 'openai',
    userOpenAiKey: 'sk-test-123',
    userJiraProject: 'BUG',
    userOpenAiModel: '',
  });
  assert.equal(initial.userAiProvider, 'openai');
  assert.equal(initial.userOpenAiModel, DEFAULT_EXTENSION_SETTINGS.userOpenAiModel);
  assert.equal(initial.userOpenAiKey, 'sk-test-123');
  assert.equal(hasUnsavedSettingsChanges(initial, { ...initial }), false);

  const edited = { ...initial, userJiraUrl: '  https://jira.example.com  ', userJiraProject: 'qa ' };
  assert.equal(hasUnsavedSettingsChanges(edited, initial), true);

  const normalized = normalizeSettingsForStorage(edited);
  assert.equal(normalized.userJiraUrl, 'https://jira.example.com');
  assert.equal(normalized.userJiraProject, 'QA');
  assert.equal(hasUnsavedSettingsChanges(normalized, { ...normalized }), false);
});

test('networkGrouping groups requests page-wise, highlights failures per page, and falls back to step timestamps', () => {
  assert.equal(normalizePageUrl('https://shop.example.test/checkout/'), 'https://shop.example.test/checkout');
  assert.equal(normalizePageUrl('https://shop.example.test/#/cart'), 'https://shop.example.test/#/cart');

  const events = [
    { actionType: 'CLICK', pageUrl: 'https://shop.example.test/login', pageTitle: 'Sign In', timestamp: '2026-12-13T10:00:00.000Z' },
    { actionType: 'NAVIGATE', toUrl: 'https://shop.example.test/checkout', pageUrl: 'https://shop.example.test/checkout', pageTitle: 'Checkout', timestamp: '2026-12-13T10:00:05.000Z' },
  ];

  const logs = [
    {
      id: 'n1',
      method: 'POST',
      url: 'https://shop.example.test/api/auth',
      status: 200,
      duration: 120,
      startTime: 100,
      wallTime: Date.parse('2026-12-13T10:00:01.000Z'),
      failed: false,
      pageUrl: 'https://shop.example.test/login',
      pageTitle: 'Sign In',
    },
    {
      id: 'n2',
      method: 'POST',
      url: 'https://shop.example.test/api/pay',
      status: 500,
      duration: 1400,
      startTime: 200,
      wallTime: Date.parse('2026-12-13T10:00:06.000Z'),
      failed: true,
      errorText: '500 Internal Server Error',
      // No pageUrl — should fall back cleanly to Checkout step timestamp
    },
    {
      id: 'n3',
      method: 'GET',
      url: 'https://shop.example.test/api/summary',
      status: 200,
      duration: 85,
      startTime: 210,
      wallTime: Date.parse('2026-12-13T10:00:07.000Z'),
      failed: false,
      pageUrl: 'https://shop.example.test/checkout/',
    },
  ];

  assert.equal(isFailedNetworkLog(logs[0]), false);
  assert.equal(isFailedNetworkLog(logs[1]), true);

  const groups = groupNetworkLogsByPage(logs, events);
  assert.equal(groups.length, 2);
  assert.equal(groups[0]!.pageNumber, 1);
  assert.equal(groups[0]!.pageUrl, 'https://shop.example.test/login');
  assert.equal(groups[0]!.failedCount, 0);
  assert.equal(groups[0]!.logs.length, 1);

  assert.equal(groups[1]!.pageNumber, 2);
  assert.equal(groups[1]!.pageUrl, 'https://shop.example.test/checkout');
  assert.equal(groups[1]!.pageTitle, 'Checkout');
  assert.equal(groups[1]!.failedCount, 1);
  assert.equal(groups[1]!.slowCount, 1);
  assert.equal(groups[1]!.logs.length, 2);

  const label = formatPageGroupLabel(groups[1]!.pageUrl, groups[1]!.pageTitle);
  assert.equal(label.pathLabel, '/checkout');
  assert.equal(label.host, 'shop.example.test');
});

test('securityHelpers sanitize HTML/URLs, encode MV3 data URLs, validate JWT/OAuth URLs, and scale click boxes', () => {
  assert.equal(escapeHtml('<script>"test"&\'x\'</script>'), '&lt;script&gt;&quot;test&quot;&amp;&#39;x&#39;&lt;/script&gt;');
  assert.equal(sanitizeExternalUrl('javascript:alert(1)'), '');
  assert.equal(sanitizeExternalUrl('https://example.com/a?b=1'), 'https://example.com/a?b=1');
  assert.equal(sanitizeScreenshotUrl('data:image/svg+xml;base64,PHN2Zz4='), '');
  assert.equal(sanitizeScreenshotUrl('data:image/png;base64,AAAA'), 'data:image/png;base64,AAAA');

  const safeStorageHtml = highlightJsonToSafeHtml({ key: '</pre><script>alert(1)</script>' });
  assert.doesNotMatch(safeStorageHtml, /<script>/);
  assert.match(safeStorageHtml, /&lt;script&gt;/);

  const dataUrl = encodeJsonAsDataUrl({ hello: 'world ✓' });
  assert.ok(dataUrl.startsWith('data:application/json;charset=utf-8;base64,'));
  const decoded = JSON.parse(Buffer.from(dataUrl.split(',')[1]!, 'base64').toString('utf8'));
  assert.equal(decoded.hello, 'world ✓');

  // Base64url characters (- and _) must decode cleanly
  const nowSec = Math.floor(Date.now() / 1000);
  const validPayload = Buffer.from(JSON.stringify({ sub: 'u?>~', exp: nowSec + 600 })).toString('base64url');
  const expiredPayload = Buffer.from(JSON.stringify({ sub: 'u', exp: nowSec - 10 })).toString('base64url');
  assert.equal(isJwtExpired(`hdr.${validPayload}.sig`), false);
  assert.equal(isJwtExpired(`hdr.${expiredPayload}.sig`), true);
  assert.equal(isJwtExpired('not-a-jwt'), true);

  const extId = 'abcdefghijklmnopabcdefghijklmnop';
  assert.equal(
    isAllowedExtensionCallbackUrl(`https://${extId}.chromiumapp.org/?access_token=abc`, extId),
    true
  );
  assert.equal(
    isAllowedExtensionCallbackUrl(`chrome-extension://${extId}/cb.html?access_token=abc`, extId),
    true
  );
  assert.equal(
    isAllowedExtensionCallbackUrl(`https://evil.example/?${extId}.chromiumapp.org&access_token=abc`, extId),
    false
  );

  // Scrolled + 2x HiDPI scaling should convert document rect into physical viewport coordinates
  const scaled = computeScaledClickCoordinates({
    bitmapWidth: 2560,
    bitmapHeight: 1600,
    viewportWidth: 1280,
    viewportHeight: 800,
    clickX: 100,
    clickY: 200,
    elementRect: { x: 80, y: 1180, width: 120, height: 40, scrollX: 0, scrollY: 1000 },
  });
  assert.equal(scaled.clickX, 200);
  assert.equal(scaled.clickY, 400);
  assert.deepEqual(scaled.rect, { x: 160, y: 360, width: 240, height: 80 });
});
