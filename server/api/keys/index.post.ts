/**
 * Create an api key.
 *
 * The client mints the key string and the wrap — this is scheme B of the
 * architecture discussion, and the reasoning bears repeating at the point
 * where someone will question it: the server learns the full key in this
 * request either way, because even a server-minted key must be *transmitted*
 * to the client. Client-minting collapses mint+wrap into one round trip and
 * keeps the DEK out of server memory entirely. What the server stores is the
 * hash and the ciphertext, which is the whole design.
 *
 * The body carries everything in one transaction-shaped write: the key row
 * and its wrap row. If the wrap is missing the key authenticates but can
 * never decrypt — a state with no legitimate use, so it is rejected rather
 * than tolerated.
 */
import { createError, defineEventHandler, readBody } from 'h3';
import { useDb } from '../../utils/db';
import { requireUser } from '../../utils/session';
import { mintId } from '../../utils/authCrypto';
import { hitRateLimit, clientKey } from '../../utils/rateLimit';
import { apiKeyAuthHash, parseApiKey, type ParsedApiKey } from '../../utils/keyCrypto';
import { ALL_SCOPES, type Scope } from '../../utils/apiAuth';

interface CreateKeyBody {
    /** The full key string, shown to the user exactly once by the client. */
    key?: unknown;
    name?: unknown;
    scopes?: unknown;
    /** base64(iv||ct||tag) — the DEK wrapped under HKDF(enc half, salt). */
    wrappedDek?: unknown;
    /** base64 random 16 bytes — the wrap's HKDF salt. */
    wrapSalt?: unknown;
    expiresInMs?: unknown;
}

export default defineEventHandler(async (event) => {
    const user = await requireUser(event);
    await hitRateLimit(event, 'key-create', clientKey(event), { windowHours: 1, limit: 30 });

    const body = (await readBody(event).catch(() => ({}))) as CreateKeyBody;

    if (typeof body.key !== 'string') {
        throw createError({ status: 400, message: 'key required' });
    }
    const parsed: ParsedApiKey | null = parseApiKey(body.key);
    if (!parsed) {
        // A malformed key here means a buggy client, not an attack — but the
        // flat refusal serves both, because accepting a key whose halves do
        // not parse would store a credential the enc path can never use.
        throw createError({ status: 400, message: 'malformed key format' });
    }
    if (typeof body.wrappedDek !== 'string' || typeof body.wrapSalt !== 'string'
        || body.wrappedDek.length > 4096 || body.wrapSalt.length > 256) {
        throw createError({ status: 400, message: 'wrappedDek and wrapSalt required' });
    }
    if (!Array.isArray(body.scopes) || body.scopes.length === 0) {
        throw createError({ status: 400, message: 'scopes required' });
    }
    const scopes = (body.scopes as unknown[]).filter((s): s is Scope =>
        typeof s === 'string' && ALL_SCOPES.includes(s as Scope));
    if (scopes.length !== body.scopes.length) {
        throw createError({ status: 400, message: 'unknown scope in list' });
    }
    if (typeof body.name !== 'string' || body.name.trim().length === 0 || body.name.length > 120) {
        throw createError({ status: 400, message: 'name required (max 120 chars)' });
    }

    let expiresAt: number | null = null;
    if (typeof body.expiresInMs === 'number' && body.expiresInMs > 0) {
        // Keys may not live forever-by-accident past a year — the same
        // reasoning as share expiry: a lapsed credential should die even if
        // nothing ever cleans up.
        expiresAt = Date.now() + Math.min(body.expiresInMs, 365 * 24 * 3600 * 1000);
    }

    const db = await useDb(event);

    // Cap the live-key count the same way shares are capped — a runaway
    // client must not be able to grow the table without bound, and fifty
    // keys is far past any honest use of a personal tool.
    const count = await db.prepare(
        'SELECT COUNT(*) AS n FROM api_keys WHERE user_id = ? AND revoked_at IS NULL',
    ).get<{ n: number }>(user.id);
    if ((count?.n ?? 0) >= 50) {
        throw createError({ status: 400, message: 'too many active keys — revoke some first' });
    }

    const id = await mintId();
    const authHash = await apiKeyAuthHash(body.key);
    const nowMs = Date.now();
    const wrapId = await mintId();

    // Key row and wrap row must exist together or not at all — a key without
    // its wrap is the rejected state this route exists to prevent, so the
    // pair is one transaction rather than two hopeful writes.
    // Locals capture the narrowed values — the typeof checks above cannot
    // reach inside the transaction closure, and widening them back to
    // unknown would be the compiler correctly distrusting a re-read.
    const keyString: string = body.key;
    const nameTrimmed = keyString.length > 0 ? (body.name as string).trim() : '';
    await db.transaction(async (tx) => {
        await tx.prepare(
            `INSERT INTO api_keys (id, user_id, name, key_prefix, auth_hash, scopes, expires_at, last_used_at, created_at, revoked_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL)`,
        ).run(id, user.id, nameTrimmed, keyString.slice(0, 12), authHash, JSON.stringify(scopes), expiresAt, nowMs);
        await tx.prepare(
            `INSERT INTO wrapped_deks (id, user_id, kind, ref_id, salt, wrapped_dek, created_at)
             VALUES (?, ?, 'apikey', ?, ?, ?, ?)`,
        ).run(wrapId, user.id, id, body.wrapSalt, body.wrappedDek, nowMs);
    });

    // The response deliberately includes nothing secret: the client already
    // has the key (it minted it), and echoing it back would put the secret in
    // one more log line than it needs to be.
    return { id, name: nameTrimmed, scopes, expiresAt, prefix: keyString.slice(0, 12) };
});
