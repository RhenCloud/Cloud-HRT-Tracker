/**
 * GET /api/sync/pull?since=<version> — download changes after a cursor.
 *
 * Returns every record row and every tombstone stamped with a sync_version
 * greater than `since`, plus the user's current version. A client that
 * applies them in order converges to the server's state; a client starting
 * from zero passes `since=0` and receives the full store.
 *
 * The payload comes back exactly as pushed — ciphertext the server never
 * read. Tombstones carry no payload at all, only the id: a deletion is
 * final, and the shape of the response says so.
 */
import { defineEventHandler, getQuery } from 'h3';

import { useDb } from '../../utils/db';
import { requireUser } from '../../utils/session';

interface RecordRow {
    id: string;
    taken_at: number;
    category: string;
    payload_encrypted: string;
    sync_version: number;
    updated_at: number;
}

interface TombstoneRow {
    record_id: string;
    sync_version: number;
}

/** One pull page. A full-history account is small — a decade of daily records is a few thousand rows — but pagination keeps the answer bounded regardless. */
const PAGE_SIZE = 1000;

export default defineEventHandler(async (event) => {
    const user = await requireUser(event);
    const query = getQuery(event);
    const since = Number(query.since ?? 0);
    const db = await useDb(event);

    const records = await db
        .prepare(
            'SELECT id, taken_at, category, payload_encrypted, sync_version, updated_at FROM records '
            + 'WHERE user_id = ? AND sync_version > ? ORDER BY sync_version ASC, id ASC LIMIT ?',
        )
        .all<RecordRow>(user.id, Number.isFinite(since) ? since : 0, PAGE_SIZE);
    const tombstones = await db
        .prepare(
            'SELECT record_id, sync_version FROM tombstones '
            + 'WHERE user_id = ? AND sync_version > ? ORDER BY sync_version ASC LIMIT ?',
        )
        .all<TombstoneRow>(user.id, Number.isFinite(since) ? since : 0, PAGE_SIZE);
    const versionRow = await db
        .prepare('SELECT sync_version FROM users WHERE id = ?')
        .get<{ sync_version: number }>(user.id);

    return {
        version: versionRow?.sync_version ?? 0,
        records: records.map((r) => ({
            id: r.id,
            takenAt: r.taken_at,
            category: r.category,
            payload: r.payload_encrypted,
            updatedAt: r.updated_at,
            syncVersion: r.sync_version,
        })),
        deleted: tombstones.map((t) => ({ id: t.record_id, syncVersion: t.sync_version })),
        // More pages exist exactly when either side hit the cap — the client
        // loops with the returned version of the last row, no cursor format
        // of our own to get wrong.
        hasMore: records.length === PAGE_SIZE || tombstones.length === PAGE_SIZE,
    };
});
