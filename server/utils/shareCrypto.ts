/**
 * Share cryptography and validation, server side.
 *
 * Two different primitives for two different secrets, and the difference is
 * the point:
 *
 *   - The **token** is 256 bits of entropy minted by the server. Plain
 *     SHA-256 protects it at rest because there is nothing to brute-force —
 *     slow KDFs exist for weak secrets, and this is not one.
 *   - The **password** is human-chosen and therefore weak. scrypt (the same
 *     hashPassword as accounts) and a server-enforced lockout exist because
 *     wrong answers must cost time, and the cost must live where the client
 *     cannot talk it out of enforcing it.
 *
 * The **sealed envelope** is validated by shape alone: the server cannot and
 * must not open it. What a malformed shape means is a link that can never
 * decrypt, which is better refused at creation than discovered by a reader.
 */
import { createHash, randomBytes } from 'node:crypto';

/** 32 bytes, base64url — long enough that guessing is not a threat model. */
export function mintShareToken(): string {
    return randomBytes(32).toString('base64url');
}

export function shareTokenHash(token: string): string {
    return createHash('sha256').update(token).digest('hex');
}

/** The longest a link may live, enforced server-side so no client exceeds it. */
export const MAX_SHARE_TTL_MS = 90 * 24 * 60 * 60 * 1000;

const B64URL = /^[A-Za-z0-9_-]+$/;
const SEALED_IV_BYTES = 12;
const SEALED_TAG_BYTES = 16;
/** Base64url characters; the route's own body cap is far below this anyway. */
const MAX_SEALED_CHARS = 2_000_000;

function b64urlLength(value: string): number | null {
    if (!B64URL.test(value)) return null;
    // Node decodes base64url through base64; the alphabets differ only in two
    // characters already excluded from padding-less lengths here.
    try {
        return Buffer.from(value, 'base64url').length;
    } catch {
        return null;
    }
}

export interface SealedSnapshot {
    v: 1;
    alg: 'AES-256-GCM';
    iv: string;
    ct: string;
}

/**
 * Validate a sealed envelope by shape. Returns the typed value or null.
 * Checks what can be checked — version, algorithm, iv/ct byte lengths — and
 * deliberately nothing else: the contents are not the server's business.
 */
export function asSealedSnapshot(value: unknown): SealedSnapshot | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const candidate = value as Partial<SealedSnapshot>;
    if (candidate.v !== 1 || candidate.alg !== 'AES-256-GCM') return null;
    if (typeof candidate.iv !== 'string' || typeof candidate.ct !== 'string') return null;
    if (candidate.ct.length > MAX_SEALED_CHARS) return null;
    const iv = b64urlLength(candidate.iv);
    const ct = b64urlLength(candidate.ct);
    if (iv !== SEALED_IV_BYTES || ct === null || ct <= SEALED_TAG_BYTES) return null;
    return candidate as SealedSnapshot;
}

/**
 * Password-attempt lockout math. The cost curve is exponential in failures —
 * 2^n seconds, capped at an hour — because the purpose is to make online
 * guessing slower than the link's expiry, not to punish a fumbling reader.
 */
export const LOCKOUT_BASE_SECONDS = 2;
export const LOCKOUT_CAP_SECONDS = 3600;

export function lockoutSeconds(failedAttempts: number): number {
    if (failedAttempts <= 0) return 0;
    return Math.min(LOCKOUT_CAP_SECONDS, LOCKOUT_BASE_SECONDS ** failedAttempts);
}
