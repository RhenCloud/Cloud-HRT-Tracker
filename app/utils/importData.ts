/**
 * Data import — the mirror of exportData.ts, with the honesty constraints
 * that importing imposes and exporting does not.
 *
 * SCOPE DECISION, stated rather than implied: the supported formats are
 * this app's own JSON (lossless round-trip, the backup/restore path) and
 * this app's own CSVs. The legacy app's CSV is deliberately NOT supported —
 * its column headers were localized display strings, so parsing it means
 * reverse-engineering a translation table that was never a stable format.
 * Migrating legacy users go through JSON export/import instead.
 *
 * MERGE SEMANTICS: a record whose id already exists is skipped when the
 * local copy is newer-or-equal, overwritten when the import is newer —
 * the same last-write-wins rule as sync, because import IS a sync from a
 * file. Records whose ids do not exist locally are inserted. CSV rows have
 * no ids at all, so each becomes a fresh record — importing the same CSV
 * twice duplicates it, which the UI must say out loud rather than pretend
 * to dedupe by content hash.
 */
import type { HanaRecord, DoseRecord, LabRecord, JournalRecord } from '../domain/records';

export interface ImportPreview {
    format: 'json' | 'csv-dose' | 'csv-lab' | 'csv-journal';
    totalRows: number;
    validRows: number;
    /** Human-readable reasons rows were dropped — capped, because a corrupt
        file can be arbitrarily long and the UI is not a log viewer. */
    problems: string[];
}

export interface ImportOutcome extends ImportPreview {
    inserted: number;
    overwritten: number;
    skippedExisting: number;
}

const MAX_PROBLEMS = 8;

function hoursFromIso(iso: string): number | null {
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return null;
    return ms / 3600000;
}

/** RFC 4180 reader for the files csvRow produces. Handles quoted cells,
    doubled quotes, and embedded newlines — the writer can emit all three. */
export function parseCsv(text: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [];
    let cell = '';
    let inQuotes = false;
    let i = 0;
    const pushCell = () => { row.push(cell); cell = ''; };
    const pushRow = () => { pushCell(); rows.push(row); row = []; };
    while (i < text.length) {
        const ch = text[i];
        if (inQuotes) {
            if (ch === '"') {
                if (text[i + 1] === '"') { cell += '"'; i += 2; continue; }
                inQuotes = false; i += 1; continue;
            }
            cell += ch; i += 1; continue;
        }
        if (ch === '"') { inQuotes = true; i += 1; continue; }
        if (ch === ',') { pushCell(); i += 1; continue; }
        if (ch === '\n' || ch === '\r') {
            // CRLF counts as one terminator; a trailing blank line does not
            // produce a phantom row.
            if (ch === '\r' && text[i + 1] === '\n') i += 1;
            pushRow();
            i += 1;
            continue;
        }
        cell += ch; i += 1;
    }
    if (cell.length > 0 || row.length > 0) pushRow();
    // The writer's formula-injection mitigation prefixes a leading apostrophe
    // on cells that start with =, +, -, @. Strip it back out — round-tripping
    // means the value that went in is the value that comes back.
    return rows
        .filter((r) => !(r.length === 1 && r[0] === ''))
        .map((r) => r.map((c) => (/^'[=+\-@\t\r]/.test(c) ? c.slice(1) : c)));
}

/* ————— JSON import: the lossless path ————— */

const CATEGORIES = new Set(['dose', 'lab', 'journal', 'plan', 'template', 'settings']);

interface JsonShape {
    records: HanaRecord[];
    problems: string[];
}

/** Validate loosely but honestly: we check the structural spine (id,
    category, numeric takenAt, object payload) and trust the rest, because
    the producer of this file is our own exporter. A hostile file can still
    smuggle a malformed payload — it lands in the user's own database, not
    anywhere with a trust boundary, so the validation budget goes to
    catching accidents rather than attacks. */
function parseJsonImport(text: string): JsonShape | null {
    let doc: unknown;
    try {
        doc = JSON.parse(text);
    } catch {
        return null; // not JSON at all — caller will try CSV
    }
    if (typeof doc !== 'object' || doc === null || !Array.isArray((doc as { records?: unknown }).records)) {
        return null;
    }
    const problems: string[] = [];
    const records: HanaRecord[] = [];
    for (const raw of (doc as { records: unknown[] }).records) {
        const r = raw as Partial<HanaRecord>;
        if (typeof r?.id !== 'string' || typeof r?.category !== 'string' || !CATEGORIES.has(r.category)
            || typeof r?.takenAt !== 'number' || typeof r?.payload !== 'object' || r.payload === null) {
            if (problems.length < MAX_PROBLEMS) problems.push('a row was dropped: missing id/category/takenAt/payload');
            continue;
        }
        records.push({
            id: r.id,
            category: r.category as HanaRecord['category'],
            takenAt: r.takenAt,
            updatedAt: typeof r.updatedAt === 'number' ? r.updatedAt : Date.now(),
            syncVersion: typeof r.syncVersion === 'number' ? r.syncVersion : 0,
            payload: r.payload,
        } as HanaRecord);
    }
    return { records, problems };
}

/* ————— CSV imports: rows become fresh records ————— */

function parseDoseRows(rows: string[][], problems: string[]): Array<Pick<DoseRecord, 'takenAt' | 'payload'>> {
    const out: Array<Pick<DoseRecord, 'takenAt' | 'payload'>> = [];
    // Header row is column names in English — the exporter's own vocabulary,
    // which is the stability contract.
    for (const row of rows.slice(1)) {
        const [iso, route, ester, doseMg, weightKg] = row;
        const timeH = iso ? hoursFromIso(iso) : null;
        const dose = doseMg ? Number(doseMg) : NaN;
        const weight = weightKg ? Number(weightKg) : NaN;
        if (timeH === null || !route || !ester || !Number.isFinite(dose) || !Number.isFinite(weight)) {
            if (problems.length < MAX_PROBLEMS) problems.push(`dose row dropped: "${row.join(',')}"`);
            continue;
        }
        out.push({
            takenAt: timeH,
            payload: {
                route: route as DoseRecord['payload']['route'],
                timeH,
                doseMG: dose,
                ester: ester as DoseRecord['payload']['ester'],
                weightKG: weight,
                extras: {},
            },
        });
    }
    return out;
}

function parseLabRows(rows: string[][], problems: string[]): Array<Pick<LabRecord, 'takenAt' | 'payload'>> {
    const out: Array<Pick<LabRecord, 'takenAt' | 'payload'>> = [];
    for (const row of rows.slice(1)) {
        const [iso, analyte, value, unit, monitoring] = row;
        const timeH = iso ? hoursFromIso(iso) : null;
        const v = value ? Number(value) : NaN;
        if (timeH === null || !analyte || !Number.isFinite(v) || !unit) {
            if (problems.length < MAX_PROBLEMS) problems.push(`lab row dropped: "${row.join(',')}"`);
            continue;
        }
        out.push({
            takenAt: timeH,
            payload: {
                timeH,
                analyte: analyte as LabRecord['payload']['analyte'],
                concValue: v,
                unit: unit as LabRecord['payload']['unit'],
                monitoringOnly: monitoring === 'true',
            },
        });
    }
    return out;
}

function parseJournalRows(rows: string[][], problems: string[]): Array<Pick<JournalRecord, 'takenAt' | 'payload'>> {
    const out: Array<Pick<JournalRecord, 'takenAt' | 'payload'>> = [];
    for (const row of rows.slice(1)) {
        const [iso, note] = row;
        const timeH = iso ? hoursFromIso(iso) : null;
        if (timeH === null || typeof note !== 'string') {
            if (problems.length < MAX_PROBLEMS) problems.push(`journal row dropped: "${row.join(',')}"`);
            continue;
        }
        out.push({ takenAt: timeH, payload: { timeH, note } });
    }
    return out;
}

const CSV_HEADERS: Record<string, ImportPreview['format']> = {
    'taken_at_iso,route,ester,dose_mg,weight_kg': 'csv-dose',
    'taken_at_iso,analyte,value,unit,monitoring_only': 'csv-lab',
    'written_at_iso,note': 'csv-journal',
};

/** Sniff the format and produce the records-to-be, without touching the
    store — the caller shows the preview first because import is the one
    operation that can flood a database with someone else's mistakes. */
export function analyzeImport(text: string): {
    preview: ImportPreview;
    jsonRecords: HanaRecord[] | null;
    csvRows: Array<Pick<DoseRecord | LabRecord | JournalRecord, 'takenAt' | 'payload'>> | null;
} {
    const asJson = parseJsonImport(text);
    if (asJson) {
        return {
            preview: {
                format: 'json',
                totalRows: asJson.records.length + asJson.problems.length,
                validRows: asJson.records.length,
                problems: asJson.problems,
            },
            jsonRecords: asJson.records,
            csvRows: null,
        };
    }

    const rows = parseCsv(text);
    const header = rows[0]?.join(',') ?? '';
    const format = CSV_HEADERS[header];
    if (!format) {
        return {
            preview: {
                format: 'csv-dose', // placeholder — validRows 0 is the real signal
                totalRows: 0,
                validRows: 0,
                problems: ['unrecognized file: neither a Hana JSON export nor one of the CSV exports'],
            },
            jsonRecords: null,
            csvRows: null,
        };
    }
    const problems: string[] = [];
    const parsed = format === 'csv-dose' ? parseDoseRows(rows, problems)
        : format === 'csv-lab' ? parseLabRows(rows, problems)
            : parseJournalRows(rows, problems);
    return {
        preview: {
            format,
            totalRows: rows.length - 1,
            validRows: parsed.length,
            problems,
        },
        jsonRecords: null,
        csvRows: parsed as Array<Pick<DoseRecord, 'takenAt' | 'payload'>>,
    };
}
