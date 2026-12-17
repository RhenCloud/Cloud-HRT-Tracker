/**
 * Record schemas — the shapes the whole app agrees on.
 *
 * Every user-authored artifact (a dose, a lab, a journal entry, a plan, a
 * template, the settings bag) is a `HanaRecord`: one envelope, one store, one
 * sync unit. The category discriminates the payload; the envelope fields are
 * what sync and persistence reason about. This replaces the legacy design of
 * a dozen per-collection keys — the thing that made export, sync and backup
 * each reimplement enumeration.
 *
 * Time fields:
 *   - `takenAt` / `timeH` everywhere is **hours since unix epoch** — the unit
 *     the PK engine consumes directly, so no conversion layer can eat hours.
 *   - `updatedAt` is epoch **milliseconds**, because newest-wins merge wants
 *     wall-clock granularity finer than a dose's meaningful unit.
 *
 * Payloads are plain JSON. On the server they travel encrypted (Phase 3);
 * locally they are plaintext in IndexedDB — the threat model there is the
 * browser profile itself.
 */

import { Route, Ester, type DoseEvent } from './logic';

export { Route, Ester };

// The extras bag is the DOMAIN's superset keyed by the domain ExtraKey —
// patchWearH exists only there, and the dose form must be able to write it.
// The vendor adapter reads the same string keys, so one bag serves both engines.
export type DoseEventExtras = DoseEvent['extras'];

/** Categories are serialized — they must stay stable forever. */
export type RecordCategory =
    | 'dose'
    | 'lab'
    | 'journal'
    | 'plan'
    | 'template'
    | 'scalar';

export interface HanaRecord<C extends RecordCategory = RecordCategory, P = unknown> {
    /** Stable id. Templates and scalars use fixed names ('scalar:settings'). */
    id: string;
    category: C;
    /** The event instant, hours since unix epoch. For non-event categories
        (plans, templates, scalars) this is creation time, kept so a single
        index orders everything. */
    takenAt: number;
    /** Epoch ms of the last edit — what newest-wins merge compares. */
    updatedAt: number;
    /** Monotonic per-device counter for incremental sync (Phase 3); 0 until then. */
    syncVersion: number;
    payload: P;
}

/* — Doses — */

export interface DosePayload {
    route: Route;
    /** Hours since epoch — mirrors the envelope's takenAt; kept in the payload
        because the PK engine consumes dose-shaped objects wholesale. */
    timeH: number;
    /** Dose in mg of the ester/compound, NOT E2-equivalent. */
    doseMG: number;
    ester: Ester;
    /** Body weight at time of administration, kg. */
    weightKG: number;
    extras: Partial<DoseEventExtras>;
    /**
     * Provenance marker, absent on browser-written records. Currently the
     * only value is 'mcp': the record was written through the API-key write
     * path after the two-phase confirm contract. Absence means browser —
     * the default is the truth precisely because nothing stamps it.
     */
    source?: string;
}

export type DoseRecord = HanaRecord<'dose', DosePayload>;

/* — Labs — */

/** What a lab measures. Pre-2.3.0 legacy labs inferred this from the unit —
    here it is explicit from the start: an unstated analyte must not calibrate. */
export type LabAnalyte = 'E2' | 'T' | 'unknown';

export interface LabPayload {
    timeH: number;
    /** Value in the unit the user entered — display intent is preserved;
        conversion for modeling happens at read time. */
    concValue: number;
    unit: 'pg/ml' | 'pmol/l' | 'ng/dl';
    analyte: LabAnalyte;
    /** Monitoring-only labs (e.g. a total-E2 assay on injections) are plotted
        but never fed to calibration. */
    monitoringOnly?: boolean;
    /** Photo of the lab report, canvas-compressed to a JPEG data URL.
        Lives inside the payload — and therefore inside the encrypted sync
        pipe — because a lab report is exactly as sensitive as the numbers
        on it. Compression is a hard requirement, not a courtesy: photos
        multiply payload size, and the sync protocol has no per-record
        budgeting. */
    photoDataUrl?: string;
}

export type LabRecord = HanaRecord<'lab', LabPayload>;

/* — Journal — */

export interface JournalPayload {
    timeH: number;
    /** The entry itself. An entry with no words is not stored at all. */
    note: string;
    /** Provenance marker — see DosePayload.source. */
    source?: string;
}

export type JournalRecord = HanaRecord<'journal', JournalPayload>;

/* — Medication plans — */

export interface PlanTime {
    hour: number;
    minute: number;
}

export interface PlanPayload {
    ester: Ester;
    /** Optional: only doses by this route count. Unset = any route. */
    route?: Route;
    /** Display alias — what the user calls this plan ("补佳乐", "早上那针"). */
    alias?: string;
    /** How much, as the user writes it ("2mg", "50mg"). */
    dose: string;
    /** 'times' = first dose plus each extra doseTimes; 'hours' = every
        intervalHours; 'days' = one dose every everyDays. */
    mode: 'times' | 'hours' | 'days';
    /** 'times' mode only: doses after the first. */
    doseTimes?: readonly PlanTime[];
    intervalHours?: number;
    everyDays?: number;
    /** Stable local-calendar anchor for an every-N-days cadence (YYYY-MM-DD). */
    anchorDate?: string;
    /** Route-specific numeric settings, matching dose extras. */
    extras?: Record<string, number>;
    firstHour: number;
    firstMinute: number;
    enabled: boolean;
    /** Due instants (epoch ms) the user forgave: this occurrence is not a missed
        dose and no reminder fires for it again. Deliberately not a logged dose —
        the record history stays truthful. */
    ignoredDue?: readonly number[];
}

export type PlanRecord = HanaRecord<'plan', PlanPayload>;

/* — Dose templates (quick re-entry) — */

export interface TemplatePayload {
    name: string;
    route: Route;
    ester: Ester;
    doseMG: number;
    extras: DoseEventExtras;
}

export type TemplateRecord = HanaRecord<'template', TemplatePayload>;

/* — Scalars: settings-shaped singletons with fixed ids — */

export interface SettingsPayload {
    bodyWeightKG: number;
    /** When the weight was last edited, hours — calibration replays depend on it. */
    bodyWeightUpdatedAtH: number;
    hrtMode: 'transfem' | 'transmasc';
    calibrationMethod: 'off' | 'mipd' | 'ekf' | 'ou_kalman';
    calibrationHistory: 'forward' | 'retrospective';
    timezone: string;
    /**
     * Whether this device uploads bare trigger times for the server-tickle
     * push path. Synced like every other setting on purpose: push is a
     * property of the USER's intent, not of one device — the per-device part
     * (the actual browser subscription) lives outside the encrypted record
     * and is re-negotiated locally on each device.
     */
    pushEnabled: boolean;
}

export type ScalarRecord = HanaRecord<'scalar', SettingsPayload>;

/* — Envelope helpers — */

export const nowH = (): number => Date.now() / 3600000;

export function makeRecord<C extends RecordCategory, P>(
    category: C,
    takenAt: number,
    payload: P,
    id?: string,
): HanaRecord<C, P> {
    return {
        id: id ?? crypto.randomUUID(),
        category,
        takenAt,
        updatedAt: Date.now(),
        syncVersion: 0,
        payload,
    };
}
