/**
 * `node:sqlite` driver — the VPS build's database.
 *
 * Node ships SQLite in-process since 22.5, so the self-hosted deployment needs
 * no database server at all: one file, opened lazily, one connection. The
 * sync driver API is wrapped in async shells so callers cannot tell it apart
 * from D1 — that indifference is the whole point of the abstraction.
 */
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

import type { Db, DbRow, DbStatement } from './index';

type SqliteParam = null | number | bigint | string | Uint8Array;

/** The interface only speaks `unknown`; the driver owes SQLite its four types. */
function coerce(value: unknown): SqliteParam {
    if (value === null || value === undefined) return null;
    if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'string') return value;
    if (typeof value === 'boolean') return value ? 1 : 0;
    if (value instanceof Uint8Array) return value;
    throw new TypeError(`unsupported sqlite parameter type: ${typeof value}`);
}

class NodeStatement implements DbStatement {
    constructor(private readonly stmt: ReturnType<DatabaseSync['prepare']>) {}

    async all<T extends DbRow = DbRow>(...params: unknown[]): Promise<T[]> {
        return this.stmt.all(...params.map(coerce)) as T[];
    }

    async get<T extends DbRow = DbRow>(...params: unknown[]): Promise<T | null> {
        return (this.stmt.get(...params.map(coerce)) as T | undefined) ?? null;
    }

    async run(...params: unknown[]) {
        const result = this.stmt.run(...params.map(coerce));
        return {
            changes: Number(result.changes),
            lastInsertRowid: Number(result.lastInsertRowid),
        };
    }
}

class NodeDb implements Db {
    constructor(private readonly sqlite: DatabaseSync) {}

    prepare(sql: string): DbStatement {
        return new NodeStatement(this.sqlite.prepare(sql));
    }

    async exec(sql: string): Promise<void> {
        this.sqlite.exec(sql);
    }

    async transaction<T>(fn: (db: Db) => Promise<T>): Promise<T> {
        // node:sqlite has no async transaction helper, and the work inside is
        // synchronous underneath the async shell — so BEGIN/COMMIT around the
        // awaited callback is exactly as safe as the driver's own helper.
        this.sqlite.exec('BEGIN');
        try {
            const result = await fn(this);
            this.sqlite.exec('COMMIT');
            return result;
        } catch (error) {
            this.sqlite.exec('ROLLBACK');
            throw error;
        }
    }
}

/**
 * Open (or create) the database file. `file` may be `:memory:` for tests.
 * WAL mode is deliberately *not* enabled: this is a single-writer personal
 * server, and WAL's sidecar files complicate the one-file backup story the
 * deployment documentation promises.
 */
export function openNodeDb(file: string): Db {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    return new NodeDb(new DatabaseSync(file));
}
