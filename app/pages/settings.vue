<script setup lang="ts">
/**
 * Settings: language, appearance, body weight (the simulation input), and
 * the honest statement about what the account does and does not protect.
 * There is no account UI here yet — sync lands in Phase 3 — so this page
 * carries the privacy facts the README states, in the place a user would
 * look for them.
 */
const { t, locale, setLocale } = useI18n();
const colorMode = useColorMode();
const { settings, saveSettings } = useRecords();

const languageOptions = [
    { value: 'zh-CN', label: '简体中文' },
    { value: 'en', label: 'English' },
];

const language = computed({
    get: () => locale.value,
    set: (v: string) => { void setLocale(v as 'zh-CN' | 'en'); },
});

const themeOptions = computed(() => [
    { value: 'dark', label: t('settings.themes.dark') },
    { value: 'light', label: t('settings.themes.light') },
    { value: 'system', label: t('settings.themes.system') },
]);

const theme = computed({
    get: () => colorMode.preference,
    set: (v: string) => { colorMode.preference = v; },
});

const weight = ref<number | null>(null);
watch(settings, (s) => {
    if (weight.value === null) weight.value = s.bodyWeightKG;
}, { immediate: true });

async function commitWeight(): Promise<void> {
    if (weight.value === null || weight.value === settings.value.bodyWeightKG) return;
    // The engine needs a plausible weight; an implausible one must not
    // silently replace a good one — it would poison every curve.
    if (!Number.isFinite(weight.value) || weight.value < 25 || weight.value > 300) return;
    await saveSettings({ bodyWeightKG: weight.value });
}

const hrtModeOptions = computed(() => [
    { value: 'transfem', label: t('settings.modes.transfem') },
    { value: 'transmasc', label: t('settings.modes.transmasc') },
]);

const hrtMode = computed({
    get: () => settings.value.hrtMode,
    set: (v: 'transfem' | 'transmasc') => { void saveSettings({ hrtMode: v }); },
});

/* — Server-tickle push reminders —
   The toggle is deliberately honest about the trade before anyone flips it:
   enabling push means the server learns THAT you have reminders and WHEN
   they fire (never what they are for). That metadata is the irreducible
   price of notifications when the app is closed, and the user is the only
   one who can decide it is worth paying. */
const { supported: pushSupported, subscribe, unsubscribe } = usePush();
const pushBusy = ref(false);

const pushEnabled = computed({
    get: () => settings.value.pushEnabled,
    set: (v: boolean) => {
        void (async () => {
            pushBusy.value = true;
            try {
                if (v) {
                    // Notification.permission is the browser-level gate; push
                    // without it is a subscription that can never surface.
                    if ('Notification' in window && Notification.permission === 'default') {
                        await Notification.requestPermission();
                    }
                    const ok = await subscribe();
                    if (!ok) return; // leave the toggle off — subscribing failed
                    await saveSettings({ pushEnabled: true });
                } else {
                    await unsubscribe();
                    await saveSettings({ pushEnabled: false });
                }
            } finally {
                pushBusy.value = false;
            }
        })();
    },
});

/* — App lock —
   Honest about its ceiling in the help text: this is a screen-privacy
   boundary against casual physical access, NOT encryption. The PIN hash
   is local-only and never syncs, because the lock is a property of this
   physical device, not of the user's intent across devices. */
const lockEnabled = ref(false);
const lockPin = ref('');
const lockPinConfirm = ref('');
const lockError = ref<string | null>(null);
const lockBusy = ref(false);

onMounted(() => {
    lockEnabled.value = appLock.isEnabled();
});

async function enableLock(): Promise<void> {
    lockError.value = null;
    if (lockPin.value.length < 4) {
        lockError.value = t('settings.lockTooShort');
        return;
    }
    if (lockPin.value !== lockPinConfirm.value) {
        lockError.value = t('settings.lockMismatch');
        return;
    }
    lockBusy.value = true;
    try {
        await appLock.setPin(lockPin.value);
        appLock.touch(5); // the owner just set it — they are not an intruder
        lockEnabled.value = true;
        lockPin.value = '';
        lockPinConfirm.value = '';
    } finally {
        lockBusy.value = false;
    }
}

async function disableLock(): Promise<void> {
    lockError.value = null;
    // Disabling requires the PIN — otherwise anyone holding the unlocked
    // device could simply turn the lock off, which would make it decoration.
    if (!(await appLock.verifyPin(lockPin.value))) {
        lockError.value = t('lock.wrongPin');
        return;
    }
    appLock.disable();
    lockEnabled.value = false;
    lockPin.value = '';
}
</script>

<template>
    <div class="flex flex-col gap-8">
        <h1 class="text-2xl font-semibold tracking-tight">{{ t('settings.title') }}</h1>

        <section class="flex flex-col gap-4 rounded-hana-card border border-hana-soft bg-hana-low p-5">
            <h2 class="text-sm font-medium text-hana-soft">{{ t('settings.appearance') }}</h2>
            <UFormField :label="t('settings.language')">
                <USelect v-model="language" :items="languageOptions" value-key="value" class="w-full max-w-60" />
            </UFormField>
            <UFormField :label="t('settings.theme')">
                <USelect v-model="theme" :items="themeOptions" value-key="value" class="w-full max-w-60" />
            </UFormField>
        </section>

        <section class="flex flex-col gap-4 rounded-hana-card border border-hana-soft bg-hana-low p-5">
            <h2 class="text-sm font-medium text-hana-soft">{{ t('settings.body') }}</h2>
            <UFormField :label="t('settings.weight')" :help="t('settings.weightHint')">
                <UInput
                    v-model.number="weight"
                    type="number"
                    min="25"
                    max="300"
                    step="0.5"
                    class="w-full max-w-60"
                    @blur="commitWeight"
                    @keydown.enter="commitWeight"
                />
            </UFormField>
            <UFormField :label="t('settings.hrtMode')">
                <USelect v-model="hrtMode" :items="hrtModeOptions" value-key="value" class="w-full max-w-60" />
            </UFormField>
            <UFormField v-if="pushSupported" :label="t('settings.push')" :help="t('settings.pushHint')">
                <USwitch v-model="pushEnabled" :disabled="pushBusy" />
            </UFormField>
        </section>

        <section class="flex flex-col gap-3 rounded-hana-card border border-hana-soft bg-hana-low p-5">
            <h2 class="text-sm font-medium text-hana-soft">{{ t('settings.lock') }}</h2>
            <p class="text-xs leading-relaxed text-hana-muted">{{ t('settings.lockHint') }}</p>

            <template v-if="!lockEnabled">
                <UFormField :label="t('settings.lockNewPin')">
                    <input v-model="lockPin" type="password" inputmode="numeric" autocomplete="off"
                        class="w-full max-w-48 rounded-md border border-hana-soft bg-hana-bg px-3 py-1.5 text-sm">
                </UFormField>
                <UFormField :label="t('settings.lockConfirmPin')">
                    <input v-model="lockPinConfirm" type="password" inputmode="numeric" autocomplete="off"
                        class="w-full max-w-48 rounded-md border border-hana-soft bg-hana-bg px-3 py-1.5 text-sm">
                </UFormField>
                <div>
                    <UButton size="sm" :disabled="lockBusy || !lockPin" @click="enableLock">
                        {{ t('settings.lockEnable') }}
                    </UButton>
                </div>
            </template>
            <template v-else>
                <p class="text-sm">{{ t('settings.lockOn') }}</p>
                <UFormField :label="t('settings.lockPinToDisable')">
                    <input v-model="lockPin" type="password" inputmode="numeric" autocomplete="off"
                        class="w-full max-w-48 rounded-md border border-hana-soft bg-hana-bg px-3 py-1.5 text-sm">
                </UFormField>
                <div>
                    <UButton size="sm" variant="outline" :disabled="lockBusy || !lockPin" @click="disableLock">
                        {{ t('settings.lockDisable') }}
                    </UButton>
                </div>
            </template>
            <p v-if="lockError" class="text-xs text-red-500">{{ lockError }}</p>
        </section>

        <section class="flex flex-col gap-2 rounded-hana-card border border-hana-soft bg-hana-low p-5">
            <h2 class="text-sm font-medium text-hana-soft">{{ t('settings.privacy') }}</h2>
            <p class="text-sm leading-relaxed text-hana-soft">
                {{ t('settings.privacyText') }}
            </p>
        </section>
    </div>
</template>
