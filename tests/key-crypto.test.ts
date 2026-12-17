/**
 * The cryptographic contract of the v2 architecture, pinned in one place:
 *
 *   1. server wrap → server unwrap round-trips (the path every apikey request
 *      will exercise);
 *   2. a WebCrypto-produced wrap — the exact operations apiKeyCrypto performs
 *      — unwraps correctly under node:crypto (the cross-runtime compatibility
 *      the whole design bets on: RFC 5869 HKDF and AES-GCM are byte-level
 *      standards, but "should be" is not a test);
 *   3. wrong keys fail indistinguishably — null, not an exception leak.
 */
import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { webcrypto } from 'node:crypto';

import {
    mintApiKey,
    parseApiKey,
    apiKeyAuthHash,
    kekFromEncHalf,
    wrapDek,
    unwrapDek,
    dekEncrypt,
    dekDecrypt,
} from '../server/utils/keyCrypto';

const subtle = (webcrypto as typeof globalThis.crypto).subtle;

function b64urlToBytes(s: string): Buffer {
    return Buffer.from(s, 'base64url');
}

describe('api key shape', () => {
    it('mints keys that parse back into two 32-char halves', async () => {
        const key = await mintApiKey();
        const parsed = parseApiKey(key);
        expect(parsed).not.toBeNull();
        expect(parsed!.authHalf).toHaveLength(32);
        expect(parsed!.encHalf).toHaveLength(32);
    });

    it('rejects malformed keys', async () => {
        expect(parseApiKey('not-a-key')).toBeNull();
        expect(parseApiKey('hrt_short_short')).toBeNull();
        expect(parseApiKey('hrt_' + 'a'.repeat(32))).toBeNull(); // only one half
    });

    it('auth hash is deterministic and keyed on the whole string', async () => {
        const key = await mintApiKey();
        expect(await apiKeyAuthHash(key)).toBe(await apiKeyAuthHash(key));
        expect(await apiKeyAuthHash(key)).not.toBe(await apiKeyAuthHash(key + 'x'));
    });
});

describe('wrap/unwrap round-trip', () => {
    it('server-wrapped DEK unwraps with the same KEK', async () => {
        const key = await mintApiKey();
        const parsed = parseApiKey(key)!;
        const dek = randomBytes(32);

        // The wrap path the client would compute — replicated here with the
        // server's own primitives to prove self-consistency first.
        const salt = randomBytes(16);
        const kek = await kekFromEncHalf(parsed.encHalf, salt);
        const { wrapped } = await wrapDek(dek, kek);

        const unwrapped = await unwrapDek(wrapped, kek);
        expect(unwrapped).not.toBeNull();
        expect(Buffer.compare(unwrapped!, dek)).toBe(0);
    });

    it('a WebCrypto-produced wrap unwraps under node — the cross-runtime contract', async () => {
        // Reproduce EXACTLY what apiKeyCrypto.mintApiKeyAndWrap does in the
        // browser, using node's WebCrypto implementation (same spec). If this
        // test ever fails, apikey-authenticated server decryption fails with
        // it — the test is the compatibility harness, not a formality.
        const key = await mintApiKey();
        const parsed = parseApiKey(key)!;
        const dek = randomBytes(32);
        const salt = randomBytes(16);

        const encBytes = b64urlToBytes(parsed.encHalf);
        const hkdfKey = await subtle.importKey('raw', encBytes, 'HKDF', false, ['deriveBits']);
        const kekBits = await subtle.deriveBits(
            {
                name: 'HKDF',
                hash: 'SHA-256',
                salt,
                info: new TextEncoder().encode('hana-kek-v1'),
            },
            hkdfKey,
            256,
        );
        const iv = randomBytes(12);
        const aesKey = await subtle.importKey('raw', kekBits, { name: 'AES-GCM' }, false, ['encrypt']);
        const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, dek));
        const blob = Buffer.concat([iv, Buffer.from(ct)]);
        const wrapped = blob.toString('base64');

        // Now the server side: derive the KEK its way and unwrap.
        const serverKek = await kekFromEncHalf(parsed.encHalf, salt);
        const unwrapped = await unwrapDek(wrapped, serverKek);
        expect(unwrapped).not.toBeNull();
        expect(Buffer.compare(unwrapped!, dek)).toBe(0);
    });

    it('wrong key unwraps to null, not an exception', async () => {
        const dek = randomBytes(32);
        const kek = randomBytes(32);
        const { wrapped } = await wrapDek(dek, kek);
        expect(await unwrapDek(wrapped, randomBytes(32))).toBeNull();
    });
});

describe('dek payload encryption', () => {
    it('dekEncrypt/dekDecrypt round-trip with the client wire shape', async () => {
        const dek = randomBytes(32);
        const blob = await dekEncrypt(dek, '{"dose":4}');
        // The client envelope separates iv and data — split the compact blob
        // the same way the record JSON does.
        const raw = Buffer.from(blob, 'base64');
        const ivB64 = raw.subarray(0, 12).toString('base64');
        const dataB64 = raw.subarray(12).toString('base64');
        const out = await dekDecrypt(dek, ivB64, dataB64);
        expect(out).toBe('{"dose":4}');
    });

    it('dekDecrypt refuses a wrong key with null', async () => {
        const dek = randomBytes(32);
        const blob = await dekEncrypt(dek, 'secret');
        const raw = Buffer.from(blob, 'base64');
        const out = await dekDecrypt(
            randomBytes(32),
            raw.subarray(0, 12).toString('base64'),
            raw.subarray(12).toString('base64'),
        );
        expect(out).toBeNull();
    });

    it('client-shaped envelope decrypts server-side — the actual interop', async () => {
        // The most important test in this file: encrypt with WebCrypto the
        // way cloudCrypto does ({cloud:1,iv,data} with data = ct||tag), then
        // decrypt with dekDecrypt. This is what MCP will do on every call.
        const dek = randomBytes(32);
        const aesKey = await subtle.importKey('raw', dek, { name: 'AES-GCM' }, false, ['encrypt']);
        const iv = randomBytes(12);
        const ct = new Uint8Array(
            await subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, new TextEncoder().encode('{"e2":180}')),
        );
        const out = await dekDecrypt(
            dek,
            iv.toString('base64'),
            Buffer.from(ct).toString('base64'),
        );
        expect(out).toBe('{"e2":180}');
    });
});
