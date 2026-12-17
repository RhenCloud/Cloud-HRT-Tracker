<script setup lang="ts">
/**
 * Share creation and revocation, owner side.
 *
 * The shape of the flow is the security design made visible: the link is
 * minted here exactly once, shown exactly once, and the server never learns
 * the half of it that decrypts. That is why the copy step is part of
 * creation rather than an action on the list — the list knows only expiry,
 * because expiry is all the server knows.
 */
import { buildSnapshot, sealSnapshot } from '../utils/shareSealing';

const { t } = useI18n();
const { doses, settings } = useRecords();
const sim = useSimulation();
const sync = useSync();

interface ShareRow {
    id: string;
    mode: string | null;
    created_at: number;
    expires_at: number;
    has_password: number;
}

const shares = ref<ShareRow[]>([]);
const creating = ref(false);
const busy = ref(false);
const error = ref<string | null>(null);

const expiryDays = ref(30);
const sharePassword = ref('');
/** The freshly minted link, shown once and never recoverable afterwards. */
const freshLink = ref<string | null>(null);
const copied = ref(false);

// Revocation needs no key — it is a server-side delete. Creation does not
// strictly need one either (the share key is fresh, not the account DEK), so
// the panel is keyed to sign-in alone; the unlock requirement would be a
// hoop with no security content.
const canCreate = computed(() => !!sync.user.value);

async function loadShares(): Promise<void> {
    if (!sync.user.value) return;
    try {
        const data = await $fetch<{ shares: ShareRow[] }>('/api/shares');
        shares.value = data.shares;
    } catch {
        // A list that fails to load is empty-looking but harmless; creation
        // still works. The error surfaces on the next successful read.
    }
}

async function createShare(): Promise<void> {
    error.value = null;
    if (doses.value.length === 0) {
        error.value = t('share.needDoses');
        return;
    }
    busy.value = true;
    try {
        // Sample the curve now: the snapshot is a snapshot precisely because
        // it does not recompute. 30 days back to a day ahead, about 300
        // points — enough resolution to draw the same line at any zoom a
        // reader will use.
        const nowH = Date.now() / 3600000;
        const startH = nowH - 30 * 24;
        const endH = nowH + 24;
        const step = (endH - startH) / 320;
        const timeH: number[] = [];
        const concPGmL: number[] = [];
        for (let h = startH; h <= endH; h += step) {
            const v = sim.e2At(h);
            if (v === null) continue;
            timeH.push(h);
            concPGmL.push(v);
        }
        if (timeH.length === 0) {
            error.value = t('share.needDoses');
            return;
        }

        const snapshot = buildSnapshot(doses.value, { timeH, concPGmL }, settings.value.hrtMode);
        const { envelope, fragmentKey } = await sealSnapshot(snapshot);

        const password = sharePassword.value.trim();
        const res = await $fetch<{ token: string; expiresAt: number }>('/api/shares', {
            method: 'POST',
            body: {
                sealed: envelope,
                ...(password ? { password } : {}),
                expiresInMs: expiryDays.value * 24 * 3600 * 1000,
                mode: settings.value.hrtMode,
            },
        });

        freshLink.value = `${window.location.origin}/share/${res.token}#${fragmentKey}`;
        copied.value = false;
        sharePassword.value = '';
        await loadShares();
    } catch (err) {
        error.value = err instanceof Error ? err.message : String(err);
    } finally {
        busy.value = false;
    }
}

async function copyLink(): Promise<void> {
    if (!freshLink.value) return;
    await navigator.clipboard.writeText(freshLink.value);
    copied.value = true;
}

async function revoke(id: string): Promise<void> {
    try {
        await $fetch(`/api/shares/${id}`, { method: 'DELETE' });
        shares.value = shares.value.filter((s) => s.id !== id);
    } catch (err) {
        error.value = err instanceof Error ? err.message : String(err);
    }
}

watch(() => sync.user.value?.id, () => void loadShares(), { immediate: true });
</script>

<template>
    <UCard v-if="canCreate">
        <div class="space-y-4">
            <div class="flex items-center justify-between">
                <p class="text-sm font-medium">{{ t('share.createTitle') }}</p>
                <UButton v-if="!creating" size="sm" variant="outline" @click="creating = true">
                    {{ t('share.create') }}
                </UButton>
            </div>

            <template v-if="creating">
                <div class="flex flex-wrap items-end gap-3">
                    <UFormField :label="t('share.expiresIn')">
                        <USelect
                            v-model="expiryDays"
                            :items="[
                                { value: 7, label: t('share.days7') },
                                { value: 30, label: t('share.days30') },
                                { value: 90, label: t('share.days90') },
                            ]"
                        />
                    </UFormField>
                    <UFormField :label="t('share.optionalPassword')" class="flex-1 min-w-40">
                        <UInput v-model="sharePassword" type="password" />
                    </UFormField>
                </div>
                <div class="flex gap-2">
                    <UButton :loading="busy" @click="createShare">{{ t('share.createButton') }}</UButton>
                    <UButton color="neutral" variant="outline" @click="creating = false; freshLink = null">
                        {{ t('common.cancel') }}
                    </UButton>
                </div>
            </template>

            <div v-if="freshLink" class="space-y-2">
                <p class="text-xs text-warning">{{ t('share.copyHint') }}</p>
                <div class="flex gap-2">
                    <UInput :model-value="freshLink" readonly class="flex-1 font-mono text-xs" />
                    <UButton size="sm" @click="copyLink">{{ copied ? t('share.copied') : t('share.copy') }}</UButton>
                </div>
            </div>

            <div v-if="shares.length">
                <p class="text-xs text-hana-soft mb-1">{{ t('share.shareList') }}</p>
                <ul class="text-sm divide-y divide-default">
                    <li v-for="s in shares" :key="s.id" class="flex items-center justify-between py-1.5">
                        <span class="hana-num text-xs text-hana-soft">
                            {{ new Date(s.expires_at).toLocaleDateString() }}
                            <span v-if="s.has_password" class="inline-flex items-center gap-1">
                                <UIcon name="i-lucide-lock" class="size-3" aria-hidden="true" />
                                <span class="sr-only">{{ t('share.hasPassword') }}</span>
                            </span>
                        </span>
                        <UButton size="xs" color="error" variant="ghost" @click="revoke(s.id)">
                            {{ t('share.revoke') }}
                        </UButton>
                    </li>
                </ul>
            </div>
        </div>
    </UCard>
</template>
