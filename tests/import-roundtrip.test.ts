/**
 * Import/export round-trip — the import formats are contractual mirrors of
 * the export formats, so the tests pin the loop in both directions. A break
 * here means a backup that cannot be restored, which is the one failure a
 * local-first app must never ship silently.
 */
import { describe, it, expect } from 'vitest';

import { dosesCsv, labsCsv, journalsCsv, fullJson } from '../app/utils/exportData';
import { analyzeImport, parseCsv } from '../app/utils/importData';
import type { DoseRecord, LabRecord, JournalRecord } from '../app/domain/records';

const H = 490000; // arbitrary epoch-hours fixture

function doseFixture(overrides: Partial<DoseRecord['payload']> = {}): DoseRecord {
    return {
        id: 'd1',
        category: 'dose',
        takenAt: H,
        updatedAt: 1700000000000,
        syncVersion: 3,
        payload: {
            route: 'injection',
            timeH: H,
            doseMG: 4,
            ester: 'EV',
            weightKG: 60,
            extras: {},
            ...overrides,
        },
    };
}

describe('csv round-trip', () => {
    it('doses survive export → import with values intact', () => {
        const csv = dosesCsv([doseFixture()]);
        const analysis = analyzeImport(csv);
        expect(analysis.preview.format).toBe('csv-dose');
        expect(analysis.preview.validRows).toBe(1);
        const row = analysis.csvRows![0]!;
        expect(row.takenAt).toBeCloseTo(H, 6);
        const payload = row.payload as DoseRecord['payload'];
        expect(payload.route).toBe('injection');
        expect(payload.ester).toBe('EV');
        expect(payload.doseMG).toBe(4);
        expect(payload.weightKG).toBe(60);
    });

    it('labs round-trip including the monitoring-only flag', () => {
        const lab: LabRecord = {
            id: 'l1', category: 'lab', takenAt: H, updatedAt: 1, syncVersion: 1,
            payload: { timeH: H, analyte: 'E2', concValue: 327.9, unit: 'pg/ml', monitoringOnly: true },
        };
        const analysis = analyzeImport(labsCsv([lab]));
        expect(analysis.preview.format).toBe('csv-lab');
        const payload = analysis.csvRows![0]!.payload as LabRecord['payload'];
        expect(payload.concValue).toBeCloseTo(327.9, 9);
        expect(payload.monitoringOnly).toBe(true);
    });

    it('journals round-trip free text with commas, quotes and newlines', () => {
        const note = '头疼，但还能忍 — "其实还好"\n第二行,with comma';
        const journal: JournalRecord = {
            id: 'j1', category: 'journal', takenAt: H, updatedAt: 1, syncVersion: 1,
            payload: { timeH: H, note },
        };
        const analysis = analyzeImport(journalsCsv([journal]));
        expect(analysis.preview.format).toBe('csv-journal');
        expect(analysis.preview.validRows).toBe(1);
        expect((analysis.csvRows![0]!.payload as JournalRecord['payload']).note).toBe(note);
    });

    it('formula-injection mitigation is stripped on the way back in', () => {
        // A note starting with '=' goes out with the apostrophe prefix and
        // must come back WITHOUT it — round-trip means the original value.
        const journal: JournalRecord = {
            id: 'j1', category: 'journal', takenAt: H, updatedAt: 1, syncVersion: 1,
            payload: { timeH: H, note: '=HYPERLINK("x")' },
        };
        const csv = journalsCsv([journal]);
        expect(csv).toContain("'"); // the mitigation fired on export
        const analysis = analyzeImport(csv);
        expect((analysis.csvRows![0]!.payload as JournalRecord['payload']).note).toBe('=HYPERLINK("x")');
    });

    it('corrupt rows are dropped with reasons, valid rows survive', () => {
        const csv = 'taken_at_iso,route,ester,dose_mg,weight_kg\n'
            + 'not-a-date,injection,EV,4,60\n'
            + new Date(H * 3600000).toISOString() + ',injection,EV,4,60\n';
        const analysis = analyzeImport(csv);
        expect(analysis.preview.validRows).toBe(1);
        expect(analysis.preview.problems.length).toBe(1);
    });

    it('unknown files are rejected rather than guessed at', () => {
        const analysis = analyzeImport('hello,world\n1,2\n');
        expect(analysis.preview.validRows).toBe(0);
        expect(analysis.jsonRecords).toBeNull();
    });
});

describe('json round-trip', () => {
    it('full export re-imports losslessly, including plans and envelopes', () => {
        const records = [
            doseFixture(),
            {
                id: 'p1', category: 'plan', takenAt: H, updatedAt: 2, syncVersion: 1,
                payload: { ester: 'EV', dose: '2mg', mode: 'times', firstHour: 9, firstMinute: 0, enabled: true },
            },
        ] as never[];
        const analysis = analyzeImport(fullJson(records as never));
        expect(analysis.preview.format).toBe('json');
        expect(analysis.preview.validRows).toBe(2);
        expect(analysis.jsonRecords!.map((r) => r.id).sort()).toEqual(['d1', 'p1']);
        expect(analysis.jsonRecords![0]).toMatchObject(records[0] as object);
    });

    it('structurally broken rows drop with a problem entry, not an exception', () => {
        const doc = JSON.stringify({ records: [{ id: 'x' }, doseFixture()] });
        const analysis = analyzeImport(doc);
        expect(analysis.preview.validRows).toBe(1);
        expect(analysis.preview.problems.length).toBe(1);
    });
});

describe('parseCsv mechanics', () => {
    it('CRLF terminators count once', () => {
        const rows = parseCsv('a,b\r\nc,d\r\n');
        expect(rows).toEqual([['a', 'b'], ['c', 'd']]);
    });

    it('embedded newlines inside quotes stay inside the cell', () => {
        const rows = parseCsv('"line1\nline2",x');
        expect(rows).toEqual([['line1\nline2', 'x']]);
    });
});
