/**
 * The migration list, in apply order. New migrations append — never insert,
 * never reorder: a database that ran the old list must see the new one as a
 * strict continuation.
 */
import * as m0001 from './0001';
import * as m0002 from './0002_tombstones';
import * as m0003 from './0003_shares';

export interface Migration {
    name: string;
    sql: string;
}

export const migrations: Migration[] = [
    { name: m0001.name, sql: m0001.sql },
    { name: m0002.name, sql: m0002.sql },
    { name: m0003.name, sql: m0003.sql },
];
