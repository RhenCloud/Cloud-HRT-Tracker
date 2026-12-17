/**
 * POST /api/auth/login — password sign-in.
 *
 * Failure is one flat 401 for both "no such user" and "wrong password" —
 * which of the two happened is information an attacker wants and a user
 * never needs, since a user who typed the wrong password already knows which
 * half they are unsure about. The rate limit is tight and per username+IP:
 * brute force is the attack this endpoint exists to receive.
 *
 * On success the response carries the wrapped DEK — the client unwraps it
 * with the KEK it derives locally from the password, and from that moment
 * the data key exists only on the device.
 */
import { defineEventHandler, createError, readBody } from 'h3';

import { useDb } from '../../utils/db';
import { verifyPassword } from '../../utils/authCrypto';
import { createSession, type UserRow } from '../../utils/session';
import { hitRateLimit, clientKey } from '../../utils/rateLimit';

interface LoginBody {
    username?: string;
    password?: string;
}

export default defineEventHandler(async (event) => {
    const body = await readBody<LoginBody>(event);
    const username = body.username?.trim() ?? '';
    const password = body.password ?? '';
    if (!username || !password) {
        throw createError({ statusCode: 400, message: 'username and password required' });
    }
    await hitRateLimit(event, 'login', `${clientKey(event)}:${username}`, { windowHours: 1, limit: 10 });

    const db = await useDb(event);
    const user = await db.prepare('SELECT * FROM users WHERE username = ?').get<UserRow>(username);
    const ok = await verifyPassword(password, user?.password_hash);
    if (!user || !ok) {
        throw createError({ statusCode: 401, message: 'invalid username or password' });
    }

    const wrap = await db.prepare(
        `SELECT wrapped_dek FROM wrapped_deks WHERE user_id = ? AND kind = 'password'`,
    ).get<{ wrapped_dek: string }>(user.id);
    await createSession(event, user.id);
    return {
        id: user.id,
        username: user.username,
        displayName: user.display_name,
        wrappedDek: wrap?.wrapped_dek ?? null,
    };
});
