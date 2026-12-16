/**
 * Runtime database resolution.
 *
 * One event, one database — but *which* database depends on the preset:
 *
 *   - Workers: the D1 binding arrives on the event's cloudflare context per
 *     request. There is nothing to cache; the binding is already the handle.
 *   - node-server: a `node:sqlite` file opened once per process and reused.
 *     The path comes from runtime config (`hana.dbFile`, env `HANA_DB_FILE`),
 *     defaulting to `.data/hana.db` next to the server — the same place the
 *     deployment recipe's backup instructions point at.
 *
 * The node driver's import is dynamic on purpose: `node:sqlite` does not
 * exist in the workerd runtime, and a static import would fail the Workers
 * bundle even though the code path is never reached there.
 */
import type { H3Event } from 'h3';

import type { Db } from '../db/index';
import { openD1Db, type D1Binding } from '../db/d1';
import { migrate } from '../db/index';
import { migrations } from '../db/migrations/index';

let nodeDb: Db | null = null;
let migrated = false;

/** The binding name the wrangler config uses. One constant, one place to look. */
export const D1_BINDING = 'HANA_DB';

interface CloudflareContext {
    env?: Record<string, unknown>;
}

export async function useDb(event: H3Event): Promise<Db> {
    const cf = (event.context as { cloudflare?: CloudflareContext }).cloudflare;
    const binding = cf?.env?.[D1_BINDING];
    if (binding) {
        return openD1Db(binding as D1Binding);
    }

    if (!nodeDb) {
        const config = useRuntimeConfig(event);
        const file = (config.hana as { dbFile?: string } | undefined)?.dbFile ?? '.data/hana.db';
        const { openNodeDb } = await import('../db/node');
        nodeDb = openNodeDb(file);
    }

    if (!migrated) {
        // Migration is cheap and idempotent — the bookkeeping lookup is one
        // indexed read — but it is still once per process, not once per request.
        await migrate(nodeDb, migrations);
        migrated = true;
    }
    return nodeDb;
}

/** Test hook: reset the process-wide handles so suites can isolate. */
export function resetDbForTests(): void {
    nodeDb = null;
    migrated = false;
}
