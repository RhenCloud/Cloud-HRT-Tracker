/**
 * GET /api/shared/:token — the public read, and the endpoint where the whole
 * share security model is enforced.
 *
 * What is checked here, in order, and why:
 *
 *   1. **The token finds a row.** Only the hash is stored, so lookup is by
 *      hash — a database dump yields nothing that opens links. A miss is a
 *      flat 404: nothing to distinguish "never existed" from "revoked".
 *   2. **Expiry, on read.** Not swept in the background — a lapsed link is
 *      refused even if nothing ever cleans up.
 *   3. **The lockout, before any password work.** Wrong answers must cost
 *      time, the cost must live server-side, and it must apply even before
 *      the expensive hash runs — otherwise the hash itself is the cost an
 *      attacker spends the server's CPU on.
 *   4. **The password.** scrypt-verified, with exponential backoff written
 *      back on failure. Correct answers reset the counter.
 *
 * What is never checked: the sealed envelope's contents. The server cannot
 * open it and must not be able to — the key travels only in the link's URL
 * fragment, which browsers never send.
 */
import { createError, defineEventHandler, getQuery, getRouterParam } from 'h3';

import { useDb } from '../../utils/db';
import { verifyPassword } from '../../utils/authCrypto';
import { hitRateLimit, clientKey } from '../../utils/rateLimit';
import { lockoutSeconds, shareTokenHash } from '../../utils/shareCrypto';

interface ShareRow {
    id: string;
    password_hash: string | null;
    sealed: string;
    mode: string | null;
    expires_at: number;
    failed_attempts: number;
    locked_until: number | null;
}

export default defineEventHandler(async (event) => {
    const token = getRouterParam(event, 'token') ?? '';
    // Reading a share is rate-limited by IP in addition to the per-link
    // lockout: the lockout brakes guessing at one link, the IP limit brakes
    // sweeping many links from one address.
    await hitRateLimit(event, 'share-read', clientKey(event), { windowHours: 1, limit: 120 });

    const db = await useDb(event);
    const row = await db
        .prepare(
            `SELECT id, password_hash, sealed, mode, expires_at, failed_attempts, locked_until
             FROM shares WHERE token_hash = ?`,
        )
        .get<ShareRow>(await shareTokenHash(token));

    if (!row) throw createError({ statusCode: 404, message: 'not found' });
    if (row.expires_at <= Date.now()) throw createError({ statusCode: 404, message: 'not found' });

    const base = {
        mode: row.mode,
        expiresAt: row.expires_at,
        passwordRequired: row.password_hash !== null,
    };

    // The envelope was shape-validated on write, so a parse failure here
    // means the row itself is corrupt. That is a server-side integrity
    // problem: surface it as a 500 with an operator-meaningful message
    // rather than a raw JSON exception or a reader-facing 4xx.
    let sealed: unknown;
    try {
        sealed = JSON.parse(row.sealed);
    } catch {
        throw createError({ statusCode: 500, message: 'corrupt share row' });
    }

    if (!row.password_hash) {
        return { ...base, sealed };
    }

    // Locked out: refuse before touching the password hash at all.
    if (row.locked_until && row.locked_until > Date.now()) {
        const retryAfter = Math.ceil((row.locked_until - Date.now()) / 1000);
        throw createError({
            statusCode: 429,
            message: 'too many wrong passwords — try again later',
            data: { retryAfterSeconds: retryAfter },
        });
    }

    const { password } = getQuery(event) as { password?: string };
    if (!password) {
        // Not an error — the reader has not been asked yet. The 401-with-flag
        // is the prompting signal, and it reveals nothing the unauthenticated
        // shape above does not already reveal.
        throw createError({ statusCode: 401, message: 'password required', data: { passwordRequired: true } });
    }

    const ok = await verifyPassword(password, row.password_hash);
    if (!ok) {
        const attempts = row.failed_attempts + 1;
        const backoffSeconds = lockoutSeconds(attempts);
        const lockedUntil = Date.now() + backoffSeconds * 1000;
        await db
            .prepare('UPDATE shares SET failed_attempts = ?, locked_until = ? WHERE id = ?')
            .run(attempts, lockedUntil, row.id);
        throw createError({ statusCode: 401, message: 'wrong password', data: { passwordRequired: true } });
    }

    // Correct: reset the counter so one success is not followed by a lockout
    // earned by the attempts before it.
    await db
        .prepare('UPDATE shares SET failed_attempts = 0, locked_until = NULL WHERE id = ?')
        .run(row.id);

    return { ...base, sealed };
});
