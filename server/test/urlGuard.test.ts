/**
 * The DNS half of the SSRF screen.
 *
 * `isBlockedHost` looks at the literal host only, so it cannot see a name that
 * resolves to an internal address — the rebinding bypass the audit flagged.
 * `resolveBlockedHost` closes it by resolving the name and screening every address
 * in the answer. These tests use only what the loopback resolver answers: `localhost`
 * is guaranteed by the hosts file on every platform, so nothing here touches the
 * network.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isBlockedHost, resolveBlockedHost } from '../src/urlGuard.ts';

test('a name that resolves to loopback is refused', async () => {
  // `localhost` answers 127.0.0.1 (and often ::1) from the hosts file — exactly the
  // shape of a rebinded answer, and the only one a test can rely on offline.
  assert.equal(await resolveBlockedHost('localhost'), true);
});

test('a literal blocked IPv4 address is refused without any lookup', async () => {
  assert.equal(await resolveBlockedHost('169.254.169.254'), true);
  assert.equal(await resolveBlockedHost('10.0.0.1'), true);
  assert.equal(await resolveBlockedHost('127.0.0.1'), true);
  assert.equal(await resolveBlockedHost('192.168.1.1'), true);
  assert.equal(await resolveBlockedHost('100.64.0.1'), true);
});

test('a literal blocked IPv6 address is refused', async () => {
  assert.equal(await resolveBlockedHost('::1'), true);
  assert.equal(await resolveBlockedHost('[::1]'), true);
  // IPv4-mapped IPv6 unwraps to IPv4, so the mapped loopback is loopback.
  assert.equal(await resolveBlockedHost('::ffff:127.0.0.1'), true);
});

test('a literal public IPv4 address is allowed', async () => {
  assert.equal(await resolveBlockedHost('8.8.8.8'), false);
  assert.equal(await resolveBlockedHost('1.1.1.1'), false);
});

test('the reserved documentation ranges are refused like every other non-routable block', async () => {
  // TEST-NET-1/2/3 (192.0.2, 198.51.100, 203.0.113) have no publicly routable host,
  // so the guard treats them the same as private space — no provider CDN lives there.
  assert.equal(await resolveBlockedHost('203.0.113.10'), true);
  assert.equal(await resolveBlockedHost('192.0.2.1'), true);
  assert.equal(await resolveBlockedHost('198.51.100.1'), true);
});

test('a name that fails to resolve is refused rather than fetched', async () => {
  // .invalid is reserved by RFC 2606 precisely so it never resolves.
  assert.equal(await resolveBlockedHost('no-such-host.invalid'), true);
});

test('the literal screen still covers what resolution never sees', () => {
  assert.equal(isBlockedHost('foo.localhost'), true);
  assert.equal(isBlockedHost('printer.local'), true);
  assert.equal(isBlockedHost('nas.internal'), true);
  assert.equal(isBlockedHost('0.0.0.0'), true);
  assert.equal(isBlockedHost('224.0.0.1'), true);
  assert.equal(isBlockedHost('172.16.0.1'), true);
  assert.equal(isBlockedHost('172.15.0.1'), false, '172.15 is outside the private block');
  assert.equal(isBlockedHost('cdn.example.com'), false);
});
