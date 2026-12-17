<script setup lang="ts">
/**
 * Share links, owner side. The link is minted, shown once, and never
 * recoverable — the page says so before the button, not after.
 */
import { SharePanel } from '#components';

const { t } = useI18n();
useHead({ title: t('share.title') });
</script>

<template>
    <div class="flex flex-col gap-8">
        <div class="flex flex-col gap-2">
            <h1 class="text-2xl font-semibold tracking-tight">{{ t('share.title') }}</h1>
            <p class="max-w-prose text-sm text-hana-soft">{{ t('share.pageHint') }}</p>
        </div>
        <SharePanel />
    </div>
</template>
