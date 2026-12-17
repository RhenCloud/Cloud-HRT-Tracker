/**
 * Request authentication resolution — one entry point for every protected
 * route, answering three questions in order:
 *
 *   1. Who is this?            (session cookie, or Bearer api key)
 *   2. May they do this?       (scopes — sessions are owner-full, keys are
 *                               exactly what they were minted with)
 *   3. Can they read data?     (an api key carrying `decrypt` yields the
 *                               DEK for this request; everything else gets
 *                               ciphertext or nothing)
 *
 * The resolution object deliberately separates authentication from decryption
 * capability. A request can be perfectly authenticated and still hold no key
 * material — that is the normal state of the web session, whose decryption
 * happens client-side, and of keys minted without the decrypt scope.
 */
import type { H3Event } from 'h3';
import { createError, getHeader } from 'h3';
import { useDb } from './db';
import { hashToken } from './authCrypto';
import { parseApiKey, apiKeyAuthHash, kekFromEncHalf, unwrapDek } from './keyCrypto';

export type Scope =
    | 'read:doses' | 'read:labs' | 'read:curves' | 'read:plans' | 'read:settings'
    | 'read:journals'
    | 'write:records' | 'decrypt' | 'mcp' | 'export' | 'share:manage';

export const ALL_SCOPES: readonly Scope[] = [
    'read:doses', 'read:labs', 'read:curves', 'read:plans', 'read:settings',
    'read:journals',
    'write:records', 'decrypt', 'mcp', 'export', 'share:manage',
];

export interface AuthResolution {
    userId: string;
    /** 'session' = browser cookie, owner-full; 'apikey' = scoped bearer. */
    via: 'session' | 'apikey';
    scopes: readonly Scope[];
    apiKeyId?: string;
    /** The enc half of a presented api key, held only so `resolveDek` can
        stretch it once rather than parsing twice. Never stored, never logged. */
    encHalf?: string;
}

/** Resolve identity without demanding any scope. Null when the request
    carries nothing usable — routes decide whether that is a 401 or a public path. */
export async function resolveAuth(event: H3Event): Promise<AuthResolution | null> {
    const bearer = getHeader(event, 'authorization');
    if (bearer?.startsWith('Bearer ')) {
        const presented = bearer.slice(7).trim();
        const parsed = parseApiKey(presented);
        if (!parsed) return null;
        const hash = await apiKeyAuthHash(presented);
        const db = await useDb(event);
        const row = await db.prepare(
            'SELECT id, user_id, scopes, expires_at, revoked_at FROM api_keys WHERE auth_hash = ?',
        ).get<{
            id: string;
            user_id: string;
            scopes: string;
            expires_at: number | null;
            revoked_at: number | null;
        }>(hash);
        if (!row || row.revoked_at !== null) return null;
        if (row.expires_at !== null && row.expires_at < Date.now()) return null;
        // last_used_at is the owner's audit surface — written fire-and-forget,
        // a missed update costs nothing but a stale timestamp.
        db.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?')
            .run(Date.now(), row.id).catch(() => {});
        let scopes: Scope[] = [];
        try {
            const parsed2 = JSON.parse(row.scopes) as unknown;
            if (Array.isArray(parsed2)) scopes = parsed2.filter((s): s is Scope => ALL_SCOPES.includes(s as Scope));
        } catch {
            // A corrupt scopes cell means the key cannot be trusted to mean
            // anything — empty scopes is the safe parse.
        }
        return {
            userId: row.user_id,
            via: 'apikey',
            scopes,
            apiKeyId: row.id,
            encHalf: parsed.encHalf,
        };
    }

    // Session path — requireUser throws, and resolution needs null instead,
    // so the cookie check is repeated at its smallest: a session that fails
    // for any reason is simply not an identity.
    const { requireUser } = await import('./session');
    let userId: string;
    try {
        userId = (await requireUser(event)).id;
    } catch {
        return null;
    }
    // The browser session is owner-full: its decryption happens client-side,
    // so the scope set is a formality — but a formality that keeps route code
    // uniform instead of branching on `via`.
    return { userId, via: 'session', scopes: ALL_SCOPES };
}

/** Require authentication plus a scope. 401 when nobody home, 403 when the
    key is real but was never given this reach — the difference matters to a
    client deciding whether to re-authenticate or re-mint. */
export async function requireScope(event: H3Event, scope: Scope): Promise<AuthResolution> {
    const auth = await resolveAuth(event);
    if (!auth) {
        throw createError({ status: 401, message: 'authentication required' });
    }
    if (!auth.scopes.includes(scope)) {
        throw createError({ status: 403, message: `missing scope: ${scope}` });
    }
    return auth;
}

/**
 * Resolve the DEK for this request, or null when the request cannot read data.
 *
 * Only the apikey path can yield a key here — the session path's DEK never
 * touches the server by design. The enc half is stretched against the salt of
 * this key's own wrap row; if the row is absent or the GCM check fails the
 * answer is null, indistinguishable from "no decrypt scope" at the protocol
 * level, because the client cannot usefully act on the difference.
 */
export async function resolveDek(event: H3Event, auth: AuthResolution): Promise<Buffer | null> {
    if (auth.via !== 'apikey' || !auth.encHalf || !auth.apiKeyId) return null;
    if (!auth.scopes.includes('decrypt')) return null;
    const db = await useDb(event);
    const row = await db.prepare(
        `SELECT salt, wrapped_dek FROM wrapped_deks
         WHERE user_id = ? AND kind = 'apikey' AND ref_id = ?`,
    ).get<{ salt: string; wrapped_dek: string }>(auth.userId, auth.apiKeyId);
    if (!row) return null;
    const kek = await kekFromEncHalf(auth.encHalf, Buffer.from(row.salt, 'base64'));
    return unwrapDek(row.wrapped_dek, kek);
}
