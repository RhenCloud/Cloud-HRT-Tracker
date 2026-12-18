/**
 * Streak and milestone derivation — pinned because streak math is exactly
 * the kind of date arithmetic that looks trivial and lies about timezones,
 * day boundaries, and what "broken" means.
 */
import { describe, it, expect } from 'vitest';

import { computeStreak, computeMilestone } from '../app/domain/milestones';

const DAY = 86400000;

/** Noon local time N days before the reference — noon because midnight
    edges are where timezone lies live. */
function daysAgo(n: number, from: number): number {
    const d = new Date(from - n * DAY);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12).getTime();
}

describe('computeStreak', () => {
    const now = Date.now();

    it('empty history has no streak', () => {
        expect(computeStreak([], now)).toEqual({ days: 0, todayCounted: false });
    });

    it('consecutive days ending today count fully', () => {
        const times = [0, 1, 2].map((n) => daysAgo(n, now));
        const streak = computeStreak(times, now);
        expect(streak.days).toBe(3);
        expect(streak.todayCounted).toBe(true);
    });

    it('a missing today does NOT break the streak — the day is young', () => {
        const times = [1, 2, 3].map((n) => daysAgo(n, now));
        const streak = computeStreak(times, now);
        expect(streak.days).toBe(3);
        expect(streak.todayCounted).toBe(false);
    });

    it('a missing YESTERDAY does break it — that day is over', () => {
        const times = [0, 2, 3].map((n) => daysAgo(n, now));
        const streak = computeStreak(times, now);
        expect(streak.days).toBe(1);
    });

    it('ancient history alone is not a streak', () => {
        const times = [10, 11, 12].map((n) => daysAgo(n, now));
        expect(computeStreak(times, now).days).toBe(0);
    });

    it('multiple entries on the same day count once', () => {
        const base = daysAgo(0, now);
        const times = [base, base - 3600000, base - 7200000];
        expect(computeStreak(times, now).days).toBe(1);
    });
});

describe('computeMilestone', () => {
    it('zero records is no milestone at all', () => {
        expect(computeMilestone(0)).toBeNull();
    });

    it('the first record is itself the first milestone', () => {
        const m = computeMilestone(1)!;
        expect(m.reached).toBe(1);
        expect(m.next).toBe(10);
    });

    it('mid-ladder counts report the rung passed and the rung ahead', () => {
        const m = computeMilestone(73)!;
        expect(m.reached).toBe(50);
        expect(m.next).toBe(100);
        expect(m.total).toBe(73);
    });

    it('beyond the ladder there is no next — honesty about finite ladders', () => {
        const m = computeMilestone(9999)!;
        expect(m.reached).toBe(5000);
        expect(m.next).toBeNull();
    });
});
