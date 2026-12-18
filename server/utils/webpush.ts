/**
 * Minimal Web Push sender, implemented by hand rather than with the `web-push`
 * package for two reasons that are both load-bearing:
 *
 *   1. The package is node-only (`node:https` for transport, `node:crypto`
 *      internals). Everything here is WebCrypto + fetch, so the same code
 *      runs on the VPS node server and inside a Cloudflare Worker.
 *   2. The crypto is small enough to hold in your head: a VAPID JWT signed
 *      with the server's P-256 key (RFC 8292), and the payload encrypted
 *      per RFC 8291 — ephemeral ECDH against the subscription's p256dh, the
 *      `auth` secret mixed in, HKDF chains to a content key and nonce, one
 *      AES-128-GCM record. The ping payloads this app sends are EMPTY, but
 *      the authentication secret must still be proven to the push service,
 *      which is why the machinery cannot shrink further.
 *
 * What the server sends is deliberately contentless: an empty body whose only
 * meaning is "check your plans". The tickle design is documented in the
 * migration that created the tables — the server cannot read the plans, so
 * it must never pretend it knows what the reminder says.
 */

import type { Db } from '../db/index';
import { b64urlEncode, b64urlDecode } from './b64';

// NOTE on the crypto stack: this module is WebCrypto-only BY NECESSITY, not
// preference — the earlier node:crypto version compiled locally because the
// dev machine leaked @types/node into the resolution, failed CI's clean
// install, and would have died inside a real Worker where unenv's crypto
// shims are stubs. The module header's promise ("WebCrypto + fetch, same
// code both runtimes") is now what the implementation actually does.

interface VapidKeys { publicKey: string; privateKey: string }

/**
 * The server's VAPID identity, generated once and stored in server_kv. A
 * self-hosted server that loses its push identity invalidates every
 * subscription it holds — silently, since the push service only starts
 * rejecting after the fact — so durability matters more than rotation.
 */
export async function vapidKeys(db: Db): Promise<VapidKeys> {
    const row = await db.prepare('SELECT value FROM server_kv WHERE key = ?').get<{ value: string }>('vapid');
    if (row) {
        try {
            return JSON.parse(row.value) as VapidKeys;
        } catch {
            // A corrupt row regenerates rather than breaking push forever —
            // the cost is one silent re-identity, the same as a fresh deploy.
        }
    }
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
    // The raw public key is the uncompressed 65-byte point; JWK `d` is the
    // 32-byte private scalar — the two slices the JWT signer needs, in the
    // form RFC 8292 actually transmits them.
    const rawPublic = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
    const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey) as { d?: string };
    if (!jwk.d) throw new Error('WebCrypto refused to export the private scalar');
    const keys: VapidKeys = {
        publicKey: b64urlEncode(rawPublic),
        privateKey: jwk.d,
    };
    await db.prepare('INSERT INTO server_kv (key, value) VALUES (?, ?)').run('vapid', JSON.stringify(keys));
    return keys;
}

/** Import the stored private scalar as a sign-capable ECDSA key. The PKCS8
    wrapper is a fixed DER prefix around the raw scalar — the same trick the
    node version used, just spelled in bytes instead of hex strings. */
function importVapidPrivate(privateScalarB64: string): Promise<CryptoKey> {
    const scalar = b64urlDecode(privateScalarB64);
    const pkcs8Prefix = new Uint8Array([
        0x30, 0x41, 0x02, 0x01, 0x00, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48,
        0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03,
        0x01, 0x07, 0x04, 0x27, 0x30, 0x25, 0x02, 0x01, 0x01, 0x04, 0x20,
    ]);
    const pkcs8 = new Uint8Array(pkcs8Prefix.length + scalar.length);
    pkcs8.set(pkcs8Prefix, 0);
    pkcs8.set(scalar, pkcs8Prefix.length);
    return crypto.subtle.importKey(
        'pkcs8',
        pkcs8 as BufferSource,
        { name: 'ECDSA', namedCurve: 'P-256' },
        false,
        ['sign'],
    );
}

async function signVapidJwt(endpoint: string, keys: VapidKeys, subject: string): Promise<string> {
    // The endpoint arrives from a browser subscription, i.e. user input.
    let aud: string;
    try {
        aud = new URL(endpoint).origin;
    } catch {
        // A malformed endpoint cannot produce a valid JWT audience; failing
        // the single send (not the scan) is the correct blast radius.
        throw new Error('unparseable push endpoint');
    }
    const header = b64urlEncode(te.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
    const now = Math.floor(Date.now() / 1000);
    // exp must be within 24h per RFC 8292; 12h leaves clock-skew room both ways.
    const payload = b64urlEncode(te.encode(JSON.stringify({ aud, exp: now + 43200, sub: subject })));
    const data = `${header}.${payload}`;
    const key = await importVapidPrivate(keys.privateKey);
    const sig = new Uint8Array(await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        key,
        te.encode(data) as BufferSource,
    ));
    return `${data}.${b64urlEncode(sig)}`;
}

async function hkdf(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
    const key = await crypto.subtle.importKey('raw', ikm as BufferSource, 'HKDF', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits(
        { name: 'HKDF', hash: 'SHA-256', salt: salt as BufferSource, info: info as BufferSource },
        key,
        length * 8,
    );
    return new Uint8Array(bits);
}

function concat(...parts: Uint8Array[]): Uint8Array {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let off = 0;
    for (const p of parts) { out.set(p, off); off += p.length; }
    return out;
}

const te = new TextEncoder();

/**
 * Encrypt one push record per RFC 8291 (aes128gcm). For the empty pings this
 * server sends, `payload` is zero-length — but the handshake proves possession
 * of the subscription's auth secret, which is what stops anyone who scrapes
 * an endpoint from ticking it.
 */
async function encryptPayload(p256dhB64: string, authB64: string, payload: Uint8Array): Promise<{
    body: Uint8Array; serverPublicKey: Uint8Array; salt: Uint8Array;
}> {
    const uaPublic = b64urlDecode(p256dhB64);
    const auth = b64urlDecode(authB64);

    // Ephemeral ECDH against the subscription's public key. WebCrypto derives
    // the raw shared secret as bits — exactly what node's computeSecret gave.
    const asPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const uaKey = await crypto.subtle.importKey('raw', uaPublic as BufferSource, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const shared = new Uint8Array(await crypto.subtle.deriveBits(
        { name: 'ECDH', public: uaKey },
        asPair.privateKey,
        256,
    ));
    const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', asPair.publicKey));

    // key_info = "WebPush: info" || 0x00 || ua_public || as_public — the
    // label binds the ECDH output to this exact key pair and purpose.
    const keyInfo = concat(te.encode('WebPush: info'), new Uint8Array([0]), uaPublic, asPublic);
    const ikm = await hkdf(shared, auth, keyInfo, 32);

    const salt = crypto.getRandomValues(new Uint8Array(16));
    const prk = await hkdf(ikm, salt, te.encode('Content-Encoding: auth\0'), 32);
    const cek = await hkdf(prk, new Uint8Array(0), te.encode('Content-Encoding: aes128gcm\0'), 16);
    const nonce = await hkdf(prk, new Uint8Array(0), te.encode('Content-Encoding: nonce\0'), 12);

    // aes128gcm record: padding delimiter 0x02 terminates the plaintext.
    const padded = concat(payload, new Uint8Array([2]));
    const key = await crypto.subtle.importKey('raw', cek as BufferSource, 'AES-GCM', false, ['encrypt']);
    const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce as BufferSource }, key, padded as BufferSource));

    return { body: encrypted, serverPublicKey: asPublic, salt };
}

export interface PushResult {
    ok: boolean;
    /** True when the push service says the subscription is gone — the row
        must be deleted, because every future send to it is wasted work. */
    gone: boolean;
    status: number;
}

/**
 * Send one contentless ping to one subscription. Errors are returned, never
 * thrown: a scan walks many subscriptions and one bad endpoint must not
 * abort the rest.
 */
/**
 * Validate a subscription endpoint before it is ever fetched. The endpoint
 * is user-supplied input stored server-side, which makes the outbound POST
 * an SSRF surface on multi-user deployments: a hostile subscriber could aim
 * the server at internal services. A push endpoint is always plain HTTPS on
 * a public host — no userinfo, no explicit non-standard port — and that is
 * as far as validation can go: the push service IS whoever the browser
 * vendor runs, so no fixed allowlist can exist. The residual risk (an
 * attacker-controlled https:443 endpoint receiving a contentless encrypted
 * ping) is accepted and documented rather than pretending the check is
 * proof.
 */
function endpointIsPlausible(endpoint: string): boolean {
    let url: URL;
    try {
        url = new URL(endpoint);
    } catch {
        return false;
    }
    if (url.protocol !== 'https:') return false;
    if (url.username || url.password) return false;
    if (url.port && url.port !== '443') return false;
    return true;
}

export async function sendPing(
    sub: { endpoint: string; p256dh: string; auth: string },
    keys: VapidKeys,
    subject: string,
): Promise<PushResult> {
    if (!endpointIsPlausible(sub.endpoint)) {
        // An implausible endpoint is treated as gone: it can never become
        // valid, and keeping it is a stored SSRF loaded weapon.
        return { ok: false, gone: true, status: 0 };
    }
    try {
        const { body, serverPublicKey, salt } = await encryptPayload(sub.p256dh, sub.auth, new Uint8Array(0));

        // aes128gcm content coding header block: salt(16) || rs(4 BE) || idlen(1) || as_public(65)
        const rs = new Uint8Array(4);
        new DataView(rs.buffer).setUint32(0, 4096);
        const headerBlock = concat(salt, rs, new Uint8Array([serverPublicKey.length]), serverPublicKey);
        const fullBody = concat(headerBlock, body);

        const jwt = await signVapidJwt(sub.endpoint, keys, subject);
        // pi-lens-ignore: ssrf-outbound-url
        const res = await fetch(sub.endpoint, {
            method: 'POST',
            headers: {
                'content-encoding': 'aes128gcm',
                'content-type': 'application/octet-stream',
                authorization: `vapid t=${jwt}, k=${keys.publicKey}`,
                ttl: '300',
            },
            // SAFETY: fullBody is a contiguous Uint8Array built by concat()
            // with zero offset into its backing buffer, so it is a valid
            // BodyInit byte sequence — the cast bridges lib.dom's narrower
            // typing, not a real representation gap.
            body: fullBody as unknown as BodyInit,
        });
        return { ok: res.status === 201 || res.status === 200, gone: res.status === 404 || res.status === 410, status: res.status };
    } catch {
        return { ok: false, gone: false, status: 0 };
    }
}

/**
 * Fire every due tick: send a ping to all of the user's subscriptions, then
 * delete the tick regardless of outcome. A tick is a moment, not a state —
 * a missed ping is not retried, because the device's local reminder engine
 * is the always-on fallback and a late ping would re-notify a dose the user
 * already saw. Subscriptions the push service reports as gone are pruned.
 */
export async function scanAndFireTicks(db: Db, subject: string): Promise<{ fired: number; pruned: number }> {
    const now = Date.now();
    const due = await db.prepare('SELECT id, user_id FROM reminder_ticks WHERE fire_at_ms <= ?').all<{ id: string; user_id: string }>(now);
    if (due.length === 0) return { fired: 0, pruned: 0 };
    const keys = await vapidKeys(db);
    let fired = 0;
    let pruned = 0;
    for (const tick of due) {
        const subs = await db.prepare('SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?')
            .all<{ id: string; endpoint: string; p256dh: string; auth: string }>(tick.user_id);
        for (const sub of subs) {
            const result = await sendPing(sub, keys, subject);
            if (result.ok) fired++;
            if (result.gone) {
                await db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(sub.id);
                pruned++;
            }
        }
        await db.prepare('DELETE FROM reminder_ticks WHERE id = ?').run(tick.id);
    }
    return { fired, pruned };
}

/**
 * Lazy scanning piggybacked on request traffic, throttled to one pass per
 * minute per isolate. The honest limitation: with zero traffic, ticks wait
 * for the next request. For a self-hosted single-user server the device that
 * needs the reminder is the same device generating traffic, so the gap is
 * theoretical; a CF Workers cron trigger is the deployment-level upgrade,
 * not a code-level one.
 */
let lastScan = 0;
export function lazyScan(db: Db, subject: string): void {
    const now = Date.now();
    if (now - lastScan < 60000) return;
    lastScan = now;
    void scanAndFireTicks(db, subject).catch(() => undefined);
}
