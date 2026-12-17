<script setup lang="ts">
/**
 * API key management, owner side.
 *
 * The discipline is the share panel's discipline applied to a more powerful
 * credential: the key is minted here, shown here exactly once, and neither
 * the server nor this device keeps it — what persists on both sides is hash,
 * ciphertext, prefix. The owner copies it straight into the client that will
 * use it, and if that copy is lost the answer is a new key, not a recovery.
 *
 * Creation requires the unlocked DEK, because the wrap is the whole point:
 * a key without its wrapped copy authenticates but can never decrypt, and
 * the design document calls that state illegitimate. Locked sessions
 * therefore see the list but not the form — revocation needs no key,
 * creation does.
 */
import { mintApiKeyAndWrap } from '../utils/apiKeyCrypto';

const { t } = useI18n();
const sync = useSync();

interface KeyRow {
    id: string;
    name: string;
    prefix: string;
    scopes: string[];
    expiresAt: number | null;
    lastUsedAt: number | null;
    createdAt: number;
    revoked: boolean;
}

const keys = ref<KeyRow[]>([]);
const creating = ref(false);
const busy = ref(false);
const error = ref<string | null>(null);

const keyName = ref('');
const selectedScopes = ref<string[]>(['read:doses', 'read:labs', 'read:curves', 'read:plans', 'read:settings', 'decrypt', 'mcp']);
const freshKey = ref<string | null>(null);
const copied = ref(false);

/** The scope catalog, in the order the UI presents them. `decrypt` and
    `mcp` are separated deliberately: the honest empty-capability case
    (mcp without decrypt returns ciphertext) is allowed but must be a
    choice, not a default accident. */
const SCOPE_CATALOG = [
    'read:doses', 'read:labs', 'read:curves', 'read:plans', 'read:settings',
    'write:records', 'decrypt', 'mcp', 'export', 'share:manage',
] as const;

const canCreate = computed(() => !!sync.user.value && !sync.locked.value);

async function loadKeys(): Promise<void> {
    if (!sync.user.value) return;
    try {
        const data = await $fetch<{ keys: KeyRow[] }>('/api/keys');
        keys.value = data.keys;
    } catch {
        // Same reasoning as the share list: a failed read is empty-looking
        // but harmless, and revocation of a known key still works by id.
    }
}

function toggleScope(scope: string): void {
    const i = selectedScopes.value.indexOf(scope);
    if (i >= 0) selectedScopes.value.splice(i, 1);
    else selectedScopes.value.push(scope);
}

async function createKey(): Promise<void> {
    error.value = null;
    if (!keyName.value.trim()) {
        error.value = t('keys.nameRequired');
        return;
    }
    busy.value = true;
    try {
        const dek = sync.dek.value;
        if (!dek) throw new Error('unlocked key required');
        const minted = await mintApiKeyAndWrap(dek);
        await $fetch('/api/keys', {
            method: 'POST',
            body: {
                key: minted.key,
                name: keyName.value.trim(),
                scopes: selectedScopes.value,
                wrappedDek: minted.wrappedDek,
                wrapSalt: minted.wrapSalt,
            },
        });
        freshKey.value = minted.key;
        copied.value = false;
        keyName.value = '';
        await loadKeys();
    } catch (err) {
        error.value = err instanceof Error ? err.message : String(err);
    } finally {
        busy.value = false;
    }
}

async function copyKey(): Promise<void> {
    if (!freshKey.value) return;
    await navigator.clipboard.writeText(freshKey.value);
    copied.value = true;
}

async function revoke(id: string): Promise<void> {
    try {
        await $fetch(`/api/keys/${id}`, { method: 'DELETE' });
        await loadKeys();
    } catch (err) {
        error.value = err instanceof Error ? err.message : String(err);
    }
}

watch(() => sync.user.value?.id, () => void loadKeys(), { immediate: true });
</script>

<template>
    <UCard v-if="sync.user.value">
        <div class="space-y-4">
            <div class="flex items-center justify-between">
                <p class="text-sm font-medium">{{ t('keys.title') }}</p>
                <UButton v-if="!creating && canCreate" size="sm" variant="outline" @click="creating = true">
                    {{ t('keys.create') }}
                </UButton>
            </div>

            <template v-if="creating && canCreate">
                <UFormField :label="t('keys.name')">
                    <UInput v-model="keyName" :placeholder="t('keys.namePlaceholder')" class="w-full" />
                </UFormField>
                <div>
                    <p class="mb-1 text-xs text-hana-soft">{{ t('keys.scopes') }}</p>
                    <div class="flex flex-wrap gap-1.5">
                        <button
                            v-for="scope in SCOPE_CATALOG"
                            :key="scope"
                            type="button"
                            class="rounded-hana-control border px-2.5 py-1 hana-num text-xs transition-colors focus-visible:outline-2 focus-visible:outline-hana-signal focus-visible:-outline-offset-2"
                            :class="selectedScopes.includes(scope)
                                ? 'border-hana-signal bg-hana-signal text-hana-surface'
                                : 'border-hana-line bg-elevated text-hana-soft hover:text-hana-ink'"
                            :aria-pressed="selectedScopes.includes(scope)"
                            @click="toggleScope(scope)"
                        >
                            {{ scope }}
                        </button>
                    </div>
                </div>
                <div class="flex gap-2">
                    <UButton :loading="busy" @click="createKey">{{ t('keys.createButton') }}</UButton>
                    <UButton color="neutral" variant="outline" @click="creating = false; freshKey = null">
                        {{ t('common.cancel') }}
                    </UButton>
                </div>
            </template>

            <div v-if="freshKey" class="space-y-2">
                <p class="text-xs text-warning">{{ t('keys.copyHint') }}</p>
                <div class="flex gap-2">
                    <UInput :model-value="freshKey" readonly class="flex-1 font-mono text-xs" />
                    <UButton size="sm" @click="copyKey">{{ copied ? t('share.copied') : t('share.copy') }}</UButton>
                </div>
            </div>

            <div v-if="keys.length">
                <ul class="text-sm divide-y divide-default">
                    <li v-for="k in keys" :key="k.id" class="flex items-center justify-between gap-2 py-1.5">
                        <div class="min-w-0">
                            <p class="truncate text-sm">
                                {{ k.name }}
                                <span class="hana-num text-xs text-hana-soft">{{ k.prefix }}…</span>
                                <span v-if="k.revoked" class="text-xs text-hana-error">{{ t('keys.revoked') }}</span>
                            </p>
                            <p class="truncate text-xs text-hana-soft">
                                {{ k.scopes.join(' ') }}
                                <template v-if="k.lastUsedAt">· {{ t('keys.lastUsed') }} {{ new Date(k.lastUsedAt).toLocaleDateString() }}</template>
                            </p>
                        </div>
                        <UButton
                            v-if="!k.revoked"
                            size="xs"
                            color="error"
                            variant="ghost"
                            @click="revoke(k.id)"
                        >
                            {{ t('share.revoke') }}
                        </UButton>
                    </li>
                </ul>
            </div>

            <p v-if="error" class="text-xs text-hana-error">{{ error }}</p>
        </div>
    </UCard>
</template>
