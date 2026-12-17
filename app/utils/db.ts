/**
 * Local record store — one IndexedDB object store keyed by record id, with
 * indexes on category and takenAt. This replaces the legacy design of a dozen
 * per-collection localforage keys: enumeration, sync-diff, export and backup
 * are all the same scan, and there is exactly one place a record can be.
 *
 * Sync readiness: the envelope carries `syncVersion` (a per-device monotonic
 * counter — the client bumps it on every write) and `updatedAt` for the
 * server-side newest-wins merge. Phase 3's sync walks `getSince(version)`
 * instead of diffing whole collections.
 *
 * No encryption here: the threat model for local plaintext is the browser
 * profile itself. Encryption happens at the sync boundary (Phase 3), which is
 * also where the honest non-E2EE disclaimer in the README applies.
 */

import type { HanaRecord, RecordCategory } from '../domain/records';

const DB_NAME = 'hana-tracker';
const DB_VERSION = 1;
const STORE = 'records';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
    if (!dbPromise) {
        dbPromise = new Promise((resolve, reject) => {
            const req = indexedDB.open(DB_NAME, DB_VERSION);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(STORE)) {
                    const store = db.createObjectStore(STORE, { keyPath: 'id' });
                    store.createIndex('category', 'category', { unique: false });
                    store.createIndex('takenAt', 'takenAt', { unique: false });
                    store.createIndex('syncVersion', 'syncVersion', { unique: false });
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error ?? new Error('indexedDB open failed'));
        });
    }
    return dbPromise;
}

function tx<T>(db: IDBDatabase, mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        const t = db.transaction(STORE, mode);
        const req = run(t.objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error('indexedDB request failed'));
    });
}

function txMany<T>(db: IDBDatabase, mode: IDBTransactionMode, run: (store: IDBObjectStore) => void, collect: () => T): Promise<T> {
    return new Promise((resolve, reject) => {
        const t = db.transaction(STORE, mode);
        run(t.objectStore(STORE));
        t.oncomplete = () => resolve(collect());
        t.onerror = () => reject(t.error ?? new Error('indexedDB transaction failed'));
    });
}

/** Bumped monotonically per write; a device-local clock, not a global one.
    `bump` returns a version strictly above everything this store has handed
    out AND above the record's incoming version — the incoming comparison
    matters because a record arriving via sync carries the origin device's
    counter, which may be ahead of this device's. */
function makeBumper(): (current: number) => number {
    let counter = 0;
    return (current: number) => {
        counter = Math.max(counter, Math.floor(current)) + 1;
        return counter;
    };
}
const bump = makeBumper();

export const recordStore = {
    async put(record: HanaRecord): Promise<void> {
        const db = await openDb();
        record.syncVersion = bump(record.syncVersion);
        await tx(db, 'readwrite', (s) => s.put(record));
    },

    async putMany(records: HanaRecord[]): Promise<void> {
        const db = await openDb();
        for (const r of records) r.syncVersion = bump(r.syncVersion);
        await txMany(db, 'readwrite', (s) => {
            for (const r of records) s.put(r);
        }, () => undefined);
    },

    async get<T extends HanaRecord = HanaRecord>(id: string): Promise<T | null> {
        const db = await openDb();
        const row = await tx(db, 'readonly', (s) => s.get(id));
        return (row as T | undefined) ?? null;
    },

    async remove(id: string): Promise<void> {
        const db = await openDb();
        // Tombstones are a sync concern; locally a delete is a delete. Phase 3
        // introduces the tombstone category when deletion must propagate.
        await tx(db, 'readwrite', (s) => s.delete(id));
    },

    async byCategory<T extends HanaRecord = HanaRecord>(category: RecordCategory): Promise<T[]> {
        const db = await openDb();
        const rows = await new Promise<HanaRecord[]>((resolve, reject) => {
            const t = db.transaction(STORE, 'readonly');
            const idx = t.objectStore(STORE).index('category');
            const req = idx.getAll(category);
            req.onsuccess = () => resolve(req.result as HanaRecord[]);
            req.onerror = () => reject(req.error ?? new Error('indexedDB scan failed'));
        });
        rows.sort((a, b) => b.takenAt - a.takenAt);
        return rows as T[];
    },

    async all(): Promise<HanaRecord[]> {
        const db = await openDb();
        const rows = await tx(db, 'readonly', (s) => s.getAll() as IDBRequest<HanaRecord[]>);
        rows.sort((a, b) => b.takenAt - a.takenAt);
        return rows;
    },

    /** Everything written since a sync version — the incremental-sync unit. */
    async getSince(version: number): Promise<HanaRecord[]> {
        const all = await this.all();
        return all.filter((r) => r.syncVersion > version);
    },

    async clear(): Promise<void> {
        const db = await openDb();
        await tx(db, 'readwrite', (s) => s.clear());
    },
};

/** Test hook: isolated store instances are not a thing with indexedDB, so
    tests run against the real store in a happy-DOM environment and reset it. */
export async function resetStoreForTests(): Promise<void> {
    if (typeof indexedDB === 'undefined') return;
    await recordStore.clear().catch(() => undefined);
}
