/**
 * Data export — doses, labs, journals as CSV; everything as JSON.
 *
 * Local-first means the export needs no account and no network: the rows in
 * IndexedDB are already plaintext, so exporting is a format conversion, not
 * a decryption. Timestamps go out in ISO form rather than the app's hours-
 * since-epoch clock — an export is for other tools, and other tools share
 * neither the clock nor the domain vocabulary.
 */
import { csvRow } from './csv';
import type { HanaRecord, DoseRecord, LabRecord, JournalRecord } from '../domain/records';

function isoFromHours(timeH: number): string {
    return new Date(timeH * 3600000).toISOString();
}

/** Doses as CSV: one row per administration, compound units as recorded. */
export function dosesCsv(doses: readonly DoseRecord[]): string {
    const rows = [['taken_at_iso', 'route', 'ester', 'dose_mg', 'weight_kg'].join(',')];
    for (const d of doses) {
        rows.push(csvRow([
            isoFromHours(d.takenAt),
            d.payload.route,
            d.payload.ester,
            d.payload.doseMG,
            d.payload.weightKG,
        ]));
    }
    return rows.join('\n') + '\n';
}

/** Labs as CSV, in the unit the user entered — conversion is a modeling
    decision, not an export one. */
export function labsCsv(labs: readonly LabRecord[]): string {
    const rows = [['taken_at_iso', 'analyte', 'value', 'unit', 'monitoring_only'].join(',')];
    for (const l of labs) {
        rows.push(csvRow([
            isoFromHours(l.takenAt),
            l.payload.analyte,
            l.payload.concValue,
            l.payload.unit,
            l.payload.monitoringOnly ? 'true' : 'false',
        ]));
    }
    return rows.join('\n') + '\n';
}

/** Journal entries as CSV — the one free-text column, which is exactly why
    csvCell exists. */
export function journalsCsv(journals: readonly JournalRecord[]): string {
    const rows = [['written_at_iso', 'note'].join(',')];
    for (const j of journals) {
        rows.push(csvRow([isoFromHours(j.takenAt), j.payload.note]));
    }
    return rows.join('\n') + '\n';
}

/** Everything as one JSON document — the lossless form, envelopes included. */
export function fullJson(records: readonly HanaRecord[]): string {
    return JSON.stringify({ exportedAt: new Date().toISOString(), records }, null, 2);
}

/** Browser-side download helper. Kept here rather than in the page so the
    naming convention lives in one place. */
export function downloadText(filename: string, text: string, mime: string): void {
    const blob = new Blob([text], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
}
