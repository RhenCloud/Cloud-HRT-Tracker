/**
 * The reminder engine. A web page cannot wake itself, so unlike the legacy
 * native app's alarms this is a 60-second tick that runs while the app is
 * open — the honest scope of what a browser tab can promise. When a dose
 * becomes due, the engine asks the OS to say so: a Notification where
 * permission exists, and nothing otherwise. The badge state on the home and
 * plans pages is the always-available fallback, which is why no silent
 * failure here is dangerous.
 */

import { planStatus } from '../domain/planSchedule';

export function useReminders() {
    const { plans, doses, settings } = useRecords();
    const { t } = useI18n();

    /** Instants already notified this session — a dose due at 09:00 must not
        re-notify every minute of its grace window. */
    const notified = new Set<string>();
    let timer: ReturnType<typeof setInterval> | null = null;

    async function ensurePermission(): Promise<boolean> {
        if (!('Notification' in window)) return false;
        if (Notification.permission === 'granted') return true;
        if (Notification.permission === 'denied') return false;
        return (await Notification.requestPermission()) === 'granted';
    }

    function check(): void {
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
            const key = `${plan.id}:${status.instant}`;
            if (notified.has(key)) continue;
            notified.add(key);
            const name = plan.payload.alias || plan.payload.dose;
            const body = status.status === 'overdue'
                ? t('reminders.overdueBody', { name })
                : t('reminders.dueBody', { name });
            new Notification(t('reminders.title'), { body, tag: key });
        }
    }

    onMounted(async () => {
        await ensurePermission();
        check();
        timer = setInterval(check, 60000);
    });
    onUnmounted(() => {
        if (timer) clearInterval(timer);
    });

    return { check };
}
