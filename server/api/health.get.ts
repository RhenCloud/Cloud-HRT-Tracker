/**
 * Liveness + schema probe. The deployment recipe's smoke test hits this on
 * both presets: 200 with the migration list means the server process is up,
 * the database opened, and every migration applied — the three things a
 * first boot can silently get wrong, compressed into one response.
 */
import { useDb } from '../utils/db';

export default defineEventHandler(async (event) => {
    const db = await useDb(event);
    const rows = await db
        .prepare('SELECT name FROM _migrations ORDER BY name')
        .all<{ name: string }>();
    return {
        ok: true,
        migrations: rows.map((r) => r.name),
        time: new Date().toISOString(),
    };
});
