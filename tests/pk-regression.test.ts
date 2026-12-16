/**
 * PK engine regression — ported from the legacy verification scripts
 * (`legacy/scripts/check-pk-engine.mjs`, `check-pk-models.ts`).
 *
 * Two layers are pinned here:
 *
 *   1. The built-in domain engine (`app/domain/logic.ts`) against the
 *      pharmacological reference ranges the legacy engine was frozen on —
 *      Doll 2022 sublingual peaks, Oriowo/Aly EC Tmax, Estrana package-insert
 *      steady-state, oral flip-flop troughs.
 *   2. The vendored adapter (`app/pk/index.ts`) against behavioural properties
 *      that would break silently in a mis-port: ester mapping (incl. the
 *      BICAL/BICA rename), testosterone refusal, result-shape completeness,
 *      the gel-coverage bridge, and calibration round-tripping.
 *
 * Nothing in here hits the network. Times are built from `Date.now()` exactly
 * as the legacy fixtures were, so the dense ~10-minute simulation grid the
 * assertions assume is the one the engines produce.
 */
import { describe, it, expect } from 'vitest';

import * as A from '../app/pk/index';
import * as L from '../app/domain/logic';
import { runSimulation as runVendorSim } from '../app/pk/vendor/pk';

const NOW_H = Date.now() / 3600000;

type DoseEvent = L.DoseEvent;

const ev = (
    route: L.Route,
    ester: L.Ester,
    doseMG: number,
    agoH: number,
    extras: Record<string, unknown> = {},
): DoseEvent => ({
    id: 'ev' + Math.random().toString(36).slice(2),
    route,
    ester,
    timeH: NOW_H - agoH,
    doseMG,
    extras,
});

// ---------------------------------------------------------------------------
// Grid helpers — same implementations as the legacy fixtures used.
// ---------------------------------------------------------------------------

function findMaxConc(res: { timeH: number[]; concPGmL_E2: number[] }, refTimeH: number) {
    let maxConc = 0;
    let maxTimeH = 0;
    for (let i = 0; i < res.timeH.length; i++) {
        if (res.timeH[i]! >= refTimeH && res.concPGmL_E2[i]! > maxConc) {
            maxConc = res.concPGmL_E2[i]!;
            maxTimeH = res.timeH[i]!;
        }
    }
    return { maxConc, maxTimeH, deltaH: maxTimeH - refTimeH };
}

function getConcAt(res: { timeH: number[]; concPGmL_E2: number[] }, targetH: number) {
    let closestDiff = Infinity;
    let closestConc = 0;
    for (let i = 0; i < res.timeH.length; i++) {
        const diff = Math.abs(res.timeH[i]! - targetH);
        if (diff < closestDiff) {
            closestDiff = diff;
            closestConc = res.concPGmL_E2[i]!;
        }
    }
    return closestConc;
}

// ===========================================================================
// Part 1 — built-in domain engine against pharmacological reference ranges
// (ported from check-pk-models.ts)
// ===========================================================================

describe('built-in engine: sublingual E2 (2 mg, 55 kg, standard tier)', () => {
    const events: DoseEvent[] = [{
        id: 'sl1',
        timeH: NOW_H,
        doseMG: 2.0,
        route: L.Route.sublingual,
        ester: L.Ester.E2,
        extras: { [L.ExtraKey.sublingualTier]: 2 },
    }];
    const res = L.runSimulation(events, 55);
    if (!res) throw new Error('Simulation returned null');

    it('peaks within the Doll 2022 70 kg reference range', () => {
        const peak = findMaxConc(res, NOW_H);
        expect(peak.maxConc).toBeGreaterThanOrEqual(440);
        expect(peak.maxConc).toBeLessThanOrEqual(560);
    });

    it('clears rapidly after the mucosal peak (2h < 55%, 4h < 20%)', () => {
        const peak = findMaxConc(res, NOW_H);
        expect(getConcAt(res, NOW_H + 2)).toBeLessThan(peak.maxConc * 0.55);
        expect(getConcAt(res, NOW_H + 4)).toBeLessThan(peak.maxConc * 0.20);
    });
});

describe('built-in engine: oral E2 (2 mg, 70 kg, flip-flop kinetics)', () => {
    const events: DoseEvent[] = [{
        id: 'oral1', timeH: NOW_H, doseMG: 2.0, route: L.Route.oral, ester: L.Ester.E2,
    }];
    const res = L.runSimulation(events, 70);
    if (!res) throw new Error('Simulation returned null');

    it('peaks late around ~6h due to the estrone-sulfate reservoir', () => {
        const peak = findMaxConc(res, NOW_H);
        expect(peak.deltaH).toBeGreaterThanOrEqual(4.5);
        expect(peak.deltaH).toBeLessThanOrEqual(8.0);
    });

    it('holds a non-zero trough ≥ 15 pg/mL at 24h', () => {
        expect(getConcAt(res, NOW_H + 24)).toBeGreaterThanOrEqual(15.0);
    });
});

describe('built-in engine: estradiol cypionate vehicle decoupling (5 mg, 70 kg)', () => {
    it('peaks around Day 3.5–4.5 in oil (Depo-Estradiol, Oriowo 1980)', () => {
        const res = L.runSimulation([{
            id: 'ec-oil', timeH: NOW_H, doseMG: 5.0, route: L.Route.injection,
            ester: L.Ester.EC, extras: { [L.ExtraKey.vehicle]: L.VehicleType.oil },
        }], 70);
        const days = findMaxConc(res!, NOW_H).deltaH / 24;
        expect(days).toBeGreaterThanOrEqual(3.5);
        expect(days).toBeLessThanOrEqual(4.5);
    });

    it('peaks around Day 1.0–2.2 in aqueous suspension (Zhou 1998)', () => {
        const res = L.runSimulation([{
            id: 'ec-aq', timeH: NOW_H, doseMG: 5.0, route: L.Route.injection,
            ester: L.Ester.EC, extras: { [L.ExtraKey.vehicle]: L.VehicleType.aqueous },
        }], 70);
        const days = findMaxConc(res!, NOW_H).deltaH / 24;
        expect(days).toBeGreaterThanOrEqual(1.0);
        expect(days).toBeLessThanOrEqual(2.2);
    });
});

describe('built-in engine: injection formation fractions conserve mass', () => {
    it.each([
        ['EB', L.DEFAULT_PK_PARAMS.e2_ff_EB],
        ['EV', L.DEFAULT_PK_PARAMS.e2_ff_EV],
        ['EC', L.DEFAULT_PK_PARAMS.e2_ff_EC],
        ['EN', L.DEFAULT_PK_PARAMS.e2_ff_EN],
    ])('%s: 10 × ff ≤ 1.0', (_name, ff) => {
        expect(10 * ff).toBeLessThanOrEqual(1.0);
    });
});

describe('built-in engine: patch kinetics (Estrana 0.72 mg, 48h wear, 55 kg)', () => {
    it('holds 45–62 pg/mL in steady wear (package insert: 52–60)', () => {
        const res = L.runSimulation([{
            id: 'patch1', timeH: NOW_H, doseMG: 0.72, route: L.Route.patchApply,
            ester: L.Ester.E2, extras: { [L.ExtraKey.patchWearH]: 48 },
        }], 55);
        const conc = getConcAt(res!, NOW_H + 36);
        expect(conc).toBeGreaterThanOrEqual(45.0);
        expect(conc).toBeLessThanOrEqual(62.0);
    });
});

// ===========================================================================
// Part 2 — the vendored engine itself against the same reference anchors
// (ported from check-pk-models.ts §6)
// ===========================================================================

describe('vendor engine: reference anchors', () => {
    const vendorize = (e: DoseEvent, weightKG: number) => ({ ...e, weightKG }) as never;

    it('sublingual 2mg/55kg peaks within the same Doll 2022 range', () => {
        const res = runVendorSim([vendorize({
            id: 'sl', timeH: NOW_H, doseMG: 2.0, route: L.Route.sublingual,
            ester: L.Ester.E2, extras: { [L.ExtraKey.sublingualTier]: 2 },
        }, 55)]);
        const peak = findMaxConc(res!, NOW_H);
        expect(peak.maxConc).toBeGreaterThanOrEqual(440);
        expect(peak.maxConc).toBeLessThanOrEqual(560);
    });

    it('oral 2mg/70kg shows flip-flop kinetics with a held trough', () => {
        const res = runVendorSim([vendorize({
            id: 'oral', timeH: NOW_H, doseMG: 2.0, route: L.Route.oral, ester: L.Ester.E2,
        }, 70)]);
        const peak = findMaxConc(res!, NOW_H);
        expect(peak.deltaH).toBeGreaterThanOrEqual(4.5);
        expect(peak.deltaH).toBeLessThanOrEqual(8.0);
        expect(getConcAt(res!, NOW_H + 24)).toBeGreaterThanOrEqual(15.0);
    });

    it('a CPA oral dose never contaminates the E2 channel', () => {
        const res = runVendorSim([vendorize({
            id: 'cpa', timeH: NOW_H, doseMG: 12.5, route: L.Route.oral, ester: L.Ester.CPA,
        }, 55)]);
        expect(findMaxConc(res!, NOW_H).maxConc).toBe(0);
        expect(res!.concPGmL.every((c: number) => c === 0)).toBe(true);
    });
});

// ===========================================================================
// Part 3 — the adapter (app/pk/index.ts) behavioural properties
// (ported from check-pk-engine.mjs)
// ===========================================================================

describe('adapter: compound acceptance', () => {
    it('accepts every supported estradiol ester, incl. the BICAL rename', () => {
        for (const ester of [
            L.Ester.E2, L.Ester.EB, L.Ester.EV, L.Ester.EC, L.Ester.EN,
            L.Ester.EU, L.Ester.CPA, L.Ester.BICAL,
        ]) {
            expect(A.canRunVendor([ev(L.Route.oral, ester, 1, 24)]), `missing: ${ester}`).toBe(true);
        }
    });

    it('refuses testosterone esters rather than silently simulating them', () => {
        for (const ester of [L.Ester.T, L.Ester.TC, L.Ester.TE, L.Ester.TU]) {
            expect(A.canRunVendor([ev(L.Route.injection, ester, 100, 24)]), `should refuse: ${ester}`).toBe(false);
            expect(A.runSimulation([ev(L.Route.injection, ester, 100, 24)], 56)).toBeNull();
        }
    });

    it('one unsupported ester refuses the whole list', () => {
        const mixed = [ev(L.Route.injection, L.Ester.EV, 4, 24), ev(L.Route.injection, L.Ester.TU, 100, 48)];
        expect(A.canRunVendor(mixed)).toBe(false);
    });

    it('spironolactone is skipped, and the skip changes nothing', () => {
        const bare = A.runSimulation([ev(L.Route.injection, L.Ester.EV, 4, 24)], 70);
        const skipped = A.runSimulation(
            [ev(L.Route.injection, L.Ester.EV, 4, 24), ev(L.Route.oral, L.Ester.SPIRO, 100, 24)], 70,
        );
        expect(bare).not.toBeNull();
        expect(skipped).not.toBeNull();
        expect(skipped!.concPGmL_E2).toEqual(bare!.concPGmL_E2);
    });
});

describe('adapter: result shape', () => {
    const sim = A.runSimulation([ev(L.Route.injection, L.Ester.EV, 4, 168)], 56);

    it('carries every channel the app reads, at matching lengths', () => {
        expect(sim).not.toBeNull();
        for (const field of ['timeH', 'concPGmL', 'concPGmL_E2', 'concPGmL_CPA', 'concNGdL_T', 'auc'] as const) {
            expect(sim).toHaveProperty(field);
        }
        const n = sim!.timeH.length;
        expect(n).toBeGreaterThan(0);
        for (const field of ['concPGmL', 'concPGmL_E2', 'concPGmL_CPA', 'concNGdL_T'] as const) {
            expect(sim![field].length).toBe(n);
        }
        expect(sim!.auc).toBeGreaterThan(0);
        expect(Number.isFinite(sim!.auc)).toBe(true);
    });

    it('zero-fills the testosterone channel rather than dropping it', () => {
        expect(sim!.concNGdL_T.every((x) => x === 0)).toBe(true);
    });

    it('testosterone interpolation answers null rather than a wrong curve', () => {
        expect(A.interpolateConcentration_T(sim!, NOW_H)).toBeNull();
    });
});

describe('adapter: physical sanity', () => {
    it('a 4 mg EV injection peaks in the hundreds of pg/mL and decays', () => {
        const sim = A.runSimulation([ev(L.Route.injection, L.Ester.EV, 4, 168)], 56)!;
        const e2 = sim.concPGmL_E2;
        const peak = Math.max(...e2);
        expect(peak).toBeGreaterThan(100);
        expect(peak).toBeLessThan(1000);
        expect(e2[e2.length - 1]!).toBeLessThan(peak);
    });

    it('a bigger dose gives a bigger curve', () => {
        const small = A.runSimulation([ev(L.Route.injection, L.Ester.EV, 2, 24)], 56)!;
        const big = A.runSimulation([ev(L.Route.injection, L.Ester.EV, 8, 24)], 56)!;
        expect(Math.max(...big.concPGmL_E2)).toBeGreaterThan(Math.max(...small.concPGmL_E2));
    });

    it('CPA is interpolable on its own channel', () => {
        const sim = A.runSimulation([ev(L.Route.oral, L.Ester.CPA, 12.5, 24)], 56)!;
        const cpa = A.interpolateConcentration_CPA(sim, NOW_H);
        expect(cpa).not.toBeNull();
        expect(cpa!).toBeGreaterThan(0);
    });

    it('a timed patch self-completes (patchWearH becomes a removal)', () => {
        const sim = A.runSimulation(
            [ev(L.Route.patchApply, L.Ester.E2, 0, 24 * 3, { releaseRateUGPerDay: 100, patchWearH: 48 })],
            56,
        )!;
        const e2 = sim.concPGmL_E2;
        expect(e2[e2.length - 1]!).toBeLessThan(Math.max(...e2));
    });
});

describe('adapter: gel coverage bridge', () => {
    const gel = (coverage: number) => [ev(L.Route.gel, L.Ester.E2, 1.5, 24, {
        [L.ExtraKey.gelSite]: 0, [L.ExtraKey.gelCoverage]: coverage,
    })];
    const peak = (sim: { concPGmL_E2: number[] }) => Math.max(...sim.concPGmL_E2);

    it('coverage actually changes the curve (the adapter-side bridge)', () => {
        const palm = peak(A.runSimulation(gel(1), 56)!);
        const defaultArea = peak(A.runSimulation(gel(0), 56)!);
        const arms = peak(A.runSimulation(gel(6), 56)!);
        expect(palm).not.toBe(defaultArea);
        expect(palm).not.toBe(arms);
        expect(arms).toBeGreaterThan(palm);
    });

    it('product, co-application, and washing all move the curve the right way', () => {
        const g = (extras: Record<string, unknown>) => [ev(L.Route.gel, L.Ester.E2, 1.5, 24, {
            [L.ExtraKey.gelSite]: 0, ...extras,
        })];
        const plain = peak(A.runSimulation(g({}), 56)!);
        const other = peak(A.runSimulation(g({ [L.ExtraKey.gelProductId]: 4 }), 56)!);
        const sunscreen = peak(A.runSimulation(g({ [L.ExtraKey.gelCoApplied]: 1 }), 56)!);
        const moisturiser = peak(A.runSimulation(g({ [L.ExtraKey.gelCoApplied]: 2 }), 56)!);
        const washed = peak(A.runSimulation(g({ [L.ExtraKey.gelWashAfterH]: 1 }), 56)!);
        expect(other).not.toBe(plain);
        expect(sunscreen).toBeLessThan(plain);
        expect(moisturiser).toBeGreaterThan(plain);
        expect(washed).toBeLessThan(plain);
    });
});

describe('adapter: calibration round-trips', () => {
    const weeklyEvents: DoseEvent[] = [];
    for (let w = 8; w >= 0; w--) weeklyEvents.push(ev(L.Route.injection, L.Ester.EV, 5, w * 168));

    it('off is the identity', () => {
        const events = [ev(L.Route.injection, L.Ester.EV, 5, 24 * 7)];
        const base = A.runSimulation(events, 56);
        const labs = [{ id: 'l1', timeH: NOW_H - 24, concValue: 150, unit: 'pg/ml', analyte: 'E2' }];
        const c = A.computeCalibration(base, events, 56, labs, 'off', 'retrospective');
        expect(c.scale).toBe(1);
        expect(c.factorFn(NOW_H)).toBe(1);
    });

    it('fed the model\'s own curve, every estimator recovers ~1', () => {
        const base = A.runSimulation(weeklyEvents, 56)!;
        const labs = [7 * 24, 3 * 24, 1 * 24].map((ago, i) => ({
            id: 'l' + i,
            timeH: NOW_H - ago,
            concValue: A.interpolateConcentration_E2(base, NOW_H - ago),
            unit: 'pg/ml',
            analyte: 'E2',
        }));
        for (const method of ['ekf', 'ou_kalman', 'mipd']) {
            const c = A.computeCalibration(base, weeklyEvents, 56, labs, method, 'retrospective');
            expect(Math.abs(c.scale - 1), `${method} scale`).toBeLessThan(0.05);
            expect(Math.abs(c.factorFn(NOW_H) - 1), `${method} factor`).toBeLessThan(0.1);
        }
    });

    it('fed labs 20% high, ekf and mipd recover ~1.2', () => {
        const base = A.runSimulation(weeklyEvents, 56)!;
        const labs = [7 * 24, 3 * 24, 1 * 24].map((ago, i) => ({
            id: 'l' + i,
            timeH: NOW_H - ago,
            concValue: A.interpolateConcentration_E2(base, NOW_H - ago) * 1.2,
            unit: 'pg/ml',
            analyte: 'E2',
        }));
        for (const method of ['ekf', 'mipd']) {
            const c = A.computeCalibration(base, weeklyEvents, 56, labs, method, 'retrospective');
            expect(Math.abs(c.scale - 1.2), `${method} scale`).toBeLessThan(0.1);
        }
    });

    it('labs without a usable E2 analyte are ignored, not misfit', () => {
        const events = [ev(L.Route.injection, L.Ester.EV, 5, 24 * 7)];
        const base = A.runSimulation(events, 56);
        const c = A.computeCalibration(
            base, events, 56,
            [{ id: 'l', timeH: NOW_H - 24, concValue: 500, unit: 'ng/dl' }],
            'mipd', 'retrospective',
        );
        expect(c.scale).toBe(1);
        expect(c.points.length).toBe(0);
    });

    it('without a baseline simulation, calibration is the identity', () => {
        const c = A.computeCalibration(null, [ev(L.Route.injection, L.Ester.EV, 5, 24)], 56, [], 'mipd', 'retrospective');
        expect(c.scale).toBe(1);
        expect(c.factorFn(NOW_H)).toBe(1);
    });
});
