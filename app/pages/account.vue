<script setup lang="ts">
/**
 * The account page: sign in, register, unlock, sync, export, delete. One
 * page rather than a login/register split because the two forms share every
 * field but one, and the honest unit of account state is "can this device
 * sync yet" — signed out, signed in but locked, or ready.
 *
 * API keys and share links moved to their own pages (Q16): they are separate
 * capabilities with their own security stories, and stacking them into this
 * page made a 209-line paper that answered four questions in a row.
 */
const { t } = useI18n();
const sync = useSync();

useHead({ title: t('account.title') });

const mode = ref<'signin' | 'register'>('signin');
const username = ref('');
const password = ref('');
const displayName = ref('');
const busy = ref(false);
const error = ref<string | null>(null);

onMounted(() => {
    void sync.bootstrap();
});

async function submit(): Promise<void> {
    busy.value = true;
    error.value = null;
    try {
        if (mode.value === 'register') {
            await sync.register(username.value.trim(), password.value, displayName.value.trim() || undefined);
        } else {
            await sync.login(username.value.trim(), password.value);
        }
        password.value = '';
    } catch (err) {
        error.value = err instanceof Error ? err.message : String(err);
    } finally {
        busy.value = false;
    }
}

async function unlock(): Promise<void> {
    busy.value = true;
    error.value = null;
    try {
        const ok = await sync.unlock(password.value);
        if (!ok) error.value = t('account.unlockFailed');
        else password.value = '';
    } catch (err) {
        error.value = err instanceof Error ? err.message : String(err);
    } finally {
        busy.value = false;
    }
}

const confirmingDelete = ref(false);
const deletePassword = ref('');

/**
 * The plaintext export: the local store is already decrypted, so this is a
 * format conversion, not a decryption. JSON is the lossless form; the CSVs
 * are the interoperable one, one file per record family because a CSV is a
 * flat table and a record store is not.
 */
async function exportData(format: 'json' | 'csv'): Promise<void> {
    const day = new Date().toISOString().slice(0, 10);
    if (format === 'json') {
        const { recordStore } = await import('../utils/db');
        const { fullJson, downloadText } = await import('../utils/exportData');
        downloadText(`hana-export-${day}.json`, fullJson(await recordStore.all()), 'application/json');
        return;
    }
    const { dosesCsv, labsCsv, journalsCsv, downloadText } = await import('../utils/exportData');
    const { doses, labs, journals } = useRecords();
    downloadText(`hana-doses-${day}.csv`, dosesCsv(doses.value), 'text/csv');
    downloadText(`hana-labs-${day}.csv`, labsCsv(labs.value), 'text/csv');
    downloadText(`hana-journals-${day}.csv`, journalsCsv(journals.value), 'text/csv');
}

async function deleteAccount(): Promise<void> {
    busy.value = true;
    error.value = null;
    try {
        await $fetch('/api/account/delete', { method: 'POST', body: { password: deletePassword.value } });
        await sync.logout();
        confirmingDelete.value = false;
    } catch (err) {
        error.value = err instanceof Error ? err.message : String(err);
    } finally {
        busy.value = false;
        deletePassword.value = '';
    }
}

/* ————— Import ————— */

const importFileInput = ref<HTMLInputElement | null>(null);
const importPreview = ref<import('../utils/importData').ImportPreview | null>(null);
const importPending = ref<{ json: import('../domain/records').HanaRecord[] | null; csv: Array<{ takenAt: number; payload: never }> | null } | null>(null);
const importResult = ref<string | null>(null);

/**
 * Read the chosen file and analyze it, committing nothing. Import is the
 * one operation that can flood a database with someone else's mistakes, so
 * the preview is a real step, not a courtesy dialog.
 */
async function onImportFile(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    importResult.value = null;
    try {
        const text = await file.text();
        const { analyzeImport } = await import('../utils/importData');
        const analysis = analyzeImport(text);
        importPreview.value = analysis.preview;
        importPending.value = analysis.preview.validRows > 0
            ? { json: analysis.jsonRecords, csv: analysis.csvRows as never }
            : null;
    } catch (err) {
        importResult.value = err instanceof Error ? err.message : String(err);
        importPreview.value = null;
        importPending.value = null;
    } finally {
        // Reset the input so choosing the SAME file again still fires change.
        input.value = '';
    }
}

/**
 * Commit the analyzed file. Merge semantics match sync's last-write-wins:
 * a JSON record overwrites its local copy only when the import is newer,
 * because import IS a sync from a file. CSV rows carry no ids and become
 * fresh records — importing the same CSV twice duplicates it, which is why
 * the preview says the row count out loud.
 */
async function confirmImport(): Promise<void> {
    if (!importPending.value) return;
    busy.value = true;
    importResult.value = null;
    try {
        const { recordStore } = await import('../utils/db');
        const { makeRecord } = await import('../domain/records');
        const pending = importPending.value;
        let inserted = 0;
        let overwritten = 0;
        let skippedExisting = 0;

        if (pending.json) {
            const writes = [];
            for (const rec of pending.json) {
                const existing = await recordStore.get(rec.id);
                if (existing) {
                    if ((existing.updatedAt ?? 0) >= (rec.updatedAt ?? 0)) {
                        skippedExisting += 1;
                        continue;
                    }
                    overwritten += 1;
                } else {
                    inserted += 1;
                }
                writes.push(rec);
            }
            if (writes.length) await recordStore.putMany(writes);
        } else if (pending.csv) {
            const writes = pending.csv.map((row) =>
                makeRecord(
                    importPreview.value?.format === 'csv-dose' ? 'dose'
                        : importPreview.value?.format === 'csv-lab' ? 'lab' : 'journal',
                    row.takenAt,
                    row.payload,
                ));
            if (writes.length) await recordStore.putMany(writes as never);
            inserted = writes.length;
        }

        importResult.value = t('account.importDone', { inserted, overwritten, skipped: skippedExisting });
        importPreview.value = null;
        importPending.value = null;
    } catch (err) {
        importResult.value = err instanceof Error ? err.message : String(err);
    } finally {
        busy.value = false;
    }
}

function cancelImport(): void {
    importPreview.value = null;
    importPending.value = null;
}

const statusLabel = computed(() => {
    switch (sync.status.value) {
        case 'syncing': return t('account.syncing');
        case 'idle': return t('account.syncIdle');
        case 'error': return t('account.syncError');
        default: return t('account.localOnly');
    }
});

const lastSyncedLabel = computed(() => {
    if (!sync.lastSyncedAt.value) return t('account.neverSynced');
    return `${t('account.lastSynced')}: ${new Date(sync.lastSyncedAt.value).toLocaleString()}`;
});
</script>

<template>
    <div class="flex flex-col gap-8">
        <h1 class="text-2xl font-semibold tracking-tight">{{ t('account.title') }}</h1>

        <!-- Signed in -->
        <section v-if="sync.user.value" class="flex flex-col gap-4 rounded-hana-card border border-hana-soft bg-hana-low p-5">
            <div class="flex items-center justify-between gap-4">
                <div class="min-w-0">
                    <p class="font-medium">{{ sync.user.value.displayName ?? sync.user.value.username }}</p>
                    <p class="text-sm text-hana-soft">@{{ sync.user.value.username }}</p>
                </div>
                <UBadge :color="sync.status.value === 'error' ? 'error' : sync.status.value === 'idle' ? 'success' : 'neutral'" variant="subtle">
                    {{ statusLabel }}
                </UBadge>
            </div>

            <p class="hana-num text-xs text-hana-soft">{{ lastSyncedLabel }}</p>

            <!-- Locked: the session is valid but the data key is gone -->
            <div v-if="sync.locked.value" class="flex flex-col gap-3">
                <p class="text-sm">{{ t('account.unlockNeeded') }}</p>
                <UInput v-model="password" type="password" :placeholder="t('account.password')" @keyup.enter="unlock" />
                <UButton :loading="busy" block @click="unlock">{{ t('account.unlock') }}</UButton>
            </div>

            <div v-else class="flex flex-wrap gap-2">
                <UButton :loading="sync.status.value === 'syncing'" class="flex-1" @click="sync.syncNow()">
                    {{ t('account.syncNow') }}
                </UButton>
                <UButton color="neutral" variant="outline" @click="sync.logout()">{{ t('account.logout') }}</UButton>
            </div>

            <p v-if="sync.lastError.value" class="text-sm text-hana-error">{{ sync.lastError.value }}</p>
        </section>

        <!-- Signed out: one form, two modes -->
        <section v-else class="flex flex-col gap-4 rounded-hana-card border border-hana-soft bg-hana-low p-5">
            <p class="text-sm text-hana-soft">{{ t('account.signedOut') }}</p>
            <UInput v-model="username" :placeholder="t('account.username')" autocomplete="username" />
            <UInput
                v-model="password"
                type="password"
                :placeholder="t('account.password')"
                :autocomplete="mode === 'register' ? 'new-password' : 'current-password'"
                @keyup.enter="submit"
            />
            <UInput v-if="mode === 'register'" v-model="displayName" :placeholder="t('account.displayName')" />
            <UButton :loading="busy" block @click="submit">
                {{ mode === 'register' ? t('account.register') : t('account.signIn') }}
            </UButton>
            <UButton variant="link" block @click="mode = mode === 'signin' ? 'register' : 'signin'">
                {{ mode === 'signin' ? t('account.newHere') : t('account.haveAccount') }}
            </UButton>
        </section>

        <!-- The two capability pages, indexed rather than embedded. -->
        <nav class="flex flex-col divide-y divide-hana-soft rounded-hana-card border border-hana-soft bg-hana-low">
            <NuxtLink to="/keys" class="flex min-h-14 items-center gap-3 px-5 py-3 transition-colors hover:bg-hana-high/50">
                <UIcon name="i-lucide-key-round" class="size-5 shrink-0 text-hana-soft" />
                <div class="min-w-0 flex-1">
                    <p class="text-base">{{ t('keys.title') }}</p>
                    <p class="text-sm text-hana-soft">{{ t('keys.pageHint') }}</p>
                </div>
                <UIcon name="i-lucide-chevron-right" class="size-4 shrink-0 text-hana-soft" />
            </NuxtLink>
            <NuxtLink to="/share" class="flex min-h-14 items-center gap-3 px-5 py-3 transition-colors hover:bg-hana-high/50">
                <UIcon name="i-lucide-link" class="size-5 shrink-0 text-hana-soft" />
                <div class="min-w-0 flex-1">
                    <p class="text-base">{{ t('share.title') }}</p>
                    <p class="text-sm text-hana-soft">{{ t('share.pageHint') }}</p>
                </div>
                <UIcon name="i-lucide-chevron-right" class="size-4 shrink-0 text-hana-soft" />
            </NuxtLink>
        </nav>

        <!-- Data export: always available, signed in or not — the local store is the plaintext source. -->
        <section class="flex flex-wrap items-center justify-between gap-3 rounded-hana-card border border-hana-soft bg-hana-low p-5">
            <p class="text-sm">{{ t('account.exportData') }}</p>
            <div class="flex gap-2">
                <UButton variant="outline" size="sm" @click="exportData('json')">JSON</UButton>
                <UButton variant="outline" size="sm" @click="exportData('csv')">CSV</UButton>
            </div>
        </section>

        <!-- Import: the mirror of export, with the preview step because this
             is the one operation that can flood the database. -->
        <section class="flex flex-col gap-3 rounded-hana-card border border-hana-soft bg-hana-low p-5">
            <div class="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <p class="text-sm">{{ t('account.importData') }}</p>
                    <p class="mt-0.5 text-xs text-hana-muted">{{ t('account.importHint') }}</p>
                </div>
                <input ref="importFileInput" type="file" accept=".json,.csv" class="hidden" @change="onImportFile">
                <UButton variant="outline" size="sm" :disabled="busy" @click="importFileInput?.click()">
                    {{ t('account.importChoose') }}
                </UButton>
            </div>

            <div v-if="importPreview" class="rounded-md border border-hana-soft bg-hana-bg p-3 text-sm">
                <p>
                    {{ t('account.importPreview', {
                        format: importPreview.format,
                        valid: importPreview.validRows,
                        total: importPreview.totalRows,
                    }) }}
                </p>
                <ul v-if="importPreview.problems.length" class="mt-1 list-disc pl-5 text-xs text-hana-muted">
                    <li v-for="(problem, i) in importPreview.problems" :key="i">{{ problem }}</li>
                </ul>
                <p v-if="importPreview.format.startsWith('csv')" class="mt-1 text-xs text-hana-muted">
                    {{ t('account.importCsvDupes') }}
                </p>
                <div class="mt-3 flex gap-2">
                    <UButton size="sm" :disabled="!importPending || busy" @click="confirmImport">
                        {{ t('account.importConfirm') }}
                    </UButton>
                    <UButton size="sm" variant="outline" @click="cancelImport">{{ t('common.cancel') }}</UButton>
                </div>
            </div>
            <p v-if="importResult" class="text-xs text-hana-muted">{{ importResult }}</p>
        </section>

        <!-- Danger zone, signed in only. -->
        <section v-if="sync.user.value" class="flex flex-col gap-3 rounded-hana-card border border-hana-soft bg-hana-low p-5">
            <p class="text-sm font-medium text-hana-error">{{ t('account.dangerZone') }}</p>
            <template v-if="!confirmingDelete">
                <UButton color="error" variant="outline" @click="confirmingDelete = true">
                    {{ t('account.deleteAccount') }}
                </UButton>
            </template>
            <template v-else>
                <p class="text-sm">{{ t('account.deleteConfirm') }}</p>
                <UInput v-model="deletePassword" type="password" :placeholder="t('account.password')" />
                <div class="flex gap-2">
                    <UButton color="error" :loading="busy" @click="deleteAccount">{{ t('account.deleteAccount') }}</UButton>
                    <UButton color="neutral" variant="outline" @click="confirmingDelete = false; deletePassword = ''">
                        {{ t('common.cancel') }}
                    </UButton>
                </div>
            </template>
        </section>

        <UAlert v-if="error" color="error" variant="subtle" :title="error" />

        <p class="max-w-prose text-sm leading-relaxed text-hana-soft">{{ t('account.encryptionNote') }}</p>
    </div>
</template>
