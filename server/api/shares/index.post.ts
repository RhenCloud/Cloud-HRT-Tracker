/**
 * POST /api/shares — create a share.
 *
 * The client sends a sealed envelope it encrypted with a key it keeps; the
 * server stores the envelope, mints the bearer token, and returns it — once,
 * in this response, never again, because only the hash survives. The expiry
 * is required and clamped: a link that cannot lapse is a disclosure waiting
 * to happen, and the UI always sets a window, so there is no legitimate case
 * for an open-ended one.
 */
import { createError, defineEventHandler, readBody } from 'h3';

import { useDb } from '../../utils/db';
import { requireUser } from '../../utils/session';
import { hashPassword, mintId } from '../../utils/authCrypto';
import { hitRateLimit, clientKey } from '../../utils/rateLimit';
import { nowHours } from '../../utils/session';
import {
    asSealedSnapshot,
    mintShareToken,
    shareTokenHash,
    MAX_SHARE_TTL_MS,
} from '../../utils/shareCrypto';

const MAX_SHARES_PER_USER = 100;

export default defineEventHandler(async (event) => {
    const user = await requireUser(event);
    // hitRateLimit throws 429 itself when the window is spent — the limit
    // lives in the database, so a recycled worker or restarted process
    // cannot be talked out of enforcing it.
    await hitRateLimit(event, 'share-create', clientKey(event), { windowHours: 1, limit: 20 });

    const body = await readBody<{
        sealed?: unknown;
        password?: string;
        expiresInMs?: number;
        mode?: string;
    }>(event);

    const sealed = asSealedSnapshot(body.sealed);
    if (!sealed) {
        throw createError({ statusCode: 400, message: 'sealed: must be a v1 AES-256-GCM envelope (iv, ct)' });
    }

    const ttl = typeof body.expiresInMs === 'number' ? body.expiresInMs : 0;
    if (ttl <= 0) {
        throw createError({ statusCode: 400, message: 'expiry is required — a share must lapse' });
    }
    const clampedTtl = Math.min(ttl, MAX_SHARE_TTL_MS);

    const db = await useDb(event);
    const countRow = await db
        .prepare('SELECT COUNT(*) AS n FROM shares WHERE user_id = ?')
        .get<{ n: number }>(user.id);
    if ((countRow?.n ?? 0) >= MAX_SHARES_PER_USER) {
        throw createError({ statusCode: 400, message: 'share limit reached — delete one first' });
    }

    const token = mintShareToken();
    const now = nowHours();
    const expiresAtMs = Date.now() + clampedTtl;
    // Wall-clock expiry in milliseconds: it answers "is this link still
    // alive" against Date.now(), a question with no interest in the app's
    // hours-since-epoch domain clock.
    await db
        .prepare(
            `INSERT INTO shares (id, user_id, token_hash, password_hash, sealed, mode, created_at, updated_at, expires_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
            await mintId(),
            user.id,
            await shareTokenHash(token),
            body.password ? await hashPassword(body.password) : null,
            JSON.stringify(sealed),
            typeof body.mode === 'string' ? body.mode : null,
            now,
            now,
            expiresAtMs,
        );

    return { token, expiresAt: expiresAtMs };
});
