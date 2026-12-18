/**
 * Service worker scheduling parity — the test that exists because of a real
 * incident. public/sw.js reimplements planSchedule.ts inside a classic worker
 * that cannot import the bundle. The first version of that copy diverged
 * silently: it read plan.cadence where the real field is plan.mode, no branch
 * ever fired, and the push path would have notified nothing, forever, while
 * every other test in the repo passed.
 *
 * This test extracts the scheduling functions out of sw.js verbatim and runs
 * them against the domain module on shared fixtures. Any semantic drift —
 * field renames, enumeration differences, anchoring changes — fails here
 * before it can ship. When planSchedule.ts changes, sw.js must change with
 * it; this file is the enforcement.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { dueInstantsIn as domainDue, planStatus } from '../app/domain/planSchedule';
import type { PlanPayload } from '../app/domain/records';

interface SwSchedule {
    dueInstantsIn: (plan: PlanPayload, tz: string, fromMs: number, toMs: number) => number[];
    owedInstant: (plan: PlanPayload, tz: string, doseTimesMs: number[], nowMs: number) => number | null;
}

/** Pull the pure functions out of sw.js. The file is classic-script, so we
    evaluate it in a minimal harness: the functions are top-level declarations,
    and a trailing epilogue hands them back. Everything the file expects from
    the worker global (self, indexedDB, clients) is absent — but nothing in
    the scheduling section touches it, and the push listener registration is
    the only top-level side effect, which self.addEventListener absorbs. */
function loadSwSchedule(): SwSchedule {
    const here = dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(join(here, '../public/sw.js'), 'utf8');
    const harness = `
        var self = { addEventListener: function () {}, navigator: { language: 'en' } };
        var clients = { matchAll: function () { return Promise.resolve([]); } };
        ${source}
        ;return { dueInstantsIn: dueInstantsIn, owedInstant: owedInstant };
    `;
    // eslint-disable-next-line no-new-func -- the harness is the point of this file
    const factory = new Function(harness) as () => SwSchedule;
    return factory();
}

const sw = loadSwSchedule();

const TZ = 'Asia/Shanghai';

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

const DAY = Date.UTC(2024, 5, 1);

describe('sw.js scheduling parity with domain planSchedule', () => {
    it('times mode: identical instants across a multi-day window', () => {
        const plan = basePlan({ doseTimes: [{ hour: 21, minute: 30 }] });
        const from = DAY;
        const to = DAY + 5 * 86400000;
        expect(sw.dueInstantsIn(plan, TZ, from, to)).toEqual(domainDue(plan, TZ, from, to));
    });

    it('hours mode: identical instants, anchored', () => {
        const plan = basePlan({ mode: 'hours', intervalHours: 8, anchorDate: '2024-05-28' });
        const from = DAY;
        const to = DAY + 3 * 86400000;
        expect(sw.dueInstantsIn(plan, TZ, from, to)).toEqual(domainDue(plan, TZ, from, to));
    });

    it('hours mode without anchor: identical instants', () => {
        const plan = basePlan({ mode: 'hours', intervalHours: 12 });
        const from = DAY;
        const to = DAY + 2 * 86400000;
        expect(sw.dueInstantsIn(plan, TZ, from, to)).toEqual(domainDue(plan, TZ, from, to));
    });

    it('days mode: identical instants, every-3-days anchored', () => {
        const plan = basePlan({ mode: 'days', everyDays: 3, anchorDate: '2024-05-20' });
        const from = DAY - 10 * 86400000;
        const to = DAY + 10 * 86400000;
        expect(sw.dueInstantsIn(plan, TZ, from, to)).toEqual(domainDue(plan, TZ, from, to));
    });

    it('window mid-stream: partial windows match, not just aligned ones', () => {
        const plan = basePlan({ doseTimes: [{ hour: 21, minute: 30 }] });
        // Start at 13:47 on day 1 — the window edge falls inside a day,
        // which is where enumeration-margin bugs hide.
        const from = DAY + 4 * 3600000 + 47 * 60000;
        const to = DAY + 2 * 86400000 + 3600000;
        expect(sw.dueInstantsIn(plan, TZ, from, to)).toEqual(domainDue(plan, TZ, from, to));
    });

    it('a different timezone: America/New_York (DST-capable) matches too', () => {
        const plan = basePlan({ mode: 'days', everyDays: 2, anchorDate: '2024-06-01', firstHour: 22 });
        const from = DAY;
        const to = DAY + 8 * 86400000;
        expect(sw.dueInstantsIn(plan, 'America/New_York', from, to))
            .toEqual(domainDue(plan, 'America/New_York', from, to));
    });

    it('owedInstant agrees with planStatus: unpaid dose surfaces, paid dose does not', () => {
        const plan = basePlan({});
        // Times must be Shanghai-local to match the plan's wall clock:
        // 09:00 Shanghai is 01:00 UTC, so naive UTC arithmetic lands hours
        // past the grace window and the status is overdue, not due — which
        // is exactly the class of bug this file exists to catch in the
        // implementation rather than the fixture.
        const shanghai = (hour: number, minute = 0): number => Date.UTC(2024, 5, 1, hour - 8, minute);
        // now = 09:30 Shanghai — the 09:00 dose is due, 30 minutes in.
        const now = shanghai(9, 30);
        const unpaid = sw.owedInstant(plan, TZ, [], now);
        expect(unpaid).not.toBeNull();
        const status = planStatus({ id: plan.id, ...plan }, TZ, [], now);
        expect(status).not.toBeNull();
        expect(status!.instant).toBe(unpaid);
        expect(status!.status).toBe('due');

        // A dose at 09:05 satisfies the 09:00 instant — nothing left owed.
        const paidDose = shanghai(9, 5);
        expect(sw.owedInstant(plan, TZ, [paidDose], now)).toBeNull();
        const statusPaid = planStatus({ id: plan.id, ...plan }, TZ, [paidDose], now);
        // planStatus may report the NEXT instant as upcoming — what must not
        // exist is a due/overdue one.
        expect(statusPaid === null || statusPaid.status === 'upcoming').toBe(true);
    });

    it('the field-name pin: plan.cadence must NOT be what the worker reads', () => {
        // Regression guard for the original incident: if the worker ever reads
        // `cadence` again, this plan — which carries ONLY `mode` — yields
        // nothing from the worker while the domain sees a full schedule.
        const plan = basePlan({ doseTimes: [{ hour: 21, minute: 0 }] });
        const from = DAY;
        const to = DAY + 86400000;
        const workerInstants = sw.dueInstantsIn(plan, TZ, from, to);
        expect(workerInstants.length).toBeGreaterThan(0);
        expect(workerInstants).toEqual(domainDue(plan, TZ, from, to));
    });
});
