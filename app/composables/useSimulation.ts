/**
 * The simulation bridge: records in, the PK engine's curve out.
 *
 * This composable owns the conversion from HanaRecord doses to the engine's
 * DoseEvent shape (the payload is already nearly identical — the envelope
 * supplies the id) and memoizes the simulation against the dose list's
 * identity. The built-in engine runs synchronously in microseconds-to-ms;
 * the vendor engine is the calibration path and is loaded lazily only when
 * the user's settings demand it — the Phase 2 default is the built-in one,
 * matching the legacy app's out-of-box behaviour.
 */

import type { DoseEvent, SimulationResult } from '../domain/logic';
import { runSimulation, interpolateConcentration_E2 } from '../domain/logic';
import type { DoseRecord } from '../domain/records';

export function doseToEvent(rec: DoseRecord): DoseEvent {
    // The domain event carries no weightKG: the built-in engine takes body
    // weight once per simulation (runSimulation's second argument). The
    // payload still stores per-record weight because the VENDOR engine wants
    // it per event — one bag serving both engines, as designed in records.ts.
    return {
        id: rec.id,
        route: rec.payload.route,
        timeH: rec.payload.timeH,
        doseMG: rec.payload.doseMG,
        ester: rec.payload.ester,
        extras: { ...rec.payload.extras },
    };
}

export function useSimulation() {
    const { doses, labs, settings } = useRecords();

    const events = computed<DoseEvent[]>(() =>
        doses.value.map(doseToEvent).sort((a, b) => a.timeH - b.timeH),
    );

    const simulation = computed<SimulationResult | null>(() => {
        if (events.value.length === 0) return null;
        return runSimulation(events.value, settings.value.bodyWeightKG);
    });

    /**
     * The calibration state, computed only when the user asked for it: the
     * vendor engine is the heavy module, and 'off' (the default) must never
     * pay for it, so it is imported dynamically at the moment of need. The
     * vendor adapters take domain events as-is (same interface, as the
     * adapter's header documents); labs convert by dropping the envelope.
     *
     * A generation counter guards the async race: inputs changing while an
     * estimator runs must not let the stale result land.
     */
    const calibration = ref<{ factorFn: (timeH: number) => number; offsetFn: (timeH: number) => number } | null>(null);
    let calibrationGen = 0;
    watch(
        [events, () => settings.value.calibrationMethod, () => settings.value.calibrationHistory, labs],
        async () => {
            const method = settings.value.calibrationMethod;
            if (method === 'off' || events.value.length === 0) {
                calibration.value = null;
                return;
            }
            const gen = ++calibrationGen;
            const pk = await import('../pk/index');
            const labInputs = labs.value.map((r) => ({
                id: r.id,
                timeH: r.payload.timeH,
                concValue: r.payload.concValue,
                unit: r.payload.unit,
                analyte: r.payload.analyte,
                ...(r.payload.monitoringOnly ? { monitoringOnly: true as const } : {}),
            }));
            const sim = simulation.value;
            if (!sim) {
                calibration.value = null;
                return;
            }
            const result = pk.computeCalibration(
                sim,
                events.value,
                settings.value.bodyWeightKG,
                labInputs,
                method,
                settings.value.calibrationHistory,
            );
            if (gen !== calibrationGen) return; // superseded while the import resolved
            calibration.value = result.n > 0 ? { factorFn: result.factorFn, offsetFn: result.offsetFn } : null;
        },
        { immediate: true },
    );

    /** E2 at a moment in pg/mL, calibration applied when active. */
    function e2At(timeH: number): number | null {
        const sim = simulation.value;
        if (!sim) return null;
        const raw = interpolateConcentration_E2(sim, timeH);
        if (raw === null) return null;
        const cal = calibration.value;
        if (!cal) return raw;
        return raw * cal.factorFn(timeH) + cal.offsetFn(timeH);
    }

    /** Current E2 in pg/mL, or null when there is nothing to measure. */
    const currentE2 = computed<number | null>(() => e2At(Date.now() / 3600000));

    return { events, simulation, calibration, e2At, currentE2 };
}
