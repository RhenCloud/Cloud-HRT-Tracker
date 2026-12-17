/**
 * PUT /api/settings — write the account's non-record settings. Whole-row
 * replacement of the columns the client owns, with per-field updatedAt
 * semantics where they exist: body_weight_updated_at is stamped by whichever
 * side wrote the weight, so a weight typed on one device is not undone by a
 * settings sync from before it. Fields absent from the body keep their
 * current values — partial updates are the norm, not the exception.
 */
import { defineEventHandler, createError, readBody } from 'h3';

import { useDb } from '../utils/db';
import { requireUser, nowHours } from '../utils/session';

interface SettingsBody {
    bodyWeightKg?: number | null;
    bodyWeightUpdatedAt?: number | null;
    hrtMode?: string;
    calibrationMethod?: string;
    calibrationHistory?: string;
    /** Opaque UI-convenience blob — the client's own JSON string, never parsed here. */
    appState?: string | null;
}

export default defineEventHandler(async (event) => {
    const user = await requireUser(event);
    const body = await readBody<SettingsBody>(event);
    if (body.hrtMode !== undefined && !['transfem', 'transmasc'].includes(body.hrtMode)) {
        throw createError({ statusCode: 400, statusMessage: 'invalid hrtMode' });
    }
    if (body.calibrationMethod !== undefined && !['off', 'ekf', 'ou_kalman', 'mipd'].includes(body.calibrationMethod)) {
        throw createError({ statusCode: 400, statusMessage: 'invalid calibrationMethod' });
    }
    if (body.calibrationHistory !== undefined && !['forward', 'retrospective'].includes(body.calibrationHistory)) {
        throw createError({ statusCode: 400, statusMessage: 'invalid calibrationHistory' });
    }
    if (body.bodyWeightKg !== undefined && body.bodyWeightKg !== null
        && (!Number.isFinite(body.bodyWeightKg) || body.bodyWeightKg <= 0 || body.bodyWeightKg > 500)) {
        throw createError({ statusCode: 400, statusMessage: 'implausible weight' });
    }

    const db = await useDb(event);
    const current = await db
        .prepare('SELECT * FROM user_settings WHERE user_id = ?')
        .get<Record<string, unknown>>(user.id);
    if (!current) throw createError({ statusCode: 500, statusMessage: 'settings row missing' });

    const now = nowHours();
    await db
        .prepare(
            `UPDATE user_settings SET
               body_weight_kg = ?,
               body_weight_updated_at = ?,
               hrt_mode = ?,
               calibration_method = ?,
               calibration_history = ?,
               app_state = ?,
               updated_at = ?
             WHERE user_id = ?`,
        )
        .run(
            body.bodyWeightKg !== undefined ? body.bodyWeightKg : current.body_weight_kg,
            body.bodyWeightUpdatedAt !== undefined ? body.bodyWeightUpdatedAt : current.body_weight_updated_at,
            body.hrtMode ?? current.hrt_mode,
            body.calibrationMethod ?? current.calibration_method,
            body.calibrationHistory ?? current.calibration_history,
            body.appState !== undefined ? body.appState : current.app_state,
            now,
            user.id,
        );
    return { ok: true };
});
