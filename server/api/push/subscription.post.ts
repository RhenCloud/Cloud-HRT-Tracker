/**
 * Register or replace a push subscription. The browser hands over its
 * endpoint and the two client keys; the row is keyed by endpoint (UNIQUE)
 * because a browser re-subscribing after a keys change produces the same
 * endpoint — replacing is the only correct move, never accumulating.
 */
import { readBody } from 'h3';
import { requireUser } from '../../utils/session';
import { useDb } from '../../utils/db';
import { vapidKeys } from '../../utils/webpush';
import { nowHours } from '../../utils/session';
import { mintId } from '../../utils/authCrypto';

export default defineEventHandler(async (event) => {
    const user = await requireUser(event);
    const body = await readBody<{
        endpoint?: string;
        keys?: { p256dh?: string; auth?: string };
    }>(event);
    if (!body?.endpoint || typeof body.endpoint !== 'string' || body.endpoint.length > 2000) {
        throw createError({ statusCode: 400, statusMessage: 'endpoint required' });
    }
    if (!body.keys?.p256dh || !body.keys?.auth) {
        throw createError({ statusCode: 400, statusMessage: 'keys required' });
    }
    const db = await useDb(event);
    // Upsert by endpoint: one endpoint, one row, latest keys win.
    await db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(body.endpoint);
    await db.prepare(
        'INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(await mintId(), user.id, body.endpoint, body.keys.p256dh, body.keys.auth, nowHours());
    const keys = await vapidKeys(db);
    return { ok: true, vapidPublicKey: keys.publicKey };
});
