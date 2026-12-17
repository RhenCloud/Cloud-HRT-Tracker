/**
 * The server's VAPID public key — the browser needs it to subscribe, because
 * applicationServerKey is what ties the subscription to THIS server's push
 * identity. Public by construction: it is the key half that goes out in
 * every push Authorization header anyway, so no auth gate is required — but
 * asking anonymously means a fresh visitor can pre-flight the subscribe
 * call before logging in.
 */
import { useDb } from '../../utils/db';
import { vapidKeys } from '../../utils/webpush';

export default defineEventHandler(async (event) => {
    const db = await useDb(event);
    const keys = await vapidKeys(db);
    return { publicKey: keys.publicKey };
});
