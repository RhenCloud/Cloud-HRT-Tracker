/**
 * List the owner's api keys. Everything here is safe to show: the prefix is
 * a label, not a secret — the remaining entropy is what does the work — and
 * the hash never leaves the database in either direction.
 */
import { defineEventHandler } from 'h3';
import { useDb } from '../../utils/db';
import { requireUser } from '../../utils/session';

export default defineEventHandler(async (event) => {
    const user = await requireUser(event);
    const db = await useDb(event);
    const rows = await db.prepare(
        `SELECT id, name, key_prefix, scopes, expires_at, last_used_at, created_at, revoked_at
         FROM api_keys WHERE user_id = ? ORDER BY created_at DESC`,
    ).all<{
        id: string;
        name: string;
        key_prefix: string;
        scopes: string;
        expires_at: number | null;
        last_used_at: number | null;
        created_at: number;
        revoked_at: number | null;
    }>(user.id);
    return {
        keys: rows.map((r) => {
            // A corrupt scopes cell must not take down the whole list — the
            // owner looking at their keys is exactly the moment revocation
            // needs to be reachable. Empty scopes is the safe parse, and the
            // key is then useless but visible, which is the right order of
            // those two properties.
            let scopes: string[] = [];
            try {
                const parsed = JSON.parse(r.scopes) as unknown;
                if (Array.isArray(parsed)) scopes = parsed.filter((s): s is string => typeof s === 'string');
            } catch {
                // fall through with empty scopes
            }
            return {
                id: r.id,
                name: r.name,
                prefix: r.key_prefix,
                scopes,
                expiresAt: r.expires_at,
                lastUsedAt: r.last_used_at,
                createdAt: r.created_at,
                revoked: r.revoked_at !== null,
            };
        }),
    };
});
