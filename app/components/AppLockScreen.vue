<script setup lang="ts">
/**
 * The lock screen overlay. Rendered above everything when appLock.isLocked()
 * — a full-viewport wall between the data and a casual observer.
 *
 * The forgotten-PIN path is intentionally severe and says so: wipe local
 * data, re-sync from the server. It exists because the PIN verifies nothing
 * of value — the honest recovery for a screen lock is not a backdoor but a
 * reset. Users with no cloud account lose their local data this way, which
 * the confirmation text states in plain language before they can proceed.
 */
const { t } = useI18n();
const emit = defineEmits<{ unlocked: [] }>();

const pin = ref('');
const error = ref(false);
const busy = ref(false);
const confirmingWipe = ref(false);

async function submit(): Promise<void> {
    if (!pin.value) return;
    busy.value = true;
    error.value = false;
    try {
        if (await appLock.verifyPin(pin.value)) {
            appLock.touch(5);
            pin.value = '';
            emit('unlocked');
        } else {
            error.value = true;
            pin.value = '';
        }
    } finally {
        busy.value = false;
    }
}

/** The escape hatch. Deletes every IndexedDB database this origin owns and
    all localStorage, then reloads — the app boots as a fresh install, and a
    synced account re-downloads on next sign-in. This is destruction as a
    feature: there is no other honest recovery from a forgotten screen PIN. */
async function wipeAndReset(): Promise<void> {
    busy.value = true;
    try {
        const dbs = await indexedDB.databases();
        await Promise.all(dbs.map((db) => new Promise<void>((resolve) => {
            if (!db.name) { resolve(); return; }
            const req = indexedDB.deleteDatabase(db.name);
            req.onsuccess = () => resolve();
            req.onerror = () => resolve(); // deletion is best-effort — the reload happens either way
            req.onblocked = () => resolve();
        })));
        localStorage.clear();
        location.reload();
    } finally {
        busy.value = false;
    }
}
</script>

<template>
    <div class="fixed inset-0 z-[100] flex items-center justify-center bg-hana-bg">
        <div class="flex w-full max-w-xs flex-col items-center gap-5 px-6">
            <UIcon name="i-lucide-lock" class="size-8 text-hana-muted" />
            <template v-if="!confirmingWipe">
                <form class="flex w-full flex-col gap-3" @submit.prevent="submit">
                    <input
                        v-model="pin"
                        type="password"
                        inputmode="numeric"
                        autocomplete="off"
                        autofocus
                        :placeholder="t('lock.pinPlaceholder')"
                        class="w-full rounded-md border border-hana-soft bg-hana-low px-3 py-2 text-center text-lg tracking-widest outline-none focus:border-hana-accent"
                    >
                    <p v-if="error" class="text-center text-sm text-red-500">{{ t('lock.wrongPin') }}</p>
                    <UButton type="submit" block :disabled="busy || !pin">{{ t('lock.unlock') }}</UButton>
                </form>
                <button type="button" class="text-xs text-hana-muted underline" @click="confirmingWipe = true">
                    {{ t('lock.forgotPin') }}
                </button>
            </template>
            <template v-else>
                <p class="text-center text-sm leading-relaxed">{{ t('lock.wipeWarning') }}</p>
                <div class="flex w-full flex-col gap-2">
                    <UButton color="error" block :disabled="busy" @click="wipeAndReset">
                        {{ t('lock.wipeConfirm') }}
                    </UButton>
                    <UButton variant="outline" block @click="confirmingWipe = false">
                        {{ t('common.cancel') }}
                    </UButton>
                </div>
            </template>
        </div>
    </div>
</template>
