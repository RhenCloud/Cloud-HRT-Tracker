<!--
  The account page: sign in, register, unlock, sync. One page rather than a
  login/register split because the two forms share every field but one, and
  the honest unit of account state is "can this device sync yet" — signed out,
  signed in but locked, or ready.
-->
<script setup lang="ts">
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
    <div class="mx-auto max-w-md space-y-6 p-4">
        <h1 class="text-2xl font-semibold">{{ t('account.title') }}</h1>

        <!-- Signed in -->
        <UCard v-if="sync.user.value">
            <div class="space-y-4">
                <div class="flex items-center justify-between">
                    <div>
                        <p class="font-medium">{{ sync.user.value.displayName ?? sync.user.value.username }}</p>
                        <p class="text-sm text-muted">@{{ sync.user.value.username }}</p>
                    </div>
                    <UBadge :color="sync.status.value === 'error' ? 'error' : sync.status.value === 'idle' ? 'success' : 'neutral'" variant="subtle">
                        {{ statusLabel }}
                    </UBadge>
                </div>

                <p class="text-xs text-muted">{{ lastSyncedLabel }}</p>

                <!-- Locked: the session is valid but the data key is gone -->
                <div v-if="sync.locked.value" class="space-y-3">
                    <p class="text-sm">{{ t('account.unlockNeeded') }}</p>
                    <UInput v-model="password" type="password" :placeholder="t('account.password')" @keyup.enter="unlock" />
                    <UButton :loading="busy" block @click="unlock">{{ t('account.unlock') }}</UButton>
                </div>

                <div v-else class="flex gap-2">
                    <UButton :loading="sync.status.value === 'syncing'" class="flex-1" @click="sync.syncNow()">
                        {{ t('account.syncNow') }}
                    </UButton>
                    <UButton color="neutral" variant="outline" @click="sync.logout()">{{ t('account.logout') }}</UButton>
                </div>

                <p v-if="sync.lastError.value" class="text-sm text-error">{{ sync.lastError.value }}</p>
            </div>
        </UCard>

        <!-- Signed out: one form, two modes -->
        <UCard v-else>
            <div class="space-y-4">
                <p class="text-sm text-muted">{{ t('account.signedOut') }}</p>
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
            </div>
        </UCard>

        <UAlert v-if="error" color="error" variant="subtle" :title="error" />

        <p class="text-xs leading-relaxed text-muted">{{ t('account.encryptionNote') }}</p>
    </div>
</template>
