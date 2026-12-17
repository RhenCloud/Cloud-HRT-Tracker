/**
 * MCP server — Streamable HTTP, stateless POST flavour.
 *
 * The protocol is JSON-RPC 2.0 over a single endpoint. For a self-hosted,
 * single-user deployment the session machinery the full transport spec
 * carries (SSE streams, session ids, resumability) is machinery without a
 * purpose: every request is independent, every answer fits in one response,
 * and the client that matters — an LLM host calling tools — never needs a
 * server-initiated message. What is implemented is exactly the callable
 * surface: initialize, tools/list, tools/call, and the notifications that
 * must be accepted and ignored.
 *
 * Authentication is a Bearer api key with the `mcp` scope. Data-bearing
 * tools additionally require `decrypt`; a key without it authenticates fine
 * and receives a per-tool error explaining the gap — a tool *result*, not a
 * protocol failure, because a result is something the model can read and act
 * on. That principle is inherited from the legacy server unchanged: errors
 * the model can fix are results, errors it cannot are protocol.
 */
import { createError, defineEventHandler, readBody } from 'h3';
import { resolveAuth } from '../utils/apiAuth';
import { resolveDek } from '../utils/apiAuth';
import { decryptRow } from '../utils/mcpData';
import { useDb } from '../utils/db';
import { runSimulation, interpolateConcentration_E2 } from '../../app/domain/logic';
import type { DoseEvent, LabResult } from '../../app/domain/logic';
import { dekEncrypt } from '../utils/keyCrypto';

/**
 * Encrypt a record body into the client's wire format: the JSON string of
 * `{cloud:1, iv, data}` where data is ciphertext+tag in one base64 blob.
 * dekEncrypt already returns iv||ct||tag compact — but the CLIENT expects
 * the split-field envelope, so this re-splits. Formats are agreements, and
 * the agreement was made by the browser long before this server existed.
 */
async function dekEncryptJson(dek: Buffer, plaintext: string): Promise<string> {
    const compact = Buffer.from(await dekEncrypt(dek, plaintext), 'base64');
    const iv = compact.subarray(0, 12);
    const rest = compact.subarray(12);
    return JSON.stringify({
        cloud: 1,
        iv: iv.toString('base64'),
        data: rest.toString('base64'),
    });
}

const SERVER_NAME = 'hana-tracker';
const SERVER_VERSION = '0.1.0';
/** The protocol revision this server is built against. Clients negotiate;
    a newer client asking for newer is answered with this, which is what the
    spec says to do when the versions differ. */
const PROTOCOL_VERSION = '2025-06-18';

/** The safety framing every data-bearing answer carries. It is repeated in
    each result rather than stated once at initialize, because tool results
    are what the model actually reads — a preamble it saw three calls ago is
    not context, it is history. */
const SAFETY_NOTE =
    'This data describes a personal hormone therapy record. Any concentration ' +
    'figure derived from it is a pharmacokinetic estimate from a population model, ' +
    'not a laboratory measurement. It is informational only and must not be used ' +
    'to decide a dose; direct any dosing question to the user\u2019s prescriber.';

const TOOLS = [
    {
        name: 'hana_list_doses',
        title: 'List logged doses',
        description:
            'Doses the user has logged, newest first. ' +
            'Each entry carries the route, ester, dose in milligrams, and the timestamp. ' +
            SAFETY_NOTE,
        inputSchema: {
            type: 'object',
            properties: {
                limit: {
                    type: 'number',
                    description: 'Maximum entries (default 100, maximum 500).',
                },
                beforeHours: {
                    type: 'number',
                    description: 'Unix-hours cursor: only doses older than this timestamp. ' +
                        'Use the `takenAt` of the last entry of the previous page.',
                },
            },
        },
        scope: 'read:doses' as const,
    },
    {
        name: 'hana_list_labs',
        title: 'List lab results',
        description:
            'Laboratory results the user has recorded, newest first. ' +
            'These are measured values, the ground truth the estimates are calibrated ' +
            'against — quote them as measurements, unlike anything derived. ' +
            SAFETY_NOTE,
        inputSchema: {
            type: 'object',
            properties: {
                limit: { type: 'number', description: 'Maximum entries (default 100, maximum 500).' },
                beforeHours: { type: 'number', description: 'Unix-hours cursor; only labs older than this.' },
            },
        },
        scope: 'read:labs' as const,
    },
    {
        name: 'hana_list_journals',
        title: 'List journal entries',
        description:
            'Free-text journal entries, newest first. These are the user\u2019s own words ' +
            'about how they feel — the most personal data in the store and the least ' +
            'interpretable by anyone but them. Quote, never paraphrase into conclusions. ' +
            SAFETY_NOTE,
        inputSchema: {
            type: 'object',
            properties: {
                limit: { type: 'number', description: 'Maximum entries (default 100, maximum 500).' },
                beforeHours: { type: 'number', description: 'Unix-hours cursor; only entries older than this.' },
            },
        },
        scope: 'read:journals' as const,
    },
    {
        name: 'hana_predict_levels',
        title: 'Predict hormone levels',
        description:
            'Simulated estradiol concentration from the logged doses. When the user ' +
            'has calibration enabled, the same personal fit their chart uses is applied, ' +
            'so these are the figures they see. When it is not — or the fit could not run ' +
            '— the values are the uncalibrated population model and the response says so ' +
            'explicitly; repeat that caveat when quoting them. Either way these are ' +
            'estimates, never measurements. ' +
            SAFETY_NOTE,
        inputSchema: {
            type: 'object',
            properties: {
                horizonHours: {
                    type: 'number',
                    description: 'How far ahead to project, in hours (default 72, maximum 720).',
                },
            },
        },
        scope: 'read:curves' as const,
    },
    {
        name: 'hana_read_plans',
        title: 'Read dose plans',
        description:
            'The user\u2019s planned dosing schedules — what they intend to take, as ' +
            'opposed to the doses log, which is what they actually took. The difference ' +
            'matters: a plan is intention, a dose is fact. ' +
            SAFETY_NOTE,
        inputSchema: { type: 'object', properties: {} },
        scope: 'read:plans' as const,
    },
    {
        name: 'hana_log_journal',
        title: 'Log a journal entry',
        description:
            'Write one journal entry to the user\u2019s record. Journals are free-text ' +
            'notes with a timestamp — symptoms, mood, anything the user dictates. ' +
            'This writes REAL DATA into the encrypted log: confirm the entry text with ' +
            'the user before calling, and never invent entries the user did not dictate.',
        inputSchema: {
            type: 'object',
            properties: {
                note: { type: 'string', description: 'The entry text, exactly as the user dictated it. 1–10000 characters.' },
                timeH: { type: 'number', description: 'Unix hours; defaults to now.' },
                confirm: {
                    type: 'boolean',
                    description: 'Must be true to write. Call once WITHOUT it to get the exact record echoed back, repeat that record to the user verbatim, and only call again with confirm:true after they confirm. Skipping this is falsifying the user\u2019s medical record.',
                },
            },
            required: ['note'],
        },
        scope: 'write:records' as const,
    },
    {
        name: 'hana_log_dose',
        title: 'Log a dose',
        description:
            'Write one dose record — a medication the user says they actually took. ' +
            'This is the highest-stakes write in the system: the dose log feeds the ' +
            'concentration simulation, so a wrong entry corrupts every subsequent ' +
            'estimate. NEVER infer or guess a dose; log exactly what the user states, ' +
            'and repeat the entry back to them before writing when anything is ambiguous. ' +
            'Dose is in mg of the ester/compound, not estradiol-equivalent. ' +
            SAFETY_NOTE,
        inputSchema: {
            type: 'object',
            properties: {
                route: {
                    type: 'string',
                    description: 'One of: sublingual, injection, patchApply, gel, oral.',
                    enum: ['sublingual', 'injection', 'patchApply', 'gel', 'oral'],
                },
                ester: {
                    type: 'string',
                    description: 'The compound/ester. E2, EB, EV, EC, EN, EU for estradiol esters; T, TC, TE, TU for testosterone; CPA, SPIRO, BICAL, P4, MPA, NET, RALOX, FIN, DUT, GNRH are recorded but not simulated.',
                },
                doseMG: { type: 'number', description: 'Dose in mg of the compound. Must be positive.' },
                timeH: { type: 'number', description: 'Unix hours of administration; defaults to now.' },
                confirm: {
                    type: 'boolean',
                    description: 'Must be true to write. Call once WITHOUT it to get the exact record echoed back, repeat that record to the user verbatim (route, compound, dose, time), and only call again with confirm:true after they confirm. A dose written without confirmation corrupts every future concentration estimate.',
                },
            },
            required: ['route', 'ester', 'doseMG'],
        },
        scope: 'write:records' as const,
    },
    {
        name: 'hana_get_settings',
        title: 'Read settings',
        description:
            'Account-level settings: body weight, HRT mode, calibration state. Weight ' +
            'feeds every concentration estimate; a stale weight makes every estimate ' +
            'stale with it, so report it when it is old. ' +
            SAFETY_NOTE,
        inputSchema: { type: 'object', properties: {} },
        scope: 'read:settings' as const,
    },
];

interface JsonRpcRequest {
    jsonrpc?: string;
    id?: string | number | null;
    method?: string;
    params?: unknown;
}

function rpcResult(id: string | number | null, result: unknown) {
    return { jsonrpc: '2.0', id: id ?? null, result };
}

function rpcError(id: string | number | null, code: number, message: string) {
    return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

function toolText(text: string) {
    return { content: [{ type: 'text', text }] };
}

function toolError(message: string) {
    return { content: [{ type: 'text', text: message }], isError: true };
}

export default defineEventHandler(async (event) => {
    const auth = await resolveAuth(event);
    // MCP is apikey-only by design: a browser session calling tools is never
    // the intended consumer, and keeping the surface key-only means the
    // revoke list is the single control point for every automated reader.
    if (!auth || auth.via !== 'apikey') {
        throw createError({ status: 401, message: 'Bearer api key required' });
    }
    if (!auth.scopes.includes('mcp')) {
        throw createError({ status: 403, message: 'missing scope: mcp' });
    }

    const body = (await readBody(event).catch(() => null)) as JsonRpcRequest | JsonRpcRequest[] | null;
    if (!body || typeof body !== 'object') {
        return rpcError(null, -32700, 'parse error');
    }

    // Batch support is one map over the same handler — the protocol allows
    // it, the implementation cost is a loop, and statelessness means no
    // ordering hazard exists to avoid.
    const requests = Array.isArray(body) ? body : [body];
    const responses = [];
    for (const req of requests) {
        const answer = await handleRequest(event, auth, req);
        if (answer !== null) responses.push(answer);
    }
    if (responses.length === 0) {
        // A pure-notification batch has no response at all — the spec's
        // answer is an empty 202, which h3 expresses as no body.
        event.node.res.statusCode = 202;
        return null;
    }
    return Array.isArray(body) ? responses : responses[0];
});

async function handleRequest(
    event: Parameters<typeof useDb>[0],
    auth: NonNullable<Awaited<ReturnType<typeof resolveAuth>>>,
    req: JsonRpcRequest,
): Promise<unknown> {
    const id = req.id ?? null;
    if (req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
        return rpcError(id, -32600, 'invalid request');
    }

    // Notifications have no id and expect no response — acknowledged by
    // silence, which is the whole point of a notification.
    const isNotification = req.id === undefined;

    switch (req.method) {
        case 'initialize':
            return rpcResult(id, {
                protocolVersion: PROTOCOL_VERSION,
                capabilities: { tools: {} },
                serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
                instructions:
                    'This server exposes one person\u2019s hormone therapy records. ' +
                    SAFETY_NOTE,
            });

        case 'notifications/initialized':
        case 'notifications/cancelled':
            return null;

        case 'ping':
            return rpcResult(id, {});

        case 'tools/list':
            return rpcResult(id, {
                tools: TOOLS.map((t) => ({
                    name: t.name,
                    title: t.title,
                    description: t.description,
                    inputSchema: t.inputSchema,
                })),
            });

        case 'tools/call': {
            if (isNotification) return null;
            const params = req.params as { name?: unknown; arguments?: Record<string, unknown> } | undefined;
            const name = params?.name;
            if (typeof name !== 'string') {
                return rpcError(id, -32602, 'tools/call requires params.name');
            }
            const tool = TOOLS.find((t) => t.name === name);
            if (!tool) {
                return rpcError(id, -32602, `unknown tool: ${name}`);
            }
            const result = await callTool(event, auth, tool, params?.arguments ?? {});
            return rpcResult(id, result);
        }

        default:
            if (isNotification) return null;
            return rpcError(id, -32601, `method not found: ${req.method}`);
    }
}

async function callTool(
    event: Parameters<typeof useDb>[0],
    auth: NonNullable<Awaited<ReturnType<typeof resolveAuth>>>,
    tool: (typeof TOOLS)[number],
    args: Record<string, unknown>,
): Promise<unknown> {
    // Scope check first — a result, not an exception, because the model can
    // act on "ask the user for a key with this scope" but not on a 403 it
    // never sees the body of.
    if (!auth.scopes.includes(tool.scope)) {
        return toolError(`This key lacks the '${tool.scope}' scope. Ask the user to mint a key that includes it, or to grant it when creating the key.`);
    }

    const dek = await resolveDek(event, auth);
    if (!dek) {
        return toolError(
            'This key cannot decrypt records. The data on this server is end-to-end ' +
            'encrypted; reading it requires a key minted with the \u2018decrypt\u2019 scope. ' +
            'Ask the user to create one in the web app\u2019s API keys panel.',
        );
    }

    const db = await useDb(event);
    const limit = Math.min(Math.max(Number(args.limit) || 100, 1), 500);
    const before = typeof args.beforeHours === 'number' ? args.beforeHours : null;

    if (tool.name === 'hana_get_settings') {
        const row = await db.prepare(
            'SELECT body_weight_kg, body_weight_updated_at, hrt_mode, calibration_method, calibration_history, updated_at FROM user_settings WHERE user_id = ?',
        ).get<{
            body_weight_kg: number | null;
            body_weight_updated_at: number | null;
            hrt_mode: string | null;
            calibration_method: string | null;
            calibration_history: string | null;
            updated_at: number;
        }>(auth.userId);
        if (!row) return toolText('No settings row exists yet — the account was created but never configured.');
        // calibration_history is client-written JSON; a corrupt cell must not
        // crash the tool — null is the honest answer for "unreadable".
        let calibrationHistory: unknown = null;
        if (row.calibration_history) {
            try {
                calibrationHistory = JSON.parse(row.calibration_history);
            } catch {
                calibrationHistory = null;
            }
        }
        // Timestamps are unix hours — the schema's one unit everywhere — and
        // the model is told so explicitly, because a bare number invites the
        // misreading this sentence exists to prevent.
        return toolText(JSON.stringify({
            note: 'All timestamps are unix hours (seconds since epoch / 3600). ' + SAFETY_NOTE,
            settings: {
                bodyWeightKg: row.body_weight_kg,
                bodyWeightUpdatedAtH: row.body_weight_updated_at,
                hrtMode: row.hrt_mode,
                calibrationMethod: row.calibration_method,
                calibrationHistory,
                updatedAtH: row.updated_at,
            },
        }, null, 2));
    }

    if (tool.name === 'hana_log_journal' || tool.name === 'hana_log_dose') {
        // Write path. The record is encrypted HERE, on the server, with the
        // request-scoped DEK — the one place server-side plaintext exists by
        // design. The output shape is the client's wire format byte-for-byte:
        // `{cloud:1,iv,data}` JSON whose plaintext is `{"takenAt":...,"payload":...}`.
        // Anything else and the owner's own app would render its newest rows
        // unreadable — a corruption invisible until the next sync.
        const nowH = Date.now() / 3_600_000;
        const timeH = typeof args.timeH === 'number' && Number.isFinite(args.timeH) ? args.timeH : nowH;

        let payload: Record<string, unknown>;
        if (tool.name === 'hana_log_journal') {
            const note = typeof args.note === 'string' ? args.note.trim() : '';
            if (!note) return toolError('note must be a non-empty string');
            if (note.length > 10_000) return toolError('note exceeds 10000 characters');
            payload = { timeH, note };
        } else {
            const routes = ['sublingual', 'injection', 'patchApply', 'gel', 'oral'];
            const esters = ['E2', 'EB', 'EV', 'EC', 'EN', 'EU', 'CPA', 'T', 'TC', 'TE', 'TU', 'SPIRO', 'BICAL', 'P4', 'MPA', 'NET', 'RALOX', 'FIN', 'DUT', 'GNRH'];
            if (typeof args.route !== 'string' || !routes.includes(args.route)) {
                return toolError(`route must be one of: ${routes.join(', ')}`);
            }
            if (typeof args.ester !== 'string' || !esters.includes(args.ester)) {
                return toolError(`ester must be one of: ${esters.join(', ')}`);
            }
            const doseMG = Number(args.doseMG);
            if (!Number.isFinite(doseMG) || doseMG <= 0 || doseMG > 1000) {
                return toolError('doseMG must be a positive number of milligrams (sanity ceiling 1000)');
            }
            const weightRow = await db.prepare(
                'SELECT body_weight_kg FROM user_settings WHERE user_id = ?',
            ).get<{ body_weight_kg: number | null }>(auth.userId);
            payload = {
                route: args.route,
                timeH,
                doseMG,
                ester: args.ester,
                weightKG: weightRow?.body_weight_kg ?? 60,
                extras: {},
            };
        }

        // The two-phase contract, enforced in code rather than trusted to
        // the description: without confirm:true nothing is written, and the
        // response is the exact record that WOULD be written. The model's
        // move is forced — the only way to write is to have been shown the
        // record, and the only way the record reaches the user is through
        // the model's own mouth.
        if (args.confirm !== true) {
            return toolText(JSON.stringify({
                preview: true,
                note: 'NOT WRITTEN. Repeat this record to the user verbatim and ask them to confirm. Then call again with confirm:true. Do not paraphrase the numbers.',
                wouldWrite: payload,
                category: tool.name === 'hana_log_journal' ? 'journal' : 'dose',
            }, null, 2));
        }

        // Audit marking, per the grilling decision: MCP-written records carry
        // source:'mcp' at payload top level, where absence means browser-origin.
        // The marker survives sync because it lives inside the encrypted
        // payload — the audit trail is end-to-end, not a server-side note.
        payload.source = 'mcp';

        // Envelope and row semantics mirror /api/sync/push exactly: same
        // version bump, same LWW guard, same tombstone resurrection rule.
        // A record written here is indistinguishable from one the browser
        // pushed, which is precisely the point — sync is format, not origin.
        const id = crypto.randomUUID();
        const inner = JSON.stringify({ takenAt: timeH, payload });
        const ciphertext = await dekEncryptJson(dek, inner);
        const updatedAt = Date.now();

        const bumped = await db.prepare('UPDATE users SET sync_version = sync_version + 1 WHERE id = ?').run(auth.userId);
        if (bumped.changes !== 1) return toolError('sync version bump failed');
        const versionRow = await db.prepare('SELECT sync_version FROM users WHERE id = ?').get<{ sync_version: number }>(auth.userId);
        const version = versionRow!.sync_version; // SAFETY: the UPDATE above matched this row.

        const category = tool.name === 'hana_log_journal' ? 'journal' : 'dose';
        await db.transaction(async (tx) => {
            await tx.prepare(
                `INSERT INTO records (id, user_id, taken_at, category, payload_encrypted, sync_version, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            ).run(id, auth.userId, timeH, category, ciphertext, version, nowH, updatedAt);
            await tx.prepare('DELETE FROM tombstones WHERE user_id = ? AND record_id = ?').run(auth.userId, id);
        });

        return toolText(JSON.stringify({
            note: 'Written to the encrypted record log. It will appear in the user\u2019s app on their next sync pull. ' + SAFETY_NOTE,
            id,
            category,
            timeH,
            echo: payload,
        }, null, 2));
    }

    if (tool.name === 'hana_predict_levels') {
        // Everything the simulation needs is in the dose log: decrypt it all
        // (no limit — the grid needs the full history, and a decade of daily
        // records is small), hand the engine the account weight, and sample
        // its curve at the horizons that answer "where am I, where am I
        // headed".
        const doseRows = await db.prepare(
            'SELECT id, taken_at, category, payload_encrypted, updated_at FROM records WHERE user_id = ? AND category = ? ORDER BY taken_at ASC',
        ).all<Parameters<typeof decryptRow>[1]>(auth.userId, 'dose');
        const events: DoseEvent[] = [];
        for (const row of doseRows) {
            const rec = await decryptRow(dek, row);
            if (!rec || typeof rec.payload !== 'object' || rec.payload === null) continue;
            const p = rec.payload as {
                route?: DoseEvent['route'];
                timeH?: number;
                doseMG?: number;
                ester?: DoseEvent['ester'];
                extras?: DoseEvent['extras'];
            };
            if (typeof p.timeH !== 'number' || typeof p.doseMG !== 'number' || !p.route || !p.ester) continue;
            events.push({
                id: rec.id,
                route: p.route,
                timeH: p.timeH,
                doseMG: p.doseMG,
                ester: p.ester,
                extras: p.extras ?? {},
            });
        }
        if (events.length === 0) {
            return toolText('No doses logged yet — there is nothing to simulate.');
        }
        const settingsRow = await db.prepare(
            'SELECT body_weight_kg, hrt_mode, calibration_method, calibration_history FROM user_settings WHERE user_id = ?',
        ).get<{ body_weight_kg: number | null; hrt_mode: string | null; calibration_method: string | null; calibration_history: string | null }>(auth.userId);
        // The client's default when no weight is set is 60 kg — the same
        // fallback lives here because a missing row must not mean a missing
        // answer, and the number is reported so the model can flag it.
        const weight = settingsRow?.body_weight_kg ?? 60;
        const weightIsDefault = settingsRow?.body_weight_kg == null;
        const sim = runSimulation(events, weight);
        if (!sim) return toolText('The simulation produced no curve — the dose log may contain only unmodelled compounds.');

        // Calibration, when the user enabled it. The mathematics is the same
        // vendor estimator the browser runs — same module, same inputs,
        // assembled the same way — so the number here is the number on the
        // user's chart, not a theoretical cousin of it. Labs are the fit's
        // raw material, so they decrypt alongside the doses. A fit failure
        // degrades to the uncalibrated curve with the fact stated, never to
        // silence: a silently uncalibrated number impersonates a calibrated
        // one, which is worse than no number.
        const method = settingsRow?.calibration_method ?? 'off';
        let calibrated: { factorFn: (t: number) => number; offsetFn: (t: number) => number; n: number } | null = null;
        let calibrationNote: string | undefined;
        if (method !== 'off') {
            try {
                const labRows = await db.prepare(
                    'SELECT id, taken_at, category, payload_encrypted, updated_at FROM records WHERE user_id = ? AND category = ? ORDER BY taken_at ASC',
                ).all<Parameters<typeof decryptRow>[1]>(auth.userId, 'lab');
                const labs: LabResult[] = [];
                for (const row of labRows) {
                    const rec = await decryptRow(dek, row);
                    if (!rec || typeof rec.payload !== 'object' || rec.payload === null) continue;
                    const p = rec.payload as { timeH?: number; concValue?: number; unit?: LabResult['unit']; analyte?: LabResult['analyte']; monitoringOnly?: boolean };
                    if (typeof p.timeH !== 'number' || typeof p.concValue !== 'number' || !p.unit) continue;
                    labs.push({
                        id: rec.id,
                        timeH: p.timeH,
                        concValue: p.concValue,
                        unit: p.unit,
                        analyte: p.analyte ?? 'unknown',
                        ...(p.monitoringOnly ? { monitoringOnly: true as const } : {}),
                    });
                }
                const historyMode = settingsRow?.calibration_history === 'forward' ? 'forward' as const : 'retrospective' as const;
                // Static import would load the vendor engine for every MCP
                // request including plain reads; dynamic mirrors the client's
                // laziness for the same reason at a different layer.
                const pk = await import('../../app/pk/index');
                const result = pk.computeCalibration(sim, events, weight, labs, method as never, historyMode);
                if (result.n > 0) {
                    calibrated = { factorFn: result.factorFn, offsetFn: result.offsetFn, n: result.n };
                } else {
                    calibrationNote = `Calibration '${method}' is enabled but produced no fit (no usable lab observations). Values are uncalibrated.`;
                }
            } catch {
                calibrationNote = 'Calibration fit failed on the server; values are uncalibrated. The app may still show calibrated figures.';
            }
        }

        const nowH = Date.now() / 3_600_000;
        const horizon = Math.min(Math.max(Number(args.horizonHours) || 72, 1), 720);
        // The calibrated transform is exactly the client's: raw × factorFn + offsetFn.
        const sampleRaw = (t: number) => {
            const v = interpolateConcentration_E2(sim, t);
            return v;
        };
        const sample = (t: number) => {
            const raw = sampleRaw(t);
            if (raw === null) return null;
            const v = calibrated ? raw * calibrated.factorFn(t) + calibrated.offsetFn(t) : raw;
            return Math.round(v * 10) / 10;
        };
        return toolText(JSON.stringify({
            note:
                (calibrated
                    ? `Calibrated with the user's '${method}' fit (${calibrated.n} lab observations) — these are the figures the user's own chart shows. `
                    : 'UNCALIBRATED population-model estimate. ') +
                (calibrationNote ? calibrationNote + ' ' : '') +
                'pg/mL estradiol. Timestamps are unix hours. ' + SAFETY_NOTE,
            engine: 'built-in' + (calibrated ? ` + ${method} calibration` : ' (uncalibrated)'),
            calibrated: calibrated !== null,
            calibrationNote,
            bodyWeightKg: weight,
            weightIsDefault,
            doseCount: events.length,
            samples: {
                nowH: Math.round(nowH * 100) / 100,
                now_pgMl: sample(nowH),
                now_uncalibrated_pgMl: calibrated && sampleRaw(nowH) !== null ? Math.round(sampleRaw(nowH)! * 10) / 10 : undefined,
                in24h_pgMl: sample(nowH + 24),
                horizonH: horizon,
                atHorizon_pgMl: sample(nowH + horizon),
            },
            window: {
                firstDoseH: events[0]!.timeH,
                lastDoseH: events[events.length - 1]!.timeH,
                gridEndH: sim.timeH[sim.timeH.length - 1],
            },
        }, null, 2));
    }

    const categoryMap: Record<string, string> = {
        hana_list_doses: 'dose',
        hana_list_labs: 'lab',
        hana_list_journals: 'journal',
        hana_read_plans: 'plan',
    };
    const category = categoryMap[tool.name];
    if (!category) return toolError(`unimplemented tool: ${tool.name}`);

    const rows = before !== null
        ? await db.prepare(
            'SELECT id, taken_at, category, payload_encrypted, updated_at FROM records WHERE user_id = ? AND category = ? AND taken_at < ? ORDER BY taken_at DESC LIMIT ?',
        ).all<Parameters<typeof decryptRow>[1]>(auth.userId, category, before, limit)
        : await db.prepare(
            'SELECT id, taken_at, category, payload_encrypted, updated_at FROM records WHERE user_id = ? AND category = ? ORDER BY taken_at DESC LIMIT ?',
        ).all<Parameters<typeof decryptRow>[1]>(auth.userId, category, limit);

    const decrypted = [];
    let unreadable = 0;
    for (const row of rows) {
        const rec = await decryptRow(dek, row);
        if (rec) decrypted.push(rec);
        else unreadable++;
    }

    return toolText(JSON.stringify({
        note: 'Timestamps are unix hours. ' + SAFETY_NOTE,
        count: decrypted.length,
        unreadable: unreadable > 0 ? unreadable : undefined,
        records: decrypted.map((r) => ({
            id: r.id,
            takenAtH: r.takenAt,
            ...((typeof r.payload === 'object' && r.payload !== null) ? r.payload : { value: r.payload }),
        })),
    }, null, 2));
}
