/**
 * Remove a push subscription — the browser unsubscribing, or the user
 * turning push off on this device. Deleting by endpoint AND user id means
 * one user cannot detach another's device even if endpoints leaked.
 */
import { readBody } from 'h3';
import { requireUser } from '../../utils/session';
import { useDb } from '../../utils/db';

export default defineEventHandler(async (event) => {
    const user = await requireUser(event);
    const body = await readBody<{ endpoint?: string }>(event);
    if (!body?.endpoint || typeof body.endpoint !== 'string') {
        throw createError({ statusCode: 400, statusMessage: 'endpoint required' });
    }
    const db = await useDb(event);
    await db.prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?').run(user.id, body.endpoint);
    return { ok: true };
});
