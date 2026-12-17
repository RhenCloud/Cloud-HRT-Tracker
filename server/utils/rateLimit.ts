/**
 * Fixed-window rate limiting, backed by the database.
 *
 * Memory would be wrong on both runtimes: workers isolates are recycled
 * without notice, and the node deployment may run behind a process manager
 * that restarts it — either way, a limit held in memory evaporates exactly
 * when an attacker would want it to. The `rate_limits` table costs one
 * upsert per hit, which is trivially cheap at the rates these limits exist
 * to enforce.
 *
 * The window is fixed, not sliding: the goal is to make brute force
 * impractical, and the difference between the two shapes is a factor of two
 * at the boundary — irrelevant next to a limit measured in single digits per
 * hour.
 */
import type { H3Event } from 'h3';
import { createError } from 'h3';

import { useDb } from './db';
import { nowHours } from './session';

export interface RateLimitRule {
    /** Window length in hours. */
    windowHours: number;
    /** Allowed hits per window. */
    limit: number;
}

/**
 * Count one hit and throw 429 when over the limit. `key` is the identity
 * being limited — usually an IP plus the route's own discriminator, built by
 * the caller, because what counts as "the same client" is a property of the
 * route being protected, not of the limiting mechanism.
 */
export async function hitRateLimit(
    event: H3Event,
    bucket: string,
    key: string,
    rule: RateLimitRule,
): Promise<void> {
    const db = await useDb(event);
    const now = nowHours();
    // Upsert: reset the window when it has expired, increment inside it. The
    // arithmetic lives in SQL so concurrent hits cannot both read the same
    // count and both decide they are allowed.
    await db
        .prepare(
            `INSERT INTO rate_limits (bucket, key, count, window_start) VALUES (?, ?, 1, ?)
             ON CONFLICT (bucket, key) DO UPDATE SET
               count = CASE WHEN rate_limits.window_start + ? <= ? THEN 1 ELSE rate_limits.count + 1 END,
               window_start = CASE WHEN rate_limits.window_start + ? <= ? THEN ? ELSE rate_limits.window_start END`,
        )
        .run(bucket, key, now, rule.windowHours, now, rule.windowHours, now, now);
    const row = await db
        .prepare('SELECT count FROM rate_limits WHERE bucket = ? AND key = ?')
        .get<{ count: number }>(bucket, key);
    if (row && row.count > rule.limit) {
        throw createError({ statusCode: 429, statusMessage: 'too many attempts — try again later' });
    }
}

/**
 * The client address the way a deployment terminates TLS: the platform
 * header first, then the socket. Trusting x-forwarded-for unconditionally
 * would let any client mint a fresh identity per request; it is trusted only
 * because every supported deployment front is a proxy that overwrites it —
 * which is also why the constant names the deployments, not the header.
 */
export function clientKey(event: H3Event): string {
    const headers = event.node.req.headers;
    const cf = headers['cf-connecting-ip'];
    if (typeof cf === 'string' && cf) return cf;
    const xff = headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff) return xff.split(',')[0]!.trim();
    return event.node.req.socket.remoteAddress ?? 'unknown';
}
