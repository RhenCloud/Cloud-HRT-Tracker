<script setup lang="ts">
/**
 * The application chrome.
 *
 * Two nav shapes for two physical situations: a labelled sidebar on wide
 * screens (icon + word, so the destination never has to be guessed), a
 * four-slot tab bar on phones — home, history, curves, and a "more" index
 * holding the low-frequency destinations (plans, settings, account). Same
 * information architecture on both; the labels are the point of the sidebar.
 *
 * Depth is a hairline and a lighter fill — no shadows anywhere in this chrome.
 */
const { t } = useI18n();
const route = useRoute();

// Boot the data layer and the reminder tick for as long as the app is open.
// Both are inert on the server render — records guard on import.meta.client
// and the reminder engine only sets its timer in onMounted.
const { plans, doses, settings } = useRecords();
const { syncTicks } = useReminders();

// Push lifecycle housekeeping, all client-only and failure-tolerant:
//   - on start, re-register the service worker (an expired browser
//     subscription gets re-created on next use; the server prunes dead
//     endpoints at the first failed ping),
//   - re-upload the bare trigger times whenever plans or doses change —
//     debounced, because a sync pull can touch dozens of records at once,
//   - listen for the worker's resubscribe plea after a pushsubscriptionchange.
if (import.meta.client) {
    let tickTimer: ReturnType<typeof setTimeout> | null = null;
    watch([plans, doses], () => {
        if (!settings.value.pushEnabled) return;
        if (tickTimer) clearTimeout(tickTimer);
        tickTimer = setTimeout(() => void syncTicks(), 2000);
    }, { deep: false });

    // The service worker cannot read the i18n bundle — it learns the user's
    // language only from this persisted echo. Written on every change
    // because a user who switches languages expects the NEXT notification
    // to follow, not eventually most of them.
    const { locale } = useI18n();
    watch(locale, (v) => {
        void syncBookkeeping.setMeta('locale', v).catch(() => undefined);
    }, { immediate: true });

    onMounted(() => {
        void navigator.serviceWorker?.register('/sw.js').catch(() => undefined);
        navigator.serviceWorker?.addEventListener('message', (event) => {
            if ((event.data as { type?: string })?.type === 'hana-resubscribe' && settings.value.pushEnabled) {
                void usePush().subscribe();
            }
        });

        // Second-device reconciliation: pushEnabled syncs across devices,
        // but the actual browser subscription does not and cannot — it is
        // a property of THIS browser. A device that pulled pushEnabled=true
        // from another device's settings must still subscribe itself.
        // Silent subscription is only possible when the notification
        // permission is already granted; a 'default' device surfaces the
        // toggle on its settings page instead, because an unprompted
        // permission dialog is exactly what browsers punish.
        if (settings.value.pushEnabled && 'Notification' in window
            && Notification.permission === 'granted') {
            void usePush().isSubscribed().then((yes) => {
                if (!yes) void usePush().subscribe();
            });
        }
    });
}

const primaryTabs = computed(() => [
    { to: '/', label: t('nav.home'), icon: 'i-lucide-home' },
    { to: '/history', label: t('nav.history'), icon: 'i-lucide-clock' },
    { to: '/curves', label: t('nav.curves'), icon: 'i-lucide-line-chart' },
    { to: '/plans', label: t('nav.plans'), icon: 'i-lucide-calendar-check' },
]);

const secondaryTabs = computed(() => [
    { to: '/settings', label: t('nav.settings'), icon: 'i-lucide-settings' },
    { to: '/account', label: t('nav.account'), icon: 'i-lucide-user-round' },
]);

const mobileTabs = computed(() => [
    { to: '/', label: t('nav.home'), icon: 'i-lucide-home' },
    { to: '/history', label: t('nav.history'), icon: 'i-lucide-clock' },
    { to: '/curves', label: t('nav.curves'), icon: 'i-lucide-line-chart' },
    { to: '/more', label: t('nav.more'), icon: 'i-lucide-ellipsis' },
]);

const isActive = (to: string) =>
    to === '/' ? route.path === '/' : route.path.startsWith(to);

/* — App lock: a screen-privacy boundary, wired here because the lock
     covers the whole app, not any one page. See utils/appLock.ts for what
     this does and — more importantly — does not protect. — */
const locked = ref(false);

if (import.meta.client) {
    const LOCK_TIMEOUT_MINUTES = 5;

    const refreshLockState = () => {
        try {
            locked.value = appLock.isEnabled() && appLock.isLocked();
        } catch {
            locked.value = false; // corrupted localStorage must never lock the user OUT
        }
    };

    onMounted(() => {
        refreshLockState();
        if (!appLock.isEnabled()) return;

        // Activity arms the timer; the deadline lives in localStorage so a
        // reload does not reset the clock — a lock that forgets itself on
        // refresh is not a lock.
        const arm = () => {
            if (!locked.value) appLock.touch(LOCK_TIMEOUT_MINUTES);
        };
        for (const eventName of ['pointerdown', 'keydown'] as const) {
            window.addEventListener(eventName, arm, { passive: true });
        }

        // Re-check on a slow tick and on visibility return — the deadline is
        // wall-clock, so a laptop closed for an hour is locked when reopened.
        const interval = setInterval(refreshLockState, 10000);
        document.addEventListener('visibilitychange', refreshLockState);
        onBeforeUnmount(() => clearInterval(interval));
    });
}
</script>

<template>
    <div class="min-h-dvh bg-hana-surface text-hana-ink">
        <a
            href="#main"
            class="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-hana-control focus:bg-hana-high focus:px-3 focus:py-2 focus:text-sm"
        >{{ t('nav.skip') }}</a>

        <!-- Wide screens: the labelled sidebar. -->
        <nav
            class="fixed inset-y-0 left-0 hidden w-56 flex-col border-r border-hana-soft bg-hana-low px-3 py-4 md:flex"
            aria-label="Primary"
        >
            <NuxtLink to="/" class="mb-6 flex items-center gap-2 px-2">
                <HanaMark class="size-6 text-hana-signal" />
                <span class="font-mono text-sm font-medium tracking-tight">Hana</span>
            </NuxtLink>

            <div class="flex flex-col gap-0.5">
                <NuxtLink
                    v-for="tab in primaryTabs"
                    :key="tab.to"
                    :to="tab.to"
                    class="flex min-h-10 items-center gap-2.5 rounded-hana-control px-2.5 text-sm transition-colors"
                    :class="isActive(tab.to)
                        ? 'bg-hana-high font-medium text-hana-ink'
                        : 'text-hana-soft hover:bg-hana-high/60 hover:text-hana-ink'"
                >
                    <UIcon :name="tab.icon" class="size-4 shrink-0" />
                    <span>{{ tab.label }}</span>
                </NuxtLink>
            </div>

            <div class="mt-auto flex flex-col gap-0.5 border-t border-hana-soft pt-3">
                <NuxtLink
                    v-for="tab in secondaryTabs"
                    :key="tab.to"
                    :to="tab.to"
                    class="flex min-h-10 items-center gap-2.5 rounded-hana-control px-2.5 text-sm transition-colors"
                    :class="isActive(tab.to)
                        ? 'bg-hana-high font-medium text-hana-ink'
                        : 'text-hana-soft hover:bg-hana-high/60 hover:text-hana-ink'"
                >
                    <UIcon :name="tab.icon" class="size-4 shrink-0" />
                    <span>{{ tab.label }}</span>
                </NuxtLink>
            </div>
        </nav>

        <!-- Content column: offset by the sidebar on wide screens, padded for
             the tab bar on narrow ones. 56rem = 896px: wide enough for the
             curve to be the product, narrow enough that body copy stays in
             the 45–75 character band. -->
        <main id="main" class="pb-24 md:pb-0 md:pl-56">
            <div class="mx-auto max-w-[56rem] px-4 py-6 md:px-8 md:py-10">
                <slot />
            </div>
        </main>

        <!-- Narrow screens: the tab bar. Four destinations, 44px+ targets. -->
        <nav
            class="fixed inset-x-0 bottom-0 flex border-t border-hana-soft bg-hana-low pb-[env(safe-area-inset-bottom)] md:hidden"
            aria-label="Primary"
        >
            <NuxtLink
                v-for="tab in mobileTabs"
                :key="tab.to"
                :to="tab.to"
                class="flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-xs"
                :class="isActive(tab.to) ? 'text-hana-ink' : 'text-hana-soft'"
            >
                <UIcon :name="tab.icon" class="size-5" />
                <span>{{ tab.label }}</span>
            </NuxtLink>
        </nav>
        <AppLockScreen v-if="locked" @unlocked="locked = false" />
    </div>
</template>
