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
    const { doses, settings } = useRecords();

    const events = computed<DoseEvent[]>(() =>
        doses.value.map(doseToEvent).sort((a, b) => a.timeH - b.timeH),
    );

    const simulation = computed<SimulationResult | null>(() => {
        if (events.value.length === 0) return null;
        return runSimulation(events.value, settings.value.bodyWeightKG);
    });

    /** Current E2 in pg/mL, or null when there is nothing to measure. */
    const currentE2 = computed<number | null>(() => {
        const sim = simulation.value;
        if (!sim) return null;
        return interpolateConcentration_E2(sim, Date.now() / 3600000);
    });

    return { events, simulation, currentE2 };
}
