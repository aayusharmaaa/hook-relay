import { describe, expect, it } from 'vitest';
import { SsrfError, assertSafeUrl, isBlockedAddress } from '../../src/ssrf.js';

const resolvesTo =
  (...addresses: string[]) =>
  async () =>
    addresses.map((address) => ({ address }));

describe('isBlockedAddress', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '::1',
    'fd00::1',
    'fe80::1',
    '::ffff:10.0.0.1',
    '::ffff:127.0.0.1',
  ])('blocks %s', (ip) => {
    expect(isBlockedAddress(ip)).toBe(true);
  });

  it.each(['93.184.216.34', '8.8.8.8', '172.32.0.1', '2606:4700::1111'])('allows public %s', (ip) => {
    expect(isBlockedAddress(ip)).toBe(false);
  });
});

describe('assertSafeUrl', () => {
  it('allows an https URL that resolves to a public address', async () => {
    await expect(assertSafeUrl('https://example.com/hook', { lookup: resolvesTo('93.184.216.34') })).resolves.toBeInstanceOf(URL);
  });

  it('blocks the cloud metadata address', async () => {
    await expect(assertSafeUrl('https://169.254.169.254/latest/meta-data')).rejects.toThrow(SsrfError);
  });

  it('blocks a hostname that resolves to a private address', async () => {
    await expect(assertSafeUrl('https://internal.example.com', { lookup: resolvesTo('10.0.0.5') })).rejects.toThrow(
      /private or reserved/,
    );
  });

  it('blocks when any one of several DNS records is private', async () => {
    await expect(
      assertSafeUrl('https://mixed.example.com', { lookup: resolvesTo('93.184.216.34', '127.0.0.1') }),
    ).rejects.toThrow(SsrfError);
  });

  it('requires https unless http is explicitly allowed', async () => {
    await expect(assertSafeUrl('http://example.com', { lookup: resolvesTo('93.184.216.34') })).rejects.toThrow(/https/);
    await expect(
      assertSafeUrl('http://example.com', { allowHttp: true, lookup: resolvesTo('93.184.216.34') }),
    ).resolves.toBeInstanceOf(URL);
  });

  it('rejects other protocols and embedded credentials', async () => {
    await expect(assertSafeUrl('file:///etc/passwd')).rejects.toThrow(SsrfError);
    await expect(assertSafeUrl('https://user:pass@example.com')).rejects.toThrow(/credentials/);
  });

  it('lets explicitly trusted hosts through, for local demos', async () => {
    await expect(assertSafeUrl('http://receiver:4000/hooks/demo', { allowedPrivateHosts: ['receiver'] })).resolves.toBeInstanceOf(
      URL,
    );
  });

  it('fails closed when DNS lookup fails', async () => {
    const failing = async () => {
      throw new Error('ENOTFOUND');
    };
    await expect(assertSafeUrl('https://nope.invalid', { lookup: failing })).rejects.toThrow(/resolve/);
  });
});
