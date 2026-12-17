<script setup lang="ts">
/**
 * The mobile-only index of low-frequency destinations. The four tabs on a
 * phone are the things you touch daily; plans, settings and account live
 * here so the tab bar can stay legible at 375px.
 */
const { t } = useI18n();

useHead({ title: t('nav.more') });

const items = computed(() => [
    { to: '/plans', label: t('nav.plans'), icon: 'i-lucide-calendar-check', hint: t('more.plansHint') },
    { to: '/settings', label: t('nav.settings'), icon: 'i-lucide-settings', hint: t('more.settingsHint') },
    { to: '/account', label: t('nav.account'), icon: 'i-lucide-user-round', hint: t('more.accountHint') },
]);
</script>

<template>
    <div class="flex flex-col gap-8 md:hidden">
        <h1 class="text-2xl font-semibold tracking-tight">{{ t('nav.more') }}</h1>

        <nav class="flex flex-col divide-y divide-hana-soft" :aria-label="t('nav.more')">
            <NuxtLink
                v-for="item in items"
                :key="item.to"
                :to="item.to"
                class="flex min-h-14 items-center gap-3 py-3 transition-colors hover:bg-hana-high/50"
            >
                <UIcon :name="item.icon" class="size-5 shrink-0 text-hana-soft" />
                <div class="min-w-0 flex-1">
                    <p class="text-base">{{ item.label }}</p>
                    <p class="text-sm text-hana-soft">{{ item.hint }}</p>
                </div>
                <UIcon name="i-lucide-chevron-right" class="size-4 shrink-0 text-hana-soft" />
            </NuxtLink>
        </nav>
    </div>
</template>
