import { describe, expect, it } from 'vitest';
import {
  assertSafeExternalUrl,
  escapeHtml,
  isAllowedCorsOrigin,
  isAllowedOAuthRedirect,
  isPrivateOrReservedIp,
  parseAllowedCorsOrigins,
  sanitizeHttpUrl,
  signOAuthState,
  verifyOAuthState,
} from '../src/utils/security.js';

describe('backend security helpers', () => {
  it('escapes HTML entities and sanitizes HTTP URLs safely', () => {
    expect(escapeHtml('<script>alert("xss")</script> & \'quote\'')).toBe(
      '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp; &#39;quote&#39;'
    );
    expect(sanitizeHttpUrl('https://app.example.com/bug?a=1')).toBe('https://app.example.com/bug?a=1');
    expect(sanitizeHttpUrl('javascript:alert(1)')).toBe('');
    expect(sanitizeHttpUrl('data:text/html,<script>1</script>')).toBe('');
  });

  it('enforces safe CORS origin policies without reflecting untrusted web origins under credentials', () => {
    const extOrigin = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
    expect(isAllowedCorsOrigin(extOrigin, '*', true)).toBe(true);
    expect(isAllowedCorsOrigin('http://localhost:3000', '*', false)).toBe(true);
    expect(isAllowedCorsOrigin('https://evil.example', '*', true)).toBe(false);
    expect(isAllowedCorsOrigin('https://app.buglens.io', 'https://app.buglens.io,admin.buglens.io', true)).toBe(true);
    expect(isAllowedCorsOrigin('https://admin.buglens.io', 'https://app.buglens.io,admin.buglens.io', true)).toBe(true);
    expect(parseAllowedCorsOrigins('app.buglens.io, http://localhost:3000')).toEqual([
      'https://app.buglens.io',
      'http://localhost:3000',
    ]);
  });

  it('rejects deceptive OAuth redirect URLs while permitting legitimate extension and configured origins', () => {
    const allowedWeb = ['https://app.buglens.io'];
    expect(
      isAllowedOAuthRedirect('https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/oauth', allowedWeb, true)
    ).toBe(true);
    expect(isAllowedOAuthRedirect('https://evil.example/.chromiumapp.org', allowedWeb, true)).toBe(false);
    expect(isAllowedOAuthRedirect('http://localhost:3000.evil.com', allowedWeb, false)).toBe(false);
    expect(isAllowedOAuthRedirect('http://localhost:3000', allowedWeb, false)).toBe(true);
    expect(isAllowedOAuthRedirect('https://app.buglens.io/callback', allowedWeb, true)).toBe(true);
  });

  it('signs and verifies OAuth state tokens and rejects tampering or expiry', () => {
    const secret = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    const now = 1_700_000_000_000;
    const token = signOAuthState('https://app.buglens.io', 'nonce123', secret, 60_000, now);
    const verified = verifyOAuthState(token, secret, now + 10_000);
    expect(verified).toEqual({
      r: 'https://app.buglens.io',
      n: 'nonce123',
      exp: now + 60_000,
    });
    expect(verifyOAuthState(token, secret, now + 61_000)).toBeNull();
    expect(verifyOAuthState(`${token}tampered`, secret, now + 10_000)).toBeNull();
  });

  it('detects private/reserved IPs and blocks SSRF webhook/API targets', async () => {
    expect(isPrivateOrReservedIp('127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('169.254.169.254')).toBe(true);
    expect(isPrivateOrReservedIp('10.0.0.5')).toBe(true);
    expect(isPrivateOrReservedIp('172.16.4.2')).toBe(true);
    expect(isPrivateOrReservedIp('192.168.1.1')).toBe(true);
    expect(isPrivateOrReservedIp('::1')).toBe(true);
    expect(isPrivateOrReservedIp('fe80::1')).toBe(true);
    expect(isPrivateOrReservedIp('fc00::1')).toBe(true);
    expect(isPrivateOrReservedIp('8.8.8.8')).toBe(false);

    await expect(assertSafeExternalUrl('http://169.254.169.254/latest/meta-data')).rejects.toThrow();
    await expect(assertSafeExternalUrl('https://user:pass@example.atlassian.net')).rejects.toThrow();
    await expect(assertSafeExternalUrl('http://localhost:8080/internal')).rejects.toThrow();
    await expect(
      assertSafeExternalUrl('https://evil.example/webhook', {
        requireHttps: true,
        allowedHosts: ['hooks.slack.com', 'hooks.slack-gov.com'],
      })
    ).rejects.toThrow();
    await expect(
      assertSafeExternalUrl('https://1.1.1.1/webhook', {
        requireHttps: true,
      })
    ).resolves.toBeInstanceOf(URL);
  });
});
