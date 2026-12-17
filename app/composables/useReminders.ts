/**
 * The reminder engine. Two delivery paths share one deduplication ledger:
 *
 *   - the 60-second tick here in the open tab, and
 *   - the service worker reacting to a server tickle when the app is closed.
 *
 * Both write `notified:<planId>:<instant>` into the syncMeta store before
 * raising the OS notification, because the ledger is the only thing keeping
 * a dose due at 09:00 from notifying twice — once per path — or every minute
 * of its grace window. The key carries the instant, so the NEXT owed instant
 * of the same plan is a fresh notification, which is exactly right.
 *
 * The tick is still a web page that cannot wake itself: the in-tab engine is
 * the fallback, the push path is the always-on one, and the plans-page badge
 * is the fallback beneath both.
 */

import { planStatus, dueInstantsIn } from '../domain/planSchedule';
import { syncBookkeeping } from '../utils/db';

/** Upcoming trigger instants across all enabled plans, within the horizon the
    server accepts (14 days, 20 entries — mirrored here so the client and the
    server never disagree about what got dropped). */
export function computeUpcomingTicks(
    plans: Array<{ id: string; payload: import('../domain/records').PlanPayload }>,
    tz: string,
    nowMs: number,
): number[] {
    const horizonMs = 14 * 86400000;
    const all: number[] = [];
    for (const plan of plans) {
        if (!plan.payload.enabled) continue;
        for (const instant of dueInstantsIn(plan.payload, tz, nowMs, nowMs + horizonMs)) {
            if (!all.includes(instant)) all.push(instant);
        }
    }
    all.sort((a, b) => a - b);
    return all.slice(0, 20);
}

export function useReminders() {
    const { plans, doses, settings } = useRecords();
    const { t } = useI18n();

    let timer: ReturnType<typeof setInterval> | null = null;

    async function ensurePermission(): Promise<boolean> {
        if (!('Notification' in window)) return false;
        if (Notification.permission === 'granted') return true;
        if (Notification.permission === 'denied') return false;
        return (await Notification.requestPermission()) === 'granted';
    }

    async function check(): Promise<void> {
        if (!('Notification' in window) || Notification.permission !== 'granted') return;
        const nowMs = Date.now();
        for (const plan of plans.value) {
            const relevant = doses.value
                .filter((d) =>
                    d.payload.ester === plan.payload.ester
                    && (!plan.payload.route || d.payload.route === plan.payload.route))
                .map((d) => d.payload.timeH * 3600000);
            const status = planStatus({ id: plan.id, ...plan.payload }, settings.value.timezone, relevant, nowMs);
            if (!status || status.status === 'upcoming') continue;
            const key = `notified:${plan.id}:${status.instant}`;
            // The ledger is shared with the service worker — checking it is
            // what stops a push ping for a dose the open tab already raised.
            if (await syncBookkeeping.getMeta(key) !== null) continue;
            await syncBookkeeping.setMeta(key, nowMs);
            const name = plan.payload.alias || plan.payload.dose;
            const body = status.status === 'overdue'
                ? t('reminders.overdueBody', { name })
                : t('reminders.dueBody', { name });
            new Notification(t('reminders.title'), { body, tag: key });
        }
    }

    /**
     * Recompute future trigger instants and upload them — bare timestamps,
     * never what they are for. Called when plans or doses change, and on
     * start. Failure is silent by design: the in-tab tick is the fallback,
     * and a retry happens on the next change anyway.
     */
    async function syncTicks(): Promise<void> {
        if (!settings.value.pushEnabled) return;
        try {
            const ticks = computeUpcomingTicks(
                plans.value.map((p) => ({ id: p.id, payload: p.payload })),
                settings.value.timezone,
                Date.now(),
            );
            await $fetch('/api/push/ticks', { method: 'PUT', body: { ticks } });
        } catch {
            // Offline or logged out — the server list simply goes stale until
            // the next successful sync. Stale ticks ping a device whose local
            // engine re-validates before notifying, so staleness is benign.
        }
    }

    onMounted(async () => {
        await ensurePermission();
        void check();
        void syncTicks();
        timer = setInterval(() => void check(), 60000);
    });
    onUnmounted(() => {
        if (timer) clearInterval(timer);
    });

    return { check, syncTicks };
}
