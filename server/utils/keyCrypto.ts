/**
 * Server-side key hierarchy operations — the v2 encryption architecture.
 *
 * Everything here answers to one invariant: the database must contain zero
 * decryption material. The api key arrives whole in a request, is split into
 * an auth half (verified against its SHA-256) and an enc half (stretched by
 * HKDF into the wrapping key), and both evaporate with the request. What
 * persists is only ciphertext and fast hashes.
 *
 * The wire shapes:
 *
 *   apikey      = `hrt.<A>.<B>`   A, B = 24 random bytes, base64url
 *                 Separator is '.' not '_': underscore is itself a base64url
 *                 character, so a key whose halves contain '_' shatters under
 *                 split('_') — caught by the round-trip test. Dot is outside
 *                 the alphabet, which is why JWTs chose it.
 *   auth_hash   = sha256hex("hrt-auth-v1:" + apikey)     — keyed on the whole
 *                 presented string rather than A alone, so a partial leak of
 *                 the key format doesn't hand out oracle bits; the enc half
 *                 inside the hash input is harmless because the hash is not
 *                 reversible into B either.
 *   wrapped_dek = base64( iv(12) || AES-256-GCM(KEK, DEK) || tag )
 *
 * HKDF and AES-GCM come from node:crypto, available under Workers'
 * nodejs_compat since mid-2024 — same reasoning as authCrypto, same dynamic
 * import discipline.
 */

async function nodeCrypto() {
    return import('node:crypto');
}

const AUTH_DOMAIN = 'hrt-auth-v1:';
const HKDF_INFO = 'hana-kek-v1';
const KEY_HALF_BYTES = 24;

export interface ParsedApiKey {
    authHalf: string;
    encHalf: string;
}

/** Mint a new api key string. The caller shows it once and stores only the hash. */
export async function mintApiKey(): Promise<string> {
    const { randomBytes } = await nodeCrypto();
    const a = randomBytes(KEY_HALF_BYTES).toString('base64url');
    const b = randomBytes(KEY_HALF_BYTES).toString('base64url');
    return `hrt.${a}.${b}`;
}

/** Split a presented key. Shape validation lives here so every consumer
    rejects the same malformed strings the same way. */
export function parseApiKey(key: string): ParsedApiKey | null {
    const parts = key.split('.');
    if (parts.length !== 3 || parts[0] !== 'hrt') return null;
    const [, a, b] = parts;
    // 24 bytes base64url-encode to exactly 32 characters; anything else is
    // not a key this system minted.
    if (!a || !b || a.length !== 32 || b.length !== 32) return null;
    if (!/^[A-Za-z0-9_-]+$/.test(a) || !/^[A-Za-z0-9_-]+$/.test(b)) return null;
    return { authHalf: a, encHalf: b };
}

/** What the database stores for authentication — hash of the full presented
    string under the auth domain, so the enc half contributes entropy without
    ever being stored. */
export async function apiKeyAuthHash(key: string): Promise<string> {
    const { createHash } = await nodeCrypto();
    return createHash('sha256').update(AUTH_DOMAIN + key).digest('hex');
}

/** Stretch the enc half into the wrapping key for this api key's DEK copy.
    The salt is per-wrap and lives in the row; it is not secret, its job is
    only to make two equal keys (or a rotated re-wrap) not produce identical
    ciphertexts. */
export async function kekFromEncHalf(encHalf: string, salt: Buffer): Promise<Buffer> {
    const { hkdfSync } = await nodeCrypto();
    // The input keying material is the DECODED bytes of the base64url half,
    // not the ascii string — the client (WebCrypto) feeds bytes because it
    // has no string mode, and cross-runtime HKDF compatibility is byte-level
    // or nothing. A mismatch here compiles, runs, and silently produces a
    // different KEK on each side, which is exactly why this comment exists.
    const ikm = Buffer.from(encHalf, 'base64url');
    return Buffer.from(hkdfSync('sha256', ikm, salt, HKDF_INFO, 32));
}

/** Wrap the DEK for storage. Output is one base64 blob: iv || ciphertext+tag. */
export async function wrapDek(dek: Buffer, kek: Buffer): Promise<{ salt: string; wrapped: string }> {
    const { randomBytes, createCipheriv } = await nodeCrypto();
    const salt = randomBytes(16);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', kek, iv);
    const ct = Buffer.concat([cipher.update(dek), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
        salt: salt.toString('base64'),
        wrapped: Buffer.concat([iv, ct, tag]).toString('base64'),
    };
}

/** Unwrap a DEK copy. A wrong key, a corrupted row, or a swapped salt all
    surface the same way — GCM verification failure — which is exactly the
    indistinguishability the design wants. */
export async function unwrapDek(wrapped: string, kek: Buffer): Promise<Buffer | null> {
    const { createDecipheriv } = await nodeCrypto();
    const raw = Buffer.from(wrapped, 'base64');
    if (raw.length < 12 + 16 + 1) return null;
    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(raw.length - 16);
    const ct = raw.subarray(12, raw.length - 16);
    try {
        const decipher = createDecipheriv('aes-256-gcm', kek, iv);
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(ct), decipher.final()]);
    } catch {
        return null;
    }
}

/** Encrypt a payload under the DEK, for server-side writers (sealed share
    rendering, future push). Same envelope shape as the client: one base64
    blob of iv || ct || tag inside the JSON envelope the sync protocol already
    carries — the client decrypts without knowing or caring which side wrote it. */
export async function dekEncrypt(dek: Buffer, plaintext: string): Promise<string> {
    const { randomBytes, createCipheriv } = await nodeCrypto();
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', dek, iv);
    const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([iv, ct, tag]).toString('base64');
}

/** Decrypt a payload under the DEK. Same wire shape as cloudCrypto's client
    envelope — {cloud:1, iv, data} is the outer JSON; this function takes the
    already-parsed fields. */
export async function dekDecrypt(dek: Buffer, ivB64: string, dataB64: string): Promise<string | null> {
    const { createDecipheriv } = await nodeCrypto();
    try {
        const iv = Buffer.from(ivB64, 'base64');
        const raw = Buffer.from(dataB64, 'base64');
        if (raw.length < 17) return null;
        const tag = raw.subarray(raw.length - 16);
        const ct = raw.subarray(0, raw.length - 16);
        const decipher = createDecipheriv('aes-256-gcm', dek, iv);
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
    } catch {
        return null;
    }
}
