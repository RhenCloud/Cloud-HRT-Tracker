/**
 * Revoke an api key.
 *
 * Revocation is a timestamp, not a delete — the row stays so the audit
 * surface (last_used_at against revoked_at) can answer "was this key used
 * after I killed it?". The wrap row, by contrast, is deleted outright: the
 * v2 design's revocation promise is that killing a key destroys its
 * decryption path, and keeping the wrapped DEK would keep the capability
 * alive for anyone who still holds the key string.
 */
import { createError, defineEventHandler, getRouterParam } from 'h3';
import { useDb } from '../../utils/db';
import { requireUser } from '../../utils/session';

export default defineEventHandler(async (event) => {
    const user = await requireUser(event);
    const id = getRouterParam(event, 'id');
    if (!id) throw createError({ status: 400, message: 'missing key id' });

    const db = await useDb(event);
    const res = await db.prepare(
        'UPDATE api_keys SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL',
    ).run(Date.now(), id, user.id);
    if (res.changes === 0) {
        // Same flat refusal as shares: absent, foreign, and already-revoked
        // are indistinguishable, because the difference is information.
        throw createError({ status: 404, message: 'key not found' });
    }
    await db.prepare(
        `DELETE FROM wrapped_deks WHERE user_id = ? AND kind = 'apikey' AND ref_id = ?`,
    ).run(user.id, id);
    return { ok: true };
});
