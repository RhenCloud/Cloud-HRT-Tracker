/**
 * Hana Tracker service worker — the end-side half of the server-tickle push
 * design. The server sends a contentless ping; THIS worker holds the
 * plaintext truth (the local record store) and decides what the notification
 * says. Nothing medical ever transits the push service.
 *
 * Constraint that shapes the whole file: a service worker cannot import the
 * application bundle. Everything it needs is re-implemented here, minimal
 * and behaviorally pinned by tests of the main-thread equivalents — the
 * schedule logic is a distilled copy of app/domain/planSchedule.ts cadence
 * semantics. When that file's semantics change, this file must change too;
 * the pin lives in tests/plan-schedule.test.ts.
 *
 * The worker is classic (non-module) because it must never depend on build
 * tooling — it is served verbatim and cached hard by the browser.
 */

'use strict';

var DB_NAME = 'hana-tracker';
var STORE = 'records';

function openDb() {
    return new Promise(function (resolve, reject) {
        var req = indexedDB.open(DB_NAME);
        // No version pinning: the worker must open whatever version the app
        // created, and must never itself trigger an upgrade.
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { reject(req.error); };
    });
}

function idbGetAll(db, storeName) {
    return new Promise(function (resolve, reject) {
        var t = db.transaction(storeName, 'readonly');
        var req = t.objectStore(storeName).getAll();
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { reject(req.error); };
    });
}

function idbPut(db, storeName, key, value) {
    return new Promise(function (resolve, reject) {
        var t = db.transaction(storeName, 'readwrite');
        t.objectStore(storeName).put(value, key);
        t.oncomplete = function () { resolve(); };
        t.onerror = function () { reject(t.error); };
    });
}

function idbHas(db, storeName, key) {
    return new Promise(function (resolve, reject) {
        var t = db.transaction(storeName, 'readonly');
        var req = t.objectStore(storeName).getKey(key);
        req.onsuccess = function () { resolve(req.result !== undefined); };
        req.onerror = function () { reject(req.error); };
    });
}

/* ---- mini-schedule: distilled from app/domain/planSchedule.ts ---- */

var DUE_GRACE_MS = 3600000;

function tzOffsetMs(tz, epochMs) {
    try {
        var dtf = new Intl.DateTimeFormat('en-US', {
            timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
            hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
        });
        var parts = dtf.formatToParts(new Date(epochMs));
        var get = function (type) {
            var p = parts.find(function (x) { return x.type === type; });
            return p ? Number(p.value) : 0;
        };
        var asUTC = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'));
        return asUTC - epochMs;
    } catch (e) {
        return 0;
    }
}

function wallClockToEpoch(tz, year, month, day, hour, minute) {
    var guess = Date.UTC(year, month - 1, day, hour, minute);
    var first = guess - tzOffsetMs(tz, guess);
    return guess - tzOffsetMs(tz, first);
}

function datePartsIn(tz, epochMs) {
    var dtf = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
    var parts = dtf.formatToParts(new Date(epochMs));
    var get = function (type) {
        var p = parts.find(function (x) { return x.type === type; });
        return p ? Number(p.value) : 0;
    };
    return { year: get('year'), month: get('month'), day: get('day') };
}

function parseCalendarDate(date) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
    return m ? { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) } : null;
}

function timesOfDay(plan) {
    return [{ hour: plan.firstHour, minute: plan.firstMinute }].concat(plan.doseTimes || []);
}

function dueInstantsIn(plan, tz, fromMs, toMs) {
    var out = [];
    if (!plan.enabled || toMs <= fromMs) return out;
    var anchor = plan.anchorDate ? parseCalendarDate(plan.anchorDate) : null;

    if (plan.cadence === 'times') {
        var start = datePartsIn(tz, fromMs - 86400000);
        var end = datePartsIn(tz, toMs);
        var cursor = Date.UTC(start.year, start.month - 1, start.day);
        var endCursor = Date.UTC(end.year, end.month - 1, end.day);
        while (cursor <= endCursor) {
            var d = new Date(cursor);
            var y = d.getUTCFullYear(), mo = d.getUTCMonth() + 1, dy = d.getUTCDate();
            timesOfDay(plan).forEach(function (t) {
                var ms = wallClockToEpoch(tz, y, mo, dy, t.hour, t.minute);
                if (ms >= fromMs && ms < toMs) out.push(ms);
            });
            cursor += 86400000;
        }
    } else if (plan.cadence === 'hours' && plan.intervalHours) {
        var ref = anchor
            ? wallClockToEpoch(tz, anchor.year, anchor.month, anchor.day, plan.firstHour, plan.firstMinute)
            : wallClockToEpoch(tz, datePartsIn(tz, fromMs).year, datePartsIn(tz, fromMs).month, datePartsIn(tz, fromMs).day, plan.firstHour, plan.firstMinute);
        var step = plan.intervalHours * 3600000;
        var first = ref + Math.floor((fromMs - ref) / step) * step;
        for (var t2 = first; t2 < toMs; t2 += step) {
            if (t2 >= fromMs) out.push(t2);
        }
    } else if (plan.cadence === 'days' && anchor && plan.everyDays) {
        var anchorMs = wallClockToEpoch(tz, anchor.year, anchor.month, anchor.day, plan.firstHour, plan.firstMinute);
        var stepDays = plan.everyDays * 86400000;
        var firstD = anchorMs + Math.floor((fromMs - anchorMs) / stepDays) * stepDays;
        for (var t3 = firstD; t3 < toMs; t3 += stepDays) {
            if (t3 >= fromMs) out.push(t3);
        }
    }
    return out.sort();
}

/**
 * The distilled planStatus: find the most recent UNDONE instant in the past,
 * or null when nothing is owed. Dose matching is ±grace around the instant,
 * closed by the next instant — same as the main thread.
 */
function owedInstant(plan, tz, doseTimesMs, nowMs) {
    if (!plan.enabled) return null;
    var ignored = {};
    (plan.ignoredDue || []).forEach(function (i) { ignored[i] = true; });
    var lookback = Math.max(86400000, (plan.everyDays || 1) * 86400000, (plan.intervalHours || 0) * 3600000 * 2);
    var window = dueInstantsIn(plan, tz, nowMs - lookback, nowMs + 86400000).filter(function (i) { return !ignored[i]; });
    var latestUndone = null;
    for (var idx = 0; idx < window.length; idx++) {
        var instant = window[idx];
        var close = window[idx + 1] !== undefined ? window[idx + 1] : instant + DUE_GRACE_MS;
        var done = doseTimesMs.some(function (d) { return d >= instant - DUE_GRACE_MS && d < close; });
        if (done) continue;
        if (instant <= nowMs) latestUndone = instant;
    }
    return latestUndone;
}

/* ---- push handling ---- */

self.addEventListener('push', function (event) {
    event.waitUntil(handlePush());
});

async function handlePush() {
    var nowMs = Date.now();
    try {
        var db = await openDb();
        var all = await idbGetAll(db, STORE);
        var plans = all.filter(function (r) { return r.category === 'plan' && r.payload; });
        var doses = all.filter(function (r) { return r.category === 'dose'; });
        var doseTimesMs = doses.map(function (d) { return d.takenAt * 3600000; });
        var tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

        for (var i = 0; i < plans.length; i++) {
            var plan = plans[i];
            var instant = owedInstant(plan.payload, tz, doseTimesMs, nowMs);
            if (instant === null) continue;
            // Dedupe ledger shared with the main-thread tick reminder: key is
            // plan+instant, so a dose already notified in the open app does
            // not re-notify via push, and vice versa.
            var ledgerKey = 'notified:' + plan.id + ':' + instant;
            try {
                if (await idbHas(db, 'syncMeta', ledgerKey)) continue;
                await idbPut(db, 'syncMeta', ledgerKey, nowMs);
            } catch (e) { /* ledger failure must not suppress the reminder */ }

            var title = '该用药了';
            var time = new Date(instant);
            var hh = String(time.getHours()).padStart(2, '0');
            var mm = String(time.getMinutes()).padStart(2, '0');
            var body = plan.payload.doseMG + ' mg · ' + plan.payload.ester + '（应于 ' + hh + ':' + mm + '）';
            await self.registration.showNotification(title, {
                body: body,
                tag: 'hana-' + plan.id + '-' + instant,
                renotify: false,
                data: { url: '/' },
            });
        }
    } catch (e) {
        // Total failure (corrupt db, locked store) still deserves a generic
        // nudge — the alternative is silence about a dose the user owes.
        try {
            await self.registration.showNotification('该用药了', {
                body: '打开应用查看详情',
                tag: 'hana-generic',
                data: { url: '/' },
            });
        } catch (e2) { /* nothing left to do */ }
    }
}

self.addEventListener('notificationclick', function (event) {
    event.notification.close();
    var url = (event.notification.data && event.notification.data.url) || '/';
    event.waitUntil(
        clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
            for (var i = 0; i < list.length; i++) {
                if ('focus' in list[i]) return list[i].focus();
            }
            return clients.openWindow(url);
        })
    );
});

// Re-subscription lifecycle: when the push service rotates the subscription,
// the new one must reach the server. The worker cannot authenticate — so it
// asks any open client to re-register; if none is open, the next app launch
// reconciles (the client always re-sends its subscription on start).
self.addEventListener('pushsubscriptionchange', function (event) {
    event.waitUntil(
        clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
            list.forEach(function (c) { c.postMessage({ type: 'hana-resubscribe' }); });
        })
    );
});
