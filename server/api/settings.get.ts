/**
 * GET /api/settings — the account's non-record settings. Unlike records,
 * these are small, structured, and useful to the server itself (weight and
 * HRT mode feed the server-side simulation that sharing will need), so they
 * live in plaintext columns rather than the encrypted blob — the honesty
 * distinction the schema comment makes: what the server can see is what the
 * schema keeps visible.
 */
import { useDb } from '../utils/db';
import { requireUser } from '../utils/session';

export default defineEventHandler(async (event) => {
    const user = await requireUser(event);
    const db = await useDb(event);
    const row = await db
        .prepare('SELECT * FROM user_settings WHERE user_id = ?')
        .get<Record<string, unknown>>(user.id);
    return {
        bodyWeightKg: row?.body_weight_kg ?? null,
        bodyWeightUpdatedAt: row?.body_weight_updated_at ?? null,
        hrtMode: row?.hrt_mode ?? 'transfem',
        calibrationMethod: row?.calibration_method ?? 'mipd',
        calibrationHistory: row?.calibration_history ?? 'retrospective',
        appState: row?.app_state ?? null,
        updatedAt: row?.updated_at ?? null,
    };
});
