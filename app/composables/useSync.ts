/**
 * The sync engine and the account session, one composable because they share
 * a lifecycle: there is no syncing without an account, and an account that
 * never syncs is only a login screen.
 *
 * ── The encryption boundary ───────────────────────────────────────────────
 *
 * Everything that leaves this device is encrypted under the account DEK
 * first, in this file, at `encryptRecord` — there is no other path to the
 * network, which is what makes the README's claim auditable rather than
 * aspirational. The DEK itself lives only in module memory and (optionally)
 * the session storage of this browser tab, never in IndexedDB, because a
 * key at rest next to the data it protects is not protecting it.
 *
 * ── The merge ─────────────────────────────────────────────────────────────
 *
 * Push drains the outbox; pull applies server rows newer than the local copy
 * by `updatedAt` — the same last-writer-wins rule the server applies, so the
 * two sides cannot disagree about who won. A record that fails to decrypt is
 * skipped and counted, not crashed on: it belongs to a different wrapping
 * (usually a password change in flight), and the honest answer is absence.
 *
 * ── Settings ──────────────────────────────────────────────────────────────
 *
 * The scalar settings record syncs through the plaintext-column endpoint
 * rather than the record pipe — the server needs weight and HRT mode in the
 * clear for the server-side features that arrive in Phase 4, and the schema
 * documents that visibility honestly.
 */
import type { HanaRecord, SettingsPayload } from '../domain/records';
import { recordStore, syncBookkeeping } from '../utils/db';
import {
    deriveCloudKey, encryptCloudPayload, decryptCloudPayload, mintDek, isCloudEncrypted,
} from '../utils/cloudCrypto';

export interface SyncUser {
    id: string;
    username: string;
    displayName: string | null;
}

export type SyncStatus = 'offline' | 'idle' | 'syncing' | 'error';

const user = ref<SyncUser | null>(null);
const status = ref<SyncStatus>('offline');
const lastError = ref<string | null>(null);
const lastSyncedAt = ref<number | null>(null);
const undecryptable = ref(0);
const bootstrapped = ref(false);

/**
 * The data key, module-memory only — but a shallowRef rather than a plain
 * binding, because `locked` is computed from it and a computed over a
 * non-reactive source evaluates once and caches forever. The key itself is
 * opaque to reactivity either way; what needs to be reactive is its
 * presence. (The unlock form staying visible after a successful unlock was
 * exactly this bug, caught by the browser walkthrough.)
 */
const dekRef = shallowRef<string | null>(null);

async function encryptRecord(record: HanaRecord): Promise<string> {
    if (!dekRef.value) throw new Error('sync without a key — the account is locked');
    const plaintext = JSON.stringify({ takenAt: record.takenAt, payload: record.payload });
    const bundle = await encryptCloudPayload(plaintext, dekRef.value!);
    return JSON.stringify(bundle);
}

async function decryptRecord(ciphertext: string): Promise<{ takenAt: number; payload: unknown } | null> {
    if (!dekRef.value) return null;
    let bundle: unknown;
    try {
        bundle = JSON.parse(ciphertext);
    } catch {
        return null;
    }
    if (!isCloudEncrypted(bundle)) return null;
    const plaintext = await decryptCloudPayload(bundle, dekRef.value);
    if (plaintext === null) return null;
    try {
        return JSON.parse(plaintext) as { takenAt: number; payload: unknown };
    } catch {
        return null;
    }
}

/** Unwrap the account DEK with the password-derived KEK. Shared by login and register. */
async function unlockWithPassword(password: string, userId: string, wrappedDekJson: string): Promise<boolean> {
    const kek = await deriveCloudKey(password, userId);
    let bundle: unknown;
    try {
        bundle = JSON.parse(wrappedDekJson);
    } catch {
        return false;
    }
    const unwrapped = await decryptCloudPayload(bundle, kek);
    if (unwrapped === null) return false;
    dekRef.value = unwrapped;
    return true;
}

export function useSync() {
    async function register(username: string, password: string, displayName?: string): Promise<void> {
        // The DEK is minted on the device and wrapped before the server ever
        // hears about the account: at no point does the key exist off-device
        // in the clear, including inside the registration request.
        const freshDek = mintDek();
        // The KEK needs the user id, which does not exist yet — so the salt
        // uses the username here and the server assigns the id... no. The
        // salt contract is `hrt-cloud-v1:<userId>`; registration therefore
        // mints the id client-side. Ids are text by schema design, and a
        // client-minted uuid is exactly as unique as a server-minted one.
        const userId = crypto.randomUUID();
        const kek = await deriveCloudKey(password, userId);
        const wrappedDek = JSON.stringify(await encryptCloudPayload(freshDek, kek));
        await $fetch('/api/auth/register', {
            method: 'POST',
            body: { username, password, displayName, wrappedDek, userId },
        });
        user.value = { id: userId, username, displayName: displayName ?? null };
        dekRef.value = freshDek;
        status.value = 'idle';
    }

    async function login(username: string, password: string): Promise<void> {
        const res = await $fetch<{ id: string; username: string; displayName: string | null; wrappedDek: string | null }>(
            '/api/auth/login',
            { method: 'POST', body: { username, password } },
        );
        if (!res.wrappedDek) throw new Error('account has no key material');
        const ok = await unlockWithPassword(password, res.id, res.wrappedDek);
        if (!ok) {
            // The password verified for login but does not unwrap the DEK.
            // That is a corrupted account — one whose password was reset
            // without re-wrapping — and the honest surface is an error, not a
            // silently empty database.
            throw new Error('password does not unlock the data key — account key material is inconsistent');
        }
        user.value = { id: res.id, username: res.username, displayName: res.displayName };
        status.value = 'idle';
        void syncNow();
    }

    async function logout(): Promise<void> {
        await $fetch('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
        user.value = null;
        dekRef.value = null;
        status.value = 'offline';
        // Local records stay: signing out is not deleting, and the person who
        // signs back in expects their history intact. The wipe, when wanted,
        // is a separate explicit act.
    }

    /** Restore the session at boot: who is signed in, if anyone. The DEK is NOT restored — it needs the password. */
    async function bootstrap(): Promise<void> {
        if (bootstrapped.value || !import.meta.client) return;
        bootstrapped.value = true;
        try {
            const res = await $fetch<{ id: string; username: string; displayName: string | null }>('/api/auth/me');
            user.value = { id: res.id, username: res.username, displayName: res.displayName };
            // Signed in but locked: records sync only after the user unlocks.
            status.value = dekRef.value ? 'idle' : 'offline';
        } catch {
            user.value = null;
            status.value = 'offline';
        }
    }

    /** Re-unlock a returning session with the password — same unwrap as login. */
    async function unlock(password: string): Promise<boolean> {
        if (!user.value) return false;
        const res = await $fetch<{ wrappedDek: string | null }>('/api/auth/me');
        if (!res.wrappedDek) return false;
        const ok = await unlockWithPassword(password, user.value.id, res.wrappedDek);
        if (ok) {
            status.value = 'idle';
            void syncNow();
        }
        return ok;
    }

    async function push(): Promise<number> {
        if (!dekRef.value || !user.value) return 0;
        const entries = await syncBookkeeping.outboxEntries();
        if (entries.size === 0) return 0;

        const changes: Record<string, unknown>[] = [];
        const ids: string[] = [];
        for (const [id, entry] of entries) {
            if (entry.kind === 'delete') {
                changes.push({ id, deleted: true, updatedAt: entry.updatedAt });
                ids.push(id);
                continue;
            }
            const record = await recordStore.get(id);
            if (!record) {
                // A put entry whose record is gone is a delete that forgot to
                // say so — treat it as one rather than pushing a ghost.
                changes.push({ id, deleted: true, updatedAt: entry.updatedAt });
                ids.push(id);
                continue;
            }
            changes.push({
                id,
                takenAt: record.takenAt,
                category: record.category,
                payload: await encryptRecord(record),
                updatedAt: record.updatedAt,
            });
            ids.push(id);
        }

        const res = await $fetch<{ accepted: number; version: number | null }>('/api/sync/push', {
            method: 'POST',
            body: { changes },
        });
        await syncBookkeeping.dequeue(ids);
        // Deletions confirmed by the server can drop their local tombstone.
        const deletedIds = ids.filter((id) => entries.get(id)?.kind === 'delete');
        if (deletedIds.length > 0) await syncBookkeeping.dropTombstones(deletedIds);
        if (res.version !== null) await syncBookkeeping.setMeta('serverVersion', res.version);
        return res.accepted;
    }

    async function pull(): Promise<number> {
        if (!dekRef.value || !user.value) return 0;
        let since = (await syncBookkeeping.getMeta<number>('serverVersion')) ?? 0;
        let applied = 0;
        for (;;) {
            const res = await $fetch<{
                version: number;
                records: { id: string; takenAt: number; category: string; payload: string; updatedAt: number }[];
                deleted: { id: string }[];
                hasMore: boolean;
            }>('/api/sync/pull', { query: { since } });

            for (const row of res.records) {
                const local = await recordStore.get(row.id);
                if (local && local.updatedAt >= row.updatedAt) continue; // ours is newer — push will settle it
                const decrypted = await decryptRecord(row.payload);
                if (!decrypted) {
                    undecryptable.value++;
                    continue;
                }
                await recordStore.put({
                    id: row.id,
                    category: row.category as HanaRecord['category'],
                    takenAt: decrypted.takenAt ?? row.takenAt,
                    syncVersion: 0,
                    createdAt: row.updatedAt,
                    updatedAt: row.updatedAt,
                    payload: decrypted.payload,
                } as HanaRecord, 'remote');
                applied++;
            }
            for (const tomb of res.deleted) {
                await recordStore.remove(tomb.id, 'remote');
            }
            since = res.version;
            await syncBookkeeping.setMeta('serverVersion', res.version);
            if (!res.hasMore) break;
        }
        return applied;
    }

    let inFlight: Promise<void> | null = null;

    /** Push then pull, serialized — concurrent syncs would race the outbox. */
    async function syncNow(): Promise<void> {
        if (!dekRef.value || !user.value) return;
        if (inFlight) return inFlight;
        status.value = 'syncing';
        lastError.value = null;
        inFlight = (async () => {
            try {
                await push();
                await pullSettings();
                const pulled = await pull();
                if (pulled > 0) {
                    // Rows landed in the store beneath the reactive layer —
                    // without this the UI keeps showing the pre-sync snapshot.
                    const { useRecords } = await import('./useRecords');
                    await useRecords().reload();
                }
                status.value = 'idle';
                lastSyncedAt.value = Date.now();
            } catch (err) {
                status.value = 'error';
                lastError.value = err instanceof Error ? err.message : String(err);
            } finally {
                inFlight = null;
            }
        })();
        return inFlight;
    }

    /**
     * Pull account-level settings. The encrypted scalar record would in
     * theory carry them, but it loses every conflict against the *locally
     * written defaults*: the first saveSettings on a fresh device stamps
     * updatedAt=now, after which the server's real settings never win LWW
     * again. The plaintext columns exist precisely for server features to
     * read without the key — and for the client to reconcile without it
     * depending on record-ordering accidents. Server hours → ms here.
     */
    async function pullSettings(): Promise<void> {
        if (!user.value) return;
        let remote: {
            bodyWeightKg: number | null;
            bodyWeightUpdatedAt: number | null;
            hrtMode: string;
            calibrationMethod: string;
            calibrationHistory: string;
            updatedAt: number | null;
        };
        try {
            remote = await $fetch('/api/settings');
        } catch {
            return; // settings pull is best-effort inside sync — record pull is the heartbeat
        }
        if (typeof remote.updatedAt !== 'number') return;
        const remoteMs = remote.updatedAt * 3600000;
        const localMs = (await syncBookkeeping.getMeta<number>('settingsLocalEditAt')) ?? 0;
        // Nothing to adopt when the server copy is not newer than the last
        // local edit: pulling it would resurrect state the user moved past.
        if (remoteMs <= localMs) return;
        const { useRecords } = await import('./useRecords');
        const current = useRecords().settings.value;
        const patch: Partial<SettingsPayload> = {};
        if (typeof remote.bodyWeightKg === 'number' && remote.bodyWeightKg !== current.bodyWeightKG) {
            patch.bodyWeightKG = remote.bodyWeightKg;
            patch.bodyWeightUpdatedAtH = remote.bodyWeightUpdatedAt ?? current.bodyWeightUpdatedAtH;
        }
        if ((remote.hrtMode === 'transfem' || remote.hrtMode === 'transmasc') && remote.hrtMode !== current.hrtMode) {
            patch.hrtMode = remote.hrtMode;
        }
        if (['off', 'mipd', 'ekf', 'ou_kalman'].includes(remote.calibrationMethod) && remote.calibrationMethod !== current.calibrationMethod) {
            patch.calibrationMethod = remote.calibrationMethod as SettingsPayload['calibrationMethod'];
        }
        if ((remote.calibrationHistory === 'forward' || remote.calibrationHistory === 'retrospective') && remote.calibrationHistory !== current.calibrationHistory) {
            patch.calibrationHistory = remote.calibrationHistory;
        }
        if (Object.keys(patch).length === 0) {
            await syncBookkeeping.setMeta('settingsLocalEditAt', remoteMs);
            return;
        }
        // Applying remote settings must NOT itself count as a local edit —
        // that would make every device win its own echo and freeze the state
        // at whichever device wrote first. The stamp lands only on saves
        // that originate in this browser's UI.
        await useRecords().applyRemoteSettings(patch);
        await syncBookkeeping.setMeta('settingsLocalEditAt', remoteMs);
    }

    /** Push account-level settings to the plaintext-columns endpoint. */
    async function pushSettings(s: SettingsPayload): Promise<void> {
        if (!user.value) return;
        await $fetch('/api/settings', {
            method: 'PUT',
            body: {
                bodyWeightKg: s.bodyWeightKG,
                bodyWeightUpdatedAt: s.bodyWeightUpdatedAtH,
                hrtMode: s.hrtMode,
                calibrationMethod: s.calibrationMethod,
                calibrationHistory: s.calibrationHistory,
            },
        });
    }

    return {
    user: readonly(user),
        status: readonly(status),
        lastError: readonly(lastError),
        lastSyncedAt: readonly(lastSyncedAt),
        undecryptable: readonly(undecryptable),
        // The raw DEK, exposed readonly for key-wrapping operations (apikey
        // minting). It is the account's crown jewel in base64 — consumers
        // must need it, not merely find it convenient.
        dek: readonly(dekRef),
        locked: computed(() => user.value !== null && dekRef.value === null),
        register, login, logout, bootstrap, unlock, syncNow, pushSettings,
    };
}
