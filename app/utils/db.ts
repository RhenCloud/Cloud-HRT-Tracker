/**
 * Local record store — one IndexedDB object store keyed by record id, with
 * indexes on category and takenAt. This replaces the legacy design of a dozen
 * per-collection localforage keys: enumeration, sync-diff, export and backup
 * are all the same scan, and there is exactly one place a record can be.
 *
 * Sync uses an outbox rather than diffing: every local write (or synced-in
 * delete) also touches the `outbox` store; every local delete moves the id
 * into `tombstones` and the outbox. A push drains both; a pull applies server
 * rows without re-queueing them — the flag is in the call, not on the record,
 * so sync state never lives inside the data.
 *
 * No encryption here: the threat model for local plaintext is the browser
 * profile itself. Encryption happens at the sync boundary (Phase 3), which is
 * also where the honest non-E2EE disclaimer in the README applies.
 */

import type { HanaRecord, RecordCategory } from '../domain/records';

const DB_NAME = 'hana-tracker';
const DB_VERSION = 2;
const STORE = 'records';
const SYNC_STORES = ['syncMeta', 'outbox', 'tombstones'] as const;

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
                // v2: sync bookkeeping lives in its own stores rather than as
                // flags smuggled inside records. Outbox rows are
                // `{id, kind: 'put'|'delete', updatedAt}` keyed by id — one
                // entry per record, rewritten on each local touch, so the
                // outbox never grows without bound for a busy record.
                for (const name of SYNC_STORES) {
                    if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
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
    /**
     * `origin` is the sync seam: a local write is queued for upload, while a
     * write applying a pulled remote change must not re-queue itself —
     * otherwise every pull would echo back as a push forever.
     */
    async put(record: HanaRecord, origin: 'local' | 'remote' = 'local'): Promise<void> {
        const db = await openDb();
        record.syncVersion = bump(record.syncVersion);
        await tx(db, 'readwrite', (s) => s.put(record));
        if (origin === 'local') await syncBookkeeping.enqueue(record.id, 'put', record.updatedAt);
    },

    async putMany(records: HanaRecord[], origin: 'local' | 'remote' = 'local'): Promise<void> {
        const db = await openDb();
        for (const r of records) r.syncVersion = bump(r.syncVersion);
        await txMany(db, 'readwrite', (s) => {
            for (const r of records) s.put(r);
        }, () => undefined);
        if (origin === 'local') {
            for (const r of records) await syncBookkeeping.enqueue(r.id, 'put', r.updatedAt);
        }
    },

    async get<T extends HanaRecord = HanaRecord>(id: string): Promise<T | null> {
        const db = await openDb();
        const row = await tx(db, 'readonly', (s) => s.get(id));
        return (row as T | undefined) ?? null;
    },

    async remove(id: string, origin: 'local' | 'remote' = 'local'): Promise<void> {
        const db = await openDb();
        await tx(db, 'readwrite', (s) => s.delete(id));
        if (origin === 'local') {
            // A local delete is a delete plus a tombstone: the record is gone
            // here, and the outbox carries the deletion so every other device
            // loses it too. The tombstone itself lives until the push
            // succeeds — dropping it early is how resurrected records happen.
            // Milliseconds, not hours: the server's LWW comparison weighs
            // this value against the record envelope's `updatedAt`, which is
            // epoch ms, and the comparison is only honest in one unit.
            const now = Date.now();
            await syncBookkeeping.addTombstone(id, now);
            await syncBookkeeping.enqueue(id, 'delete', now);
        }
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
    for (const name of SYNC_STORES) {
        const db = await openDb();
        await new Promise<void>((resolve, reject) => {
            const t = db.transaction(name, 'readwrite');
            t.objectStore(name).clear();
            t.oncomplete = () => resolve();
            t.onerror = () => reject(t.error);
        }).catch(() => undefined);
    }
}

/* ── Sync bookkeeping ──────────────────────────────────────────────────────
   These helpers use out-of-line-key stores, so every call carries its key
   explicitly. They are the sync engine's private surface — the rest of the
   app never touches them, because sync state is not application data. */

export interface OutboxEntry {
    kind: 'put' | 'delete';
    updatedAt: number;
}

function syncTx<T>(storeName: string, mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    return openDb().then((db) => new Promise<T>((resolve, reject) => {
        const t = db.transaction(storeName, mode);
        const req = run(t.objectStore(storeName));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error('indexedDB sync-store request failed'));
    }));
}

export const syncBookkeeping = {
    /** Mark a record as needing upload. `delete` entries also mean the local row is already gone. */
    async enqueue(id: string, kind: OutboxEntry['kind'], updatedAt: number): Promise<void> {
        await syncTx('outbox', 'readwrite', (s) => s.put({ kind, updatedAt }, id));
    },

    async dequeue(ids: string[]): Promise<void> {
        const db = await openDb();
        await new Promise<void>((resolve, reject) => {
            const t = db.transaction('outbox', 'readwrite');
            const s = t.objectStore('outbox');
            for (const id of ids) s.delete(id);
            t.oncomplete = () => resolve();
            t.onerror = () => reject(t.error ?? new Error('outbox dequeue failed'));
        });
    },

    /** Every pending entry, as id → entry. Presence in the map is the pending state. */
    async outboxEntries(): Promise<Map<string, OutboxEntry>> {
        const db = await openDb();
        return new Promise((resolve, reject) => {
            const t = db.transaction('outbox', 'readonly');
            const s = t.objectStore('outbox');
            const keysReq = s.getAllKeys();
            const valsReq = s.getAll();
            t.oncomplete = () => {
                const map = new Map<string, OutboxEntry>();
                (keysReq.result as string[]).forEach((id, i) => map.set(id, valsReq.result[i] as OutboxEntry));
                resolve(map);
            };
            t.onerror = () => reject(t.error ?? new Error('outbox scan failed'));
        });
    },

    async addTombstone(id: string, updatedAt: number): Promise<void> {
        await syncTx('tombstones', 'readwrite', (s) => s.put({ updatedAt }, id));
    },

    async dropTombstones(ids: string[]): Promise<void> {
        const db = await openDb();
        await new Promise<void>((resolve, reject) => {
            const t = db.transaction('tombstones', 'readwrite');
            const s = t.objectStore('tombstones');
            for (const id of ids) s.delete(id);
            t.oncomplete = () => resolve();
            t.onerror = () => reject(t.error ?? new Error('tombstone drop failed'));
        });
    },

    /** A meta value — the only keys in use are `serverVersion` and credentials bookkeeping. */
    async getMeta<T>(key: string): Promise<T | null> {
        const row = await syncTx<unknown>('syncMeta', 'readonly', (s) => s.get(key));
        return (row as T | undefined) ?? null;
    },

    async setMeta(key: string, value: unknown): Promise<void> {
        await syncTx('syncMeta', 'readwrite', (s) => s.put(value, key));
    },

    async clearMeta(): Promise<void> {
        const db = await openDb();
        await new Promise<void>((resolve, reject) => {
            const t = db.transaction('syncMeta', 'readwrite');
            t.objectStore('syncMeta').clear();
            t.oncomplete = () => resolve();
            t.onerror = () => reject(t.error);
        });
    },
};
