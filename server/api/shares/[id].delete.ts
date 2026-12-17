/**
 * DELETE /api/shares/:id — revoke a share.
 *
 * Physical deletion is correct here, unlike records: a share has no second
 * device to propagate to. Once the row is gone the link is dead, which is
 * the entire meaning of revocation.
 */
import { createError, defineEventHandler, getRouterParam } from 'h3';

import { useDb } from '../../utils/db';
import { requireUser } from '../../utils/session';

export default defineEventHandler(async (event) => {
    const user = await requireUser(event);
    const id = getRouterParam(event, 'id');
    const db = await useDb(event);
    const result = await db
        .prepare('DELETE FROM shares WHERE id = ? AND user_id = ?')
        .run(id, user.id);
    if (result.changes === 0) {
        throw createError({ statusCode: 404, message: 'share not found' });
    }
    return { ok: true };
});
