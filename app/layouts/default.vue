<script setup lang="ts">
/**
 * The application chrome.
 *
 * HRT tracking is a phone-in-pocket activity, so the layout is mobile-first:
 * a bottom tab bar on narrow screens, a slim rail on wide ones — same five
 * destinations, same order, because the model in the user's head should not
 * depend on the device in their hand. Depth is a hairline and a lighter fill,
 * per the design tokens; there are no shadows anywhere in this chrome.
 */
const { t } = useI18n();
const route = useRoute();

// Boot the data layer and the reminder tick for as long as the app is open.
// Both are inert on the server render — records guard on import.meta.client
// and the reminder engine only sets its timer in onMounted.
useRecords();
useReminders();

const tabs = computed(() => [
    { to: '/', label: t('nav.home'), icon: 'i-lucide-home' },
    { to: '/history', label: t('nav.history'), icon: 'i-lucide-clock' },
    { to: '/curves', label: t('nav.curves'), icon: 'i-lucide-line-chart' },
    { to: '/plans', label: t('nav.plans'), icon: 'i-lucide-calendar-check' },
    { to: '/settings', label: t('nav.settings'), icon: 'i-lucide-settings' },
    { to: '/account', label: t('nav.account'), icon: 'i-lucide-user-round' },
]);

const isActive = (to: string) =>
    to === '/' ? route.path === '/' : route.path.startsWith(to);
</script>

<template>
    <div class="min-h-dvh bg-hana-surface text-hana-ink">
        <!-- Wide screens: the rail. -->
        <nav
            class="fixed inset-y-0 left-0 hidden w-16 flex-col items-center gap-1 border-r border-hana-soft bg-hana-low py-4 md:flex"
            aria-label="Primary"
        >
            <img src="~/assets/brand/hana-vial.svg" :alt="t('app.name')" class="mb-4 size-8" >
            <NuxtLink
                v-for="tab in tabs"
                :key="tab.to"
                :to="tab.to"
                class="flex size-11 items-center justify-center rounded-full transition-colors"
                :class="isActive(tab.to)
                    ? 'bg-hana-high text-hana-ink'
                    : 'text-hana-soft hover:bg-hana-high/60'"
                :aria-label="tab.label"
                :title="tab.label"
            >
                <UIcon :name="tab.icon" class="size-5" />
            </NuxtLink>
        </nav>

        <!-- Content column: offset by the rail on wide screens, padded for the
             tab bar on narrow ones. -->
        <main class="pb-20 md:pb-0 md:pl-16">
            <div class="mx-auto max-w-2xl px-4 py-6">
                <slot />
            </div>
        </main>

        <!-- Narrow screens: the tab bar. -->
        <nav
            class="fixed inset-x-0 bottom-0 flex border-t border-hana-soft bg-hana-low md:hidden"
            aria-label="Primary"
        >
            <NuxtLink
                v-for="tab in tabs"
                :key="tab.to"
                :to="tab.to"
                class="flex flex-1 flex-col items-center gap-0.5 py-2 text-[11px]"
                :class="isActive(tab.to) ? 'text-hana-ink' : 'text-hana-soft'"
            >
                <UIcon :name="tab.icon" class="size-5" />
                <span>{{ tab.label }}</span>
            </NuxtLink>
        </nav>
    </div>
</template>
