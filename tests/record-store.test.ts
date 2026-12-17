/**
 * Record store tests — fake-indexeddb stands in for the browser store so the
 * versioning, ordering and scan semantics are pinned where they can actually
 * run in CI.
 */
// @vitest-environment node
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { indexedDB as fakeIndexedDB } from 'fake-indexeddb';

import type { HanaRecord } from '../app/domain/records';
import { makeRecord } from '../app/domain/records';

beforeAll(() => {
    // happy-dom is not in the loop; the store reads the global at call time.
    (globalThis as { indexedDB?: IDBFactory }).indexedDB = fakeIndexedDB as unknown as IDBFactory;
});

// The store module holds the db promise closed over the global — import after
// the global exists. Vitest hoists imports, so use a lazy dynamic import.
async function loadStore() {
    const mod = await import('../app/utils/db');
    return mod.recordStore;
}

describe('record store', () => {
    beforeEach(async () => {
        const store = await loadStore();
        await store.clear();
    });

    it('round-trips a record by id', async () => {
        const store = await loadStore();
        const rec = makeRecord('journal', 500000, { timeH: 500000, note: 'first entry' });
        await store.put(rec);
        const back = await store.get(rec.id);
        expect(back?.payload).toEqual({ timeH: 500000, note: 'first entry' });
    });

    it('byCategory returns newest first and only that category', async () => {
        const store = await loadStore();
        await store.putMany([
            makeRecord('journal', 100, { timeH: 100, note: 'old' }),
            makeRecord('journal', 300, { timeH: 300, note: 'new' }),
            makeRecord('lab', 200, { timeH: 200, concValue: 100, unit: 'pg/ml', analyte: 'e2' }),
        ]);
        const journals = await store.byCategory('journal');
        expect(journals).toHaveLength(2);
        expect((journals[0] as HanaRecord).takenAt).toBe(300);
        expect((journals[1] as HanaRecord).takenAt).toBe(100);
    });

    it('assigns strictly increasing sync versions', async () => {
        const store = await loadStore();
        const a = makeRecord('journal', 100, { timeH: 100, note: 'a' });
        const b = makeRecord('journal', 200, { timeH: 200, note: 'b' });
        await store.put(a);
        await store.put(b);
        expect(b.syncVersion).toBeGreaterThan(a.syncVersion);
        // Rewriting the older record bumps it past the newer one — versions are
        // a write-order clock, not a record attribute.
        await store.put(a);
        expect(a.syncVersion).toBeGreaterThan(b.syncVersion);
    });

    it('never regresses a version below an incoming higher one', async () => {
        const store = await loadStore();
        // Simulate a record arriving from sync carrying another device's counter.
        const foreign = makeRecord('journal', 100, { timeH: 100, note: 'foreign' });
        foreign.syncVersion = 999;
        await store.put(foreign);
        expect(foreign.syncVersion).toBeGreaterThanOrEqual(1000);
    });

    it('getSince returns only newer writes', async () => {
        const store = await loadStore();
        const a = makeRecord('journal', 100, { timeH: 100, note: 'a' });
        await store.put(a);
        const checkpoint = a.syncVersion;
        const b = makeRecord('journal', 200, { timeH: 200, note: 'b' });
        await store.put(b);
        const delta = await store.getSince(checkpoint);
        expect(delta.map((r) => (r.payload as { note: string }).note)).toEqual(['b']);
    });

    it('remove deletes locally without ceremony', async () => {
        const store = await loadStore();
        const rec = makeRecord('journal', 100, { timeH: 100, note: 'gone' });
        await store.put(rec);
        await store.remove(rec.id);
        expect(await store.get(rec.id)).toBeNull();
    });
});
