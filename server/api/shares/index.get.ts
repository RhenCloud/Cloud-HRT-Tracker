/**
 * GET /api/shares — the owner's own list.
 *
 * Deliberately thin: ids, expiry, whether a password is set. The token itself
 * is unrecoverable by design (only its hash exists), so a share link that was
 * never copied down cannot be reconstructed — the owner revokes and re-mints.
 */
import { defineEventHandler } from 'h3';

import { useDb } from '../../utils/db';
import { requireUser } from '../../utils/session';

export default defineEventHandler(async (event) => {
    const user = await requireUser(event);
    const db = await useDb(event);
    const rows = await db
        .prepare(
            `SELECT id, mode, created_at, expires_at, password_hash IS NOT NULL AS has_password
             FROM shares WHERE user_id = ? ORDER BY created_at DESC`,
        )
        .all(user.id);
    return { shares: rows };
});
