/**
 * POST /api/auth/register — create an account.
 *
 * The client derives the KEK from the password locally and wraps the DEK
 * itself, so the wrapped DEK arrives already sealed: the server sees the
 * password only in the moment of this request (unavoidable — it is the
 * credential) but never sees the data key in plaintext. That is what makes
 * the honest claim possible: a database dump contains nothing that opens a
 * record.
 *
 * Rate-limited per IP and gated by Turnstile when the deployment configures
 * it — account creation is the one endpoint a botnet finds worth scripting,
 * and the cost of the gate on a real user is one invisible widget.
 */
import { defineEventHandler, createError, readBody } from 'h3';

import { useDb } from '../../utils/db';
import { hashPassword } from '../../utils/authCrypto';
import { createSession, nowHours } from '../../utils/session';
import { hitRateLimit, clientKey } from '../../utils/rateLimit';
import { verifyTurnstile } from '../../utils/turnstile';

interface RegisterBody {
    username?: string;
    password?: string;
    displayName?: string;
    /** The account DEK wrapped under the password-derived KEK — a CloudBundle JSON string. */
    wrappedDek?: string;
    /**
     * Client-minted, and that is not negotiable: the KEK is derived from
     * `hrt-cloud-v1:<userId>` before the account exists, so the id must be
     * known on the device first. Text ids were the schema's design exactly
     * so that who mints one is not a database concern. The server validates
     * the shape and the uniqueness — the same as any other user input.
     */
    userId?: string;
    turnstileToken?: string;
}

const USERNAME_RE = /^[a-zA-Z0-9_.-]{1,64}$/;

export default defineEventHandler(async (event) => {
    await hitRateLimit(event, 'register', clientKey(event), { windowHours: 1, limit: 10 });

    const body = await readBody<RegisterBody>(event);
    const username = body.username?.trim() ?? '';
    const password = body.password ?? '';
    if (!USERNAME_RE.test(username)) {
        throw createError({ statusCode: 400, message: 'username must be 1–64 letters, digits, dot, dash or underscore' });
    }
    if (password.length < 8) {
        throw createError({ statusCode: 400, message: 'password must be at least 8 characters' });
    }
    if (!body.wrappedDek) {
        throw createError({ statusCode: 400, message: 'missing wrapped key — the client must encrypt before upload' });
    }
    if (!body.userId || !/^[0-9a-fA-F-]{36}$/.test(body.userId)) {
        throw createError({ statusCode: 400, message: 'missing or malformed userId' });
    }
    await verifyTurnstile(event, body.turnstileToken, 'register');

    const db = await useDb(event);
    const existing = await db.prepare('SELECT id FROM users WHERE username = ?').get(username);
    if (existing) {
        // Same shape as a validation error on purpose: whether a name is taken
        // is information, and the registration form is the one place it is
        // legitimate to give it — a login attempt never learns it.
        throw createError({ statusCode: 409, message: 'username already taken' });
    }

    const now = nowHours();
    const userId = body.userId;
    const idTaken = await db.prepare('SELECT id FROM users WHERE id = ?').get(userId);
    if (idTaken) {
        // Astronomically unlikely for an honest client, which is exactly why
        // it is treated as a conflict rather than silently re-minted: a
        // collision that is not random is an attack on someone else's id.
        throw createError({ statusCode: 409, message: 'id collision — retry registration' });
    }
    await db
        .prepare(
            'INSERT INTO users (id, username, display_name, password_hash, password_set_at, sync_version, created_at, updated_at) '
            + 'VALUES (?, ?, ?, ?, ?, 0, ?, ?)',
        )
        .run(userId, username, body.displayName?.trim() || null, await hashPassword(password), now, now, now);
    // The password wrap lives in the unified table — one mechanism, two
    // kinds of key. The salt column stores the deterministic PBKDF2 salt
    // string itself (documentary; the client hardcodes the derivation).
    if (typeof body.wrappedDek === 'string' && body.wrappedDek.length > 0) {
        await db
            .prepare(
                `INSERT INTO wrapped_deks (id, user_id, kind, ref_id, salt, wrapped_dek, created_at)
                 VALUES (?, ?, 'password', NULL, ?, ?, ?)`,
            )
            .run('wrap-pw-' + userId, userId, 'hrt-cloud-v1:' + userId, body.wrappedDek, Date.now());
    }
    // Settings row with defaults — one row per user, created once, updated forever.
    await db
        .prepare('INSERT INTO user_settings (user_id, updated_at) VALUES (?, ?)')
        .run(userId, now);

    await createSession(event, userId);
    return { id: userId, username, displayName: body.displayName?.trim() || null };
});
