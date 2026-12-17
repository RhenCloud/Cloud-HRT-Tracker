/**
 * POST /api/account/delete — erase the account. Destructive and final.
 *
 * The password is required again: a stolen session cookie must not be able
 * to burn the account it cannot even read. Deletion is the user's CASCADE —
 * records, sessions, settings, tombstones all reference it — so the schema
 * is the deletion plan, and this endpoint is one statement plus cleanup of
 * the tables that key on nothing else.
 */
import { defineEventHandler } from 'h3';

import { createError, readBody } from 'h3';

import { useDb } from '../../utils/db';
import { verifyPassword } from '../../utils/authCrypto';
import { requireUser, destroySession } from '../../utils/session';

export default defineEventHandler(async (event) => {
    const user = await requireUser(event);
    const body = await readBody<{ password?: string }>(event);
    const ok = await verifyPassword(body.password ?? '', user.password_hash);
    if (!ok) throw createError({ statusCode: 403, statusMessage: 'password does not match' });

    const db = await useDb(event);
    await db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
    // rate_limits and one_time_guards key on values rather than user ids, so
    // the cascade cannot reach them; what remains is keyed by IP and expires
    // with its window, which is the same privacy position as any visitor's.
    await destroySession(event);
    return { ok: true };
});
