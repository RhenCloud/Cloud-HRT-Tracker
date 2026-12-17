<script setup lang="ts">
/**
 * The public share viewer — the one page in the app for someone without an
 * account.
 *
 * The key never touches the server: it lives in the URL fragment, which the
 * browser does not transmit, so the sequence is fetch ciphertext by token,
 * decrypt with the fragment, render. A missing or wrong key and a tampered
 * ciphertext are the same GCM failure, and that indistinguishability is the
 * design — nothing on this page can tell the difference either.
 */
import type { LabRecord } from '../../domain/records';
import type { CurvePoint } from '../../domain/candles';
import { openSnapshot, type SealedEnvelope, type ShareSnapshot } from '../../utils/shareSealing';

definePageMeta({ layout: false });

const { t, locale } = useI18n();
const route = useRoute();
const token = computed(() => String(route.params.token ?? ''));

const state = ref<'loading' | 'password' | 'ready' | 'error' | 'gone'>('loading');
const errorMessage = ref('');
const snapshot = ref<ShareSnapshot | null>(null);
const expiresAt = ref(0);
const password = ref('');
const wrongPassword = ref(false);
const busy = ref(false);

const fragmentKey = ref('');

async function load(withPassword?: string): Promise<void> {
    busy.value = true;
    wrongPassword.value = false;
    try {
        const query = withPassword ? `?password=${encodeURIComponent(withPassword)}` : '';
        const data = await $fetch<{
            sealed: SealedEnvelope;
            mode: string | null;
            expiresAt: number;
        }>(`/api/shared/${encodeURIComponent(token.value)}${query}`);
        const key = fragmentKey.value;
        if (!key) {
            state.value = 'error';
            errorMessage.value = t('share.missingKey');
            return;
        }
        snapshot.value = await openSnapshot(data.sealed, key);
        expiresAt.value = data.expiresAt;
        state.value = 'ready';
    } catch (err: unknown) {
        const status = (err as { statusCode?: number; response?: { status?: number } }).statusCode
            ?? (err as { response?: { status?: number } }).response?.status;
        if (status === 401) {
            state.value = 'password';
            if (withPassword) wrongPassword.value = true;
        } else if (status === 404) {
            state.value = 'gone';
        } else {
            state.value = 'error';
            errorMessage.value = err instanceof Error ? err.message : String(err);
        }
    } finally {
        busy.value = false;
    }
}

onMounted(() => {
    // location.hash rather than the router: the router never sees the
    // fragment either, and reading it directly keeps that explicit.
    fragmentKey.value = window.location.hash.replace(/^#/, '');
    void load();
});

function submitPassword(): void {
    void load(password.value);
}

/** The decrypted curve, resampled into chart points. */
const points = computed<CurvePoint[]>(() => {
    const snap = snapshot.value;
    if (!snap) return [];
    const out: CurvePoint[] = [];
    for (let i = 0; i < snap.curve.timeH.length; i++) {
        // CurvePoint is {t, v}: the domain's minimal pair, not the engine's
        // named fields — the chart consumes either engine indifferently.
        out.push({ t: snap.curve.timeH[i]!, v: snap.curve.concPGmL[i]! });
    }
    return out;
});

const noLabs: LabRecord[] = [];
const expiryText = computed(() =>
    expiresAt.value ? new Date(expiresAt.value).toLocaleString(locale.value) : '',
);
</script>

<template>
    <div class="min-h-dvh bg-hana-surface text-hana-ink">
        <div class="mx-auto max-w-2xl px-4 py-8 space-y-6">
            <div class="flex items-baseline justify-between">
                <h1 class="text-xl font-semibold">{{ t('share.title') }}</h1>
                <span class="text-xs text-hana-soft">Hana Tracker</span>
            </div>

            <p v-if="state === 'loading'" class="text-hana-soft">{{ t('share.loading') }}</p>

            <UCard v-else-if="state === 'password'">
                <div class="space-y-3">
                    <p class="text-sm">{{ t('share.passwordPrompt') }}</p>
                    <UInput
                        v-model="password"
                        type="password"
                        :placeholder="t('share.password')"
                        @keyup.enter="submitPassword"
                    />
                    <UAlert v-if="wrongPassword" color="error" variant="subtle" :title="t('share.wrongPassword')" />
                    <UButton :loading="busy" @click="submitPassword">{{ t('share.open') }}</UButton>
                </div>
            </UCard>

            <template v-else-if="state === 'ready' && snapshot">
                <UAlert
                    color="neutral"
                    variant="subtle"
                    :title="t('share.disclaimer')"
                />
                <div class="h-72">
                    <PkChart
                        v-if="points.length"
                        :points="points"
                        :labs="noLabs"
                        mode="line"
                        :candle-interval-h="24"
                        :tz="snapshot.timezone"
                    />
                </div>
                <UCard>
                    <p class="text-sm font-medium mb-2">{{ t('share.doseList') }}</p>
                    <ul class="text-sm space-y-1">
                        <li v-for="(e, i) in snapshot.events" :key="i" class="flex justify-between">
                            <span>{{ t(`dose.esters.${e.ester}`, e.ester) }} {{ e.doseMG }} mg · {{ t(`dose.routes.${e.route}`, e.route) }}</span>
                            <span class="hana-num text-hana-soft">{{ new Date(e.timeH * 3600000).toLocaleString(locale) }}</span>
                        </li>
                    </ul>
                </UCard>
                <p class="text-xs text-hana-soft">{{ t('share.expiresAt', { time: expiryText }) }}</p>
            </template>

            <UAlert v-else-if="state === 'gone'" color="warning" variant="subtle" :title="t('share.gone')" />
            <UAlert v-else color="error" variant="subtle" :title="errorMessage || t('share.error')" />
        </div>
    </div>
</template>
