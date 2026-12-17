/**
 * The migration list, in apply order. New migrations append — never insert,
 * never reorder: a database that ran the old list must see the new one as a
 * strict continuation.
 */
import * as m0001 from './0001';
import * as m0002 from './0002_tombstones';
import * as m0003 from './0003_shares';
import * as m0004 from './0004_apikeys';
import * as m0005 from './0005_unified_wraps';
import * as m0006 from './0006_push';

export interface Migration {
    name: string;
    sql: string;
}

export const migrations: Migration[] = [
    { name: m0001.name, sql: m0001.sql },
    { name: m0002.name, sql: m0002.sql },
    { name: m0003.name, sql: m0003.sql },
    { name: m0004.name, sql: m0004.sql },
    { name: m0005.name, sql: m0005.sql },
    { name: m0006.name, sql: m0006.sql },
];
