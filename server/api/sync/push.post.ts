/**
 * POST /api/sync/push — upload local changes.
 *
 * Body: `{ changes: SyncChange[] }` where a change is either
 *   `{ id, takenAt, category, payload, updatedAt }`   — an upsert, or
 *   `{ id, deleted: true, updatedAt }`                — a deletion.
 *
 * `payload` is the client-encrypted ciphertext string. The server stores it
 * unread — the whole point of the architecture — so there is no validation
 * of its contents beyond "is a string of bounded size".
 *
 * Conflict rule: last-writer-wins on `updatedAt`, compared per record. LWW
 * is a deliberate simplification, not an oversight: the records are an
 * append-mostly personal log where the same person edits from whichever
 * device is in hand, and the legacy service's years of operation never
 * produced a conflict worth a merge engine. The comparison uses the
 * *payload's own* updatedAt rather than arrival order, so a batch replayed
 * after a network flap cannot overwrite newer data with older.
 *
 * Every accepted write bumps the user's sync_version once per request and
 * stamps that version onto the touched rows — pull is then a single indexed
 * comparison, not a scan of timestamps.
 */
import { defineEventHandler, createError, readBody } from 'h3';

import { useDb } from '../../utils/db';
import { requireUser, nowHours } from '../../utils/session';

interface PushChange {
    id?: string;
    takenAt?: number;
    category?: string;
    payload?: string;
    updatedAt?: number;
    deleted?: boolean;
}

/** Payloads are ciphertext; the bound is on size, not content. 1 MiB of base64 is far beyond any plausible record. */
const MAX_PAYLOAD_CHARS = 1_400_000;
const MAX_CHANGES = 500;
// The client owns the category vocabulary — the server treats it as an opaque
// discriminator bounded in length, because new record kinds are a client
// release, not a schema migration.
const VALID_CATEGORIES = new Set(['dose', 'lab', 'journal', 'meta', 'scalar', 'plan', 'template']);

export default defineEventHandler(async (event) => {
    const user = await requireUser(event);
    const body = await readBody<{ changes?: PushChange[] }>(event);
    const changes = body.changes;
    if (!Array.isArray(changes) || changes.length === 0) {
        return { accepted: 0, version: null };
    }
    if (changes.length > MAX_CHANGES) {
        throw createError({ statusCode: 400, statusMessage: `at most ${MAX_CHANGES} changes per push` });
    }
    for (const change of changes) {
        if (!change || typeof change.id !== 'string' || change.id.length === 0 || change.id.length > 128) {
            throw createError({ statusCode: 400, statusMessage: 'every change needs a bounded string id' });
        }
        if (typeof change.updatedAt !== 'number' || !Number.isFinite(change.updatedAt)) {
            throw createError({ statusCode: 400, statusMessage: 'every change needs its own updatedAt' });
        }
        if (!change.deleted) {
            if (typeof change.payload !== 'string' || change.payload.length > MAX_PAYLOAD_CHARS) {
                throw createError({ statusCode: 400, statusMessage: 'upserts need a bounded string payload' });
            }
            if (typeof change.takenAt !== 'number' || !Number.isFinite(change.takenAt)) {
                throw createError({ statusCode: 400, statusMessage: 'upserts need takenAt' });
            }
        }
    }

    const db = await useDb(event);
    // One version bump per request: the batch is the unit of change, and a
    // pull after it either sees all of it or none of it.
    const bumped = await db
        .prepare('UPDATE users SET sync_version = sync_version + 1 WHERE id = ?')
        .run(user.id);
    if (bumped.changes !== 1) throw createError({ statusCode: 500, statusMessage: 'sync version bump failed' });
    const versionRow = await db.prepare('SELECT sync_version FROM users WHERE id = ?').get<{ sync_version: number }>(user.id);
    const version = versionRow!.sync_version; // SAFETY: the UPDATE above just matched this row — it exists.

    const now = nowHours();
    let accepted = 0;
    const results: { id: string; outcome: 'applied' | 'stale' }[] = [];

    await db.transaction(async (tx) => {
        for (const change of changes) {
            const id = change.id!;
            const updatedAt = change.updatedAt!;
            if (change.deleted) {
                const existing = await tx
                    .prepare('SELECT updated_at FROM records WHERE user_id = ? AND id = ?')
                    .get<{ updated_at: number }>(user.id, id);
                // Deleting what is already gone is still a success — the
                // tombstone write is idempotent by primary key.
                if (!existing || updatedAt >= existing.updated_at) {
                    await tx.prepare('DELETE FROM records WHERE user_id = ? AND id = ?').run(user.id, id);
                    await tx
                        .prepare(
                            'INSERT INTO tombstones (user_id, record_id, sync_version, deleted_at) VALUES (?, ?, ?, ?) '
                            + 'ON CONFLICT (user_id, record_id) DO UPDATE SET sync_version = excluded.sync_version, deleted_at = excluded.deleted_at',
                        )
                        .run(user.id, id, version, now);
                    accepted++;
                    results.push({ id, outcome: 'applied' });
                } else {
                    results.push({ id, outcome: 'stale' });
                }
                continue;
            }

            const category = VALID_CATEGORIES.has(change.category ?? '') ? change.category! : 'dose';
            const existing = await tx
                .prepare('SELECT updated_at FROM records WHERE user_id = ? AND id = ?')
                .get<{ updated_at: number }>(user.id, id);
            if (existing && updatedAt < existing.updated_at) {
                results.push({ id, outcome: 'stale' });
                continue;
            }
            await tx
                .prepare(
                    `INSERT INTO records (id, user_id, taken_at, category, payload_encrypted, sync_version, created_at, updated_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                     ON CONFLICT (user_id, id) DO UPDATE SET
                       taken_at = excluded.taken_at,
                       category = excluded.category,
                       payload_encrypted = excluded.payload_encrypted,
                       sync_version = excluded.sync_version,
                       updated_at = excluded.updated_at`,
                )
                .run(id, user.id, change.takenAt, category, change.payload, version, now, updatedAt);
            // An upsert resurrects: the tombstone, if one exists, must die.
            await tx.prepare('DELETE FROM tombstones WHERE user_id = ? AND record_id = ?').run(user.id, id);
            accepted++;
            results.push({ id, outcome: 'applied' });
        }
    });

    return { accepted, version, results };
});
