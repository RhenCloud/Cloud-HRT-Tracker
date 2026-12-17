/**
 * GET /api/auth/me — who this session is. The client asks once at boot to
 * decide whether the account UI shows signed-in state; the wrapped DEK is
 * included so a returning session can re-unlock without another login round
 * trip (the user re-types the password, but no second endpoint is needed).
 */
import { defineEventHandler } from 'h3';

import { requireUser } from '../../utils/session';
import { useDb } from '../../utils/db';

export default defineEventHandler(async (event) => {
    const user = await requireUser(event);
    const db = await useDb(event);
    const wrap = await db.prepare(
        `SELECT wrapped_dek FROM wrapped_deks WHERE user_id = ? AND kind = 'password'`,
    ).get<{ wrapped_dek: string }>(user.id);
    return {
        id: user.id,
        username: user.username,
        displayName: user.display_name,
        wrappedDek: wrap?.wrapped_dek ?? null,
    };
});
