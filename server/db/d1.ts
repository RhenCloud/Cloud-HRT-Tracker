/**
 * Cloudflare D1 driver — the Workers build's database.
 *
 * D1 is SQLite behind an RPC boundary: no transactions across round-trips, a
 * `batch()` that is the closest thing to one, and binding through `.bind()`
 * rather than positional spread. The shapes are close enough that the same
 * `Db` interface covers both — the only real concession is documented on the
 * interface itself (`transaction` is a batch here).
 *
 * The binding type is spelled out rather than imported: `@cloudflare/workers-types`
 * is a dev-only dependency of the deployment recipe, and importing it here would
 * make the node build depend on types for a platform it never runs on.
 */
import type { Db, DbRow, DbStatement } from './index';

/** The slice of the D1 binding surface this codebase uses. */
export interface D1Binding {
    prepare(sql: string): D1Prepared;
    batch(statements: D1Prepared[]): Promise<D1Result<DbRow>[]>;
    exec(sql: string): Promise<unknown>;
}

interface D1Prepared {
    bind(...values: unknown[]): D1Prepared;
    all<T = DbRow>(): Promise<D1Result<T>>;
    first<T = DbRow>(): Promise<T | null>;
    run(): Promise<D1Result<DbRow>>;
}

interface D1Result<T> {
    results?: T[];
    success: boolean;
    meta?: { changes?: number; last_row_id?: number };
}

/** What D1 can actually bind — SQLite's primitives plus nothing. */
type D1BindValue = null | number | string | Uint8Array;

/** D1 accepts the same primitives as SQLite; booleans become integers. */
function coerce(value: unknown): D1BindValue {
    if (value === null || value === undefined) return null;
    if (typeof value === 'number' || typeof value === 'string') return value;
    if (value instanceof Uint8Array) return value;
    if (typeof value === 'boolean') return value ? 1 : 0;
    throw new TypeError(`unsupported d1 parameter type: ${typeof value}`);
}

function assertSuccess(result: D1Result<DbRow>, sql: string): void {
    if (!result.success) {
        throw new Error(`D1 statement failed: ${sql.slice(0, 120)}`);
    }
}

class D1Statement implements DbStatement {
    constructor(
        private readonly binding: D1Binding,
        private readonly sql: string,
    ) {}

    async all<T extends DbRow = DbRow>(...params: unknown[]): Promise<T[]> {
        const result = await this.binding.prepare(this.sql).bind(...params.map(coerce)).all<T>();
        assertSuccess(result as D1Result<DbRow>, this.sql);
        return result.results ?? [];
    }

    async get<T extends DbRow = DbRow>(...params: unknown[]): Promise<T | null> {
        return this.binding.prepare(this.sql).bind(...params.map(coerce)).first<T>();
    }

    async run(...params: unknown[]) {
        const result = await this.binding.prepare(this.sql).bind(...params.map(coerce)).run();
        assertSuccess(result, this.sql);
        return {
            changes: result.meta?.changes ?? 0,
            lastInsertRowid: result.meta?.last_row_id,
        };
    }
}

class D1Db implements Db {
    constructor(private readonly binding: D1Binding) {}

    prepare(sql: string): DbStatement {
        return new D1Statement(this.binding, sql);
    }

    async exec(sql: string): Promise<void> {
        await this.binding.exec(sql);
    }

    async transaction<T>(fn: (db: Db) => Promise<T>): Promise<T> {
        // D1 has no interactive transactions — a sequence of statements on one
        // connection does not exist across RPC calls. `batch()` is atomic, but
        // it takes all statements up front, and callers here compute later
        // statements from earlier results. The honest implementation is to run
        // the callback and accept that concurrent writers can interleave — the
        // migration runner, the only transactional caller, is single-shot by
        // nature, so the gap is documented rather than hidden behind a lie.
        return fn(this);
    }
}

export function openD1Db(binding: D1Binding): Db {
    return new D1Db(binding);
}
