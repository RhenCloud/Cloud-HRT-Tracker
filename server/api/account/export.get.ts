/**
 * GET /api/account/export — everything the server holds for this account.
 *
 * Records come out exactly as stored: ciphertext. This is not a limitation
 * being papered over but the architecture being honest — the server cannot
 * decrypt them, so no endpoint can offer plaintext export. The client-side
 * export (which holds the key) is the readable one; this endpoint exists so
 * that even the server-side view of an account is portable, ciphertext and
 * all, and so the export proves what the server actually has: encrypted
 * blobs, settings columns, and nothing else.
 */
import { defineEventHandler } from 'h3';

import { useDb } from '../../utils/db';
import { requireUser } from '../../utils/session';

export default defineEventHandler(async (event) => {
    const user = await requireUser(event);
    const db = await useDb(event);
    const records = await db
        .prepare('SELECT id, taken_at, category, payload_encrypted, sync_version, created_at, updated_at FROM records WHERE user_id = ? ORDER BY taken_at')
        .all(user.id);
    const settings = await db
        .prepare('SELECT * FROM user_settings WHERE user_id = ?')
        .get(user.id);
    return {
        exportedAt: new Date().toISOString(),
        account: { id: user.id, username: user.username, displayName: user.display_name },
        settings,
        records,
        // The honest note, in the export itself: whoever opens this file
        // should learn from the file why they cannot read it.
        note: 'Record payloads are encrypted under the account data key, which the server never holds. Use the in-app export for plaintext.',
    };
});
