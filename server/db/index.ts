/**
 * Hana Tracker — the database abstraction.
 *
 * One dialect (SQLite), two drivers: `node:sqlite` for the VPS build and
 * Cloudflare D1 for the Workers build. The interface is deliberately the
 * smallest surface the domain needs — positional `?` parameters, rows back as
 * plain objects, migrations applied in filename order. Anything richer (a
 * query builder, an ORM) would have to be re-implemented on D1 anyway, so it
 * is never let in.
 *
 * All timestamps are stored as unix hours (REAL) to match the client payload —
 * the legacy server converted back and forth at the boundary, and every one of
 * those conversions was a place to be wrong by an hour. SQL that needs a
 * "now" gets it passed in from the caller.
 */

export interface DbRow {
    [column: string]: unknown;
}

/**
 * A prepared-statement shaped handle. Both drivers can offer exactly this;
 * nothing else in the codebase is allowed to assume more.
 */
export interface DbStatement {
    /**
     * Rows for a SELECT. Never null — an empty result is an empty array.
     * The row type is the caller's claim about the query, not something the
     * driver can check — so the generic is deliberately unconstrained: an
     * `extends DbRow` bound would reject interfaces for want of an index
     * signature while adding no real safety, since every value is `unknown`
     * at runtime either way.
     */
    all<T = DbRow>(...params: unknown[]): Promise<T[]>;
    /** The first row of a SELECT, or null. */
    get<T = DbRow>(...params: unknown[]): Promise<T | null>;
    /**
     * A write. Returns the count of changed rows and, where the driver can
     * tell, the rowid of the last insert — inserts that need their key back
     * use a text id minted in the application instead, so nothing depends on
     * it across both drivers.
     */
    run(...params: unknown[]): Promise<{ changes: number; lastInsertRowid?: number }>;
}

export interface Db {
    prepare(sql: string): DbStatement;
    /**
     * Run several statements as one unit. On node this is a real transaction;
     * on D1 it is a batch, which is the closest the platform offers — the
     * migration runner is the only caller that truly depends on atomicity, and
     * it is also the only caller that can afford to fail loudly.
     */
    transaction<T>(fn: (db: Db) => Promise<T>): Promise<T>;
    /** Raw single-statement execution for migration bodies. No parameters. */
    exec(sql: string): Promise<void>;
}

/**
 * Apply every migration in `migrations` not yet recorded in the bookkeeping
 * table, in array order. The array is the ordering — the caller sorts the
 * filenames once, when the list is built, so the rule here is one sentence
 * long: what the list says is what runs.
 *
 * Each migration runs inside the driver's best available transaction so a
 * half-applied file cannot leave the schema between versions.
 */
export async function migrate(db: Db, migrations: { name: string; sql: string }[]): Promise<string[]> {
    await db.exec(
        'CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at REAL NOT NULL)',
    );
    const appliedRows = await db
        .prepare('SELECT name FROM _migrations')
        .all<{ name: string }>();
    const applied = new Set(appliedRows.map((r) => r.name));
    const justApplied: string[] = [];
    for (const migration of migrations) {
        if (applied.has(migration.name)) continue;
        await db.transaction(async (tx) => {
            // A migration file is one or more statements separated on blank-line
            // semicolons the way sqlite files are written. `exec` handles each
            // whole file directly — both drivers accept multi-statement input —
            // so no splitting logic lives here at all.
            await tx.exec(migration.sql);
            await tx
                .prepare('INSERT INTO _migrations (name, applied_at) VALUES (?, ?)')
                // Bookkeeping or not, one time unit everywhere: unix hours,
                // the unit the schema comment commits every table to.
                .run(migration.name, Date.now() / 3_600_000);
        });
        justApplied.push(migration.name);
    }
    return justApplied;
}
