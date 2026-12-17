/**
 * Export correctness: the CSV escaping is a security boundary (formula
 * injection is a real attack against exported medical data opened in a
 * spreadsheet), and the shape conversions must not silently drop fields.
 */
import { describe, expect, it } from 'vitest';

import { csvCell, csvRow } from '../app/utils/csv';
import { dosesCsv, journalsCsv, labsCsv } from '../app/utils/exportData';
import type { DoseRecord, JournalRecord, LabRecord } from '../app/domain/records';

function dose(overrides: Partial<DoseRecord['payload']> = {}): DoseRecord {
    return {
        id: 'd1',
        category: 'dose',
        takenAt: 490000,
        createdAt: 0,
        updatedAt: 0,
        payload: {
            route: 'injection',
            timeH: 490000,
            doseMG: 4,
            ester: 'EV',
            weightKG: 60,
            extras: {},
            ...overrides,
        },
    } as DoseRecord;
}

describe('csvCell', () => {
    it('passes plain values through untouched', () => {
        expect(csvCell('abc')).toBe('abc');
        expect(csvCell(42)).toBe('42');
        expect(csvCell(null)).toBe('');
    });

    it('structurally escapes commas, quotes, newlines per RFC 4180', () => {
        expect(csvCell('a,b')).toBe('"a,b"');
        expect(csvCell('say "hi"')).toBe('"say ""hi"""');
        expect(csvCell('line1\nline2')).toBe('"line1\nline2"');
    });

    it('prefixes formula-leading characters with an apostrophe', () => {
        // The spreadsheet-injection case: a cell beginning with these is a
        // formula to Excel. The apostrophe is the spreadsheet's own "text"
        // marker, not visible when opened.
        expect(csvCell('=1+1')).toBe("'=1+1");
        expect(csvCell('+cmd')).toBe("'+cmd");
        expect(csvCell('-2')).toBe("'-2");
        expect(csvCell('@x')).toBe("'@x");
        expect(csvCell('\t=x')).toBe("'\t=x");
    });

    it('combines both rules when both apply', () => {
        expect(csvCell('=a,b')).toBe(`"'=a,b"`);
    });
});

describe('dosesCsv', () => {
    it('emits a header plus one row per dose with ISO timestamps', () => {
        const out = dosesCsv([dose()]);
        const lines = out.trim().split('\n');
        expect(lines).toHaveLength(2);
        expect(lines[0]).toBe('taken_at_iso,route,ester,dose_mg,weight_kg');
        expect(lines[1]).toContain('injection,EV,4,60');
        expect(lines[1]).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    });
});

describe('labsCsv', () => {
    it('preserves the entered unit and monitoring flag', () => {
        const lab = {
            id: 'l1', category: 'lab', takenAt: 490000, createdAt: 0, updatedAt: 0,
            payload: { timeH: 490000, concValue: 180, unit: 'pg/ml', analyte: 'E2', monitoringOnly: true },
        } as LabRecord;
        const out = labsCsv([lab]);
        expect(out).toContain('E2,180,pg/ml,true');
    });
});

describe('journalsCsv', () => {
    it('escapes a free-text note that looks like a formula', () => {
        // The realistic attack surface: a journal note is the one free-text
        // column in the whole export, and a note beginning with '=' would be
        // a formula in a spreadsheet without the guard.
        const j = {
            id: 'j1', category: 'journal', takenAt: 490000, createdAt: 0, updatedAt: 0,
            payload: { timeH: 490000, note: '=today was fine' },
        } as JournalRecord;
        const out = journalsCsv([j]);
        expect(out).toContain("'=today was fine");
    });
});
