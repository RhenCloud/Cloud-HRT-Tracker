/**
 * Plan scheduling tests — the cadence math is where the legacy app accumulated
 * its most painful timezone bugs, so the rewrite pins the semantics before any
 * UI depends on them. All instants are compared in epoch ms; the timezone used
 * throughout is fixed so DST behaviour is deterministic.
 */
import { describe, it, expect } from 'vitest';

import { dueInstantsIn, planStatus, DUE_GRACE_MS } from '../app/domain/planSchedule';
import type { PlanPayload } from '../app/domain/records';

const TZ = 'Asia/Shanghai'; // UTC+8, no DST — deterministic arithmetic

function basePlan(patch: Partial<PlanPayload>): PlanPayload & { id: string } {
    return {
        id: 'p1',
        ester: 'EV' as PlanPayload['ester'],
        dose: '2mg',
        mode: 'times',
        firstHour: 9,
        firstMinute: 0,
        enabled: true,
        ...patch,
    };
}

// 2024-06-01 09:00 in Asia/Shanghai = 2024-06-01 01:00 UTC
const DAY = Date.UTC(2024, 5, 1);

function shanghai(hour: number, minute = 0, dayOffset = 0): number {
    return Date.UTC(2024, 5, 1 + dayOffset, hour - 8, minute);
}

describe('dueInstantsIn', () => {
    it('times mode fires at first dose and each extra dose time', () => {
        const plan = basePlan({ doseTimes: [{ hour: 21, minute: 30 }] });
        const instants = dueInstantsIn(plan, TZ, DAY, DAY + 86400000);
        expect(instants).toEqual([shanghai(9), shanghai(21, 30)]);
    });

    it('hours mode spaces doses by the interval around the clock', () => {
        const plan = basePlan({ mode: 'hours', intervalHours: 8, firstHour: 6 });
        const instants = dueInstantsIn(plan, TZ, DAY, DAY + 86400000);
        // DAY is UTC midnight = 08:00 Shanghai, so the 06:00 dose precedes the
        // window; inside it the cadence fires at 14:00, 22:00 and next-day 06:00.
        expect(instants).toEqual([shanghai(14), shanghai(22), shanghai(6, 0, 1)]);
    });

    it('days mode hits only anchor-phase days', () => {
        const plan = basePlan({
            mode: 'days', everyDays: 3, anchorDate: '2024-06-01', firstHour: 10,
        });
        const instants = dueInstantsIn(plan, TZ, DAY, DAY + 6 * 86400000);
        expect(instants).toEqual([shanghai(10), shanghai(10, 0, 3)]);
    });

    it('days mode without an anchor means nothing and yields nothing', () => {
        const plan = basePlan({ mode: 'days', everyDays: 3, firstHour: 10 });
        expect(dueInstantsIn(plan, TZ, DAY, DAY + 86400000 * 5)).toEqual([]);
    });

    it('a disabled plan yields nothing', () => {
        const plan = basePlan({ enabled: false });
        expect(dueInstantsIn(plan, TZ, DAY, DAY + 86400000)).toEqual([]);
    });
});

describe('planStatus', () => {
    it('is upcoming before the first dose of the day when yesterday is done', () => {
        const plan = basePlan({});
        // Yesterday's dose logged — nothing outstanding, so today 09:00 is the
        // next thing the plan wants.
        const status = planStatus(plan, TZ, [shanghai(9, 10, -1)], shanghai(8));
        expect(status?.status).toBe('upcoming');
        expect(status?.instant).toBe(shanghai(9));
    });

    it('a missed dose stays overdue into the next day — it does not expire', () => {
        // The semantic the home page's overdue highlight depends on: a dose you
        // never took keeps nagging. It does not quietly become irrelevant with
        // time, because the truth of the matter — you are under-dosed — does not.
        const plan = basePlan({});
        const status = planStatus(plan, TZ, [], shanghai(8));
        expect(status?.status).toBe('overdue');
        expect(status?.instant).toBe(shanghai(9, 0, -1));
    });

    it('is due inside the grace window', () => {
        const plan = basePlan({});
        const status = planStatus(plan, TZ, [], shanghai(9, 30));
        expect(status?.status).toBe('due');
    });

    it('is overdue past the grace window', () => {
        const plan = basePlan({});
        const status = planStatus(plan, TZ, [], shanghai(12));
        expect(status?.status).toBe('overdue');
    });

    it('is done when a matching dose was logged after the instant', () => {
        const plan = basePlan({});
        const status = planStatus(plan, TZ, [shanghai(9, 20)], shanghai(12));
        // 09:00 was covered — the next interesting instant is tomorrow 09:00.
        expect(status?.status).toBe('upcoming');
    });

    it('a forgiven instant is neither due nor overdue', () => {
        const plan = basePlan({ ignoredDue: [shanghai(9)] });
        const status = planStatus(plan, TZ, [], shanghai(12));
        expect(status?.status).toBe('upcoming');
    });

    it('a dose logged before the instant does not count', () => {
        const plan = basePlan({});
        // Dose at 07:00 — before the 09:00 instant minus grace.
        const status = planStatus(plan, TZ, [shanghai(7)], shanghai(9, 30));
        expect(status?.status).toBe('due');
    });

    it('grace boundary: exactly one hour late is still due, past it is overdue', () => {
        const plan = basePlan({});
        const atGrace = planStatus(plan, TZ, [], shanghai(9) + DUE_GRACE_MS);
        expect(atGrace?.status).toBe('due');
        const pastGrace = planStatus(plan, TZ, [], shanghai(9) + DUE_GRACE_MS + 1);
        expect(pastGrace?.status).toBe('overdue');
    });
});
