/**
 * Server-side credential cryptography.
 *
 * Passwords are hashed with scrypt — the same construction the legacy
 * server settled on (`scrypt$16384$8$1$salt$hash`). Workers supports the
 * full node:crypto surface under nodejs_compat since mid-2024, so one
 * implementation serves both runtimes and no WASM fallback is needed; the
 * module is still imported dynamically for the same reason `node:sqlite`
 * is — a static node: specifier in the shared chunk breaks bundlers that
 * scan entry points.
 *
 * Session tokens are opaque random strings, and the database stores their
 * SHA-256 — a stolen sessions table is then not a set of usable logins,
 * which is the entire point of the indirection.
 */

async function nodeCrypto() {
    return import('node:crypto');
}

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 64;

export async function hashPassword(password: string): Promise<string> {
    const { randomBytes, scrypt } = await nodeCrypto();
    const salt = randomBytes(16);
    const derived = await new Promise<Buffer>((resolve, reject) => {
        scrypt(password, salt, KEY_LEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P }, (err, key) => {
            if (err) reject(err);
            else resolve(key as Buffer);
        });
    });
    return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64')}$${derived.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string | null | undefined): Promise<boolean> {
    if (!stored) return false;
    const parts = stored.split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    const { scrypt, timingSafeEqual } = await nodeCrypto();
    const salt = Buffer.from(parts[4]!, 'base64');
    const expected = Buffer.from(parts[5]!, 'base64');
    const derived = await new Promise<Buffer>((resolve, reject) => {
        scrypt(password, salt, expected.length, {
            N: Number(parts[1]),
            r: Number(parts[2]),
            p: Number(parts[3]),
        }, (err, key) => {
            if (err) reject(err);
            else resolve(key as Buffer);
        });
    });
    // Length equality first: timingSafeEqual throws on a mismatch, and a hash
    // of a different length is definitionally not the password anyway.
    if (derived.length !== expected.length) return false;
    return timingSafeEqual(derived, expected);
}

/** A new opaque session token, url-safe, 256 bits of entropy. */
export async function mintSessionToken(): Promise<string> {
    const { randomBytes } = await nodeCrypto();
    return randomBytes(32).toString('base64url');
}

/** SHA-256 hex of a bearer token — what the database stores. */
export async function hashToken(token: string): Promise<string> {
    const { createHash } = await nodeCrypto();
    return createHash('sha256').update(token).digest('hex');
}

/** Random id, text — one id shape across the whole database, per schema v1. */
export async function mintId(): Promise<string> {
    const { randomUUID } = await nodeCrypto();
    return randomUUID();
}
