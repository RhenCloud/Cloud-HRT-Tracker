/**
 * Web Push client lifecycle — subscription, unsubscription, and the settings
 * toggle that drives both. The architecture decision this file implements:
 *
 *   The server can never know what a reminder is ABOUT (plans are encrypted,
 *   and even the plaintext mirror columns carry nothing medical). So the
 *   client uploads bare timestamps (see useReminders.syncTicks), the server
 *   pings contentlessly when one arrives, and the service worker — which can
 *   read the local plaintext store — composes the actual notification.
 *
 * What the SERVER learns under this design: that this user has reminders at
 * all, their times, and the push endpoint (which device). That metadata leak
 * is the accepted price of push existing at all, and it is opt-in per user
 * via the settings toggle — which is why the toggle is in settings and not
 * a silent automatic.
 */

const SW_PATH = '/sw.js';

function urlB64ToUint8Array(base64String: string): Uint8Array {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const rawData = atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; ++i) outputArray[i] = rawData.charCodeAt(i);
    return outputArray;
}

export function usePush() {
    const supported = typeof window !== 'undefined'
        && 'serviceWorker' in navigator
        && 'PushManager' in window
        && 'Notification' in window;

    async function registration(): Promise<ServiceWorkerRegistration | null> {
        if (!supported) return null;
        try {
            // register() with the same URL returns the existing registration —
            // this doubles as the "is it installed" check without a separate
            // getRegistration roundtrip.
            return await navigator.serviceWorker.register(SW_PATH);
        } catch {
            return null;
        }
    }

    /**
     * Subscribe this device and register the subscription server-side.
     * Idempotent by endpoint: re-subscribing after key rotation replaces the
     * server row rather than accumulating dead ones. Returns false on any
     * failure — the caller (settings UI) shows the toggle as off.
     */
    async function subscribe(): Promise<boolean> {
        if (!supported) return false;
        const reg = await registration();
        if (!reg) return false;
        try {
            const vapidRes = await $fetch<{ publicKey: string }>('/api/push/vapid');
            let sub = await reg.pushManager.getSubscription();
            if (!sub) {
                sub = await reg.pushManager.subscribe({
                    userVisibleOnly: true,
                    applicationServerKey: urlB64ToUint8Array(vapidRes.publicKey) as BufferSource,
                });
            }
            const json = sub.toJSON();
            await $fetch('/api/push/subscription', {
                method: 'POST',
                body: { endpoint: json.endpoint, keys: json.keys },
            });
            return true;
        } catch {
            return false;
        }
    }

    /** Unsubscribe locally AND delete the server row. Either half failing
        leaves the other as garbage, but neither failure is worth an error
        surface — a stale server row gets pruned at the first failed ping. */
    async function unsubscribe(): Promise<void> {
        if (!supported) return;
        try {
            const reg = await navigator.serviceWorker.getRegistration(SW_PATH);
            const sub = await reg?.pushManager.getSubscription();
            if (sub) {
                const endpoint = sub.endpoint;
                await sub.unsubscribe().catch(() => undefined);
                await $fetch('/api/push/subscription', {
                    method: 'DELETE',
                    body: { endpoint },
                }).catch(() => undefined);
            }
        } catch {
            // Nothing actionable — the toggle reports off either way.
        }
    }

    /** True when this device currently holds a push subscription. */
    async function isSubscribed(): Promise<boolean> {
        if (!supported) return false;
        try {
            const reg = await navigator.serviceWorker.getRegistration(SW_PATH);
            return (await reg?.pushManager.getSubscription()) !== null && reg !== undefined;
        } catch {
            return false;
        }
    }

    return { supported, subscribe, unsubscribe, isSubscribed };
}
