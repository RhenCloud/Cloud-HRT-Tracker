<script setup lang="ts">
/**
 * API keys, owner side — its own page now, because it answers one question
 * ("what can act on my account's behalf") rather than crowding the account
 * paper with four unrelated subjects.
 */
import { ApiKeyPanel } from '#components';

const { t } = useI18n();
useHead({ title: t('keys.title') });
</script>

<template>
    <div class="flex flex-col gap-8">
        <div class="flex flex-col gap-2">
            <h1 class="text-2xl font-semibold tracking-tight">{{ t('keys.title') }}</h1>
            <p class="max-w-prose text-sm text-hana-soft">{{ t('keys.pageHint') }}</p>
        </div>
        <ApiKeyPanel />
    </div>
</template>
