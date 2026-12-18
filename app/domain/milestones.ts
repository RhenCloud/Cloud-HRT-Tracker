/**
 * Milestones and streaks — the light-touch gamification the legacy app had
 * and the rewrite deferred. Pure derivation from record timestamps: nothing
 * here is stored, because a streak is a fact ABOUT the data, and storing
 * derived facts is how they go stale.
 *
 * DESIGN RESTRAINT, deliberate: one streak (consecutive days with ANY record
 * — dose, lab, or journal, because the habit being reinforced is "engage
 * with your own tracking", not any one kind of entry) and count milestones
 * on powers-of-ten-ish thresholds. No badges, no animations, no leaderboard.
 * Health gamification that nags is a liability; this is a quiet line of
 * encouragement on the home page, visible when earned and invisible when not.
 */

export interface StreakInfo {
    /** Consecutive days ending today (or yesterday, if today has nothing yet —
        the streak is alive while the day is young). */
    days: number;
    /** Whether today already counts toward the streak. */
    todayCounted: boolean;
}

export interface MilestoneInfo {
    /** The milestone just passed or exactly on, e.g. 100 records. */
    reached: number;
    /** The next threshold, e.g. 500. Null when beyond the ladder. */
    next: number | null;
    /** Total record count right now. */
    total: number;
}

const MILESTONE_LADDER = [1, 10, 50, 100, 250, 500, 1000, 2500, 5000];

function localDayKey(ms: number): string {
    // Local-calendar day identity. A streak is a human-scale fact, so it is
    // computed in the user's own timezone — not UTC, where a midnight dose
    // would randomly belong to the wrong day depending on longitude.
    const d = new Date(ms);
    return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

/** Derive the current streak from the day-set of all record times. */
export function computeStreak(timesMs: readonly number[], nowMs: number): StreakInfo {
    if (!timesMs.length) return { days: 0, todayCounted: false };
    const days = new Set(timesMs.map(localDayKey));

    const today = new Date(nowMs);
    const cursor = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const todayCounted = days.has(localDayKey(cursor.getTime()));

    // The streak counts back from today when today is already counted,
    // otherwise from yesterday — a user who hasn't logged yet THIS morning
    // has not broken anything.
    if (!todayCounted) cursor.setDate(cursor.getDate() - 1);
    if (!days.has(localDayKey(cursor.getTime()))) return { days: 0, todayCounted };

    let count = 0;
    while (days.has(localDayKey(cursor.getTime()))) {
        count += 1;
        cursor.setDate(cursor.getDate() - 1);
    }
    return { days: count, todayCounted };
}

/** Where the record count sits on the milestone ladder. */
export function computeMilestone(total: number): MilestoneInfo | null {
    if (total < MILESTONE_LADDER[0]!) return null;
    let reached = MILESTONE_LADDER[0]!;
    let next: number | null = null;
    for (const rung of MILESTONE_LADDER) {
        if (total >= rung) reached = rung;
        else { next = rung; break; }
    }
    return { reached, next, total };
}
