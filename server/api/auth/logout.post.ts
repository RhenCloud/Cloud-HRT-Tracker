/**
 * POST /api/auth/logout — destroy the session row and clear the cookie.
 * Idempotent by design: a logout with no session is a success, because the
 * state the caller wants — "I am signed out" — already holds.
 */
import { defineEventHandler } from 'h3';

import { destroySession } from '../../utils/session';

export default defineEventHandler(async (event) => {
    await destroySession(event);
    return { ok: true };
});
