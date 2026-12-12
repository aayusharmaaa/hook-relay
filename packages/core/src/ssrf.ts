import { lookup as dnsLookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

/**
 * SSRF guard. A webhook platform makes HTTP requests to URLs its users choose,
 * so without this anyone could point an endpoint at 169.254.169.254 (cloud metadata),
 * localhost admin ports, or the internal network.
 */

const blocked = new BlockList();
// IPv4
blocked.addSubnet('0.0.0.0', 8, 'ipv4'); // "this" network
blocked.addSubnet('10.0.0.0', 8, 'ipv4'); // private
blocked.addSubnet('100.64.0.0', 10, 'ipv4'); // carrier-grade NAT
blocked.addSubnet('127.0.0.0', 8, 'ipv4'); // loopback
blocked.addSubnet('169.254.0.0', 16, 'ipv4'); // link-local, cloud metadata
blocked.addSubnet('172.16.0.0', 12, 'ipv4'); // private
blocked.addSubnet('192.0.0.0', 24, 'ipv4'); // IETF protocol assignments
blocked.addSubnet('192.168.0.0', 16, 'ipv4'); // private
blocked.addSubnet('198.18.0.0', 15, 'ipv4'); // benchmarking
blocked.addSubnet('224.0.0.0', 4, 'ipv4'); // multicast
blocked.addSubnet('240.0.0.0', 4, 'ipv4'); // reserved, broadcast
// IPv6
blocked.addAddress('::', 'ipv6'); // unspecified
blocked.addAddress('::1', 'ipv6'); // loopback
blocked.addSubnet('fc00::', 7, 'ipv6'); // unique local
blocked.addSubnet('fe80::', 10, 'ipv6'); // link-local
blocked.addSubnet('ff00::', 8, 'ipv6'); // multicast

export class SsrfError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SsrfError';
  }
}

export function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return blocked.check(address, 'ipv4');
  if (family === 6) {
    // IPv4-mapped IPv6 (::ffff:10.0.0.1) must be checked as IPv4
    const mapped = address.toLowerCase().match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped?.[1]) return blocked.check(mapped[1], 'ipv4');
    return blocked.check(address, 'ipv6');
  }
  return true; // not an IP at all: refuse rather than guess
}

export interface UrlGuardOptions {
  /** Hostnames trusted despite resolving to private addresses, e.g. "receiver" in Docker Compose. */
  allowedPrivateHosts?: string[];
  /** Permit plain http:// (development only). https is always allowed. */
  allowHttp?: boolean;
  /** Injected for tests. */
  lookup?: (hostname: string) => Promise<{ address: string }[]>;
}

const defaultLookup = (hostname: string) => dnsLookup(hostname, { all: true, verbatim: true });

/** Throws SsrfError if the URL must not be called. Resolves every A/AAAA record, not just the first. */
export async function assertSafeUrl(rawUrl: string, options: UrlGuardOptions = {}): Promise<URL> {
  const { allowedPrivateHosts = [], allowHttp = false, lookup = defaultLookup } = options;

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new SsrfError('URL is not valid');
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new SsrfError('Only http and https URLs are allowed');
  }
  if (url.username || url.password) {
    throw new SsrfError('URLs with embedded credentials are not allowed');
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const trusted = allowedPrivateHosts.map((h) => h.toLowerCase()).includes(hostname);

  if (url.protocol === 'http:' && !allowHttp && !trusted) {
    throw new SsrfError('Endpoint URLs must use https');
  }
  if (trusted) return url;

  const addresses = isIP(hostname) ? [hostname] : (await safeLookup(lookup, hostname)).map((r) => r.address);
  if (addresses.length === 0) throw new SsrfError(`Could not resolve ${hostname}`);

  const bad = addresses.find(isBlockedAddress);
  if (bad) {
    throw new SsrfError(`${hostname} resolves to a private or reserved address (${bad})`);
  }
  return url;
}

async function safeLookup(lookup: NonNullable<UrlGuardOptions['lookup']>, hostname: string) {
  try {
    return await lookup(hostname);
  } catch {
    throw new SsrfError(`Could not resolve ${hostname}`);
  }
}
