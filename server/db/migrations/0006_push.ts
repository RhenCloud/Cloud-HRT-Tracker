/**
 * Push infrastructure, shaped by the encryption architecture rather than in
 * spite of it.
 *
 * `push_subscriptions` is a standard Web Push subscription: endpoint plus the
 * two client keys (p256dh, auth) the server needs to encrypt a payload FOR
 * that browser. The subscription is opaque routing material — it names a
 * device, not a medical fact.
 *
 * `reminder_ticks` is the server-tickle table and the heart of the design:
 * the client uploads bare trigger TIMES, never what they are for. The server
 * learns "this user has something at time T" and nothing else — no compound,
 * no dose, no cadence. When T arrives the server sends a contentless ping,
 * and the device-side service worker reads the local plaintext plan store to
 * decide what the notification actually says. Under v2 encryption the server
 * cannot scan plans (they are ciphertext), so content-aware scheduling is
 * architecturally impossible; this design makes a virtue of it — the
 * metadata surface shrinks to a list of timestamps.
 *
 * `server_kv` holds server-owned key-value state, created here for the VAPID
 * keypair: generated once on first use, durable across restarts, because a
 * server whose push identity changes silently invalidates every subscription
 * it ever held.
 */
export const name = '0006_push';

export const sql = `
CREATE TABLE IF NOT EXISTS push_subscriptions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_push_subs_user ON push_subscriptions(user_id);

CREATE TABLE IF NOT EXISTS reminder_ticks (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    fire_at_ms INTEGER NOT NULL,
    created_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reminder_ticks_fire ON reminder_ticks(fire_at_ms);

CREATE TABLE IF NOT EXISTS server_kv (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
`;
