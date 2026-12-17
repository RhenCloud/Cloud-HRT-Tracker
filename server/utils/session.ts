/**
 * Session resolution and the authenticated-user guard.
 *
 * A session is a row in the database keyed by the hash of a bearer token the
 * client holds in an httpOnly cookie. Durable on purpose — the product
 * promise inherited from the legacy service is that the server does not sign
 * anyone out on restart, so process memory is never the source of truth.
 *
 * Timestamps are unix hours everywhere, matching the schema: one time unit
 * across the entire database means no conversion exists to get wrong.
 */
import type { H3Event } from 'h3';
import { createError, getCookie, setCookie, deleteCookie } from 'h3';

import { useDb } from './db';
import { hashToken } from './authCrypto';

export const SESSION_COOKIE = 'hana_session';

/** Sessions last a year. Sliding — every authenticated request renews the lease. */
const SESSION_TTL_HOURS = 365 * 24;

export const nowHours = (): number => Date.now() / 3_600_000;

export interface UserRow {
    id: string;
    username: string;
    display_name: string | null;
    password_hash: string | null;
    wrapped_dek: string | null;
    sync_version: number;
    created_at: number;
    updated_at: number;
}

export interface SessionRow {
    id: string;
    user_id: string;
    expires_at: number | null;
}

export async function createSession(event: H3Event, userId: string): Promise<string> {
    const db = await useDb(event);
    const { mintSessionToken, mintId } = await import('./authCrypto');
    const token = await mintSessionToken();
    const now = nowHours();
    await db
        .prepare(
            'INSERT INTO sessions (id, user_id, token_hash, persistent, created_at, last_seen_at, expires_at, user_agent, ip) '
            + 'VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)',
        )
        .run(
            await mintId(),
            userId,
            await hashToken(token),
            now,
            now,
            now + SESSION_TTL_HOURS,
            event.node.req.headers['user-agent'] ?? null,
            event.node.req.headers['x-forwarded-for'] ?? event.node.req.socket.remoteAddress ?? null,
        );
    setCookie(event, SESSION_COOKIE, token, {
        httpOnly: true,
        sameSite: 'lax',
        secure: true,
        path: '/',
        maxAge: SESSION_TTL_HOURS * 3600,
    });
    return token;
}

export async function destroySession(event: H3Event): Promise<void> {
    const token = getCookie(event, SESSION_COOKIE);
    if (token) {
        const db = await useDb(event);
        await db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(await hashToken(token));
    }
    deleteCookie(event, SESSION_COOKIE, { path: '/' });
}

/**
 * The authenticated user for this request, or a 401. Every authenticated
 * route starts here; there is no other way in, by construction.
 */
export async function requireUser(event: H3Event): Promise<UserRow> {
    const token = getCookie(event, SESSION_COOKIE);
    if (!token) throw createError({ statusCode: 401, statusMessage: 'not signed in' });
    const db = await useDb(event);
    const session = await db
        .prepare('SELECT id, user_id, expires_at FROM sessions WHERE token_hash = ?')
        .get<SessionRow>(await hashToken(token));
    const now = nowHours();
    if (!session || (session.expires_at !== null && session.expires_at < now)) {
        throw createError({ statusCode: 401, statusMessage: 'session expired' });
    }
    const user = await db
        .prepare('SELECT * FROM users WHERE id = ?')
        .get<UserRow>(session.user_id);
    if (!user) throw createError({ statusCode: 401, statusMessage: 'account gone' });
    // Sliding renewal, best-effort: a failed timestamp write must never cost
    // the request itself.
    db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?').run(now, session.id).catch(() => {});
    return user;
}
