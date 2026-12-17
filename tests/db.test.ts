/**
 * Database abstraction tests — run against the node driver (the D1 driver is
 * type-checked and shares every SQL string; its behavioural test is the
 * Workers smoke test in the deployment recipe, because no D1 exists outside
 * the workers runtime).
 */
import { describe, it, expect, beforeEach } from 'vitest';

import { migrate, type Db } from '../server/db/index';
import { openNodeDb } from '../server/db/node';
import { migrations } from '../server/db/migrations/index';

describe('migration runner', () => {
    let db: Db;
    beforeEach(() => {
        db = openNodeDb(':memory:');
    });

    it('applies every migration and records them in the bookkeeping table', async () => {
        const applied = await migrate(db, migrations);
        // List-driven rather than a hardcoded count: the assertion that
        // matters is "what ran is exactly what was listed", and a literal
        // array would silently pin the schema at whatever version the test
        // was written against.
        expect(applied).toEqual(migrations.map((m) => m.name));
        const rows = await db.prepare('SELECT name FROM _migrations').all<{ name: string }>();
        expect(rows.map((r) => r.name).sort()).toEqual(migrations.map((m) => m.name).sort());
    });

    it('is idempotent — a second run applies nothing', async () => {
        await migrate(db, migrations);
        const second = await migrate(db, migrations);
        expect(second).toEqual([]);
    });

    it('creates every table the schema promises', async () => {
        await migrate(db, migrations);
        const rows = await db
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
            .all<{ name: string }>();
        const tables = rows.map((r) => r.name);
        for (const table of ['users', 'sessions', 'api_tokens', 'user_settings', 'records', 'one_time_guards', 'tombstones', 'rate_limits']) {
            expect(tables).toContain(table);
        }
    });
});

describe('node driver CRUD', () => {
    it('round-trips a user row through prepared statements', async () => {
        const db = openNodeDb(':memory:');
        await migrate(db, migrations);
        const now = Date.now() / 3600000;
        const inserted = await db
            .prepare('INSERT INTO users (id, username, created_at, updated_at) VALUES (?, ?, ?, ?)')
            .run('u1', 'hana', now, now);
        expect(inserted.changes).toBe(1);

        const row = await db
            .prepare('SELECT username, failed_unlocks FROM users WHERE id = ?')
            .get<{ username: string; failed_unlocks: number }>('u1');
        expect(row?.username).toBe('hana');
        expect(row?.failed_unlocks).toBe(0);

        const missing = await db.prepare('SELECT id FROM users WHERE id = ?').get('nobody');
        expect(missing).toBeNull();
    });

    it('enforces the record primary key per user, not globally', async () => {
        // scalar:* ids are fixed names — two accounts carrying the same one is
        // the exact collision the legacy global unique index produced.
        const db = openNodeDb(':memory:');
        await migrate(db, migrations);
        const now = Date.now() / 3600000;
        for (const u of ['u1', 'u2']) {
            await db.prepare('INSERT INTO users (id, username, created_at, updated_at) VALUES (?, ?, ?, ?)')
                .run(u, 'name-' + u, now, now);
            await db.prepare(
                'INSERT INTO records (id, user_id, taken_at, payload_encrypted, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
            ).run('scalar:weight', u, now, 'blob', now, now);
        }
        const rows = await db.prepare('SELECT user_id FROM records WHERE id = ?').all('scalar:weight');
        expect(rows).toHaveLength(2);
    });

    it('rolls the transaction back when the callback throws', async () => {
        const db = openNodeDb(':memory:');
        await migrate(db, migrations);
        const now = Date.now() / 3600000;
        await expect(
            db.transaction(async (tx) => {
                await tx.prepare('INSERT INTO users (id, username, created_at, updated_at) VALUES (?, ?, ?, ?)')
                    .run('u1', 'hana', now, now);
                throw new Error('boom');
            }),
        ).rejects.toThrow('boom');
        const row = await db.prepare('SELECT id FROM users WHERE id = ?').get('u1');
        expect(row).toBeNull();
    });

    it('rejects parameter types sqlite cannot bind', async () => {
        const db = openNodeDb(':memory:');
        await migrate(db, migrations);
        await expect(
            db.prepare('SELECT ? AS v').get({ nested: true }),
        ).rejects.toThrow(/unsupported sqlite parameter type/);
    });
});
