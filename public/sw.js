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

/**
 * Verbatim port of app/domain/planSchedule.ts dueInstantsIn — NOT a
 * distillation. An earlier version of this file reimplemented the cadences
 * and diverged in three ways that each silently broke notifications:
 * the wrong field name (plan.cadence — the real one is plan.mode, so NO
 * branch ever fired and the push path never notified anything), epoch-step
 * day arithmetic instead of local-day enumeration, and no anchoring margin.
 * A medication reminder that fires at the wrong wall-clock time is worse
 * than none, so fidelity to the main thread is a correctness requirement,
 * pinned by tests/sw-parity.test.ts. When planSchedule.ts changes, this
 * function must change with it.
 */
function dueInstantsIn(plan, tz, fromMs, toMs) {
    var out = [];
    if (!plan.enabled || toMs <= fromMs) return out;

    if (plan.mode === 'hours') {
        var interval = (plan.intervalHours || 0) * 3600000;
        if (interval <= 0) return out;
        var anchorParts = plan.anchorDate ? parseCalendarDate(plan.anchorDate) : null;
        var base;
        if (anchorParts) {
            base = wallClockToEpoch(tz, anchorParts.year, anchorParts.month, anchorParts.day, plan.firstHour, plan.firstMinute);
        } else {
            var fd = datePartsIn(tz, fromMs);
            base = wallClockToEpoch(tz, fd.year, fd.month, fd.day, plan.firstHour, plan.firstMinute);
        }
        var t = base;
        if (t > fromMs) {
            t -= Math.ceil((t - fromMs) / interval) * interval;
        } else {
            t += Math.floor((fromMs - t) / interval) * interval;
        }
        for (; t < toMs; t += interval) {
            if (t >= fromMs) out.push(t);
        }
        return out;
    }

    // Day-cadence modes enumerate local days in the window, with margin on
    // both ends for timezone offset so no boundary instant is missed.
    var startParts = datePartsIn(tz, fromMs - 86400000);
    var endParts = datePartsIn(tz, toMs + 86400000);
    var startDay = Date.UTC(startParts.year, startParts.month - 1, startParts.day);
    var endDay = Date.UTC(endParts.year, endParts.month - 1, endParts.day);

    for (var dayMs = startDay; dayMs <= endDay; dayMs += 86400000) {
        var probe = new Date(dayMs + 43200000); // noon UTC — inside the intended day everywhere
        var parts = datePartsIn(tz, probe.getTime());

        if (plan.mode === 'days') {
            var every = plan.everyDays || 0;
            var anchor = plan.anchorDate ? parseCalendarDate(plan.anchorDate) : null;
            if (every <= 0 || !anchor) continue;
            var anchorUtc = Date.UTC(anchor.year, anchor.month - 1, anchor.day);
            var todayUtc = Date.UTC(parts.year, parts.month - 1, parts.day);
            var daysSince = Math.round((todayUtc - anchorUtc) / 86400000);
            if (daysSince < 0 || daysSince % every !== 0) continue;
        }

        var times = plan.mode === 'times'
            ? timesOfDay(plan)
            : [{ hour: plan.firstHour, minute: plan.firstMinute }];
        for (var ti = 0; ti < times.length; ti++) {
            var instant = wallClockToEpoch(tz, parts.year, parts.month, parts.day, times[ti].hour, times[ti].minute);
            if (instant >= fromMs && instant < toMs) out.push(instant);
        }
    }
    return out.sort(function (a, b) { return a - b; });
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

/**
 * Notification copy in the user's language. The worker cannot use the i18n
 * bundle, so the main thread persists its current locale into syncMeta on
 * every change; the fallback chain ends at the browser language, which is
 * right for a device whose app was never opened.
 */
async function readLocale(db) {
    try {
        var v = await new Promise(function (resolve, reject) {
            var t = db.transaction('syncMeta', 'readonly');
            var req = t.objectStore('syncMeta').get('locale');
            req.onsuccess = function () { resolve(req.result); };
            req.onerror = function () { reject(req.error); };
        });
        if (v === 'zh-CN' || v === 'en') return v;
    } catch { /* fall through to the browser language */ }
    return (self.navigator.language || '').indexOf('zh') === 0 ? 'zh-CN' : 'en';
}

var COPY = {
    'zh-CN': { title: '该用药了', dueAt: '应于', fallback: '打开应用查看详情' },
    en: { title: 'Time for your dose', dueAt: 'due at', fallback: 'Open the app for details' },
};

async function handlePush() {
    var nowMs = Date.now();
    try {
        var db = await openDb();
        var copy = COPY[await readLocale(db)] || COPY.en;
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
            } catch { /* ledger failure must not suppress the reminder */ }

            var time = new Date(instant);
            var hh = String(time.getHours()).padStart(2, '0');
            var mm = String(time.getMinutes()).padStart(2, '0');
            var body = plan.payload.doseMG + ' mg · ' + plan.payload.ester + ' (' + copy.dueAt + ' ' + hh + ':' + mm + ')';
            await self.registration.showNotification(copy.title, {
                body: body,
                tag: 'hana-' + plan.id + '-' + instant,
                renotify: false,
                data: { url: '/' },
            });
        }
    } catch {
        // Total failure (corrupt db, locked store) still deserves a generic
        // nudge — the alternative is silence about a dose the user owes.
        try {
            var copy2 = COPY[(self.navigator.language || '').indexOf('zh') === 0 ? 'zh-CN' : 'en'];
            await self.registration.showNotification(copy2.title, {
                body: copy2.fallback,
                tag: 'hana-generic',
                data: { url: '/' },
            });
        } catch { /* nothing left to do */ }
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
