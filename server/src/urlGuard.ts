/**
 * Host screening for outbound URLs, so the server never fetches an address it was not
 * meant to reach.
 *
 * A provider OAuth token response names the avatar URL, and that value is parsed rather
 * than verified — so before the server requests it, the host has to be checked. `https:`
 * alone is not enough: a URL can name the loopback interface or a link-local address
 * (`169.254.169.254`, the cloud metadata endpoint) and still be a well-formed `https:`
 * URL. This module is the check; callers do the requesting and re-check on every redirect
 * hop, because a public host can answer a redirect to an internal one.
 *
 * The literal-host screen alone is not enough for a name: a DNS answer can point a
 * public-looking hostname at an internal address. `resolveBlockedHost` closes that by
 * resolving the name and screening every address the answer carries before the fetch.
 * What it does not do is pin the connection to the resolved address — between the lookup
 * and the connection a hostile name could answer differently. Closing that last window
 * means connecting by address with a TLS servername override, which the one consumer
 * (provider CDN avatars) does not warrant.
 */
import { isIPv4, isIPv6 } from 'node:net';
import { lookup } from 'node:dns/promises';

/** Hostnames that name a local or internal service. */
const LOCAL_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa'];

/** IPv4 first octets with no publicly routable host. */
const NON_ROUTABLE_FIRST_OCTET = [0, 10, 127];

/**
 * Whether a dotted-quad IPv4 address is one the server refuses to fetch from: "this
 * network", private, loopback, CGNAT, link-local, the reserved/test blocks, and
 * multicast-and-above. No provider CDN lives in any of them.
 */
function blockedIpv4(octets: number[]): boolean {
  if (octets.some((n) => Number.isNaN(n))) return true;
  if (octets.some((n) => n > 255)) return true;
  const [a, b] = octets;
  if (NON_ROUTABLE_FIRST_OCTET.includes(a)) return true;
  if (a >= 224) return true;
  if (a === 100) {
    if (b >= 64) {
      if (b <= 127) return true;
    }
  }
  if (a === 169) {
    if (b === 254) return true;
  }
  if (a === 172) {
    if (b >= 16) {
      if (b <= 31) return true;
    }
  }
  if (a === 192) {
    if (b === 0) return true;
    if (b === 168) return true;
  }
  if (a === 198) {
    if (b === 18) return true;
    if (b === 19) return true;
    if (b === 51) return true;
  }
  if (a === 203) {
    if (b === 0) return true;
  }
  return false;
}

/** Whether one resolved address — v4 dotted or v6 — must not be fetched. */
function blockedAddress(address: string): boolean {
  if (isIPv4(address)) return blockedIpv4(address.split('.').map(Number));
  if (isIPv6(address)) {
    // An IPv4-mapped IPv6 answer (`::ffff:127.0.0.1`) unwraps to IPv4, the same way
    // the literal-host screen treats it.
    const tail = address.slice(address.lastIndexOf(':') + 1);
    if (isIPv4(tail)) return blockedIpv4(tail.split('.').map(Number));
    return blockedIpv6(address);
  }
  // Not an address at all: refusing is the only safe reading.
  return true;
}

// The resolver is a module binding rather than a direct import reference so the test
// harness can stand in for DNS: a stubbed CDN host like `cdn.example.test` does not
// resolve anywhere, and without the hook every avatar test would fail on the resolution
// check rather than on what it is testing. Production never touches this.
type DnsLookupAll = (hostname: string, options: { all: true; verbatim: true }) => Promise<{ address: string; family: number }[]>;

// SAFETY: `lookup` is a heavily overloaded type, and the double cast narrows it to the
// single call shape this module ever uses — `{ all: true, verbatim: true }`, which is
// the overload that promises the array result. Every call below passes exactly those
// options, so the narrowing cannot observe a shape it did not declare.
let lookupImpl: DnsLookupAll = lookup as unknown as DnsLookupAll;

/** Test-only: replace the resolver. Pass null to restore the system one. */
export function setDnsLookupForTesting(impl: DnsLookupAll | null): void {
  // SAFETY: same narrowing as the initializer above — see that comment.
  lookupImpl = impl ?? (lookup as unknown as DnsLookupAll);
}

/**
 * Resolve a hostname and report whether fetching it is safe.
 *
 * Returns true when the name fails to resolve at all or when ANY address in the answer
 * is a blocked one — a name that answers both a public and an internal address is a
 * rebinding setup, and the connection might pick either. A literal IP host skips the
 * lookup entirely: there is nothing to resolve, and the literal screen already answered.
 */
export async function resolveBlockedHost(hostname: string): Promise<boolean> {
  const bare = hostname.startsWith('[') ? hostname.slice(1, -1) : hostname;
  if (isIPv4(bare) || isIPv6(bare)) return isBlockedHost(hostname);
  let addresses: string[];
  try {
    addresses = (await lookupImpl(hostname, { all: true, verbatim: true })).map((a) => a.address);
  } catch {
    return true;
  }
  if (addresses.length === 0) return true;
  return addresses.some((address) => blockedAddress(address));
}

/** Whether an IPv6 address is loopback, unspecified, unique-local, link-local, or multicast. */
function blockedIpv6(addr: string): boolean {
  if (addr === '::1') return true;
  if (addr === '::') return true;
  const head = parseInt(addr.split(':')[0], 16);
  if (Number.isNaN(head)) return true;
  if ((head & 0xfe00) === 0xfc00) return true;
  if ((head & 0xffc0) === 0xfe80) return true;
  if ((head & 0xff00) === 0xff00) return true;
  return false;
}

/** Whether a host must not be fetched. IPv4-mapped IPv6 literals (`::ffff:127.0.0.1`) unwrap to IPv4. */
export function isBlockedHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  const host = lower.endsWith('.') ? lower.slice(0, -1) : lower;
  if (host === 'localhost') return true;
  if (LOCAL_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;

  const bare = host.startsWith('[') ? host.slice(1, -1) : host;
  const lastColon = bare.lastIndexOf(':');
  if (lastColon >= 0) {
    const tail = bare.slice(lastColon + 1);
    if (isIPv4(tail)) return blockedIpv4(tail.split('.').map(Number));
    if (isIPv6(bare)) return blockedIpv6(bare);
    return false;
  }

  if (isIPv4(bare)) return blockedIpv4(bare.split('.').map(Number));
  return false;
}
