/**
 * Migration 0002 — deletion tombstones.
 *
 * Records delete physically per-user, but sync cannot propagate a deletion
 * that leaves no trace: a second device would re-upload the row on its next
 * pull, resurrecting what the user removed. The tombstone is the trace — one
 * row per deleted record, carrying only the id and the deletion's sync
 * version, so a pull can answer "this id is gone as of version N" without
 * keeping the record itself. Tombstones never expire: a device that has been
 * offline for a year must still learn the deletion.
 */
export const name = '0002_tombstones';

export const sql = `
CREATE TABLE tombstones (
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    record_id    TEXT NOT NULL,
    sync_version INTEGER NOT NULL,
    deleted_at   REAL NOT NULL,
    PRIMARY KEY (user_id, record_id)
);
CREATE INDEX idx_tombstones_user_sync_version ON tombstones(user_id, sync_version);

-- Login-attempt throttling, durable because a workerd isolate is not: memory
-- resets whenever the platform recycles it, and a limit that evaporates on
-- restart is no limit. On the node driver this table is simply cheap, which
-- is the whole reason one dialect serves both.
CREATE TABLE rate_limits (
    bucket      TEXT NOT NULL,
    key         TEXT NOT NULL,
    count       INTEGER NOT NULL DEFAULT 0,
    window_start REAL NOT NULL,
    PRIMARY KEY (bucket, key)
);
`;
