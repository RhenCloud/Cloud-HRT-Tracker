/**
 * Replace the user's tick list wholesale. The client recomputes future
 * trigger times whenever plans or doses change and uploads the full set —
 * reconciliation-by-replacement, because the alternative (diffing individual
 * ticks) distributes the consistency invariant across two writers and loses
 * it in the middle. The list is bounded hard: a client bug must not be able
 * to fill the table.
 *
 * What arrives is timestamps and nothing else — the tickle contract. The
 * server never learns what any of them is for.
 */
import { readBody } from 'h3';
import { requireUser } from '../../utils/session';
import { useDb } from '../../utils/db';
import { lazyScan } from '../../utils/webpush';
import { nowHours } from '../../utils/session';
import { mintId } from '../../utils/authCrypto';

// Twenty upcoming reminders covers a 4x-daily plan five days out — generous.
const MAX_TICKS = 20;
const MAX_HORIZON_MS = 14 * 86400000;

export default defineEventHandler(async (event) => {
    const user = await requireUser(event);
    const body = await readBody<{ ticks?: unknown }>(event);
    const raw = Array.isArray(body?.ticks) ? body.ticks : [];
    const now = Date.now();
    // Validate everything before touching the table: a partially applied
    // tick list is strictly worse than the previous coherent one.
    const ticks: number[] = [];
    for (const t of raw) {
        if (typeof t !== 'number' || !Number.isFinite(t)) {
            throw createError({ statusCode: 400, statusMessage: 'ticks must be finite epoch-ms numbers' });
        }
        if (t <= now || t > now + MAX_HORIZON_MS) continue; // stale or absurd — drop, not error
        if (!ticks.includes(t)) ticks.push(t);
        if (ticks.length >= MAX_TICKS) break;
    }
    const db = await useDb(event);
    const hours = nowHours();
    await db.transaction(async (tx) => {
        await tx.prepare('DELETE FROM reminder_ticks WHERE user_id = ?').run(user.id);
        for (const t of ticks) {
            await tx.prepare('INSERT INTO reminder_ticks (id, user_id, fire_at_ms, created_at) VALUES (?, ?, ?, ?)')
                .run(await mintId(), user.id, Math.round(t), hours);
        }
    });
    // A tick may already be due when it lands — scanning right here is the
    // cheapest correct response, throttled inside lazyScan.
    const config = useRuntimeConfig(event);
    lazyScan(db, (config.vapidSubject as string) || 'mailto:admin@localhost');
    return { ok: true, count: ticks.length };
});
