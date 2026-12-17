/**
 * Periodic reminder-tick scan for the node-server preset. Nitro plugins run
 * once per isolate at startup; on node that means once per process, which is
 * exactly where a setInterval belongs. Cloudflare Workers have no timers
 * that outlive a request — there the scan is purely the lazy piggyback on
 * incoming traffic (see lazyScan in server/utils/webpush.ts), and a cron
 * trigger is the deployment-level upgrade documented in the README.
 *
 * The interval is a minute because that is the granularity users perceive
 * for "time to take my dose"; tighter scans buy nothing but battery on the
 * push services' patience.
 */
import { useDb } from '../utils/db';
import { scanAndFireTicks } from '../utils/webpush';

export default defineNitroPlugin((nitroApp) => {
    // Only the node runtime has a long-lived process — workers isolate
    // scopes are per-request, and starting an interval there would leak
    // across requests in violation of the runtime model.
    if (import.meta.prerender) return;
    if (typeof process === 'undefined' || !process.versions?.node) return;

    const subject = useRuntimeConfig().vapidSubject as string || 'mailto:admin@localhost';
    const timer = setInterval(async () => {
        try {
            // Plugins have no event; useDb resolves the node driver without one.
            const db = await useDb();
            const { fired, pruned } = await scanAndFireTicks(db, subject);
            if (fired > 0 || pruned > 0) {
                nitroApp.logger?.info?.(`push scan: fired=${fired} pruned=${pruned}`);
            }
        } catch {
            // A failed scan retries in a minute; logging noise every failure
            // is worse than silence for a single-user self-hosted server.
        }
    }, 60000);
    // Never hold the process open for a reminder scan.
    timer.unref?.();
});
