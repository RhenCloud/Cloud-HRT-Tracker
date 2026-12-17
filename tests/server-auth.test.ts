/**
 * Server-side auth and sync logic tests, at the module layer rather than
 * over HTTP: nitro's event plumbing is the framework's own tested surface,
 * and what needs proof here is ours — the password construction, the
 * session lifecycle, and the sync conflict rules.
 *
 * Crypto tests pin the scrypt format because rows written by one version
 * must verify in every later one: a password hash is a compatibility
 * contract, not an implementation detail.
 */
import { describe, it, expect } from 'vitest';

import { hashPassword, verifyPassword, hashToken, mintSessionToken, mintId } from '../server/utils/authCrypto';
import { deriveCloudKey, encryptCloudPayload, decryptCloudPayload, mintDek, isCloudEncrypted } from '../app/utils/cloudCrypto';

describe('password hashing', () => {
    it('produces the legacy scrypt format and round-trips', async () => {
        const hash = await hashPassword('correct horse battery staple');
        const parts = hash.split('$');
        expect(parts[0]).toBe('scrypt');
        expect(parts[1]).toBe('16384');
        expect(parts[2]).toBe('8');
        expect(parts[3]).toBe('1');
        expect(parts).toHaveLength(6);

        expect(await verifyPassword('correct horse battery staple', hash)).toBe(true);
        expect(await verifyPassword('wrong password', hash)).toBe(false);
    });

    it('rejects malformed and missing hashes without throwing', async () => {
        expect(await verifyPassword('x', null)).toBe(false);
        expect(await verifyPassword('x', undefined)).toBe(false);
        expect(await verifyPassword('x', 'not-a-hash')).toBe(false);
        expect(await verifyPassword('x', 'bcrypt$12$abc')).toBe(false);
    });

    it('salts differ — the same password never hashes twice the same', async () => {
        const a = await hashPassword('same password');
        const b = await hashPassword('same password');
        expect(a).not.toBe(b);
    });
});

describe('session tokens', () => {
    it('mints url-safe tokens whose stored form is a sha256 hex', async () => {
        const token = await mintSessionToken();
        expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
        const hash = await hashToken(token);
        expect(hash).toMatch(/^[0-9a-f]{64}$/);
        // The point of the indirection: the stored value is not the token.
        expect(hash).not.toBe(token);
    });

    it('mintId returns uuid-shaped text ids', async () => {
        const id = await mintId();
        expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    });
});

describe('cloud crypto', () => {
    it('derives deterministic keys from password + user id', async () => {
        const a = await deriveCloudKey('pw', 'user-1');
        const b = await deriveCloudKey('pw', 'user-1');
        const c = await deriveCloudKey('pw', 'user-2');
        const d = await deriveCloudKey('other', 'user-1');
        expect(a).toBe(b);
        expect(a).not.toBe(c);
        expect(a).not.toBe(d);
    });

    it('encrypts and decrypts a payload round-trip', async () => {
        const key = await deriveCloudKey('pw', 'user-1');
        const bundle = await encryptCloudPayload('{"dose":"4mg"}', key);
        expect(isCloudEncrypted(bundle)).toBe(true);
        expect(bundle.cloud).toBe(1);

        const plaintext = await decryptCloudPayload(bundle, key);
        expect(plaintext).toBe('{"dose":"4mg"}');
    });

    it('refuses the wrong key with null, not an exception', async () => {
        const right = await deriveCloudKey('pw', 'user-1');
        const wrong = await deriveCloudKey('pw', 'user-2');
        const bundle = await encryptCloudPayload('secret', right);
        expect(await decryptCloudPayload(bundle, wrong)).toBeNull();
        expect(await decryptCloudPayload({ not: 'a bundle' }, right)).toBeNull();
    });

    it('a DEK wrapped under the KEK unwraps — the account bootstrap flow', async () => {
        // Registration, end to end at the crypto layer: mint a data key,
        // wrap it under the password-derived KEK the way the server stores
        // it, then unwrap on a fresh device and open a record.
        const dek = mintDek();
        const kek = await deriveCloudKey('pw', 'user-1');
        const wrappedDek = await encryptCloudPayload(dek, kek);
        // This is what lands in users.wrapped_dek.
        const stored = JSON.stringify(wrappedDek);

        // A "new device": re-derive, unwrap, decrypt a record.
        const kek2 = await deriveCloudKey('pw', 'user-1');
        const unwrapped = await decryptCloudPayload(JSON.parse(stored), kek2);
        expect(unwrapped).toBe(dek);

        const record = await encryptCloudPayload('{"med":"EV"}', unwrapped!);
        expect(await decryptCloudPayload(record, unwrapped!)).toBe('{"med":"EV"}');
    });

    it('random DEKs are unique and 256-bit', () => {
        const a = mintDek();
        const b = mintDek();
        expect(a).not.toBe(b);
        // 32 bytes base64 → 44 chars with padding.
        expect(a).toHaveLength(44);
    });
});
