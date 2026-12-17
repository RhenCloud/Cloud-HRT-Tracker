/**
 * Plan scheduling — pure functions turning a plan's cadence into concrete due
 * instants. The legacy implementation of this logic had a dozen timezone edge
 * cases spread across files; here it is one module with one job, testable in
 * isolation because everything it needs arrives as arguments.
 *
 * Cadence semantics (from the legacy app, which users' expectations are set by):
 *
 *   - 'times': doses at firstHour:firstMinute plus each doseTimes entry, every
 *     local day.
 *   - 'hours': a dose every intervalHours around the clock, anchored at
 *     firstHour:firstMinute of the anchor date (or today when absent).
 *   - 'days': one dose every everyDays local days at firstHour:firstMinute,
 *     anchored at anchorDate — without an anchor, "every 3 days" has no phase
 *     and the plan cannot mean anything, so creation requires it.
 *
 * All instants are epoch ms at the wall-clock time in the given IANA timezone.
 */

import type { PlanPayload, PlanTime } from './records';

// Vue's readonly() wrapper deepens into arrays, so payloads crossing the
// reactive boundary arrive with readonly array fields. The scheduler never
// mutates its inputs — the type says what the code actually does.
type SchedulablePlan = Omit<PlanPayload, 'doseTimes' | 'ignoredDue'> & {
    doseTimes?: readonly PlanTime[];
    ignoredDue?: readonly number[];
};

function wallClockToEpoch(tz: string, year: number, month: number, day: number, hour: number, minute: number): number {
    // Iterate the offset twice: the first guess pins the date's offset closely
    // enough that the second pass lands on the exact instant, including across
    // DST transitions where a single pass can sit an hour off.
    const guess = Date.UTC(year, month - 1, day, hour, minute);
    const offset = tzOffsetMs(tz, guess);
    const first = guess - offset;
    const refined = guess - tzOffsetMs(tz, first);
    return refined;
}

function tzOffsetMs(tz: string, epochMs: number): number {
    const dtf = new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
        hour12: false,
    });
    const parts = dtf.formatToParts(new Date(epochMs));
    const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? 0);
    const asUTC = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'));
    return asUTC - epochMs;
}

function datePartsIn(tz: string, epochMs: number): { year: number; month: number; day: number } {
    const dtf = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
    const parts = dtf.formatToParts(new Date(epochMs));
    const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? 0);
    return { year: get('year'), month: get('month'), day: get('day') };
}

function parseCalendarDate(date: string): { year: number; month: number; day: number } | null {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
    if (!m) return null;
    return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
}

/** All wall-clock times of one local day this plan fires at ('times' mode). */
function timesOfDay(plan: SchedulablePlan): PlanTime[] {
    const first: PlanTime = { hour: plan.firstHour, minute: plan.firstMinute };
    return [first, ...(plan.doseTimes ?? [])];
}

/**
 * Due instants in a window. The window is bounded so the enumeration cost is
 * bounded: callers pass a day-scale horizon, never an open range.
 */
export function dueInstantsIn(plan: SchedulablePlan, tz: string, fromMs: number, toMs: number): number[] {
    const out: number[] = [];
    if (!plan.enabled || toMs <= fromMs) return out;

    if (plan.mode === 'hours') {
        const interval = (plan.intervalHours ?? 0) * 3600000;
        if (interval <= 0) return out;
        // Anchor at the first-dose wall clock of the anchor date, or of the day
        // containing fromMs when no anchor exists — the schedule has to start
        // somewhere, and drifting it to the window edge is at least predictable.
        const anchorDate = plan.anchorDate ? parseCalendarDate(plan.anchorDate) : null;
        const base = anchorDate
            ? wallClockToEpoch(tz, anchorDate.year, anchorDate.month, anchorDate.day, plan.firstHour, plan.firstMinute)
            : (() => {
                const d = datePartsIn(tz, fromMs);
                return wallClockToEpoch(tz, d.year, d.month, d.day, plan.firstHour, plan.firstMinute);
            })();
        let t = base;
        if (t > fromMs) {
            // Walk back to the first instant at-or-before the window start.
            t -= Math.ceil((t - fromMs) / interval) * interval;
        } else {
            t += Math.floor((fromMs - t) / interval) * interval;
        }
        for (; t < toMs; t += interval) {
            if (t >= fromMs) out.push(t);
        }
        return out;
    }

    // Day-cadence modes enumerate local days in the window. Two extra days of
    // margin cover timezone offset so no boundary instant is missed.
    const startParts = datePartsIn(tz, fromMs - 86400000);
    const endParts = datePartsIn(tz, toMs + 86400000);
    const startDay = Date.UTC(startParts.year, startParts.month - 1, startParts.day);
    const endDay = Date.UTC(endParts.year, endParts.month - 1, endParts.day);

    for (let dayMs = startDay; dayMs <= endDay; dayMs += 86400000) {
        const probe = new Date(dayMs + 43200000); // noon UTC — inside the intended day everywhere
        const parts = datePartsIn(tz, probe.getTime());

        if (plan.mode === 'days') {
            const every = plan.everyDays ?? 0;
            const anchor = plan.anchorDate ? parseCalendarDate(plan.anchorDate) : null;
            if (every <= 0 || !anchor) continue;
            const anchorUtc = Date.UTC(anchor.year, anchor.month - 1, anchor.day);
            const todayUtc = Date.UTC(parts.year, parts.month - 1, parts.day);
            const daysSince = Math.round((todayUtc - anchorUtc) / 86400000);
            if (daysSince < 0 || daysSince % every !== 0) continue;
        }

        const times = plan.mode === 'times'
            ? timesOfDay(plan)
            : [{ hour: plan.firstHour, minute: plan.firstMinute }];
        for (const time of times) {
            const instant = wallClockToEpoch(tz, parts.year, parts.month, parts.day, time.hour, time.minute);
            if (instant >= fromMs && instant < toMs) out.push(instant);
        }
    }
    return out.sort((a, b) => a - b);
}

export type PlanDoseStatus = 'done' | 'due' | 'overdue' | 'upcoming';

export interface PlanStatus {
    planId: string;
    /** The instant this status describes. */
    instant: number;
    status: PlanDoseStatus;
}

/** How long after its instant a dose stops counting as merely-due and becomes
    overdue — the window the user is expected to act inside. */
export const DUE_GRACE_MS = 3600000;

/**
 * The current status of one plan: the most relevant due instant right now.
 * A dose counts as done when a dose record matching ester (and route when the
 * plan pins one) exists within [instant - grace, next instant). Forgiven
 * instants are skipped entirely — a forgiven dose is neither missed nor due.
 */
export function planStatus(
    plan: SchedulablePlan & { id: string },
    tz: string,
    doseTimesMs: number[],
    nowMs: number,
): PlanStatus | null {
    if (!plan.enabled) return null;
    const ignored = new Set(plan.ignoredDue ?? []);
    // Look back far enough to catch an overdue dose (one full day covers every
    // cadence shorter than daily; for multi-day cadences the lookback stretches
    // below through the window itself).
    const lookback = Math.max(86400000, (plan.everyDays ?? 1) * 86400000, (plan.intervalHours ?? 0) * 3600000 * 2);
    const window = dueInstantsIn(plan, tz, nowMs - lookback, nowMs + 86400000).filter((i) => !ignored.has(i));
    if (window.length === 0) return null;

    // The most recent undone instant in the past wins over everything — a dose
    // you owe right now matters more than the one tomorrow. Only when no past
    // instant is outstanding does the next future one surface as 'upcoming'.
    let latestUndone: number | null = null;
    let nextFuture: number | null = null;
    for (let idx = 0; idx < window.length; idx++) {
        const instant = window[idx]!;
        const next = window[idx + 1];
        const close = next ?? instant + DUE_GRACE_MS;
        const done = doseTimesMs.some((d) => d >= instant - DUE_GRACE_MS && d < close);
        if (done) continue;
        if (instant > nowMs) {
            if (nextFuture === null) nextFuture = instant;
            continue;
        }
        latestUndone = instant;
    }
    if (latestUndone !== null) {
        const overdue = nowMs - latestUndone > DUE_GRACE_MS;
        return { planId: plan.id, instant: latestUndone, status: overdue ? 'overdue' : 'due' };
    }
    return nextFuture !== null ? { planId: plan.id, instant: nextFuture, status: 'upcoming' } : null;
}
