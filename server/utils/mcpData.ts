/**
 * Server-side record decryption for apikey-authenticated consumers.
 *
 * The wire format is the client's, inherited from Phase 3 and unchanged:
 * `payload_encrypted` is the JSON of a CloudBundle `{cloud:1, iv, data}`
 * whose plaintext is `{"takenAt": ..., "payload": ...}`. The client wire is
 * the contract because it is the only format the writer knows — the server
 * adapts to the client, not the reverse, and that direction is permanent for
 * as long as the encrypting writer is the browser.
 *
 * Everything here returns null rather than throwing on a bad row: a record
 * that fails GCM is a corrupt or foreign row, and either way the answer to
 * the caller is "not readable", because the distinction is not actionable.
 */
import { dekDecrypt } from './keyCrypto';

export interface DecryptedRecord {
    id: string;
    takenAt: number;
    category: string;
    payload: unknown;
    updatedAt: number;
}

interface RawRow {
    id: string;
    taken_at: number;
    category: string;
    payload_encrypted: string;
    updated_at: number;
}

export async function decryptRow(dek: Buffer, row: RawRow): Promise<DecryptedRecord | null> {
    let bundle: { iv?: unknown; data?: unknown };
    try {
        bundle = JSON.parse(row.payload_encrypted) as { iv?: unknown; data?: unknown };
    } catch {
        return null;
    }
    if (typeof bundle.iv !== 'string' || typeof bundle.data !== 'string') return null;
    const plaintext = await dekDecrypt(dek, bundle.iv, bundle.data);
    if (plaintext === null) return null;
    try {
        const inner = JSON.parse(plaintext) as { takenAt?: unknown; payload?: unknown };
        if (typeof inner.takenAt !== 'number') return null;
        return {
            id: row.id,
            takenAt: inner.takenAt,
            category: row.category,
            payload: inner.payload,
            updatedAt: row.updated_at,
        };
    } catch {
        return null;
    }
}
